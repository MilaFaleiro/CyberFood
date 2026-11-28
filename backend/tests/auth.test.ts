import { afterAll, describe, expect, it } from 'vitest'
import { api, eventsFor, login, makeCnpj, pool, queryOne, registerClient, registerTruck, uniqueEmail } from './helpers.js'

afterAll(() => pool.end())

describe('Autenticação e segurança', () => {
  it('cadastra cliente com senha em hash bcrypt e publica evento de boas-vindas', async () => {
    const c = await registerClient('Ana Cliente')
    expect(c.user.type).toBe('client')
    expect(c.user).not.toHaveProperty('password')
    const row = await queryOne(pool, 'SELECT senha_hash FROM usuario WHERE email = :email', { email: c.email })
    expect(row!.senha_hash).toMatch(/^\$2[aby]\$/)
    const evts = await eventsFor(c.user.id, 'cliente.cadastrado')
    expect(evts).toHaveLength(1)
  })

  it('não permite e-mail duplicado nem senha fraca', async () => {
    const c = await registerClient()
    const dup = await api().post('/api/v1/auth/register/client').send({ name: 'X Y', email: c.email, password: 'senhaSegura123' })
    expect(dup.status).toBe(409)
    const weak = await api().post('/api/v1/auth/register/client').send({ name: 'X Y', email: uniqueEmail(), password: '123' })
    expect(weak.status).toBe(400)
  })

  it('login com credenciais erradas retorna 401 genérico', async () => {
    const res = await api().post('/api/v1/auth/login').send({ email: 'cliente@demo.com', password: 'errada' })
    expect(res.status).toBe(401)
    expect(res.body.error.message).toBe('E-mail ou senha incorretos.')
  })

  it('login da conta demo e /me', async () => {
    const s = await login('burger@demo.com')
    expect(s.user.type).toBe('owner')
    expect(s.user.foodTruckId).toBe('1')
    const me = await api().get('/api/v1/auth/me').set('Authorization', s.auth)
    expect(me.body.data.email).toBe('burger@demo.com')
  })

  it('rotaciona refresh token e derruba sessões em caso de reuso', async () => {
    const c = await registerClient()
    const r1 = await api().post('/api/v1/auth/refresh').send({ refreshToken: c.refreshToken })
    expect(r1.status).toBe(200)
    const reuse = await api().post('/api/v1/auth/refresh').send({ refreshToken: c.refreshToken })
    expect(reuse.status).toBe(401)
    const r2 = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken })
    expect(r2.status).toBe(401) // todas as sessões foram revogadas
  })

  it('rejeita JWT inválido', async () => {
    const res = await api().get('/api/v1/auth/me').set('Authorization', 'Bearer abc.def.ghi')
    expect(res.status).toBe(401)
  })

  it('recuperação de senha: resposta neutra, token de uso único', async () => {
    const c = await registerClient()
    const unknown = await api().post('/api/v1/auth/forgot-password').send({ email: uniqueEmail('naoexiste') })
    expect(unknown.status).toBe(200)
    const res = await api().post('/api/v1/auth/forgot-password').send({ email: c.email })
    expect(res.status).toBe(200)
    const evt = (await eventsFor(c.user.id, 'usuario.senha_reset_solicitado'))[0]
    const payload = typeof evt.payload === 'string' ? JSON.parse(evt.payload) : evt.payload
    const token = new URL(payload.resetUrl).searchParams.get('token')!
    const reset = await api().post('/api/v1/auth/reset-password').send({ token, password: 'novaSenha123' })
    expect(reset.status).toBe(200)
    const again = await api().post('/api/v1/auth/reset-password').send({ token, password: 'outraSenha123' })
    expect(again.status).toBe(400)
    await login(c.email, 'novaSenha123')
  })

  it('valida CNPJ no cadastro de food truck', async () => {
    const bad = await api().post('/api/v1/auth/register/food-truck').send({
      ownerName: 'Dono', email: uniqueEmail(), password: 'senhaSegura123', foodTruck: { name: 'Truck', cnpj: '11.111.111/1111-11' },
    })
    expect(bad.status).toBe(400)
    const t = await registerTruck()
    expect(t.user.role).toBe('manager')
    const dupCnpj = await queryOne(pool, 'SELECT cnpj FROM food_truck WHERE id = :id', { id: t.truckId })
    const dup = await api().post('/api/v1/auth/register/food-truck').send({
      ownerName: 'Dono', email: uniqueEmail(), password: 'senhaSegura123', foodTruck: { name: 'Outro', cnpj: dupCnpj!.cnpj },
    })
    expect(dup.status).toBe(409)
    expect(makeCnpj()).toHaveLength(14)
  })

  it('isolamento: gerente não acessa outro food truck; cliente não acessa painel', async () => {
    const t = await registerTruck()
    const other = await api().get('/api/v1/manage/food-trucks/1/orders').set('Authorization', t.auth)
    expect(other.status).toBe(403)
    const c = await registerClient()
    const asClient = await api().get(`/api/v1/manage/food-trucks/${t.truckId}/orders`).set('Authorization', c.auth)
    expect(asClient.status).toBe(403)
    const noAuth = await api().get(`/api/v1/manage/food-trucks/${t.truckId}/orders`)
    expect(noAuth.status).toBe(401)
  })

  it('atendente gerencia pedidos mas não produtos', async () => {
    const t = await registerTruck()
    const email = uniqueEmail('atendente')
    const add = await api().post(`/api/v1/manage/food-trucks/${t.truckId}/staff`).set('Authorization', t.auth)
      .send({ name: 'Atendente', email, password: 'senhaSegura123' })
    expect(add.status).toBe(201)
    const a = await login(email, 'senhaSegura123')
    expect(a.user.role).toBe('attendant')
    expect((await api().get(`/api/v1/manage/food-trucks/${t.truckId}/orders`).set('Authorization', a.auth)).status).toBe(200)
    const prod = await api().post(`/api/v1/manage/food-trucks/${t.truckId}/products`).set('Authorization', a.auth).send({ name: 'X', price: 10 })
    expect(prod.status).toBe(403)
  })

  it('LGPD: exclusão de conta anonimiza o cliente', async () => {
    const c = await registerClient('Pessoa Real')
    const del = await api().delete('/api/v1/auth/me').set('Authorization', c.auth).send({ password: 'senhaSegura123' })
    expect(del.status).toBe(200)
    const row = await queryOne(pool, 'SELECT nome, email, anonimizado_em FROM usuario WHERE id = :id', { id: c.user.id })
    expect(row!.nome).toBe('Cliente removido')
    expect(row!.email).not.toBe(c.email)
    expect(row!.anonimizado_em).not.toBeNull()
  })

  it('rotas do n8n exigem a chave de integração', async () => {
    expect((await api().get('/api/v1/integrations/n8n/health')).status).toBe(401)
    const ok = await api().get('/api/v1/integrations/n8n/health').set('X-Integration-Key', 'test-integration-key')
    expect(ok.status).toBe(200)
    expect(ok.body.data.database).toBe(true)
  })
})

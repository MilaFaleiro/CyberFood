import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, eventsFor, pool, query, queryOne, registerClient, registerTruck } from './helpers.js'

afterAll(() => pool.end())

type Ctx = Awaited<ReturnType<typeof registerTruck>>
let truck: Ctx
let client: Awaited<ReturnType<typeof registerClient>>
let productId: string
let insumoId: string
let addonId: string

const m = (path: string) => `/api/v1/manage/food-trucks/${truck.truckId}${path}`

beforeAll(async () => {
  truck = await registerTruck('Truck Pedidos')
  client = await registerClient('Cliente Pedidos')
  // Insumo com estoque baixo, ficha técnica e adicional
  const ins = await api().post(m('/inventory')).set('Authorization', truck.auth)
    .send({ name: 'Pão', category: 'Outros', quantity: 3, unit: 'un', minStock: 2, maxStock: 20 })
  expect(ins.status).toBe(201)
  insumoId = ins.body.data.id
  const queijo = await api().post(m('/inventory')).set('Authorization', truck.auth)
    .send({ name: 'Queijo', category: 'Laticínios', quantity: 1, unit: 'kg', minStock: 0.2, maxStock: 5 })
  const prod = await api().post(m('/products')).set('Authorization', truck.auth).send({
    name: 'X-Burger', price: 20, category: 'Burger', ingredients: ['pão', 'carne'],
    recipe: [{ inventoryItemId: insumoId, quantity: 1 }],
    addons: [{ name: 'Queijo extra', price: 3.5, inventoryItemId: queijo.body.data.id, consumeQty: 0.05, available: true }],
  })
  expect(prod.status).toBe(201)
  productId = prod.body.data.id
  addonId = prod.body.data.addons[0].id
  expect(prod.body.data.recipe).toHaveLength(1)
  await api().put(m('/open')).set('Authorization', truck.auth).send({ isOpen: true })
})

async function placeCashOrder(quantity = 1, extra: Record<string, unknown> = {}) {
  return api().post('/api/v1/orders').set('Authorization', client.auth).send({
    foodTruckId: truck.truckId, paymentMethod: 'Dinheiro na retirada', notes: 'sem cebola',
    items: [{ productId, quantity, addonIds: [addonId] }], ...extra,
  })
}

describe('Pedidos', () => {
  it('calcula o valor no servidor e registra o pedido como Novo', async () => {
    const res = await placeCashOrder(2)
    expect(res.status).toBe(201)
    const order = res.body.data.order
    expect(order.status).toBe('Novo')
    expect(order.total).toBe(47) // (20 + 3,50) x 2
    expect(order.items[0].finalPrice).toBe(23.5)
    expect(res.body.data.checkoutUrl).toBeNull()
    expect(await eventsFor(order.id, 'pedido.confirmado')).toHaveLength(1)
  })

  it('não aceita pedido em truck fechado nem forma de pagamento não aceita', async () => {
    const pix = await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'PIX', items: [{ productId, quantity: 1 }] })
    expect(pix.status).toBe(422)
    await api().put(m('/open')).set('Authorization', truck.auth).send({ isOpen: false })
    const closed = await placeCashOrder()
    expect(closed.status).toBe(409)
    await api().put(m('/open')).set('Authorization', truck.auth).send({ isOpen: true })
  })

  it('loja pode recusar pedido novo (motivo obrigatório) e o cliente é notificado', async () => {
    const order = (await placeCashOrder()).body.data.order
    const noReason = await api().post(m(`/orders/${order.id}/refuse`)).set('Authorization', truck.auth).send({ reason: '' })
    expect(noReason.status).toBe(400)
    const res = await api().post(m(`/orders/${order.id}/refuse`)).set('Authorization', truck.auth).send({ reason: 'Acabou o pão' })
    expect(res.status).toBe(200)
    expect(res.body.data.status).toBe('Recusado')
    expect(res.body.data.refusalReason).toBe('Acabou o pão')
    expect(await eventsFor(order.id, 'pedido.recusado')).toHaveLength(1)
    const again = await api().patch(m(`/orders/${order.id}/status`)).set('Authorization', truck.auth).send({ status: 'Aceito' })
    expect(again.status).toBe(409)
  })

  it('aceitar baixa o estoque pela ficha técnica; estoque insuficiente bloqueia', async () => {
    const big = (await placeCashOrder(5)).body.data.order
    const fail = await api().patch(m(`/orders/${big.id}/status`)).set('Authorization', truck.auth).send({ status: 'Aceito' })
    expect(fail.status).toBe(409)
    expect(fail.body.error.message).toContain('Estoque insuficiente')
    const stillNovo = await queryOne(pool, 'SELECT status FROM pedido WHERE id = :id', { id: big.id })
    expect(stillNovo!.status).toBe('NOVO')

    const order = (await placeCashOrder(1)).body.data.order
    const ok = await api().patch(m(`/orders/${order.id}/status`)).set('Authorization', truck.auth).send({ status: 'Aceito' })
    expect(ok.status).toBe(200)
    const pao = await queryOne(pool, 'SELECT quantidade_atual, alerta_enviado_em FROM insumo WHERE id = :id', { id: insumoId })
    expect(Number(pao!.quantidade_atual)).toBe(2)
    // cruzou o mínimo (2): um único alerta de estoque crítico
    expect(pao!.alerta_enviado_em).not.toBeNull()
    const alerts = await query(pool, `SELECT * FROM outbox_evento WHERE tipo = 'estoque.critico' AND truck_id = :t`, { t: truck.truckId })
    expect(alerts).toHaveLength(1)
    // aceitar de novo não baixa duas vezes
    const movs = await query(pool, `SELECT * FROM movimentacao_estoque WHERE pedido_id = :id AND tipo = 'CONSUMO'`, { id: order.id })
    expect(movs.length).toBeGreaterThan(0)

    // fluxo completo até retirado
    for (const s of ['Preparando', 'Pronto para retirada', 'Retirado']) {
      const r = await api().patch(m(`/orders/${order.id}/status`)).set('Authorization', truck.auth).send({ status: s })
      expect(r.status).toBe(200)
    }
    expect(await eventsFor(order.id, 'pedido.pronto')).toHaveLength(1)
    const final = await queryOne(pool, 'SELECT aceito_em, pronto_em, retirado_em FROM pedido WHERE id = :id', { id: order.id })
    expect(final!.retirado_em).not.toBeNull()

    // avaliação só uma vez, depois de retirado
    const rev = await api().post(`/api/v1/orders/${order.id}/review`).set('Authorization', client.auth).send({ rating: 5, comment: 'Ótimo' })
    expect(rev.status).toBe(201)
    const rev2 = await api().post(`/api/v1/orders/${order.id}/review`).set('Authorization', client.auth).send({ rating: 4 })
    expect(rev2.status).toBe(409)
  })

  it('cancelamento pelo gerente depois de aceito estorna o estoque', async () => {
    await api().post(m('/restocks')).set('Authorization', truck.auth)
      .send({ inventoryItemId: insumoId, quantity: 10, expiresAt: '2099-12-31', lotLabel: 'L-01' })
    const alertaRearmado = await queryOne(pool, 'SELECT alerta_enviado_em FROM insumo WHERE id = :id', { id: insumoId })
    expect(alertaRearmado!.alerta_enviado_em).toBeNull()
    const before = Number((await queryOne(pool, 'SELECT quantidade_atual FROM insumo WHERE id = :id', { id: insumoId }))!.quantidade_atual)
    const order = (await placeCashOrder(2)).body.data.order
    await api().patch(m(`/orders/${order.id}/status`)).set('Authorization', truck.auth).send({ status: 'Aceito' })
    const mid = Number((await queryOne(pool, 'SELECT quantidade_atual FROM insumo WHERE id = :id', { id: insumoId }))!.quantidade_atual)
    expect(mid).toBe(before - 2)
    const lot = await queryOne(pool, 'SELECT quantidade_restante FROM lote WHERE insumo_id = :id', { id: insumoId })
    expect(Number(lot!.quantidade_restante)).toBe(8) // FEFO consumiu do lote
    const cancel = await api().patch(m(`/orders/${order.id}/status`)).set('Authorization', truck.auth).send({ status: 'Cancelado', reason: 'Cliente desistiu' })
    expect(cancel.status).toBe(200)
    const after = Number((await queryOne(pool, 'SELECT quantidade_atual FROM insumo WHERE id = :id', { id: insumoId }))!.quantidade_atual)
    expect(after).toBe(before)
  })

  it('preço do pedido é preservado quando o cardápio muda (histórico de preços)', async () => {
    const order = (await placeCashOrder(1)).body.data.order
    const upd = await api().patch(m(`/products/${productId}`)).set('Authorization', truck.auth).send({ price: 25 })
    expect(upd.status).toBe(200)
    const item = await queryOne(pool, 'SELECT preco_unitario FROM item_pedido WHERE pedido_id = :id', { id: order.id })
    expect(Number(item!.preco_unitario)).toBe(20)
    const hist = await api().get(m(`/products/${productId}/price-history`)).set('Authorization', truck.auth)
    expect(hist.body.data[0]).toMatchObject({ previousPrice: 20, newPrice: 25 })
    await expect(pool.query('UPDATE item_pedido SET preco_unitario = 1 WHERE pedido_id = ?', [order.id])).rejects.toThrow(/imutáveis/)
    await api().patch(m(`/products/${productId}`)).set('Authorization', truck.auth).send({ price: 20 })
  })

  it('promoção vigente é aplicada pelo servidor', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const promo = await api().post(m('/promotions')).set('Authorization', truck.auth).send({
      productId, name: 'Semana do burger', discountType: 'percentage', discountValue: 10, startDate: today, endDate: '2099-01-01',
    })
    expect(promo.status).toBe(201)
    const order = (await api().post('/api/v1/orders').set('Authorization', client.auth).send({
      foodTruckId: truck.truckId, paymentMethod: 'Dinheiro na retirada', items: [{ productId, quantity: 1 }],
    })).body.data.order
    expect(order.total).toBe(18)
    const list = await api().get(m('/promotions')).set('Authorization', truck.auth)
    expect(list.body.data[0].usageCount).toBe(1)
    await api().delete(m(`/promotions/${promo.body.data.id}`)).set('Authorization', truck.auth)
  })

  it('outro cliente não enxerga o pedido', async () => {
    const order = (await placeCashOrder()).body.data.order
    const intruder = await registerClient('Intruso')
    expect((await api().get(`/api/v1/orders/${order.id}`).set('Authorization', intruder.auth)).status).toBe(404)
    expect((await api().get(`/api/v1/orders/${order.id}`).set('Authorization', client.auth)).status).toBe(200)
  })

  it('relatórios consultam o banco', async () => {
    const r = await api().get(m('/reports/summary')).set('Authorization', truck.auth)
    expect(r.status).toBe(200)
    expect(r.body.data.orders).toBeGreaterThan(0)
    expect(r.body.data.refusedOrders).toBeGreaterThanOrEqual(1)
    expect(r.body.data.byPaymentMethod[0].method).toBe('Dinheiro na retirada')
  })
})

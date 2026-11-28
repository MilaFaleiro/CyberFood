import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hmacSha256Hex } from '../src/utils/crypto.js'
import { MercadoPagoGateway, mapMercadoPagoStatus } from '../src/integrations/payments/mercadopago.js'
import { mapPagBankStatus } from '../src/integrations/payments/pagbank.js'
import { api, eventsFor, pool, query, queryOne, registerClient, registerTruck } from './helpers.js'

afterAll(() => pool.end())

let truck: Awaited<ReturnType<typeof registerTruck>>
let client: Awaited<ReturnType<typeof registerClient>>
let productId: string
const m = (p: string) => `/api/v1/manage/food-trucks/${truck.truckId}${p}`

beforeAll(async () => {
  truck = await registerTruck('Truck Pagamentos')
  client = await registerClient('Cliente Pagamentos')
  const prod = await api().post(m('/products')).set('Authorization', truck.auth).send({ name: 'Taco', price: 15.9 })
  productId = prod.body.data.id
  await api().put(m('/open')).set('Authorization', truck.auth).send({ isOpen: true })
})

describe('Pagamento online por redirecionamento', () => {
  it('exige gateway configurado antes de aceitar PIX/cartão', async () => {
    const res = await api().put(m('/payment-methods')).set('Authorization', truck.auth).send({ acceptedPayments: ['PIX'] })
    expect(res.status).toBe(422)
    const gw = await api().put(m('/payment-gateway')).set('Authorization', truck.auth).send({ provider: 'SIMULADOR', environment: 'SANDBOX' })
    expect(gw.status).toBe(200)
    expect(gw.body.data.webhookUrl).toContain(`/payments/webhooks/simulador/${truck.truckId}`)
    const ok = await api().put(m('/payment-methods')).set('Authorization', truck.auth).send({ acceptedPayments: ['PIX', 'Cartão de crédito', 'Dinheiro na retirada'] })
    expect(ok.status).toBe(200)
    expect(ok.body.data.paymentGateway.configured).toBe(true)
  })

  it('não expõe credenciais do gateway', async () => {
    const pub = await api().get(`/api/v1/food-trucks/${truck.truckId}`)
    expect(JSON.stringify(pub.body)).not.toMatch(/gateway_token|accessToken/)
    expect(pub.body.data.foodTruck.onlinePaymentProvider).toBe('Simulador (dev)')
  })

  it('PIX: pedido fica aguardando pagamento, invisível ao truck, até a aprovação', async () => {
    const res = await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'PIX', items: [{ productId, quantity: 2 }] })
    expect(res.status).toBe(201)
    const { order, checkoutUrl } = res.body.data
    expect(order.status).toBe('Aguardando pagamento')
    expect(checkoutUrl).toContain(`/payments/simulador/checkout/${order.id}`)
    expect(await eventsFor(order.id, 'pedido.confirmado')).toHaveLength(0)

    const truckView = await api().get(m('/orders')).set('Authorization', truck.auth)
    expect(truckView.body.data.find((o: any) => o.id === order.id)).toBeUndefined()

    // página do "gateway" e aprovação (mesmo fluxo de webhook)
    const page = await api().get(new URL(checkoutUrl).pathname + new URL(checkoutUrl).search)
    expect(page.status).toBe(200)
    const approve = await api().post(`/api/v1/payments/simulador/checkout/${order.id}/decisao`).type('form').send({ decisao: 'aprovar', return: 'http://localhost:5173/client/order/1' })
    expect(approve.status).toBe(303)
    // notificação repetida não duplica
    await api().post(`/api/v1/payments/simulador/checkout/${order.id}/decisao`).type('form').send({ decisao: 'aprovar' })

    const after = await api().get(`/api/v1/orders/${order.id}`).set('Authorization', client.auth)
    expect(after.body.data.status).toBe('Novo')
    expect(after.body.data.paymentStatus).toBe('APROVADO')
    expect(await eventsFor(order.id, 'pedido.confirmado')).toHaveLength(1)
    const truckView2 = await api().get(m('/orders')).set('Authorization', truck.auth)
    expect(truckView2.body.data.find((o: any) => o.id === order.id)).toBeDefined()
  })

  it('recusa de pedido pago marca e executa o estorno', async () => {
    const { order } = (await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'Cartão de crédito', items: [{ productId, quantity: 1 }] })).body.data
    await api().post(`/api/v1/payments/simulador/checkout/${order.id}/decisao`).type('form').send({ decisao: 'aprovar' })
    const refused = await api().post(m(`/orders/${order.id}/refuse`)).set('Authorization', truck.auth).send({ reason: 'Sem gás no truck' })
    expect(refused.body.data.status).toBe('Recusado')
    expect(refused.body.data.paymentStatus).toBe('ESTORNADO')
  })

  it('pagamento recusado mantém o pedido aguardando; expiração cancela', async () => {
    const { order } = (await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'PIX', items: [{ productId, quantity: 1 }] })).body.data
    await api().post(`/api/v1/payments/simulador/checkout/${order.id}/decisao`).type('form').send({ decisao: 'recusar' })
    const mid = await queryOne(pool, 'SELECT status FROM pedido WHERE id = :id', { id: order.id })
    expect(mid!.status).toBe('AGUARDANDO_PAGAMENTO')
    await pool.query('UPDATE pagamento SET expira_em = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE pedido_id = ?', [order.id])
    const job = await api().post('/api/v1/integrations/n8n/jobs/expire-pending-payments').set('X-Integration-Key', 'test-integration-key')
    expect(job.body.data.expired).toBeGreaterThanOrEqual(1)
    const end = await queryOne(pool, 'SELECT status, pagamento_status FROM pedido WHERE id = :id', { id: order.id })
    expect(end).toMatchObject({ status: 'CANCELADO', pagamento_status: 'EXPIRADO' })
  })

  it('cliente pode cancelar enquanto não foi aceito', async () => {
    const { order } = (await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'Dinheiro na retirada', items: [{ productId, quantity: 1 }] })).body.data
    const res = await api().post(`/api/v1/orders/${order.id}/cancel`).set('Authorization', client.auth)
    expect(res.body.data.status).toBe('Cancelado')
  })
})

describe('Gateways reais (unidade)', () => {
  it('valida a assinatura x-signature do Mercado Pago', () => {
    const secret = 'segredo-webhook'
    const gw = new MercadoPagoGateway({ provider: 'MERCADO_PAGO', environment: 'SANDBOX', accessToken: 'x', webhookSecret: secret })
    const ts = '1704908010'
    const v1 = hmacSha256Hex(secret, `id:123456;request-id:req-1;ts:${ts};`)
    const headers = { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'req-1' }
    expect(gw.verifySignature({ headers, query: { 'data.id': '123456' } })).toBe(true)
    expect(gw.verifySignature({ headers, query: { 'data.id': '999' } })).toBe(false)
  })

  it('normaliza status dos gateways', () => {
    expect(mapMercadoPagoStatus('approved')).toBe('APROVADO')
    expect(mapMercadoPagoStatus('in_process')).toBe('PENDENTE')
    expect(mapMercadoPagoStatus('rejected')).toBe('RECUSADO')
    expect(mapMercadoPagoStatus('refunded')).toBe('ESTORNADO')
    expect(mapPagBankStatus('PAID')).toBe('APROVADO')
    expect(mapPagBankStatus('DECLINED')).toBe('RECUSADO')
    expect(mapPagBankStatus('WAITING')).toBe('PENDENTE')
  })
})

describe('Outbox -> n8n', () => {
  it('entrega eventos com token + HMAC e marca como ENVIADO', async () => {
    const received: any[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => (body += c))
      req.on('end', () => { received.push({ url: req.url, headers: req.headers, body }); res.end('{}') })
    })
    await new Promise<void>(r => server.listen(0, r))
    const port = (server.address() as any).port
    const { env } = await import('../src/config/env.js')
    Object.assign(env, { N8N_WEBHOOK_BASE_URL: `http://127.0.0.1:${port}/webhook`, N8N_WEBHOOK_TOKEN: 'tok', N8N_WEBHOOK_SECRET: 'sec' })
    const { dispatchOnce } = await import('../src/integrations/n8n/dispatcher.js')
    let total = 0
    for (let i = 0; i < 20; i++) { const r = await dispatchOnce(); total += r.sent; if (!r.sent) break }
    server.close()
    expect(total).toBeGreaterThan(0)
    const first = received[0]
    expect(first.url).toMatch(/^\/webhook\/cyberfood-/)
    expect(first.headers['x-cyberfood-token']).toBe('tok')
    const expected = 'sha256=' + hmacSha256Hex('sec', `${first.headers['x-cyberfood-timestamp']}.${first.body}`)
    expect(first.headers['x-cyberfood-signature']).toBe(expected)
    const pending = await query(pool, `SELECT COUNT(*) AS n FROM outbox_evento WHERE status = 'PENDENTE'`)
    expect(Number(pending[0].n)).toBe(0)
  })
})

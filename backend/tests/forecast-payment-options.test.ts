import { createHmac } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { api, pool, query, registerClient, registerTruck } from './helpers.js'

afterAll(() => pool.end())

it('persiste a média estimada no painel, sem publicar os dados de operação', async () => {
  const truck = await registerTruck()
  const route = `/api/v1/manage/food-trucks/${truck.truckId}/products`
  const created = await api().post(route).set('Authorization', truck.auth)
    .send({ name: 'Sanduíche artesanal', price: 28, averageDailyUsage: 12.5 }).expect(201)
  expect(created.body.data.averageDailyUsage).toBe(12.5)
  const productId = created.body.data.id
  const edited = await api().patch(`${route}/${productId}`).set('Authorization', truck.auth)
    .send({ averageDailyUsage: 0 }).expect(200)
  expect(edited.body.data.averageDailyUsage).toBe(0)
  await api().patch(`${route}/${productId}`).set('Authorization', truck.auth)
    .send({ averageDailyUsage: -1 }).expect(400)
  const catalog = await api().get(`/api/v1/food-trucks/${truck.truckId}`).expect(200)
  expect(catalog.body.data.products.find((product: { id: string }) => product.id === productId))
    .not.toHaveProperty('averageDailyUsage')
})

it('aceita PIX e cartão na retirada sem exigir provedor online', async () => {
  const truck = await registerTruck()
  const client = await registerClient()
  const route = `/api/v1/manage/food-trucks/${truck.truckId}`
  const product = await api().post(`${route}/products`).set('Authorization', truck.auth)
    .send({ name: 'Sanduíche', price: 20 }).expect(201)
  await api().put(`${route}/open`).set('Authorization', truck.auth).send({ isOpen: true }).expect(200)
  await api().put(`${route}/payment-methods`).set('Authorization', truck.auth)
    .send({ acceptedPayments: ['Cartão na retirada', 'PIX na retirada'] }).expect(200)

  for (const method of ['Cartão na retirada', 'PIX na retirada']) {
    const order = await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: method, items: [{ productId: product.body.data.id, quantity: 1 }] })
      .expect(201)
    expect(order.body.data).toMatchObject({ checkoutUrl: null, order: { status: 'Novo', paymentMethod: method, paymentStatus: 'NAO_APLICAVEL' } })
  }
  const plans = await query(pool, 'SELECT codigo, preco_mensal FROM plano')
  expect(Object.fromEntries(plans.map(plan => [plan.codigo, Number(plan.preco_mensal)])))
    .toEqual({ free: 0, essential: 160, professional: 300 })
})

it('confirma cartão Stripe somente após webhook assinado e consulta da sessão paga', async () => {
  const truck = await registerTruck()
  const client = await registerClient()
  const route = `/api/v1/manage/food-trucks/${truck.truckId}`
  const product = await api().post(`${route}/products`).set('Authorization', truck.auth)
    .send({ name: 'Sanduíche Stripe', price: 20 }).expect(201)
  await api().put(`${route}/open`).set('Authorization', truck.auth).send({ isOpen: true }).expect(200)
  const webhookSecret = 'whsec_local_test_only'
  await api().put(`${route}/payment-gateway`).set('Authorization', truck.auth)
    .send({ provider: 'STRIPE', environment: 'SANDBOX', accessToken: 'sk_test_local_test_only', webhookSecret }).expect(200)
  await api().put(`${route}/payment-methods`).set('Authorization', truck.auth)
    .send({ acceptedPayments: ['PIX'] }).expect(422)
  await api().put(`${route}/payment-methods`).set('Authorization', truck.auth)
    .send({ acceptedPayments: ['Cartão de crédito'] }).expect(200)

  let orderId = ''
  const sessionId = 'cs_test_session'
  const checkoutUrl = 'https://checkout.stripe.com/c/pay/cs_test_session'
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(String(input)).toBe(`https://api.stripe.com/v1/checkout/sessions${init?.method === 'POST' ? '' : '/' + sessionId}`)
    if (init?.method === 'POST') {
      expect(init.body).toBeInstanceOf(URLSearchParams)
      const body = init.body as URLSearchParams
      expect(body.get('line_items[0][price_data][unit_amount]')).toBe('2000')
      orderId = body.get('client_reference_id') ?? ''
      return Response.json({ id: sessionId, url: checkoutUrl })
    }
    return Response.json({ id: sessionId, currency: 'brl', client_reference_id: orderId, amount_total: 2000, payment_intent: 'pi_test', payment_status: 'paid' })
  })

  try {
    const created = await api().post('/api/v1/orders').set('Authorization', client.auth)
      .send({ foodTruckId: truck.truckId, paymentMethod: 'Cartão de crédito', items: [{ productId: product.body.data.id, quantity: 1 }] })
      .expect(201)
    expect(created.body.data).toMatchObject({ checkoutUrl, order: { id: orderId, status: 'Aguardando pagamento' } })
    const webhook = `/api/v1/payments/webhooks/stripe/${truck.truckId}`
    const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: sessionId, client_reference_id: orderId } } })
    await api().post(webhook).type('json').set('stripe-signature', 'invalid').send(event).expect(401)
    const timestamp = Math.floor(Date.now() / 1000)
    const hmac = createHmac('sha256', webhookSecret).update(`${timestamp}.${event}`).digest('hex')
    await api().post(webhook).type('json').set('stripe-signature', `t=${timestamp},v1=${hmac}`).send(event).expect(200)
    const orders = await api().get(`${route}/orders`).set('Authorization', truck.auth).expect(200)
    expect(orders.body.data).toContainEqual(expect.objectContaining({ id: orderId, status: 'Novo', paymentStatus: 'APROVADO' }))
  } finally {
    fetchMock.mockRestore()
  }
})

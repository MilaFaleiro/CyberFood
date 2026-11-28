import { createHmac, timingSafeEqual } from 'node:crypto'
import { badGateway } from '../../utils/errors.js'
import { gatewayFetch } from './http.js'
import type { CheckoutRequest, GatewayCredentials, PaymentGateway, PaymentLookup } from './types.js'

const API = 'https://api.stripe.com/v1'
const STRIPE = 'Stripe'

type StripeCheckout = {
  id: string
  url: string | null
  payment_status: 'paid' | 'unpaid' | 'no_payment_required'
  payment_intent: string | null
  client_reference_id: string | null
  amount_total: number | null
  currency: string | null
}

export async function verifyStripeToken(token: string, production: boolean) {
  const { livemode } = await gatewayFetch<{ livemode: boolean }>(STRIPE, `${API}/balance`, { token })
  if (livemode !== production) throw new Error('O modo da chave não corresponde ao ambiente selecionado.')
}

export class StripeGateway implements PaymentGateway {
  readonly provider = 'STRIPE' as const

  constructor(private readonly credentials: GatewayCredentials) {}

  async createCheckout(req: CheckoutRequest) {
    const form = new URLSearchParams({
      mode: 'payment',
      success_url: req.returnUrl,
      cancel_url: req.returnUrl,
      client_reference_id: String(req.orderId),
      customer_email: req.customer.email,
      expires_at: String(Math.floor(req.expiresAt.getTime() / 1000)),
      'payment_method_types[0]': 'card',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'brl',
      'line_items[0][price_data][unit_amount]': String(req.totalCents),
      'line_items[0][price_data][product_data][name]': `Pedido #${req.orderId} · ${req.truckName}`,
    })
    const checkout = await gatewayFetch<StripeCheckout>(STRIPE, `${API}/checkout/sessions`, {
      method: 'POST', token: this.credentials.accessToken, body: form,
      headers: { 'Idempotency-Key': `cyberfood-order-${req.orderId}` },
    })
    if (!checkout.id || !checkout.url) throw badGateway('O Stripe não retornou o link de pagamento.')
    return { checkoutId: checkout.id, checkoutUrl: checkout.url }
  }

  async lookupByCheckout(checkoutId: string, orderId: number): Promise<PaymentLookup | null> {
    if (!/^cs_[a-zA-Z0-9_]+$/.test(checkoutId)) return null
    const checkout = await gatewayFetch<StripeCheckout>(STRIPE, `${API}/checkout/sessions/${encodeURIComponent(checkoutId)}`, {
      token: this.credentials.accessToken,
    })
    if (checkout.client_reference_id !== String(orderId) || checkout.currency !== 'brl') return null
    if (checkout.payment_status !== 'paid' || !checkout.payment_intent || checkout.amount_total == null) return null
    return {
      orderId,
      transactionId: checkout.payment_intent,
      status: 'APROVADO',
      gatewayStatus: checkout.payment_status,
      amountCents: checkout.amount_total,
    }
  }

  async lookupFromNotification({ body }: { body: unknown }) {
    const event = body as { type?: string; data?: { object?: StripeCheckout } } | null
    const checkout = event?.data?.object
    if (event?.type !== 'checkout.session.completed' || !checkout?.id || !checkout.client_reference_id) return null
    const orderId = Number(checkout.client_reference_id)
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return null
    return this.lookupByCheckout(checkout.id, orderId)
  }

  verifySignature({ headers, rawBody }: Parameters<PaymentGateway['verifySignature']>[0]) {
    const header = headers['stripe-signature']
    const secret = this.credentials.webhookSecret
    if (typeof header !== 'string' || !secret || !rawBody) return false
    const fields = header.split(',')
    const timestamp = fields.find(field => field.startsWith('t='))?.slice(2)
    if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
    const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
    return fields.some(field => field.slice(0, 3) === 'v1=' && safeSignatureMatch(field.slice(3), expected))
  }

  async refund(transactionId: string, amountCents: number, idempotencyKey: string) {
    const result = await gatewayFetch<{ id: string; status: string }>(STRIPE, `${API}/refunds`, {
      method: 'POST',
      token: this.credentials.accessToken,
      body: new URLSearchParams({ payment_intent: transactionId, amount: String(amountCents) }),
      headers: { 'Idempotency-Key': idempotencyKey },
    })
    const current = result.status === 'pending' && /^re_[a-zA-Z0-9_]+$/.test(result.id)
      ? await gatewayFetch<{ status: string }>(STRIPE, `${API}/refunds/${result.id}`, { token: this.credentials.accessToken })
      : result
    if (current.status !== 'succeeded') throw badGateway('O Stripe ainda não confirmou o estorno.')
  }
}

function safeSignatureMatch(actual: string, expected: string) {
  return /^[0-9a-f]{64}$/i.test(actual) && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

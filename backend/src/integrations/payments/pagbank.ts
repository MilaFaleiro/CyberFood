import { sha256, safeEqual } from '../../utils/crypto.js'
import { gatewayFetch } from './http.js'
import type {
  CheckoutRequest, CheckoutResult, GatewayCredentials, NormalizedStatus, PaymentGateway, PaymentLookup,
} from './types.js'

const METHOD: Record<string, string> = { PIX: 'PIX', CARTAO_CREDITO: 'CREDIT_CARD', CARTAO_DEBITO: 'DEBIT_CARD' }

export function mapPagBankStatus(status: string): NormalizedStatus {
  switch (status) {
    case 'PAID': return 'APROVADO'
    case 'DECLINED':
    case 'CANCELED': return 'RECUSADO'
    default: return 'PENDENTE' // AUTHORIZED, IN_ANALYSIS, WAITING
  }
}

/**
 * PagBank — Checkout PagBank (página de pagamento hospedada / link de pagamento).
 * Docs: https://developer.pagbank.com.br/docs/checkout
 */
export class PagBankGateway implements PaymentGateway {
  readonly provider = 'PAGBANK' as const
  private readonly base: string

  constructor(private readonly creds: GatewayCredentials) {
    this.base = creds.environment === 'SANDBOX' ? 'https://sandbox.api.pagseguro.com' : 'https://api.pagseguro.com'
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    const body = {
      reference_id: String(req.orderId),
      expiration_date: req.expiresAt.toISOString(),
      customer: { name: req.customer.name, email: req.customer.email },
      customer_modifiable: true,
      items: [{
        reference_id: `pedido-${req.orderId}`,
        name: `Pedido #${req.orderId} — ${req.truckName}`.slice(0, 64),
        description: req.items.map(i => `${i.quantity}x ${i.title}`).join(', ').slice(0, 255),
        quantity: 1,
        unit_amount: req.totalCents,
      }],
      payment_methods: [{ type: METHOD[req.paymentMethod] }],
      redirect_url: req.returnUrl,
      ...(req.notificationUrl.startsWith('https://')
        ? { notification_urls: [req.notificationUrl], payment_notification_urls: [req.notificationUrl] }
        : {}),
    }
    const res = await gatewayFetch<{ id: string; links: Array<{ rel: string; href: string }> }>(
      'PagBank', `${this.base}/checkouts`,
      { method: 'POST', token: this.creds.accessToken, body, headers: { 'x-idempotency-key': `cf-chk-${req.orderId}` } },
    )
    const pay = res.links?.find(l => l.rel === 'PAY')
    if (!pay) throw new Error('PagBank não retornou o link de pagamento (rel=PAY).')
    return { checkoutId: res.id, checkoutUrl: pay.href }
  }

  private async lookupOrder(orderId: string): Promise<PaymentLookup | null> {
    const order = await gatewayFetch('PagBank', `${this.base}/orders/${encodeURIComponent(orderId)}`, { token: this.creds.accessToken })
    const charges: any[] = order.charges ?? []
    const charge = charges.find(c => c.status === 'PAID') ?? charges[charges.length - 1]
    if (!charge) return null
    return {
      orderId: order.reference_id ? Number(order.reference_id) : null,
      transactionId: String(charge.id),
      status: mapPagBankStatus(String(charge.status)),
      gatewayStatus: String(charge.status),
      amountCents: Number(charge.amount?.value ?? 0),
    }
  }

  async lookupFromNotification({ body }: { query: Record<string, unknown>; body: any }): Promise<PaymentLookup | null> {
    const id = String(body?.id ?? '')
    if (id.startsWith('ORDE_')) return this.lookupOrder(id)
    if (id.startsWith('CHEC_')) return this.lookupByCheckout(id, Number(body?.reference_id ?? 0))
    return null
  }

  async lookupByCheckout(checkoutId: string, _orderId?: number): Promise<PaymentLookup | null> {
    const chk = await gatewayFetch('PagBank', `${this.base}/checkouts/${encodeURIComponent(checkoutId)}`, { token: this.creds.accessToken })
    const orders: any[] = chk.orders ?? []
    if (!orders.length) return null
    return this.lookupOrder(String(orders[orders.length - 1].id))
  }

  async refund(transactionId: string, amountCents: number, idempotencyKey: string): Promise<void> {
    await gatewayFetch('PagBank', `${this.base}/charges/${encodeURIComponent(transactionId)}/cancel`, {
      method: 'POST', token: this.creds.accessToken, body: { amount: { value: amountCents } },
      headers: { 'x-idempotency-key': idempotencyKey },
    })
  }

  /** Header x-authenticity-token = SHA256("<token>-<corpo bruto>"), quando enviado. */
  verifySignature({ headers, rawBody }: { headers: Record<string, string | string[] | undefined>; rawBody: string }): boolean {
    const received = headers['x-authenticity-token']
    if (!received) return true // a consulta à API (lookup) continua sendo a validação principal
    return safeEqual(sha256(`${this.creds.accessToken}-${rawBody}`), String(received))
  }
}

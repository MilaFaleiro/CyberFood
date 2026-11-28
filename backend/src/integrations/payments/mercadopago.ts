import { hmacSha256Hex, safeEqual } from '../../utils/crypto.js'
import { toCents } from '../../utils/money.js'
import { gatewayFetch } from './http.js'
import type {
  CheckoutRequest, CheckoutResult, GatewayCredentials, NormalizedStatus, PaymentGateway, PaymentLookup,
} from './types.js'

const API = 'https://api.mercadopago.com'

// Tipos de pagamento do Checkout Pro excluídos para forçar a forma escolhida no CyberFood.
const EXCLUDED_TYPES: Record<string, string[]> = {
  PIX: ['credit_card', 'debit_card', 'ticket', 'atm', 'prepaid_card'],
  CARTAO_CREDITO: ['debit_card', 'ticket', 'bank_transfer', 'atm', 'prepaid_card'],
  CARTAO_DEBITO: ['credit_card', 'ticket', 'bank_transfer', 'atm'],
}

export function mapMercadoPagoStatus(status: string): NormalizedStatus {
  switch (status) {
    case 'approved': return 'APROVADO'
    case 'refunded':
    case 'charged_back': return 'ESTORNADO'
    case 'rejected':
    case 'cancelled': return 'RECUSADO'
    default: return 'PENDENTE' // pending, in_process, authorized, in_mediation
  }
}

/**
 * Mercado Pago — Checkout Pro (redirecionamento para a página do Mercado Pago).
 * Docs: https://www.mercadopago.com.br/developers/pt/docs/checkout-pro
 */
export class MercadoPagoGateway implements PaymentGateway {
  readonly provider = 'MERCADO_PAGO' as const
  constructor(private readonly creds: GatewayCredentials) {}

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    const body = {
      // Um item consolidado com o total já calculado pelo backend (inclui promoções,
      // adicionais e cupom), garantindo que o valor cobrado é exatamente o do pedido.
      items: [{
        id: `pedido-${req.orderId}`,
        title: `Pedido #${req.orderId} — ${req.truckName}`.slice(0, 250),
        description: req.items.map(i => `${i.quantity}x ${i.title}`).join(', ').slice(0, 250),
        quantity: 1,
        currency_id: 'BRL',
        unit_price: req.totalCents / 100,
      }],
      payer: { name: req.customer.name, email: req.customer.email },
      external_reference: String(req.orderId),
      // O Mercado Pago só aceita notificação/retorno automático em URLs públicas HTTPS.
      // Em ambiente local o retorno do checkout consulta o pagamento (/payment/sync).
      ...(req.notificationUrl.startsWith('https://') ? { notification_url: req.notificationUrl } : {}),
      back_urls: { success: req.returnUrl, pending: req.returnUrl, failure: req.returnUrl },
      ...(req.returnUrl.startsWith('https://') ? { auto_return: 'approved' } : {}),
      binary_mode: req.paymentMethod !== 'PIX',
      expires: true,
      expiration_date_to: req.expiresAt.toISOString(),
      date_of_expiration: req.expiresAt.toISOString(),
      payment_methods: {
        excluded_payment_types: (EXCLUDED_TYPES[req.paymentMethod] ?? []).map(id => ({ id })),
        installments: req.paymentMethod === 'CARTAO_CREDITO' ? 12 : 1,
      },
      metadata: { cyberfood_order_id: req.orderId, cyberfood_truck_id: req.truckId },
    }
    const pref = await gatewayFetch<{ id: string; init_point: string; sandbox_init_point?: string }>(
      'Mercado Pago', `${API}/checkout/preferences`,
      { method: 'POST', token: this.creds.accessToken, body, headers: { 'X-Idempotency-Key': `cf-pref-${req.orderId}` } },
    )
    const url = this.creds.environment === 'SANDBOX' && pref.sandbox_init_point ? pref.sandbox_init_point : pref.init_point
    return { checkoutId: pref.id, checkoutUrl: url }
  }

  private toLookup(p: any): PaymentLookup {
    return {
      orderId: p.external_reference ? Number(p.external_reference) : null,
      transactionId: String(p.id),
      status: mapMercadoPagoStatus(p.status),
      gatewayStatus: String(p.status),
      amountCents: toCents(p.transaction_amount),
    }
  }

  async lookupFromNotification({ query, body }: { query: Record<string, unknown>; body: any }): Promise<PaymentLookup | null> {
    const type = String(query.type ?? query.topic ?? body?.type ?? body?.topic ?? '')
    if (type !== 'payment') return null // merchant_order etc. são ignorados
    const id = String(query['data.id'] ?? body?.data?.id ?? query.id ?? '')
    if (!/^\d+$/.test(id)) return null
    const p = await gatewayFetch('Mercado Pago', `${API}/v1/payments/${id}`, { token: this.creds.accessToken })
    return this.toLookup(p)
  }

  async lookupByCheckout(_checkoutId: string, orderId: number): Promise<PaymentLookup | null> {
    const res = await gatewayFetch<{ results: any[] }>(
      'Mercado Pago',
      `${API}/v1/payments/search?external_reference=${encodeURIComponent(String(orderId))}&sort=date_created&criteria=desc`,
      { token: this.creds.accessToken },
    )
    const results = res.results ?? []
    const best = results.find(p => p.status === 'approved') ?? results[0]
    return best ? this.toLookup(best) : null
  }

  async refund(transactionId: string, _amountCents: number, idempotencyKey: string): Promise<void> {
    await gatewayFetch('Mercado Pago', `${API}/v1/payments/${transactionId}/refunds`, {
      method: 'POST', token: this.creds.accessToken, body: {}, headers: { 'X-Idempotency-Key': idempotencyKey },
    })
  }

  /**
   * x-signature: "ts=...,v1=..." ; manifest "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"
   * Sem segredo configurado, a validação fica por conta da consulta à API.
   */
  verifySignature({ headers, query }: { headers: Record<string, string | string[] | undefined>; query: Record<string, unknown> }): boolean {
    if (!this.creds.webhookSecret) return true
    const sig = String(headers['x-signature'] ?? '')
    const requestId = String(headers['x-request-id'] ?? '')
    const parts = Object.fromEntries(sig.split(',').map(p => p.trim().split('=') as [string, string]))
    if (!parts.ts || !parts.v1) return false
    let dataId = String(query['data.id'] ?? '')
    if (/^[a-z0-9]+$/i.test(dataId)) dataId = dataId.toLowerCase()
    const manifest = [
      dataId ? `id:${dataId};` : '',
      requestId ? `request-id:${requestId};` : '',
      `ts:${parts.ts};`,
    ].join('')
    return safeEqual(hmacSha256Hex(this.creds.webhookSecret, manifest), parts.v1)
  }
}

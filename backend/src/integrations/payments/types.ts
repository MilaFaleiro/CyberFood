import type { PaymentCode } from '../../utils/domain.js'

export type Provider = 'MERCADO_PAGO' | 'PAGBANK' | 'SIMULADOR' | 'STRIPE'
export type Environment = 'SANDBOX' | 'PRODUCAO'

export type GatewayCredentials = {
  provider: Provider
  environment: Environment
  accessToken: string
  webhookSecret?: string | null
}

export type CheckoutRequest = {
  orderId: number
  truckId: number
  truckName: string
  paymentMethod: PaymentCode
  totalCents: number
  items: Array<{ id: string; title: string; quantity: number; unitCents: number }>
  discountCents: number
  customer: { name: string; email: string }
  notificationUrl: string
  returnUrl: string
  expiresAt: Date
}

export type CheckoutResult = { checkoutId: string; checkoutUrl: string }

/** Status normalizado de uma transação no gateway. */
export type NormalizedStatus = 'APROVADO' | 'PENDENTE' | 'RECUSADO' | 'ESTORNADO'

export type PaymentLookup = {
  orderId: number | null           // external_reference / reference_id
  transactionId: string
  status: NormalizedStatus
  gatewayStatus: string
  amountCents: number
}

export interface PaymentGateway {
  readonly provider: Provider
  /** Cria a página de pagamento hospedada no gateway (o cliente é redirecionado para ela). */
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>
  /** Consulta o gateway (fonte da verdade) a partir do id recebido na notificação. */
  lookupFromNotification(input: { query: Record<string, unknown>; body: unknown }): Promise<PaymentLookup | null>
  /** Consulta ativa usando o checkout criado (retorno do cliente / reconciliação). */
  lookupByCheckout(checkoutId: string, orderId: number): Promise<PaymentLookup | null>
  /** Estorno total (pedido recusado/cancelado depois de pago). */
  refund(transactionId: string, amountCents: number, idempotencyKey: string): Promise<void>
  /** Valida a assinatura da notificação quando o gateway oferece isso. */
  verifySignature(input: { headers: Record<string, string | string[] | undefined>; query: Record<string, unknown>; rawBody: string }): boolean
}

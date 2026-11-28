import { env } from '../../config/env.js'
import { pool, queryOne } from '../../db/pool.js'
import { toCents } from '../../utils/money.js'
import type { CheckoutRequest, CheckoutResult, PaymentGateway, PaymentLookup } from './types.js'

/**
 * SIMULADOR de gateway — apenas para desenvolvimento/testes locais
 * (PAYMENT_FAKE_GATEWAY=true; bloqueado em produção pelo env.ts).
 * Gera uma página "de maquininha" servida pela própria API onde é possível
 * aprovar ou recusar o pagamento, exercitando o mesmo fluxo de webhook.
 */
export class SimulatorGateway implements PaymentGateway {
  readonly provider = 'SIMULADOR' as const

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    return {
      checkoutId: `SIM-${req.orderId}`,
      checkoutUrl: `${env.PUBLIC_API_URL}/api/v1/payments/simulador/checkout/${req.orderId}?return=${encodeURIComponent(req.returnUrl)}`,
    }
  }

  private async read(orderId: number): Promise<PaymentLookup | null> {
    const row = await queryOne(pool, 'SELECT status_gateway, valor FROM pagamento WHERE pedido_id = :orderId', { orderId })
    if (!row || !row.status_gateway) return null
    return {
      orderId,
      transactionId: `SIM-TX-${orderId}`,
      status: row.status_gateway === 'approved' ? 'APROVADO' : row.status_gateway === 'refunded' ? 'ESTORNADO' : row.status_gateway === 'rejected' ? 'RECUSADO' : 'PENDENTE',
      gatewayStatus: row.status_gateway,
      amountCents: toCents(row.valor),
    }
  }

  async lookupFromNotification({ body }: { query: Record<string, unknown>; body: any }) {
    return this.read(Number(body?.orderId))
  }

  async lookupByCheckout(_checkoutId: string, orderId: number) {
    return this.read(orderId)
  }

  async refund(): Promise<void> { /* nada a fazer no simulador */ }

  verifySignature(): boolean { return true }
}

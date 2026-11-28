import { env } from '../../config/env.js'
import { decrypt } from '../../utils/crypto.js'
import { unprocessable } from '../../utils/errors.js'
import { MercadoPagoGateway } from './mercadopago.js'
import { PagBankGateway } from './pagbank.js'
import { StripeGateway } from './stripe.js'
import { ONLINE_PAYMENTS, type PaymentCode } from '../../utils/domain.js'
import { SimulatorGateway } from './simulator.js'
import type { PaymentGateway, Provider } from './types.js'

export type TruckGatewayRow = {
  gateway_provedor: Provider | null
  gateway_ambiente: 'SANDBOX' | 'PRODUCAO'
  gateway_token_cifrado: string | null
  gateway_segredo_webhook_cifrado: string | null
}

/** Instancia o gateway configurado pelo food truck (cada truck usa a própria conta/maquininha). */
export function gatewayForTruck(row: TruckGatewayRow | Record<string, any>): PaymentGateway {
  if (row.gateway_provedor === 'SIMULADOR') {
    if (!env.PAYMENT_FAKE_GATEWAY) throw unprocessable('O simulador de pagamento está desativado neste ambiente.')
    return new SimulatorGateway()
  }
  if (!row.gateway_provedor || !row.gateway_token_cifrado) {
    throw unprocessable('Este food truck ainda não configurou o pagamento online. Escolha pagar na retirada.')
  }
  const creds = {
    provider: row.gateway_provedor,
    environment: row.gateway_ambiente,
    accessToken: decrypt(row.gateway_token_cifrado),
    webhookSecret: row.gateway_segredo_webhook_cifrado ? decrypt(row.gateway_segredo_webhook_cifrado) : null,
  }
  if (row.gateway_provedor === 'STRIPE') return new StripeGateway(creds)
  if (row.gateway_provedor === 'MERCADO_PAGO') return new MercadoPagoGateway(creds)
  return new PagBankGateway(creds)
}

export const PROVIDER_LABEL: Record<Provider, string> = {
  MERCADO_PAGO: 'Mercado Pago',
  PAGBANK: 'PagBank',
  STRIPE: 'Stripe',
  SIMULADOR: 'Simulador (dev)',
}

export function supportsPayment(code: PaymentCode, provider?: Provider | null): boolean {
  return !ONLINE_PAYMENTS.includes(code) || (!!provider && (provider !== 'STRIPE' || code === 'CARTAO_CREDITO'))
}

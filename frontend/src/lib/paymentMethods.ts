import type { PaymentMethod, PaymentProvider } from './types'

export const PAYMENT_METHODS: { id: PaymentMethod; label: string; desc: string; online: boolean }[] = [
  { id: 'PIX', label: 'PIX online', desc: 'Pague antes de retirar o pedido', online: true },
  { id: 'Cartão de crédito', label: 'Cartão de crédito online', desc: 'Pague antes de retirar o pedido', online: true },
  { id: 'Cartão de débito', label: 'Cartão de débito online', desc: 'Pague antes de retirar o pedido', online: true },
  { id: 'Dinheiro na retirada', label: 'Dinheiro na retirada', desc: 'Pague no food truck', online: false },
  { id: 'PIX na retirada', label: 'PIX na retirada', desc: 'Use o PIX do food truck no local', online: false },
  { id: 'Cartão na retirada', label: 'Cartão na retirada', desc: 'Use a maquininha do food truck no local', online: false },
]

export function supportsPayment(method: PaymentMethod, provider: PaymentProvider | null | undefined): boolean {
  const online = PAYMENT_METHODS.some(option => option.id === method && option.online)
  return !online || (!!provider && (provider !== 'STRIPE' || method === 'Cartão de crédito'))
}

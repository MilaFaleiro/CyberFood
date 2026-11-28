/**
 * Vocabulário compartilhado com o frontend (src/lib/types.ts).
 * O banco usa códigos estáveis em MAIÚSCULAS; a API expõe os rótulos
 * que o frontend já utiliza, para não precisar reescrever as telas.
 */
export const ORDER_STATUS_LABEL = {
  AGUARDANDO_PAGAMENTO: 'Aguardando pagamento',
  NOVO: 'Novo',
  ACEITO: 'Aceito',
  PREPARANDO: 'Preparando',
  PRONTO: 'Pronto para retirada',
  RETIRADO: 'Retirado',
  RECUSADO: 'Recusado',
  CANCELADO: 'Cancelado',
} as const
export type OrderStatusCode = keyof typeof ORDER_STATUS_LABEL
export type OrderStatusLabel = (typeof ORDER_STATUS_LABEL)[OrderStatusCode]

export const ORDER_STATUS_CODE = Object.fromEntries(
  Object.entries(ORDER_STATUS_LABEL).map(([k, v]) => [v, k]),
) as Record<OrderStatusLabel, OrderStatusCode>

/** Pedidos que contam como venda (entraram na fila do truck e não foram recusados/cancelados). */
export const SALE_STATUSES: OrderStatusCode[] = ['NOVO', 'ACEITO', 'PREPARANDO', 'PRONTO', 'RETIRADO']

export const PAYMENT_LABEL = {
  PIX: 'PIX',
  CARTAO_CREDITO: 'Cartão de crédito',
  CARTAO_DEBITO: 'Cartão de débito',
  DINHEIRO: 'Dinheiro na retirada',
  PIX_RETIRADA: 'PIX na retirada',
  CARTAO_RETIRADA: 'Cartão na retirada',
} as const
export type PaymentCode = keyof typeof PAYMENT_LABEL
export type PaymentLabel = (typeof PAYMENT_LABEL)[PaymentCode]
export const PAYMENT_CODE = Object.fromEntries(
  Object.entries(PAYMENT_LABEL).map(([k, v]) => [v, k]),
) as Record<PaymentLabel, PaymentCode>
export const PAYMENT_LABELS = Object.values(PAYMENT_LABEL) as [PaymentLabel, ...PaymentLabel[]]
/** Formas pagas online, via redirecionamento para o checkout do gateway do truck. */
export const ONLINE_PAYMENTS: PaymentCode[] = ['PIX', 'CARTAO_CREDITO', 'CARTAO_DEBITO']

export const DAY_KEYS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'] as const
export type DayKey = (typeof DAY_KEYS)[number]

export const PLAN_CODES = ['free', 'essential', 'professional'] as const

export const INVENTORY_CATEGORIES = ['Vegetais', 'Perecíveis', 'Laticínios', 'Carnes', 'Bebidas', 'Outros'] as const

export const AUDIT_ACTIONS = [
  'Produto criado', 'Produto editado', 'Produto excluído', 'Estoque alterado',
  'Reabastecimento realizado', 'Pedido atualizado', 'Promoção criada', 'Promoção editada',
  'Promoção excluída', 'Food Truck aberto', 'Food Truck fechado', 'Configuração alterada',
  'Food Truck criado', 'Conta criada', 'Descarte registrado', 'Estoque consumido',
] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/** Máquina de estados do pedido. Chave = status atual, valor = próximos permitidos. */
export const ORDER_TRANSITIONS: Record<OrderStatusCode, OrderStatusCode[]> = {
  AGUARDANDO_PAGAMENTO: ['NOVO', 'CANCELADO'],
  NOVO: ['ACEITO', 'RECUSADO', 'CANCELADO'],
  ACEITO: ['PREPARANDO', 'CANCELADO'],
  PREPARANDO: ['PRONTO', 'CANCELADO'],
  PRONTO: ['RETIRADO'],
  RETIRADO: [],
  RECUSADO: [],
  CANCELADO: [],
}

export const shortId = (id: number | string) => String(id).padStart(6, '0').slice(-6).toUpperCase()

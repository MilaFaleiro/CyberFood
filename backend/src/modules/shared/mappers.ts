/**
 * Conversores linha do banco -> DTO no formato de src/lib/types.ts do frontend.
 * Assim as páginas existentes continuam funcionando sem reescrita.
 */
import { ORDER_STATUS_LABEL, PAYMENT_LABEL, type OrderStatusCode, type PaymentCode } from '../../utils/domain.js'
import { toNumber } from '../../utils/money.js'
import { PROVIDER_LABEL, supportsPayment } from '../../integrations/payments/index.js'

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : '')
const dateOnly = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : '')
const json = <T>(v: unknown, fallback: T): T => {
  if (v === null || v === undefined) return fallback
  if (typeof v === 'string') { try { return JSON.parse(v) as T } catch { return fallback } }
  return v as T
}

export function toUserDto(u: any, membership?: { truck_id: number; papel: string } | null) {
  const isStaff = u.papel === 'GERENTE' || u.papel === 'ATENDENTE'
  return {
    id: String(u.id),
    name: u.nome,
    email: u.email,
    phone: u.telefone ?? '',
    type: isStaff ? ('owner' as const) : ('client' as const),
    role: u.papel === 'ATENDENTE' ? ('attendant' as const) : u.papel === 'GERENTE' ? ('manager' as const) : ('client' as const),
    foodTruckId: membership ? String(membership.truck_id) : undefined,
    createdAt: iso(u.criado_em),
  }
}

export function toHoursDto(rows: any[]) {
  const hours: Record<string, { open: boolean; start: string; end: string }> = {}
  for (const r of rows) hours[r.dia] = { open: !!r.aberto, start: String(r.inicio).slice(0, 5), end: String(r.fim).slice(0, 5) }
  return hours
}

export function toFoodTruckDto(ft: any, hoursRows: any[], payments: PaymentCode[], opts: { includePrivate?: boolean } = {}) {
  const effectiveProvider = ft.gateway_token_cifrado || ft.gateway_provedor === 'SIMULADOR' ? ft.gateway_provedor : null
  const dto: Record<string, unknown> = {
    id: String(ft.id),
    ownerId: String(ft.dono_id),
    name: ft.nome,
    cnpj: formatCnpj(ft.cnpj),
    description: ft.descricao ?? '',
    category: ft.categoria,
    phone: ft.telefone ?? '',
    location: ft.localizacao ?? '',
    image: ft.imagem_url ?? '',
    isOpen: !!ft.aberto,
    hours: toHoursDto(hoursRows),
    isDemo: !!ft.demo,
    avgRating: toNumber(ft.nota_media),
    totalReviews: Number(ft.total_avaliacoes),
    prepTime: ft.tempo_preparo_label,
    subscriptionPlan: ft.plano_codigo,
    acceptedPayments: payments.filter(p => supportsPayment(p, effectiveProvider)).map(p => PAYMENT_LABEL[p]),
    onlinePaymentProvider: ft.gateway_provedor ? PROVIDER_LABEL[ft.gateway_provedor as keyof typeof PROVIDER_LABEL] : null,
    createdAt: iso(ft.criado_em),
  }
  if (opts.includePrivate) {
    dto.whatsapp = ft.whatsapp ?? ''
    dto.cep = ft.cep ?? ''
    dto.paymentGateway = {
      provider: ft.gateway_provedor,
      environment: ft.gateway_ambiente,
      configured: !!ft.gateway_token_cifrado || ft.gateway_provedor === 'SIMULADOR',
      webhookSecretConfigured: !!ft.gateway_segredo_webhook_cifrado,
    }
    dto.notifications = {
      newOrders: !!ft.notif_novos_pedidos,
      lowStock: !!ft.notif_estoque_baixo,
      reviews: !!ft.notif_avaliacoes,
      dailyReport: !!ft.notif_relatorio_diario,
    }
  }
  return dto
}

export function formatCnpj(d: string) {
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : d
}

export function toProductDto(p: any, recipe: any[], addons: any[]) {
  return {
    id: String(p.id),
    foodTruckId: String(p.truck_id),
    name: p.nome,
    description: p.descricao ?? '',
    price: toNumber(p.preco),
    image: p.imagem_url ?? '',
    category: p.categoria,
    ingredients: json<string[]>(p.ingredientes, []),
    averageDailyUsage: p.media_uso_diario == null ? null : toNumber(p.media_uso_diario),
    recipe: recipe.map(r => ({
      inventoryItemId: String(r.insumo_id),
      inventoryItemName: r.insumo_nome,
      quantity: toNumber(r.quantidade),
      unit: r.unidade_medida,
    })),
    addons: addons.map(a => ({
      id: String(a.id),
      name: a.nome,
      price: toNumber(a.preco),
      inventoryItemId: a.insumo_id ? String(a.insumo_id) : undefined,
      consumeQty: a.qtd_consumo !== null && a.qtd_consumo !== undefined ? toNumber(a.qtd_consumo) : undefined,
      available: !!a.disponivel,
    })),
    available: !!p.disponivel,
    createdAt: iso(p.criado_em),
  }
}

export function toInventoryDto(i: any) {
  return {
    id: String(i.id),
    foodTruckId: String(i.truck_id),
    name: i.nome,
    category: i.categoria,
    quantity: toNumber(i.quantidade_atual),
    unit: i.unidade_medida,
    minStock: toNumber(i.estoque_minimo),
    maxStock: toNumber(i.estoque_maximo),
  }
}

export function toBatchDto(b: any) {
  return {
    id: String(b.id),
    foodTruckId: String(b.truck_id),
    inventoryItemId: String(b.insumo_id),
    itemName: b.insumo_nome,
    addedQty: toNumber(b.quantidade_inicial),
    remainingQty: toNumber(b.quantidade_restante),
    expiresAt: dateOnly(b.validade),
    lotLabel: b.rotulo ?? undefined,
    addedAt: iso(b.entrada_em),
  }
}

export function toRestockDto(r: any) {
  return {
    id: String(r.id),
    foodTruckId: String(r.truck_id),
    inventoryItemId: String(r.insumo_id),
    itemName: r.insumo_nome,
    addedQty: toNumber(r.quantidade),
    newQty: toNumber(r.quantidade_resultante),
    note: r.observacao ?? '',
    expiresAt: dateOnly(r.validade),
    batchId: r.lote_id ? String(r.lote_id) : '',
    createdAt: iso(r.realizado_em),
  }
}

export function toDisposalDto(d: any) {
  return {
    id: String(d.id),
    foodTruckId: String(d.truck_id),
    inventoryItemId: String(d.insumo_id),
    itemName: d.insumo_nome,
    batchId: d.lote_id ? String(d.lote_id) : undefined,
    quantity: toNumber(d.quantidade),
    unit: d.unidade_medida,
    reason: d.motivo,
    estimatedValue: d.valor_estimado !== null ? toNumber(d.valor_estimado) : undefined,
    createdAt: iso(d.criado_em),
  }
}

export function toPromotionDto(p: any) {
  return {
    id: String(p.id),
    foodTruckId: String(p.truck_id),
    productId: String(p.produto_id),
    name: p.nome,
    description: p.descricao ?? '',
    discountType: p.tipo_desconto === 'PERCENTUAL' ? 'percentage' : 'fixed',
    discountValue: toNumber(p.valor),
    startDate: dateOnly(p.inicio),
    endDate: dateOnly(p.fim),
    active: !!p.ativa,
    usageCount: Number(p.usos),
    createdAt: iso(p.criado_em),
  }
}

export function toReviewDto(r: any) {
  return {
    id: String(r.id),
    foodTruckId: String(r.truck_id),
    clientId: String(r.cliente_id),
    clientName: r.cliente_nome,
    orderId: r.pedido_id ? String(r.pedido_id) : '',
    rating: Number(r.nota),
    comment: r.comentario ?? '',
    createdAt: iso(r.criado_em),
  }
}

export function toOrderDto(o: any, items: any[], addons: any[], payment?: any | null) {
  return {
    id: String(o.id),
    foodTruckId: String(o.truck_id),
    foodTruckName: o.truck_nome,
    clientId: String(o.cliente_id),
    clientName: o.cliente_nome,
    items: items.map(i => {
      const itemAddons = addons.filter(a => a.item_pedido_id === i.id)
      return {
        itemId: String(i.id),
        productId: String(i.produto_id),
        name: i.nome_produto,
        price: toNumber(i.preco_unitario),
        quantity: Number(i.quantidade),
        image: i.imagem_url ?? '',
        addons: itemAddons.map(a => ({ addonId: a.adicional_id ? String(a.adicional_id) : '', name: a.nome, price: toNumber(a.preco) })),
        finalPrice: toNumber(i.preco_final_unitario),
      }
    }),
    subtotal: toNumber(o.subtotal),
    discount: toNumber(o.desconto),
    total: toNumber(o.valor_total),
    status: ORDER_STATUS_LABEL[o.status as OrderStatusCode],
    paymentMethod: PAYMENT_LABEL[o.forma_pagamento as PaymentCode],
    paymentStatus: o.pagamento_status,
    paymentProvider: payment?.provedor ? PROVIDER_LABEL[payment.provedor as keyof typeof PROVIDER_LABEL] : null,
    checkoutUrl: o.status === 'AGUARDANDO_PAGAMENTO' && payment?.checkout_url ? payment.checkout_url : null,
    refusalReason: o.motivo_recusa ?? null,
    notes: o.observacoes ?? '',
    createdAt: iso(o.criado_em),
    updatedAt: iso(o.atualizado_em),
    confirmedAt: iso(o.confirmado_em) || null,
    acceptedAt: iso(o.aceito_em) || null,
    readyAt: iso(o.pronto_em) || null,
    pickedUpAt: iso(o.retirado_em) || null,
  }
}

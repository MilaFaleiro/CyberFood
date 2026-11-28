import { execute, pool, query, queryOne, withTransaction } from '../../db/pool.js'
import { badRequest, notFound } from '../../utils/errors.js'
import { addAudit } from '../shared/audit.js'
import { toPromotionDto } from '../shared/mappers.js'

export type PromotionInput = {
  productId: number
  name: string
  description?: string
  discountType: 'percentage' | 'fixed'
  discountValue: number
  startDate: string
  endDate: string
  active?: boolean
}

const TYPE = { percentage: 'PERCENTUAL', fixed: 'FIXO' } as const

async function assertProduct(truckId: number, productId: number) {
  const p = await queryOne(pool, 'SELECT id, preco FROM produto WHERE id = :productId AND truck_id = :truckId AND excluido_em IS NULL', { productId, truckId })
  if (!p) throw badRequest('Produto inválido para esta promoção.')
  return p
}

function validateRule(input: Partial<PromotionInput>, price?: number) {
  if (input.discountType === 'percentage' && input.discountValue !== undefined && (input.discountValue <= 0 || input.discountValue > 100)) {
    throw badRequest('O desconto percentual deve estar entre 1% e 100%.')
  }
  if (input.discountType === 'fixed' && price !== undefined && input.discountValue !== undefined && input.discountValue >= price) {
    throw badRequest('O desconto fixo deve ser menor que o preço do produto.')
  }
  if (input.startDate && input.endDate && input.endDate < input.startDate) throw badRequest('A data final deve ser posterior à inicial.')
}

export const promotionsService = {
  /** Promoções vigentes hoje (usadas no cardápio público). */
  async listActive(truckId?: number) {
    const rows = await query(pool, `
      SELECT pr.* FROM promocao pr JOIN food_truck ft ON ft.id = pr.truck_id AND ft.excluido_em IS NULL
       WHERE pr.ativa = TRUE AND pr.excluido_em IS NULL AND UTC_DATE() BETWEEN pr.inicio AND pr.fim
         ${truckId ? 'AND pr.truck_id = :truckId' : ''}
       ORDER BY pr.criado_em DESC`, { truckId })
    return rows.map(toPromotionDto)
  },

  async listForTruck(truckId: number) {
    const rows = await query(pool, 'SELECT * FROM promocao WHERE truck_id = :truckId AND excluido_em IS NULL ORDER BY criado_em DESC', { truckId })
    return rows.map(toPromotionDto)
  },

  /** Indicadores da tela de Promoções: usos e receita gerada por promoção. */
  async performance(truckId: number) {
    const rows = await query(pool, `
      SELECT pr.id, pr.nome, pr.usos, COALESCE(SUM(CASE WHEN pe.status IN ('NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO') THEN ip.subtotal END), 0) AS receita,
             COALESCE(SUM(CASE WHEN pe.status IN ('NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO') THEN (ip.preco_cardapio - ip.preco_unitario) * ip.quantidade END), 0) AS desconto_concedido
        FROM promocao pr
        LEFT JOIN item_pedido ip ON ip.promocao_id = pr.id
        LEFT JOIN pedido pe ON pe.id = ip.pedido_id
       WHERE pr.truck_id = :truckId AND pr.excluido_em IS NULL
       GROUP BY pr.id, pr.nome, pr.usos`, { truckId })
    return rows.map(r => ({ promotionId: String(r.id), name: r.nome, usageCount: Number(r.usos), revenue: Number(r.receita), discountGiven: Number(r.desconto_concedido) }))
  },

  async create(truckId: number, userId: number, input: PromotionInput) {
    const product = await assertProduct(truckId, input.productId)
    validateRule(input, Number(product.preco))
    const id = await withTransaction(async conn => {
      const r = await execute(conn, `
        INSERT INTO promocao (truck_id, produto_id, nome, descricao, tipo_desconto, valor, inicio, fim, ativa)
        VALUES (:truckId, :productId, :nome, :descricao, :tipo, :valor, :inicio, :fim, :ativa)`, {
        truckId, productId: input.productId, nome: input.name, descricao: input.description ?? '', tipo: TYPE[input.discountType],
        valor: input.discountValue, inicio: input.startDate, fim: input.endDate, ativa: input.active ?? true,
      })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Promoção criada', descricao: `Promoção "${input.name}" criada.`, entidade: 'promocao', entidadeId: r.insertId })
      return r.insertId
    })
    return toPromotionDto(await queryOne(pool, 'SELECT * FROM promocao WHERE id = :id', { id }))
  },

  async update(truckId: number, userId: number, id: number, input: Partial<PromotionInput>) {
    const cur = await queryOne(pool, 'SELECT * FROM promocao WHERE id = :id AND truck_id = :truckId AND excluido_em IS NULL', { id, truckId })
    if (!cur) throw notFound('Promoção não encontrada.')
    const productId = input.productId ?? cur.produto_id
    const product = await assertProduct(truckId, productId)
    const merged = {
      discountType: input.discountType ?? (cur.tipo_desconto === 'PERCENTUAL' ? 'percentage' : 'fixed'),
      discountValue: input.discountValue ?? Number(cur.valor),
      startDate: input.startDate ?? new Date(cur.inicio).toISOString().slice(0, 10),
      endDate: input.endDate ?? new Date(cur.fim).toISOString().slice(0, 10),
    } as const
    validateRule(merged, Number(product.preco))
    await withTransaction(async conn => {
      await execute(conn, `
        UPDATE promocao SET produto_id = :productId, nome = :nome, descricao = :descricao, tipo_desconto = :tipo, valor = :valor,
               inicio = :inicio, fim = :fim, ativa = :ativa WHERE id = :id`, {
        id, productId, nome: input.name ?? cur.nome, descricao: input.description ?? cur.descricao, tipo: TYPE[merged.discountType],
        valor: merged.discountValue, inicio: merged.startDate, fim: merged.endDate, ativa: input.active ?? !!cur.ativa,
      })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Promoção editada', descricao: `Promoção "${input.name ?? cur.nome}" editada.`, entidade: 'promocao', entidadeId: id })
    })
    return toPromotionDto(await queryOne(pool, 'SELECT * FROM promocao WHERE id = :id', { id }))
  },

  async remove(truckId: number, userId: number, id: number) {
    const cur = await queryOne(pool, 'SELECT nome FROM promocao WHERE id = :id AND truck_id = :truckId AND excluido_em IS NULL', { id, truckId })
    if (!cur) throw notFound('Promoção não encontrada.')
    await withTransaction(async conn => {
      // Exclusão lógica: preserva o vínculo com itens já vendidos com desconto.
      await execute(conn, 'UPDATE promocao SET excluido_em = UTC_TIMESTAMP(), ativa = FALSE WHERE id = :id', { id })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Promoção excluída', descricao: `Promoção "${cur.nome}" excluída.`, entidade: 'promocao', entidadeId: id })
    })
  },
}

// ------------------------------------------------------------------
// Cupons de desconto (citados na documentação; sem tela no frontend
// atual — a API já os suporta no checkout via `couponCode`).
// ------------------------------------------------------------------
export type CouponInput = { code: string; discountType: 'percentage' | 'fixed'; discountValue: number; minOrderValue?: number; expiresAt?: string | null; usageLimit?: number | null; active?: boolean }

const toCouponDto = (c: any) => ({
  id: String(c.id), code: c.codigo, discountType: c.tipo_desconto === 'PERCENTUAL' ? 'percentage' : 'fixed', discountValue: Number(c.valor),
  minOrderValue: Number(c.valor_minimo), expiresAt: c.validade ? new Date(c.validade).toISOString().slice(0, 10) : null,
  usageLimit: c.limite_usos, usageCount: Number(c.usos), active: !!c.ativo,
})

export const couponsService = {
  async list(truckId: number) {
    return (await query(pool, 'SELECT * FROM cupom WHERE truck_id = :truckId ORDER BY criado_em DESC', { truckId })).map(toCouponDto)
  },
  async create(truckId: number, input: CouponInput) {
    validateRule({ discountType: input.discountType, discountValue: input.discountValue })
    const r = await execute(pool, `
      INSERT INTO cupom (truck_id, codigo, tipo_desconto, valor, valor_minimo, validade, limite_usos, ativo)
      VALUES (:truckId, :codigo, :tipo, :valor, :minimo, :validade, :limite, :ativo)`, {
      truckId, codigo: input.code.toUpperCase(), tipo: TYPE[input.discountType], valor: input.discountValue, minimo: input.minOrderValue ?? 0,
      validade: input.expiresAt ?? null, limite: input.usageLimit ?? null, ativo: input.active ?? true,
    })
    return toCouponDto(await queryOne(pool, 'SELECT * FROM cupom WHERE id = :id', { id: r.insertId }))
  },
  async setActive(truckId: number, id: number, active: boolean) {
    const r = await execute(pool, 'UPDATE cupom SET ativo = :active WHERE id = :id AND truck_id = :truckId', { id, truckId, active })
    if (!r.affectedRows) throw notFound('Cupom não encontrado.')
    return toCouponDto(await queryOne(pool, 'SELECT * FROM cupom WHERE id = :id', { id }))
  },
}

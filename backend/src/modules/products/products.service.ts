import type { Db } from '../../db/pool.js'
import { execute, pool, query, queryOne, withTransaction } from '../../db/pool.js'
import { badRequest, notFound } from '../../utils/errors.js'
import { addAudit } from '../shared/audit.js'
import { toProductDto } from '../shared/mappers.js'

export type ProductInput = {
  name?: string
  description?: string
  price?: number
  image?: string
  category?: string
  ingredients?: string[]
  recipe?: Array<{ inventoryItemId: string | number; quantity: number }>
  addons?: Array<{ id?: string; name: string; price: number; inventoryItemId?: string | number | null; consumeQty?: number | null; available?: boolean }>
  averageDailyUsage?: number | null
  available?: boolean
}

// ---------------- Repository ----------------
const productsRepository = {
  list: (db: Db, where: string, params: Record<string, unknown>) =>
    query(db, `SELECT * FROM produto WHERE excluido_em IS NULL AND ${where} ORDER BY categoria, nome`, params),
  recipesFor: (db: Db, ids: number[]) =>
    ids.length
      ? query(db, `SELECT f.produto_id, f.insumo_id, f.quantidade, i.nome AS insumo_nome, i.unidade_medida
                     FROM ficha_tecnica f JOIN insumo i ON i.id = f.insumo_id
                    WHERE f.produto_id IN (${ids.map(Number).join(',')})`)
      : Promise.resolve([]),
  addonsFor: (db: Db, ids: number[]) =>
    ids.length
      ? query(db, `SELECT * FROM produto_adicional WHERE excluido_em IS NULL AND produto_id IN (${ids.map(Number).join(',')}) ORDER BY id`)
      : Promise.resolve([]),
}

async function hydrate(db: Db, rows: any[]) {
  const ids = rows.map(r => r.id)
  const [recipes, addons] = await Promise.all([productsRepository.recipesFor(db, ids), productsRepository.addonsFor(db, ids)])
  return rows.map(r => toProductDto(r, recipes.filter(x => x.produto_id === r.id), addons.filter(a => a.produto_id === r.id)))
}

/** Garante que os insumos referenciados pertencem ao mesmo food truck (isolamento). */
async function assertInventoryOwnership(db: Db, truckId: number, ids: Array<string | number>) {
  const unique = [...new Set(ids.map(Number))].filter(Boolean)
  if (!unique.length) return
  const rows = await query(db, `SELECT id FROM insumo WHERE truck_id = :truckId AND excluido_em IS NULL AND id IN (${unique.join(',')})`, { truckId })
  if (rows.length !== unique.length) throw badRequest('A ficha técnica referencia um insumo inexistente neste food truck.')
}

async function writeRecipe(db: Db, truckId: number, productId: number, recipe: NonNullable<ProductInput['recipe']>) {
  await assertInventoryOwnership(db, truckId, recipe.map(r => r.inventoryItemId))
  await execute(db, 'DELETE FROM ficha_tecnica WHERE produto_id = :productId', { productId })
  const merged = new Map<number, number>()
  for (const r of recipe) if (r.quantity > 0) merged.set(Number(r.inventoryItemId), (merged.get(Number(r.inventoryItemId)) ?? 0) + r.quantity)
  for (const [insumoId, quantidade] of merged) {
    await execute(db, 'INSERT INTO ficha_tecnica (produto_id, insumo_id, quantidade) VALUES (:productId, :insumoId, :quantidade)', { productId, insumoId, quantidade })
  }
}

/** Sincroniza adicionais: atualiza os existentes, cria novos e exclui (logicamente) os removidos. */
async function writeAddons(db: Db, truckId: number, productId: number, addons: NonNullable<ProductInput['addons']>) {
  await assertInventoryOwnership(db, truckId, addons.map(a => a.inventoryItemId ?? 0))
  const existing = await query(db, 'SELECT id FROM produto_adicional WHERE produto_id = :productId AND excluido_em IS NULL', { productId })
  const existingIds = new Set(existing.map(e => e.id))
  const kept = new Set<number>()
  for (const a of addons) {
    const params = {
      productId, nome: a.name, preco: a.price,
      insumoId: a.inventoryItemId ? Number(a.inventoryItemId) : null,
      qtd: a.inventoryItemId && a.consumeQty ? a.consumeQty : null,
      disponivel: a.available ?? true,
    }
    const id = Number(a.id)
    if (a.id && existingIds.has(id)) {
      kept.add(id)
      await execute(db, `UPDATE produto_adicional SET nome = :nome, preco = :preco, insumo_id = :insumoId, qtd_consumo = :qtd, disponivel = :disponivel
                          WHERE id = :id AND produto_id = :productId`, { ...params, id })
    } else {
      await execute(db, `INSERT INTO produto_adicional (produto_id, nome, preco, insumo_id, qtd_consumo, disponivel)
                         VALUES (:productId, :nome, :preco, :insumoId, :qtd, :disponivel)`, params)
    }
  }
  for (const id of existingIds) {
    if (!kept.has(id)) await execute(db, 'UPDATE produto_adicional SET excluido_em = UTC_TIMESTAMP() WHERE id = :id', { id })
  }
}

// ---------------- Service ----------------
export const productsService = {
  /** Cardápio público: produtos ativos de trucks ativos (RF08). */
  async listPublic(truckId?: number) {
    const rows = await query(pool, `
      SELECT p.* FROM produto p JOIN food_truck ft ON ft.id = p.truck_id AND ft.excluido_em IS NULL
       WHERE p.excluido_em IS NULL AND p.disponivel = TRUE ${truckId ? 'AND p.truck_id = :truckId' : ''}
       ORDER BY p.truck_id, p.categoria, p.nome`, { truckId })
    const products = await hydrate(pool, rows)
    // Ficha técnica é informação interna do truck: não vai para o público.
    return products.map(({ averageDailyUsage: _usage, ...p }) => ({ ...p, recipe: [], addons: p.addons.filter(a => a.available).map(a => ({ ...a, inventoryItemId: undefined, consumeQty: undefined })) }))
  },

  async listForTruck(truckId: number) {
    return hydrate(pool, await productsRepository.list(pool, 'truck_id = :truckId', { truckId }))
  },

  async get(truckId: number, id: number) {
    const rows = await productsRepository.list(pool, 'truck_id = :truckId AND id = :id', { truckId, id })
    if (!rows.length) throw notFound('Produto não encontrado.')
    return (await hydrate(pool, rows))[0]
  },

  async create(truckId: number, userId: number, input: Required<Pick<ProductInput, 'name' | 'price'>> & ProductInput) {
    const id = await withTransaction(async conn => {
      const r = await execute(conn, `
        INSERT INTO produto (truck_id, nome, descricao, preco, imagem_url, categoria, ingredientes, disponivel, media_uso_diario)
        VALUES (:truckId, :nome, :descricao, :preco, :imagem, :categoria, :ingredientes, :disponivel, :mediaUsoDiario)`, {
        truckId, nome: input.name, descricao: input.description ?? '', preco: input.price, imagem: input.image || null,
        categoria: input.category || 'Outros', ingredientes: JSON.stringify(input.ingredients ?? []), disponivel: input.available ?? true,
        mediaUsoDiario: input.averageDailyUsage ?? null,
      })
      if (input.recipe) await writeRecipe(conn, truckId, r.insertId, input.recipe)
      if (input.addons) await writeAddons(conn, truckId, r.insertId, input.addons)
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Produto criado', descricao: `Produto "${input.name}" criado.`, entidade: 'produto', entidadeId: r.insertId })
      return r.insertId
    }, userId)
    return this.get(truckId, id)
  },

  async update(truckId: number, userId: number, id: number, input: ProductInput) {
    const current = await queryOne(pool, 'SELECT * FROM produto WHERE id = :id AND truck_id = :truckId AND excluido_em IS NULL', { id, truckId })
    if (!current) throw notFound('Produto não encontrado.')
    await withTransaction(async conn => {
      const fields: Record<string, unknown> = {}
      if (input.name !== undefined) fields.nome = input.name
      if (input.description !== undefined) fields.descricao = input.description
      if (input.price !== undefined) fields.preco = input.price            // trigger grava historico_preco
      if (input.image !== undefined) fields.imagem_url = input.image || null
      if (input.category !== undefined) fields.categoria = input.category
      if (input.ingredients !== undefined) fields.ingredientes = JSON.stringify(input.ingredients)
      if (input.averageDailyUsage !== undefined) fields.media_uso_diario = input.averageDailyUsage
      if (input.available !== undefined) fields.disponivel = input.available
      const keys = Object.keys(fields)
      if (keys.length) await execute(conn, `UPDATE produto SET ${keys.map(k => `${k} = :${k}`).join(', ')} WHERE id = :id`, { ...fields, id })
      if (input.recipe) await writeRecipe(conn, truckId, id, input.recipe)
      if (input.addons) await writeAddons(conn, truckId, id, input.addons)
      const priceNote = input.price !== undefined && Number(current.preco) !== input.price ? ` Preço: R$ ${Number(current.preco).toFixed(2)} → R$ ${input.price.toFixed(2)}.` : ''
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Produto editado', descricao: `Produto "${input.name ?? current.nome}" editado.${priceNote}`, entidade: 'produto', entidadeId: id })
    }, userId)
    return this.get(truckId, id)
  },

  /** Exclusão lógica: pedidos antigos continuam referenciando o produto. */
  async remove(truckId: number, userId: number, id: number) {
    const current = await queryOne(pool, 'SELECT nome FROM produto WHERE id = :id AND truck_id = :truckId AND excluido_em IS NULL', { id, truckId })
    if (!current) throw notFound('Produto não encontrado.')
    await withTransaction(async conn => {
      await execute(conn, 'UPDATE produto SET excluido_em = UTC_TIMESTAMP(), disponivel = FALSE WHERE id = :id', { id })
      await execute(conn, 'UPDATE promocao SET ativa = FALSE WHERE produto_id = :id', { id })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Produto excluído', descricao: `Produto "${current.nome}" excluído.`, entidade: 'produto', entidadeId: id })
    })
  },

  async priceHistory(truckId: number, id: number) {
    const rows = await query(pool, `
      SELECT h.* FROM historico_preco h JOIN produto p ON p.id = h.produto_id
       WHERE h.produto_id = :id AND p.truck_id = :truckId ORDER BY h.alterado_em DESC`, { id, truckId })
    return rows.map(r => ({ previousPrice: Number(r.preco_anterior), newPrice: Number(r.preco_novo), changedAt: new Date(r.alterado_em).toISOString() }))
  },
}

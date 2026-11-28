import { execute, pool, query, queryOne, withTransaction } from '../../db/pool.js'
import { badRequest, conflict, notFound } from '../../utils/errors.js'
import { addAudit } from '../shared/audit.js'
import { toBatchDto, toDisposalDto, toInventoryDto, toRestockDto } from '../shared/mappers.js'
import { checkCriticalStock, withdraw } from './stock.service.js'

type ItemInput = { name: string; category: string; quantity: number; unit: string; minStock: number; maxStock: number }

const q3 = (n: number) => Math.round(n * 1000) / 1000

async function getItem(truckId: number, id: number) {
  const row = await queryOne(pool, 'SELECT * FROM insumo WHERE id = :id AND truck_id = :truckId AND excluido_em IS NULL', { id, truckId })
  if (!row) throw notFound('Insumo não encontrado.')
  return row
}

export const inventoryService = {
  async list(truckId: number) {
    const rows = await query(pool, 'SELECT * FROM insumo WHERE truck_id = :truckId AND excluido_em IS NULL ORDER BY nome', { truckId })
    return rows.map(toInventoryDto)
  },

  async create(truckId: number, userId: number, input: ItemInput) {
    if (input.maxStock > 0 && input.minStock > input.maxStock) throw badRequest('O estoque mínimo não pode ser maior que o máximo.')
    const id = await withTransaction(async conn => {
      const r = await execute(conn, `
        INSERT INTO insumo (truck_id, nome, categoria, unidade_medida, quantidade_atual, estoque_minimo, estoque_maximo)
        VALUES (:truckId, :nome, :categoria, :unidade, :qtd, :min, :max)`, {
        truckId, nome: input.name, categoria: input.category, unidade: input.unit, qtd: input.quantity, min: input.minStock, max: input.maxStock,
      })
      if (input.quantity > 0) {
        await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, tipo, quantidade, saldo_apos, usuario_id, observacao)
                             VALUES (:truckId, :id, 'ENTRADA', :qtd, :qtd, :userId, 'Saldo inicial')`, { truckId, id: r.insertId, qtd: input.quantity, userId })
      }
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Estoque alterado', descricao: `Item "${input.name}" adicionado ao estoque.`, entidade: 'insumo', entidadeId: r.insertId })
      await checkCriticalStock(conn, truckId, [r.insertId])
      return r.insertId
    })
    return toInventoryDto(await getItem(truckId, id))
  },

  /** Edição. Mudança de quantidade vira movimentação de AJUSTE (inventário físico). */
  async update(truckId: number, userId: number, id: number, input: Partial<ItemInput>) {
    await getItem(truckId, id)
    await withTransaction(async conn => {
      const cur = await queryOne(conn, 'SELECT * FROM insumo WHERE id = :id FOR UPDATE', { id })
      const min = input.minStock ?? Number(cur!.estoque_minimo)
      const max = input.maxStock ?? Number(cur!.estoque_maximo)
      if (max > 0 && min > max) throw badRequest('O estoque mínimo não pode ser maior que o máximo.')
      await execute(conn, `UPDATE insumo SET nome = :nome, categoria = :categoria, unidade_medida = :unidade,
                                             estoque_minimo = :min, estoque_maximo = :max WHERE id = :id`, {
        id, nome: input.name ?? cur!.nome, categoria: input.category ?? cur!.categoria, unidade: input.unit ?? cur!.unidade_medida, min, max,
      })
      if (input.quantity !== undefined) {
        const diff = q3(input.quantity - Number(cur!.quantidade_atual))
        if (diff < 0) {
          await withdraw(conn, { truckId, insumoId: id, amount: -diff, tipo: 'AJUSTE', usuarioId: userId, observacao: 'Ajuste manual de inventário' })
        } else if (diff > 0) {
          await execute(conn, 'UPDATE insumo SET quantidade_atual = :q WHERE id = :id', { q: input.quantity, id })
          await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, tipo, quantidade, saldo_apos, usuario_id, observacao)
                               VALUES (:truckId, :id, 'AJUSTE', :diff, :saldo, :userId, 'Ajuste manual de inventário')`, { truckId, id, diff, saldo: input.quantity, userId })
        }
      }
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Estoque alterado', descricao: `Item "${input.name ?? cur!.nome}" atualizado.`, entidade: 'insumo', entidadeId: id })
      await checkCriticalStock(conn, truckId, [id])
    })
    return toInventoryDto(await getItem(truckId, id))
  },

  async remove(truckId: number, userId: number, id: number) {
    const item = await getItem(truckId, id)
    const used = await query(pool, `
      SELECT p.nome FROM ficha_tecnica f JOIN produto p ON p.id = f.produto_id
       WHERE f.insumo_id = :id AND p.excluido_em IS NULL`, { id })
    if (used.length) throw conflict(`"${item.nome}" está na ficha técnica de: ${used.map(u => u.nome).join(', ')}. Remova-o das fichas antes de excluir.`)
    await withTransaction(async conn => {
      await execute(conn, 'UPDATE insumo SET excluido_em = UTC_TIMESTAMP() WHERE id = :id', { id })
      await execute(conn, 'UPDATE produto_adicional SET insumo_id = NULL, qtd_consumo = NULL WHERE insumo_id = :id', { id })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Estoque alterado', descricao: `Item "${item.nome}" removido do estoque.`, entidade: 'insumo', entidadeId: id })
    })
  },

  /** Entrada de mercadoria: cria lote com validade + reabastecimento + movimentação. */
  async restock(truckId: number, userId: number, input: { inventoryItemId: number; quantity: number; note?: string; expiresAt: string; restockedAt?: string; lotLabel?: string }) {
    const item = await getItem(truckId, input.inventoryItemId)
    const result = await withTransaction(async conn => {
      await queryOne(conn, 'SELECT id FROM insumo WHERE id = :id FOR UPDATE', { id: item.id })
      const entrada = input.restockedAt ? new Date(input.restockedAt) : new Date()
      const lote = await execute(conn, `
        INSERT INTO lote (truck_id, insumo_id, rotulo, quantidade_inicial, quantidade_restante, validade, entrada_em)
        VALUES (:truckId, :insumoId, :rotulo, :qtd, :qtd, :validade, :entrada)`, {
        truckId, insumoId: item.id, rotulo: input.lotLabel || null, qtd: input.quantity, validade: input.expiresAt.slice(0, 10), entrada,
      })
      await execute(conn, 'UPDATE insumo SET quantidade_atual = quantidade_atual + :qtd WHERE id = :id', { qtd: input.quantity, id: item.id })
      const after = await queryOne(conn, 'SELECT quantidade_atual FROM insumo WHERE id = :id', { id: item.id })
      const r = await execute(conn, `
        INSERT INTO reabastecimento (truck_id, insumo_id, lote_id, quantidade, quantidade_resultante, validade, observacao, usuario_id, realizado_em)
        VALUES (:truckId, :insumoId, :loteId, :qtd, :resultante, :validade, :obs, :userId, :entrada)`, {
        truckId, insumoId: item.id, loteId: lote.insertId, qtd: input.quantity, resultante: after!.quantidade_atual,
        validade: input.expiresAt.slice(0, 10), obs: input.note || null, userId, entrada,
      })
      await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, lote_id, tipo, quantidade, saldo_apos, usuario_id, observacao)
                           VALUES (:truckId, :insumoId, :loteId, 'ENTRADA', :qtd, :saldo, :userId, 'Reabastecimento')`, {
        truckId, insumoId: item.id, loteId: lote.insertId, qtd: input.quantity, saldo: after!.quantidade_atual, userId,
      })
      await addAudit(conn, {
        truckId, usuarioId: userId, acao: 'Reabastecimento realizado',
        descricao: `${item.nome}: +${input.quantity} ${item.unidade_medida}. Total: ${Number(after!.quantidade_atual)} ${item.unidade_medida}. Validade: ${input.expiresAt.slice(8, 10)}/${input.expiresAt.slice(5, 7)}/${input.expiresAt.slice(0, 4)}.`,
      })
      await checkCriticalStock(conn, truckId, [item.id])
      return r.insertId
    })
    const row = await queryOne(pool, `SELECT r.*, i.nome AS insumo_nome FROM reabastecimento r JOIN insumo i ON i.id = r.insumo_id WHERE r.id = :id`, { id: result })
    return toRestockDto(row)
  },

  async dispose(truckId: number, userId: number, input: { inventoryItemId: number; batchId?: number | null; quantity: number; reason: string; estimatedValue?: number }) {
    const item = await getItem(truckId, input.inventoryItemId)
    if (input.batchId) {
      const lot = await queryOne(pool, 'SELECT * FROM lote WHERE id = :id AND insumo_id = :insumoId', { id: input.batchId, insumoId: item.id })
      if (!lot) throw notFound('Lote não encontrado.')
      if (Number(lot.quantidade_restante) + 1e-9 < input.quantity) throw conflict('Quantidade maior que o saldo do lote.')
    }
    const id = await withTransaction(async conn => {
      await withdraw(conn, { truckId, insumoId: item.id, amount: input.quantity, tipo: 'DESCARTE', usuarioId: userId, loteId: input.batchId ?? null, observacao: input.reason })
      const r = await execute(conn, `
        INSERT INTO descarte (truck_id, insumo_id, lote_id, quantidade, unidade_medida, motivo, valor_estimado, usuario_id)
        VALUES (:truckId, :insumoId, :loteId, :qtd, :unidade, :motivo, :valor, :userId)`, {
        truckId, insumoId: item.id, loteId: input.batchId ?? null, qtd: input.quantity, unidade: item.unidade_medida,
        motivo: input.reason, valor: input.estimatedValue ?? null, userId,
      })
      const batchNote = input.batchId ? ` Lote: ${String(input.batchId).padStart(6, '0')}.` : ''
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Descarte registrado', descricao: `${item.nome}: descartado ${input.quantity} ${item.unidade_medida}. Motivo: ${input.reason}.${batchNote}` })
      await checkCriticalStock(conn, truckId, [item.id])
      return r.insertId
    })
    const row = await queryOne(pool, 'SELECT d.*, i.nome AS insumo_nome FROM descarte d JOIN insumo i ON i.id = d.insumo_id WHERE d.id = :id', { id })
    return toDisposalDto(row)
  },

  async batches(truckId: number) {
    const rows = await query(pool, `SELECT l.*, i.nome AS insumo_nome FROM lote l JOIN insumo i ON i.id = l.insumo_id
                                     WHERE l.truck_id = :truckId AND i.excluido_em IS NULL ORDER BY l.validade, l.entrada_em`, { truckId })
    return rows.map(toBatchDto)
  },

  async restocks(truckId: number) {
    const rows = await query(pool, `SELECT r.*, i.nome AS insumo_nome FROM reabastecimento r JOIN insumo i ON i.id = r.insumo_id
                                     WHERE r.truck_id = :truckId ORDER BY r.realizado_em DESC LIMIT 1000`, { truckId })
    return rows.map(toRestockDto)
  },

  async disposals(truckId: number) {
    const rows = await query(pool, `SELECT d.*, i.nome AS insumo_nome FROM descarte d JOIN insumo i ON i.id = d.insumo_id
                                     WHERE d.truck_id = :truckId ORDER BY d.criado_em DESC LIMIT 1000`, { truckId })
    return rows.map(toDisposalDto)
  },

  async movements(truckId: number, insumoId?: number) {
    const rows = await query(pool, `
      SELECT m.*, i.nome AS insumo_nome, i.unidade_medida FROM movimentacao_estoque m JOIN insumo i ON i.id = m.insumo_id
       WHERE m.truck_id = :truckId ${insumoId ? 'AND m.insumo_id = :insumoId' : ''}
       ORDER BY m.criado_em DESC, m.id DESC LIMIT 1000`, { truckId, insumoId })
    return rows.map(m => ({
      id: String(m.id), inventoryItemId: String(m.insumo_id), itemName: m.insumo_nome, unit: m.unidade_medida,
      batchId: m.lote_id ? String(m.lote_id) : null, type: m.tipo, quantity: Number(m.quantidade), balanceAfter: Number(m.saldo_apos),
      orderId: m.pedido_id ? String(m.pedido_id) : null, note: m.observacao ?? '', createdAt: new Date(m.criado_em).toISOString(),
    }))
  },

  /** Insumos que precisam de compra (base da automação de reabastecimento). */
  async restockNeeds(truckId: number) {
    const rows = await query(pool, 'SELECT * FROM vw_estoque_alerta WHERE truck_id = :truckId ORDER BY nivel, nome_insumo', { truckId })
    return rows.map(r => ({
      inventoryItemId: String(r.insumo_id), name: r.nome_insumo, unit: r.unidade_medida, quantity: Number(r.quantidade_atual),
      minStock: Number(r.estoque_minimo), maxStock: Number(r.estoque_maximo), suggestedPurchase: Number(r.sugestao_compra), level: r.nivel,
    }))
  },
}

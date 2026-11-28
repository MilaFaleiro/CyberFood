import type { PoolConnection } from 'mysql2/promise'
import { execute, query, queryOne } from '../../db/pool.js'
import { conflict } from '../../utils/errors.js'
import { shortId } from '../../utils/domain.js'
import { enqueueEvent } from '../../integrations/n8n/outbox.js'
import { addAudit } from '../shared/audit.js'

const q3 = (n: number) => Math.round(n * 1000) / 1000

/** Bloqueia os insumos (ordem crescente de id para evitar deadlocks). */
async function lockInsumos(conn: PoolConnection, ids: number[]) {
  if (!ids.length) return []
  return query(conn, `SELECT * FROM insumo WHERE id IN (${[...ids].sort((a, b) => a - b).join(',')}) ORDER BY id FOR UPDATE`)
}

/**
 * Retira `amount` do insumo, consumindo os lotes válidos por FEFO
 * (vence primeiro, sai primeiro). O que não estiver em lote sai do saldo geral.
 * Registra uma movimentação por lote afetado.
 */
export async function withdraw(conn: PoolConnection, args: {
  truckId: number; insumoId: number; amount: number; tipo: 'CONSUMO' | 'DESCARTE' | 'AJUSTE'
  pedidoId?: number | null; usuarioId?: number | null; loteId?: number | null; observacao?: string
}) {
  const insumo = await queryOne(conn, 'SELECT * FROM insumo WHERE id = :id FOR UPDATE', { id: args.insumoId })
  if (!insumo) throw conflict('Insumo não encontrado.')
  let saldo = q3(Number(insumo.quantidade_atual))
  if (args.amount > saldo + 1e-9) {
    throw conflict(`Estoque insuficiente de ${insumo.nome}: disponível ${saldo} ${insumo.unidade_medida}, necessário ${q3(args.amount)}.`)
  }
  let remaining = q3(args.amount)

  const lots = args.loteId
    ? await query(conn, 'SELECT * FROM lote WHERE id = :id AND insumo_id = :insumoId FOR UPDATE', { id: args.loteId, insumoId: args.insumoId })
    : await query(conn, `SELECT * FROM lote WHERE insumo_id = :insumoId AND quantidade_restante > 0 AND validade >= UTC_DATE()
                          ORDER BY validade, entrada_em, id FOR UPDATE`, { insumoId: args.insumoId })

  for (const lot of lots) {
    if (remaining <= 0) break
    const take = q3(Math.min(Number(lot.quantidade_restante), remaining))
    if (take <= 0) continue
    await execute(conn, 'UPDATE lote SET quantidade_restante = quantidade_restante - :take WHERE id = :id', { take, id: lot.id })
    saldo = q3(saldo - take)
    remaining = q3(remaining - take)
    await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, lote_id, tipo, quantidade, saldo_apos, pedido_id, usuario_id, observacao)
                         VALUES (:truckId, :insumoId, :loteId, :tipo, :qtd, :saldo, :pedidoId, :usuarioId, :obs)`, {
      truckId: args.truckId, insumoId: args.insumoId, loteId: lot.id, tipo: args.tipo, qtd: -take, saldo,
      pedidoId: args.pedidoId ?? null, usuarioId: args.usuarioId ?? null, obs: args.observacao ?? null,
    })
  }
  if (remaining > 0) {
    saldo = q3(saldo - remaining)
    await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, lote_id, tipo, quantidade, saldo_apos, pedido_id, usuario_id, observacao)
                         VALUES (:truckId, :insumoId, NULL, :tipo, :qtd, :saldo, :pedidoId, :usuarioId, :obs)`, {
      truckId: args.truckId, insumoId: args.insumoId, tipo: args.tipo, qtd: -remaining, saldo,
      pedidoId: args.pedidoId ?? null, usuarioId: args.usuarioId ?? null, obs: args.observacao ?? null,
    })
  }
  await execute(conn, 'UPDATE insumo SET quantidade_atual = :saldo WHERE id = :id', { saldo, id: args.insumoId })
  return { insumo, saldo }
}

/** Calcula o consumo de insumos de um pedido pela ficha técnica + adicionais. */
async function orderDeductions(conn: PoolConnection, pedidoId: number) {
  const recipe = await query(conn, `
    SELECT f.insumo_id, SUM(f.quantidade * ip.quantidade) AS total
      FROM item_pedido ip JOIN ficha_tecnica f ON f.produto_id = ip.produto_id
     WHERE ip.pedido_id = :pedidoId GROUP BY f.insumo_id`, { pedidoId })
  const addons = await query(conn, `
    SELECT pa.insumo_id, SUM(pa.qtd_consumo * ip.quantidade) AS total
      FROM item_pedido ip
      JOIN item_pedido_adicional ipa ON ipa.item_pedido_id = ip.id
      JOIN produto_adicional pa ON pa.id = ipa.adicional_id
     WHERE ip.pedido_id = :pedidoId AND pa.insumo_id IS NOT NULL AND pa.qtd_consumo IS NOT NULL
     GROUP BY pa.insumo_id`, { pedidoId })
  const map = new Map<number, number>()
  for (const r of [...recipe, ...addons]) map.set(r.insumo_id, q3((map.get(r.insumo_id) ?? 0) + Number(r.total)))
  return map
}

/**
 * Baixa de estoque do pedido (chamada quando o truck ACEITA o pedido).
 * Idempotente via pedido.estoque_baixado_em; tudo na transação do chamador.
 */
export async function consumeForOrder(conn: PoolConnection, pedidoId: number, usuarioId: number | null) {
  const pedido = await queryOne(conn, 'SELECT id, truck_id, estoque_baixado_em FROM pedido WHERE id = :pedidoId FOR UPDATE', { pedidoId })
  if (!pedido || pedido.estoque_baixado_em) return
  const deductions = await orderDeductions(conn, pedidoId)
  if (deductions.size) {
    const insumos = await lockInsumos(conn, [...deductions.keys()])
    const shortages = insumos
      .filter(i => Number(i.quantidade_atual) + 1e-9 < (deductions.get(i.id) ?? 0))
      .map(i => ({ inventoryItemId: String(i.id), name: i.nome, available: Number(i.quantidade_atual), required: deductions.get(i.id), unit: i.unidade_medida }))
    if (shortages.length) {
      throw conflict(`Estoque insuficiente para aceitar o pedido: ${shortages.map(s => s.name).join(', ')}. Ajuste o estoque ou recuse o pedido.`, { shortages })
    }
    for (const [insumoId, amount] of deductions) {
      await withdraw(conn, { truckId: pedido.truck_id, insumoId, amount, tipo: 'CONSUMO', pedidoId, usuarioId, observacao: `Pedido #${shortId(pedidoId)}` })
    }
    const summary = insumos.map(i => `${i.nome}: -${deductions.get(i.id)} ${i.unidade_medida}`).join(', ')
    await addAudit(conn, { truckId: pedido.truck_id, usuarioId, acao: 'Estoque consumido', descricao: `Pedido #${shortId(pedidoId)} aceito. Consumo: ${summary}`, entidade: 'pedido', entidadeId: pedidoId })
  }
  await execute(conn, 'UPDATE pedido SET estoque_baixado_em = UTC_TIMESTAMP() WHERE id = :pedidoId', { pedidoId })
  await checkCriticalStock(conn, pedido.truck_id, [...deductions.keys()])
}

/** Estorno do consumo (pedido cancelado depois de aceito). Idempotente. */
export async function revertOrderConsumption(conn: PoolConnection, pedidoId: number, usuarioId: number | null) {
  const pedido = await queryOne(conn, 'SELECT id, truck_id, estoque_baixado_em FROM pedido WHERE id = :pedidoId FOR UPDATE', { pedidoId })
  if (!pedido?.estoque_baixado_em) return
  const movs = await query(conn, `SELECT * FROM movimentacao_estoque WHERE pedido_id = :pedidoId AND tipo = 'CONSUMO' ORDER BY id`, { pedidoId })
  await lockInsumos(conn, [...new Set(movs.map(m => m.insumo_id))])
  for (const m of movs) {
    const qty = q3(-Number(m.quantidade))
    if (m.lote_id) await execute(conn, 'UPDATE lote SET quantidade_restante = quantidade_restante + :qty WHERE id = :id', { qty, id: m.lote_id })
    await execute(conn, 'UPDATE insumo SET quantidade_atual = quantidade_atual + :qty WHERE id = :id', { qty, id: m.insumo_id })
    const ins = await queryOne(conn, 'SELECT quantidade_atual FROM insumo WHERE id = :id', { id: m.insumo_id })
    await execute(conn, `INSERT INTO movimentacao_estoque (truck_id, insumo_id, lote_id, tipo, quantidade, saldo_apos, pedido_id, usuario_id, observacao)
                         VALUES (:truckId, :insumoId, :loteId, 'ESTORNO', :qty, :saldo, :pedidoId, :usuarioId, :obs)`, {
      truckId: m.truck_id, insumoId: m.insumo_id, loteId: m.lote_id, qty, saldo: ins?.quantidade_atual ?? 0,
      pedidoId, usuarioId, obs: `Estorno do pedido #${shortId(pedidoId)}`,
    })
  }
  await execute(conn, 'UPDATE pedido SET estoque_baixado_em = NULL WHERE id = :pedidoId', { pedidoId })
  if (movs.length) {
    await addAudit(conn, { truckId: pedido.truck_id, usuarioId, acao: 'Estoque alterado', descricao: `Estorno de estoque do pedido #${shortId(pedidoId)} cancelado.` })
  }
  await checkCriticalStock(conn, pedido.truck_id, movs.map(m => m.insumo_id))
}

/**
 * Detecta insumos que CRUZARAM o estoque mínimo e publica um único evento
 * `estoque.critico` (sem duplicar: usa insumo.alerta_enviado_em). Quando o
 * insumo volta acima do mínimo, o alerta é "rearmado".
 */
export async function checkCriticalStock(conn: PoolConnection, truckId: number, insumoIds: number[]) {
  const ids = [...new Set(insumoIds.map(Number))].filter(Boolean)
  if (!ids.length) return
  const rows = await query(conn, `SELECT * FROM insumo WHERE id IN (${ids.join(',')}) AND excluido_em IS NULL`)
  const critical = rows.filter(i => Number(i.estoque_minimo) > 0 && Number(i.quantidade_atual) <= Number(i.estoque_minimo))
  const rearm = rows.filter(i => i.alerta_enviado_em && Number(i.quantidade_atual) > Number(i.estoque_minimo))
  if (rearm.length) await execute(conn, `UPDATE insumo SET alerta_enviado_em = NULL WHERE id IN (${rearm.map(r => r.id).join(',')})`)
  const fresh = critical.filter(i => !i.alerta_enviado_em)
  if (!fresh.length) return
  await execute(conn, `UPDATE insumo SET alerta_enviado_em = UTC_TIMESTAMP() WHERE id IN (${fresh.map(r => r.id).join(',')})`)

  const truck = await queryOne(conn, `
    SELECT ft.id, ft.nome, ft.whatsapp, ft.telefone, ft.notif_estoque_baixo, u.nome AS gerente_nome, u.email AS gerente_email
      FROM food_truck ft JOIN usuario u ON u.id = ft.dono_id WHERE ft.id = :truckId`, { truckId })
  if (!truck) return
  await enqueueEvent(conn, 'estoque.critico', { tipo: 'food_truck', id: truckId, truckId }, {
    notificar: !!truck.notif_estoque_baixo,
    foodTruck: { id: String(truck.id), nome: truck.nome },
    gerente: { nome: truck.gerente_nome, email: truck.gerente_email, whatsapp: truck.whatsapp || truck.telefone || null },
    insumos: fresh.map(i => ({
      id: String(i.id), nome: i.nome, unidade: i.unidade_medida,
      quantidadeAtual: Number(i.quantidade_atual), estoqueMinimo: Number(i.estoque_minimo), estoqueMaximo: Number(i.estoque_maximo),
      sugestaoCompra: q3(Math.max(Number(i.estoque_maximo) - Number(i.quantidade_atual), 0)),
    })),
  })
}

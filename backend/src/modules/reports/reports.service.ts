import { pool, query, queryOne } from '../../db/pool.js'
import { PAYMENT_LABEL, type PaymentCode } from '../../utils/domain.js'

const SALE = `('NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO')`

/** Período padrão: últimos 30 dias. Datas em AAAA-MM-DD (UTC). */
function range(from?: string, to?: string) {
  const end = new Date(`${to ?? new Date().toISOString().slice(0, 10)}T23:59:59Z`)
  const start = from ? new Date(`${from}T00:00:00Z`) : new Date(end.getTime() - 30 * 86_400_000 + 1000)
  return { start, end }
}

export const reportsService = {
  /** Indicadores consolidados (todos consultados no banco). */
  async summary(truckId: number, from?: string, to?: string) {
    const { start, end } = range(from, to)
    const p = { truckId, start, end }
    const totals = await queryOne(pool, `
      SELECT COUNT(*) AS pedidos, COALESCE(SUM(valor_total),0) AS faturamento, COALESCE(AVG(valor_total),0) AS ticket,
             COALESCE(SUM(desconto),0) AS descontos,
             AVG(CASE WHEN pronto_em IS NOT NULL AND aceito_em IS NOT NULL THEN TIMESTAMPDIFF(SECOND, aceito_em, pronto_em) END) AS preparo_seg,
             AVG(CASE WHEN aceito_em IS NOT NULL THEN TIMESTAMPDIFF(SECOND, confirmado_em, aceito_em) END) AS aceite_seg
        FROM pedido WHERE truck_id = :truckId AND status IN ${SALE} AND confirmado_em BETWEEN :start AND :end`, p)
    const lost = await query(pool, `
      SELECT status, COUNT(*) AS n FROM pedido
       WHERE truck_id = :truckId AND status IN ('RECUSADO','CANCELADO') AND confirmado_em BETWEEN :start AND :end GROUP BY status`, p)
    const byPayment = await query(pool, `
      SELECT forma_pagamento, COUNT(*) AS pedidos, SUM(valor_total) AS faturamento
        FROM pedido WHERE truck_id = :truckId AND status IN ${SALE} AND confirmado_em BETWEEN :start AND :end
       GROUP BY forma_pagamento ORDER BY faturamento DESC`, p)
    const topProducts = await query(pool, `
      SELECT ip.produto_id, ip.nome_produto, SUM(ip.quantidade) AS quantidade, SUM(ip.subtotal) AS receita
        FROM item_pedido ip JOIN pedido pe ON pe.id = ip.pedido_id
       WHERE pe.truck_id = :truckId AND pe.status IN ${SALE} AND pe.confirmado_em BETWEEN :start AND :end
       GROUP BY ip.produto_id, ip.nome_produto ORDER BY quantidade DESC LIMIT 10`, p)
    const daily = await query(pool, `
      SELECT DATE(confirmado_em) AS dia, COUNT(*) AS pedidos, SUM(valor_total) AS faturamento
        FROM pedido WHERE truck_id = :truckId AND status IN ${SALE} AND confirmado_em BETWEEN :start AND :end
       GROUP BY DATE(confirmado_em) ORDER BY dia`, p)
    const stock = await queryOne(pool, `
      SELECT COUNT(*) AS itens,
             SUM(quantidade_atual <= estoque_minimo AND estoque_minimo > 0) AS criticos,
             SUM(estoque_maximo > 0 AND quantidade_atual < estoque_maximo * 0.5) AS para_repor
        FROM insumo WHERE truck_id = :truckId AND excluido_em IS NULL`, { truckId })
    const waste = await queryOne(pool, `
      SELECT COUNT(*) AS registros, COALESCE(SUM(valor_estimado),0) AS valor FROM descarte
       WHERE truck_id = :truckId AND criado_em BETWEEN :start AND :end`, p)
    const expiring = await queryOne(pool, `
      SELECT COUNT(*) AS n FROM lote WHERE truck_id = :truckId AND quantidade_restante > 0
         AND validade BETWEEN UTC_DATE() AND DATE_ADD(UTC_DATE(), INTERVAL 3 DAY)`, { truckId })

    return {
      period: { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) },
      revenue: Number(totals?.faturamento ?? 0),
      orders: Number(totals?.pedidos ?? 0),
      averageTicket: Math.round(Number(totals?.ticket ?? 0) * 100) / 100,
      discounts: Number(totals?.descontos ?? 0),
      avgPrepMinutes: totals?.preparo_seg ? Math.round(Number(totals.preparo_seg) / 6) / 10 : null,
      avgAcceptMinutes: totals?.aceite_seg ? Math.round(Number(totals.aceite_seg) / 6) / 10 : null,
      refusedOrders: Number(lost.find(l => l.status === 'RECUSADO')?.n ?? 0),
      cancelledOrders: Number(lost.find(l => l.status === 'CANCELADO')?.n ?? 0),
      byPaymentMethod: byPayment.map(r => ({ method: PAYMENT_LABEL[r.forma_pagamento as PaymentCode], orders: Number(r.pedidos), revenue: Number(r.faturamento) })),
      topProducts: topProducts.map(r => ({ productId: String(r.produto_id), name: r.nome_produto, quantity: Number(r.quantidade), revenue: Number(r.receita) })),
      daily: daily.map(r => ({ date: new Date(r.dia).toISOString().slice(0, 10), orders: Number(r.pedidos), revenue: Number(r.faturamento) })),
      inventory: {
        items: Number(stock?.itens ?? 0),
        critical: Number(stock?.criticos ?? 0),
        toRestock: Number(stock?.para_repor ?? 0),
        lotsExpiringIn3Days: Number(expiring?.n ?? 0),
        wasteRecords: Number(waste?.registros ?? 0),
        wasteValue: Number(waste?.valor ?? 0),
      },
    }
  },

  /** Clientes que já compraram no truck (aba Clientes). */
  async customers(truckId: number) {
    const rows = await query(pool, `
      SELECT pe.cliente_id, pe.cliente_nome, COUNT(*) AS pedidos, SUM(pe.valor_total) AS total, MAX(pe.confirmado_em) AS ultimo
        FROM pedido pe WHERE pe.truck_id = :truckId AND pe.status IN ${SALE}
       GROUP BY pe.cliente_id, pe.cliente_nome ORDER BY total DESC`, { truckId })
    // LGPD: e-mail/telefone do cliente não são expostos ao estabelecimento.
    return rows.map(r => ({ clientId: String(r.cliente_id), name: r.cliente_nome, orders: Number(r.pedidos), totalSpent: Number(r.total), lastOrderAt: new Date(r.ultimo).toISOString() }))
  },
}

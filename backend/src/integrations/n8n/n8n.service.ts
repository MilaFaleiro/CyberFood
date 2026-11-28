import { execute, pingDb, pool, query, queryOne } from '../../db/pool.js'
import { reportsService } from '../../modules/reports/reports.service.js'
import { inventoryService } from '../../modules/inventory/inventory.service.js'

/**
 * Endpoints consumidos pelo n8n. Cada um devolve SÓ o necessário para a
 * automação correspondente — o n8n nunca acessa o banco diretamente.
 */
export const n8nService = {
  /** Automação 4 — relatório diário por food truck (só quem ativou o relatório). */
  async dailyReports(date: string) {
    const trucks = await query(pool, `
      SELECT ft.id, ft.nome, ft.whatsapp, ft.telefone, u.nome AS gerente_nome, u.email AS gerente_email
        FROM food_truck ft JOIN usuario u ON u.id = ft.dono_id
       WHERE ft.excluido_em IS NULL AND ft.notif_relatorio_diario = TRUE AND u.ativo = TRUE`)
    const reports = []
    for (const t of trucks) {
      const s = await reportsService.summary(t.id, date, date)
      reports.push({
        foodTruck: { id: String(t.id), nome: t.nome },
        gerente: { nome: t.gerente_nome, email: t.gerente_email, whatsapp: t.whatsapp || t.telefone || null },
        data: date,
        faturamento: s.revenue,
        pedidos: s.orders,
        ticketMedio: s.averageTicket,
        tempoMedioPreparoMin: s.avgPrepMinutes,
        recusados: s.refusedOrders,
        cancelados: s.cancelledOrders,
        porFormaPagamento: s.byPaymentMethod,
        maisVendidos: s.topProducts.slice(0, 5),
        estoque: s.inventory,
      })
    }
    return { date, reports }
  },

  /** Automação 5 — lista consolidada de compras por food truck. */
  async restockSummaries() {
    const trucks = await query(pool, `
      SELECT DISTINCT ft.id, ft.nome, ft.whatsapp, ft.telefone, u.nome AS gerente_nome, u.email AS gerente_email
        FROM vw_estoque_alerta v JOIN food_truck ft ON ft.id = v.truck_id JOIN usuario u ON u.id = ft.dono_id
       WHERE ft.excluido_em IS NULL AND ft.notif_estoque_baixo = TRUE`)
    const out = []
    for (const t of trucks) {
      const items = await inventoryService.restockNeeds(t.id)
      if (!items.length) continue
      out.push({
        foodTruck: { id: String(t.id), nome: t.nome },
        gerente: { nome: t.gerente_nome, email: t.gerente_email, whatsapp: t.whatsapp || t.telefone || null },
        totalItens: items.length,
        criticos: items.filter(i => i.level === 'Crítico').length,
        itens: items,
      })
    }
    return { generatedAt: new Date().toISOString(), summaries: out }
  },

  /** Automação 7 — saúde da aplicação e das integrações. */
  async health() {
    const db = await pingDb()
    if (!db) return { status: 'down', database: false }
    const outbox = await query(pool, `SELECT status, COUNT(*) AS n, MIN(criado_em) AS mais_antigo FROM outbox_evento
                                      WHERE status <> 'ENVIADO' GROUP BY status`)
    const failed = await query(pool, `SELECT evento_id, tipo, tentativas, ultimo_erro, criado_em FROM outbox_evento
                                      WHERE status = 'FALHOU' ORDER BY id DESC LIMIT 20`)
    const refunds = await queryOne(pool, `SELECT COUNT(*) AS n FROM pagamento WHERE status = 'ESTORNO_PENDENTE'`)
    const stuckPayments = await queryOne(pool, `SELECT COUNT(*) AS n FROM pedido pe JOIN pagamento pg ON pg.pedido_id = pe.id
                                                WHERE pe.status = 'AGUARDANDO_PAGAMENTO' AND pg.expira_em < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)`)
    const pendingOld = outbox.find(o => o.status === 'PENDENTE')
    const backlogMinutes = pendingOld?.mais_antigo ? Math.round((Date.now() - new Date(pendingOld.mais_antigo).getTime()) / 60000) : 0
    const failedCount = Number(outbox.find(o => o.status === 'FALHOU')?.n ?? 0)
    const problems: string[] = []
    if (failedCount) problems.push(`${failedCount} evento(s) para o n8n falharam definitivamente`)
    if (backlogMinutes > 10) problems.push(`Fila de eventos parada há ${backlogMinutes} min`)
    if (Number(refunds?.n)) problems.push(`${refunds?.n} estorno(s) pendente(s) no gateway`)
    if (Number(stuckPayments?.n)) problems.push(`${stuckPayments?.n} pedido(s) com pagamento expirado sem tratamento`)
    return {
      status: problems.length ? 'degraded' : 'ok',
      database: true,
      problems,
      outbox: Object.fromEntries(outbox.map(o => [o.status, Number(o.n)])),
      failedEvents: failed.map(f => ({ eventId: f.evento_id, type: f.tipo, attempts: f.tentativas, error: f.ultimo_erro, createdAt: new Date(f.criado_em).toISOString() })),
      pendingRefunds: Number(refunds?.n ?? 0),
    }
  },

  /** Recoloca na fila eventos que falharam (nova tentativa controlada). */
  async retryFailedEvents(eventIds?: string[]) {
    const where = eventIds?.length ? `AND evento_id IN (${eventIds.map(() => '?').join(',')})` : ''
    const [res] = await pool.query(`UPDATE outbox_evento SET status = 'PENDENTE', tentativas = 0, proxima_tentativa_em = UTC_TIMESTAMP()
                                     WHERE status = 'FALHOU' ${where}`, eventIds ?? [])
    return { requeued: (res as any).affectedRows as number }
  },

  /** Limpeza de dados técnicos antigos (retenção). */
  async purgeOldTechnicalData(days = 30) {
    const a = await execute(pool, `DELETE FROM outbox_evento WHERE status = 'ENVIADO' AND enviado_em < DATE_SUB(UTC_TIMESTAMP(), INTERVAL :days DAY)`, { days })
    const b = await execute(pool, `DELETE FROM webhook_recebido WHERE recebido_em < DATE_SUB(UTC_TIMESTAMP(), INTERVAL :days DAY)`, { days })
    const c = await execute(pool, `DELETE FROM refresh_token WHERE expira_em < UTC_TIMESTAMP() OR revogado_em < DATE_SUB(UTC_TIMESTAMP(), INTERVAL :days DAY)`, { days })
    return { outbox: a.affectedRows, webhooks: b.affectedRows, refreshTokens: c.affectedRows }
  },
}

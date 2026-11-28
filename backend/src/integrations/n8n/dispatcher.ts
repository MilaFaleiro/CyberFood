import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { execute, pool, query, withTransaction } from '../../db/pool.js'
import { hmacSha256Hex } from '../../utils/crypto.js'

/** Caminho do webhook do n8n que recebe cada família de eventos. */
export const EVENT_ROUTES: Record<string, string> = {
  pedido: 'cyberfood-pedidos',
  estoque: 'cyberfood-estoque',
  cliente: 'cyberfood-contas',
  usuario: 'cyberfood-contas',
  food_truck: 'cyberfood-contas',
  pagamento: 'cyberfood-monitoramento',
}

export function routeFor(tipo: string): string {
  return EVENT_ROUTES[tipo.split('.')[0]] ?? 'cyberfood-monitoramento'
}

/** Backoff exponencial: 30s, 1min, 2min, 4min... até 1h. */
export const backoffSeconds = (attempt: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1))

type OutboxRow = { id: number; evento_id: string; tipo: string; payload: unknown; tentativas: number; criado_em: Date }

async function claimBatch(limit = 20): Promise<OutboxRow[]> {
  return withTransaction(async conn => {
    const rows = await query<OutboxRow>(conn, `
      SELECT id, evento_id, tipo, payload, tentativas, criado_em
        FROM outbox_evento
       WHERE status = 'PENDENTE' AND proxima_tentativa_em <= UTC_TIMESTAMP()
       ORDER BY id
       LIMIT ${Number(limit)}
       FOR UPDATE SKIP LOCKED`)
    if (rows.length) {
      await execute(conn, `UPDATE outbox_evento SET status = 'PROCESSANDO' WHERE id IN (${rows.map(r => Number(r.id)).join(',')})`)
    }
    return rows
  })
}

export async function deliver(row: OutboxRow): Promise<void> {
  const body = JSON.stringify({
    eventId: row.evento_id,
    type: row.tipo,
    occurredAt: new Date(row.criado_em).toISOString(),
    attempt: row.tentativas + 1,
    data: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
  })
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-CyberFood-Event': row.tipo,
    'X-CyberFood-Event-Id': row.evento_id,
    'X-CyberFood-Timestamp': timestamp,
  }
  if (env.N8N_WEBHOOK_TOKEN) headers['X-CyberFood-Token'] = env.N8N_WEBHOOK_TOKEN
  if (env.N8N_WEBHOOK_SECRET) headers['X-CyberFood-Signature'] = 'sha256=' + hmacSha256Hex(env.N8N_WEBHOOK_SECRET, `${timestamp}.${body}`)

  const url = `${env.N8N_WEBHOOK_BASE_URL.replace(/\/$/, '')}/${routeFor(row.tipo)}`
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`n8n respondeu HTTP ${res.status}`)
}

async function markSent(id: number) {
  await execute(pool, `UPDATE outbox_evento SET status = 'ENVIADO', enviado_em = UTC_TIMESTAMP(), ultimo_erro = NULL WHERE id = :id`, { id })
}

async function markFailure(row: OutboxRow, error: string) {
  const attempts = row.tentativas + 1
  const final = attempts >= env.OUTBOX_MAX_ATTEMPTS
  await execute(pool, `
    UPDATE outbox_evento
       SET tentativas = :attempts,
           status = :status,
           ultimo_erro = :error,
           proxima_tentativa_em = DATE_ADD(UTC_TIMESTAMP(), INTERVAL :delay SECOND)
     WHERE id = :id`, {
    id: row.id, attempts, status: final ? 'FALHOU' : 'PENDENTE', error: error.slice(0, 500), delay: backoffSeconds(attempts),
  })
  logger[final ? 'error' : 'warn']({ eventId: row.evento_id, tipo: row.tipo, attempts, error }, final
    ? 'Evento para o n8n falhou definitivamente (será exibido no monitoramento)'
    : 'Falha ao entregar evento ao n8n; nova tentativa agendada')
}

/** Libera eventos presos em PROCESSANDO (ex.: API reiniciou no meio do envio). */
async function releaseStuck() {
  await execute(pool, `
    UPDATE outbox_evento SET status = 'PENDENTE'
     WHERE status = 'PROCESSANDO' AND proxima_tentativa_em < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)`)
}

export async function dispatchOnce(): Promise<{ sent: number; failed: number }> {
  if (!env.N8N_WEBHOOK_BASE_URL) return { sent: 0, failed: 0 }
  await releaseStuck()
  const batch = await claimBatch()
  let sent = 0
  let failed = 0
  for (const row of batch) {
    try {
      await deliver(row)
      await markSent(row.id)
      sent++
    } catch (e) {
      await markFailure(row, e instanceof Error ? e.message : String(e))
      failed++
    }
  }
  return { sent, failed }
}

let timer: NodeJS.Timeout | null = null
let running = false

export function startDispatcher() {
  if (!env.OUTBOX_ENABLED) return
  if (!env.N8N_WEBHOOK_BASE_URL) {
    logger.warn('N8N_WEBHOOK_BASE_URL não configurada: eventos ficarão na outbox (status PENDENTE) até a configuração.')
  }
  timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      await dispatchOnce()
    } catch (e) {
      logger.error({ err: e }, 'Erro no despachante da outbox')
    } finally {
      running = false
    }
  }, env.OUTBOX_POLL_MS)
  timer.unref()
}

export function stopDispatcher() {
  if (timer) clearInterval(timer)
  timer = null
}

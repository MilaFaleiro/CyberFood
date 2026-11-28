import type { Db } from '../../db/pool.js'
import { execute, query } from '../../db/pool.js'
import type { AuditAction } from '../../utils/domain.js'

export async function addAudit(
  db: Db,
  entry: {
    truckId?: number | null
    usuarioId?: number | null
    acao: AuditAction
    descricao: string
    entidade?: string
    entidadeId?: string | number
    ip?: string
  },
) {
  await execute(db, `
    INSERT INTO log_auditoria (truck_id, usuario_id, acao, entidade, entidade_id, descricao, ip)
    VALUES (:truckId, :usuarioId, :acao, :entidade, :entidadeId, :descricao, :ip)`, {
    truckId: entry.truckId ?? null,
    usuarioId: entry.usuarioId ?? null,
    acao: entry.acao,
    entidade: entry.entidade ?? null,
    entidadeId: entry.entidadeId !== undefined ? String(entry.entidadeId) : null,
    descricao: entry.descricao.slice(0, 500),
    ip: entry.ip ?? null,
  })
}

export async function listAudit(db: Db, truckId: number, limit = 500) {
  const rows = await query(db, `
    SELECT id, truck_id, usuario_id, acao, descricao, criado_em
      FROM log_auditoria WHERE truck_id = :truckId
     ORDER BY criado_em DESC, id DESC LIMIT :limit`, { truckId, limit })
  return rows.map(r => ({
    id: String(r.id),
    foodTruckId: String(r.truck_id),
    action: r.acao,
    description: r.descricao,
    userId: r.usuario_id ? String(r.usuario_id) : '',
    createdAt: new Date(r.criado_em).toISOString(),
  }))
}

import crypto from 'node:crypto'
import type { Db } from '../../db/pool.js'
import { execute } from '../../db/pool.js'

/**
 * Tipos de evento publicados para o n8n. O nome define o workflow de destino
 * (ver EVENT_ROUTES no dispatcher) e o formato do payload está documentado em
 * docs/N8N.md.
 */
export type EventType =
  | 'cliente.cadastrado'
  | 'food_truck.cadastrado'
  | 'usuario.senha_reset_solicitado'
  | 'pedido.confirmado'
  | 'pedido.status_alterado'
  | 'pedido.pronto'
  | 'pedido.recusado'
  | 'pedido.cancelado'
  | 'pagamento.estorno_falhou'
  | 'estoque.critico'

/**
 * Outbox Pattern: o evento é gravado NA MESMA TRANSAÇÃO da operação de negócio.
 * Se a transação falhar, o evento não existe; se der certo, o despachante
 * garante a entrega ao n8n (com retentativas), mesmo que a API reinicie.
 */
export async function enqueueEvent(
  db: Db,
  tipo: EventType,
  agregado: { tipo: string; id: number | string; truckId?: number | null },
  payload: Record<string, unknown>,
): Promise<string> {
  const eventoId = crypto.randomUUID()
  await execute(db, `
    INSERT INTO outbox_evento (evento_id, tipo, agregado, agregado_id, truck_id, payload)
    VALUES (:eventoId, :tipo, :agregado, :agregadoId, :truckId, :payload)`, {
    eventoId,
    tipo,
    agregado: agregado.tipo,
    agregadoId: String(agregado.id),
    truckId: agregado.truckId ?? null,
    payload: JSON.stringify(payload),
  })
  return eventoId
}

/** Favoritos, avaliações e feedbacks (relacionamento com o cliente). */
import { execute, pool, query, queryOne, withTransaction } from '../../db/pool.js'
import { conflict, notFound, unprocessable } from '../../utils/errors.js'
import { toReviewDto } from '../shared/mappers.js'

export const favoritesService = {
  async list(clienteId: number) {
    const rows = await query(pool, `SELECT f.* FROM favorito f JOIN food_truck ft ON ft.id = f.truck_id AND ft.excluido_em IS NULL
                                     WHERE f.cliente_id = :clienteId ORDER BY f.criado_em DESC`, { clienteId })
    return rows.map(r => ({ clientId: String(r.cliente_id), foodTruckId: String(r.truck_id) }))
  },
  async add(clienteId: number, truckId: number) {
    const ft = await queryOne(pool, 'SELECT id FROM food_truck WHERE id = :truckId AND excluido_em IS NULL', { truckId })
    if (!ft) throw notFound('Food truck não encontrado.')
    await execute(pool, 'INSERT IGNORE INTO favorito (cliente_id, truck_id) VALUES (:clienteId, :truckId)', { clienteId, truckId })
    return this.list(clienteId)
  },
  async remove(clienteId: number, truckId: number) {
    await execute(pool, 'DELETE FROM favorito WHERE cliente_id = :clienteId AND truck_id = :truckId', { clienteId, truckId })
    return this.list(clienteId)
  },
}

export const reviewsService = {
  async listPublic(truckId?: number, limit = 500) {
    const rows = await query(pool, `
      SELECT a.* FROM avaliacao a JOIN food_truck ft ON ft.id = a.truck_id AND ft.excluido_em IS NULL
       ${truckId ? 'WHERE a.truck_id = :truckId' : ''}
       ORDER BY a.criado_em DESC LIMIT ${Number(limit)}`, { truckId })
    return rows.map(toReviewDto)
  },

  /** Só quem retirou o pedido pode avaliar, uma vez por pedido. Atualiza a média do truck. */
  async create(clienteId: number, pedidoId: number, rating: number, comment: string) {
    const review = await withTransaction(async conn => {
      const pedido = await queryOne(conn, 'SELECT * FROM pedido WHERE id = :pedidoId FOR UPDATE', { pedidoId })
      if (!pedido || pedido.cliente_id !== clienteId) throw notFound('Pedido não encontrado.')
      if (pedido.status !== 'RETIRADO') throw unprocessable('Você pode avaliar depois de retirar o pedido.')
      const exists = await queryOne(conn, 'SELECT id FROM avaliacao WHERE pedido_id = :pedidoId', { pedidoId })
      if (exists) throw conflict('Este pedido já foi avaliado.')
      const r = await execute(conn, `INSERT INTO avaliacao (truck_id, cliente_id, pedido_id, nota, comentario, cliente_nome)
                                     VALUES (:truckId, :clienteId, :pedidoId, :rating, :comment, :nome)`, {
        truckId: pedido.truck_id, clienteId, pedidoId, rating, comment: comment || null, nome: pedido.cliente_nome,
      })
      await execute(conn, `
        UPDATE food_truck ft JOIN (SELECT truck_id, ROUND(AVG(nota), 2) AS media, COUNT(*) AS total FROM avaliacao WHERE truck_id = :truckId GROUP BY truck_id) s
            ON s.truck_id = ft.id
           SET ft.nota_media = s.media, ft.total_avaliacoes = s.total`, { truckId: pedido.truck_id })
      return queryOne(conn, 'SELECT * FROM avaliacao WHERE id = :id', { id: r.insertId })
    })
    return toReviewDto(review)
  },
}

export const feedbackService = {
  async create(clienteId: number, input: { foodTruckId?: number | null; type: 'Reclamação' | 'Sugestão' | 'Elogio'; subject: string; message: string }) {
    const r = await execute(pool, `INSERT INTO feedback (cliente_id, truck_id, tipo, assunto, mensagem)
                                   VALUES (:clienteId, :truckId, :tipo, :assunto, :mensagem)`, {
      clienteId, truckId: input.foodTruckId ?? null, tipo: input.type, assunto: input.subject, mensagem: input.message,
    })
    return { id: String(r.insertId), clientId: String(clienteId), foodTruckId: input.foodTruckId ? String(input.foodTruckId) : undefined, type: input.type, subject: input.subject, message: input.message, createdAt: new Date().toISOString() }
  },
  async listMine(clienteId: number) {
    const rows = await query(pool, 'SELECT * FROM feedback WHERE cliente_id = :clienteId ORDER BY criado_em DESC', { clienteId })
    return rows.map(f => ({ id: String(f.id), clientId: String(f.cliente_id), foodTruckId: f.truck_id ? String(f.truck_id) : undefined, type: f.tipo, subject: f.assunto, message: f.mensagem, createdAt: new Date(f.criado_em).toISOString() }))
  },
  async listForTruck(truckId: number) {
    const rows = await query(pool, `SELECT f.*, u.nome AS cliente_nome FROM feedback f JOIN usuario u ON u.id = f.cliente_id
                                     WHERE f.truck_id = :truckId ORDER BY f.criado_em DESC`, { truckId })
    return rows.map(f => ({ id: String(f.id), clientName: f.cliente_nome, type: f.tipo, subject: f.assunto, message: f.mensagem, createdAt: new Date(f.criado_em).toISOString() }))
  },
}

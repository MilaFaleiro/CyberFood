import type { Db } from '../../db/pool.js'
import { query, queryOne } from '../../db/pool.js'
import { toOrderDto } from '../shared/mappers.js'

export const ordersRepository = {
  lock: (db: Db, id: number) => queryOne(db, 'SELECT * FROM pedido WHERE id = :id FOR UPDATE', { id }),
  find: (db: Db, id: number) => queryOne(db, 'SELECT * FROM pedido WHERE id = :id', { id }),
  payment: (db: Db, pedidoId: number, lock = false) =>
    queryOne(db, `SELECT * FROM pagamento WHERE pedido_id = :pedidoId ${lock ? 'FOR UPDATE' : ''}`, { pedidoId }),

  /** Carrega pedidos completos (itens, adicionais, pagamento) já no formato do frontend. */
  async hydrate(db: Db, orders: any[]) {
    if (!orders.length) return []
    const ids = orders.map(o => Number(o.id)).join(',')
    const [items, payments] = await Promise.all([
      query(db, `SELECT * FROM item_pedido WHERE pedido_id IN (${ids}) ORDER BY id`),
      query(db, `SELECT pedido_id, provedor, checkout_url, status FROM pagamento WHERE pedido_id IN (${ids})`),
    ])
    const itemIds = items.map(i => Number(i.id))
    const addons = itemIds.length ? await query(db, `SELECT * FROM item_pedido_adicional WHERE item_pedido_id IN (${itemIds.join(',')}) ORDER BY id`) : []
    return orders.map(o =>
      toOrderDto(o, items.filter(i => i.pedido_id === o.id), addons, payments.find(p => p.pedido_id === o.id) ?? null),
    )
  },

  listForClient: (db: Db, clienteId: number) =>
    query(db, 'SELECT * FROM pedido WHERE cliente_id = :clienteId ORDER BY criado_em DESC LIMIT 200', { clienteId }),

  /** Visão do truck: só pedidos que entraram na fila (pagos ou pagamento na retirada). */
  listForTruck: (db: Db, truckId: number, opts: { from?: string; status?: string }) =>
    query(db, `
      SELECT * FROM pedido
       WHERE truck_id = :truckId AND confirmado_em IS NOT NULL
         ${opts.from ? 'AND criado_em >= :from' : ''}
         ${opts.status ? 'AND status = :status' : ''}
       ORDER BY criado_em DESC LIMIT 2000`, { truckId, ...opts }),

  /** Dados mínimos para as notificações (LGPD: só o necessário para cada automação). */
  async eventPayload(db: Db, pedidoId: number, frontendUrl: string) {
    const row = await queryOne(db, `
      SELECT pe.*, u.email AS cliente_email, u.telefone AS cliente_telefone,
             ft.localizacao, ft.whatsapp, ft.telefone AS truck_telefone, ft.notif_novos_pedidos,
             dono.email AS gerente_email, dono.nome AS gerente_nome
        FROM pedido pe
        JOIN usuario u ON u.id = pe.cliente_id
        JOIN food_truck ft ON ft.id = pe.truck_id
        JOIN usuario dono ON dono.id = ft.dono_id
       WHERE pe.id = :pedidoId`, { pedidoId })
    const itens = await query(db, 'SELECT nome_produto, quantidade, subtotal FROM item_pedido WHERE pedido_id = :pedidoId ORDER BY id', { pedidoId })
    return {
      pedido: {
        id: String(row!.id),
        numero: `#${String(row!.id).padStart(6, '0').slice(-6)}`,
        status: row!.status,
        formaPagamento: row!.forma_pagamento,
        total: Number(row!.valor_total),
        observacoes: row!.observacoes ?? '',
        motivoRecusa: row!.motivo_recusa ?? null,
        itens: itens.map(i => ({ nome: i.nome_produto, quantidade: Number(i.quantidade), subtotal: Number(i.subtotal) })),
        acompanhamentoUrl: `${frontendUrl}/client/order/${row!.id}`,
      },
      cliente: { nome: row!.cliente_nome, email: row!.cliente_email, telefone: row!.cliente_telefone ?? null },
      foodTruck: {
        id: String(row!.truck_id),
        nome: row!.truck_nome,
        endereco: row!.localizacao ?? '',
        whatsapp: row!.whatsapp || row!.truck_telefone || null,
        gerenteEmail: row!.gerente_email,
        notificarNovosPedidos: !!row!.notif_novos_pedidos,
        painelUrl: `${frontendUrl}/manage/orders`,
      },
    }
  },
}

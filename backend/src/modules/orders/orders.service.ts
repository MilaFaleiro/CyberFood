import type { PoolConnection } from 'mysql2/promise'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { execute, pool, query, queryOne, withTransaction } from '../../db/pool.js'
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../utils/errors.js'
import {
  ONLINE_PAYMENTS, ORDER_STATUS_CODE, ORDER_STATUS_LABEL, ORDER_TRANSITIONS, PAYMENT_CODE,
  type OrderStatusCode, type OrderStatusLabel, type PaymentLabel, shortId,
} from '../../utils/domain.js'
import { applyDiscountCents, centsToDecimal, toCents } from '../../utils/money.js'
import { enqueueEvent, type EventType } from '../../integrations/n8n/outbox.js'
import { gatewayForTruck, supportsPayment } from '../../integrations/payments/index.js'
import type { PaymentLookup } from '../../integrations/payments/types.js'
import type { AuthUser } from '../../middlewares/auth.js'
import { addAudit } from '../shared/audit.js'
import { consumeForOrder, revertOrderConsumption } from '../inventory/stock.service.js'
import { ordersRepository as repo } from './orders.repository.js'

export type CreateOrderInput = {
  foodTruckId: number
  items: Array<{ productId: number; quantity: number; addonIds?: number[] }>
  notes?: string
  paymentMethod: PaymentLabel
  couponCode?: string
}

const EVENT_BY_STATUS: Partial<Record<OrderStatusCode, EventType>> = {
  ACEITO: 'pedido.status_alterado',
  PREPARANDO: 'pedido.status_alterado',
  PRONTO: 'pedido.pronto',
  RETIRADO: 'pedido.status_alterado',
  RECUSADO: 'pedido.recusado',
  CANCELADO: 'pedido.cancelado',
}

async function publishOrderEvent(conn: PoolConnection, tipo: EventType, pedidoId: number, truckId: number, extra: Record<string, unknown> = {}) {
  const payload = await repo.eventPayload(conn, pedidoId, env.FRONTEND_URL)
  await enqueueEvent(conn, tipo, { tipo: 'pedido', id: pedidoId, truckId }, { ...payload, ...extra })
}

async function history(conn: PoolConnection, pedidoId: number, from: string | null, to: string, usuarioId: number | null, obs?: string) {
  await execute(conn, `INSERT INTO pedido_status_historico (pedido_id, status_anterior, status_novo, usuario_id, observacao)
                       VALUES (:pedidoId, :from, :to, :usuarioId, :obs)`, { pedidoId, from, to, usuarioId, obs: obs ?? null })
}

/** Devolve usos de promoção/cupom quando o pedido não se concretiza. */
async function releaseUsage(conn: PoolConnection, pedidoId: number, cupomId: number | null) {
  await execute(conn, `UPDATE promocao pr JOIN item_pedido ip ON ip.promocao_id = pr.id
                          SET pr.usos = GREATEST(pr.usos - 1, 0) WHERE ip.pedido_id = :pedidoId`, { pedidoId })
  if (cupomId) await execute(conn, 'UPDATE cupom SET usos = GREATEST(usos - 1, 0) WHERE id = :cupomId', { cupomId })
}

/** Calcula os valores no servidor (o preço enviado pelo cliente nunca é confiável). */
async function priceOrder(conn: PoolConnection, truckId: number, input: CreateOrderInput) {
  const productIds = [...new Set(input.items.map(i => i.productId))]
  const products = await query(conn, `
    SELECT * FROM produto WHERE truck_id = :truckId AND excluido_em IS NULL AND id IN (${productIds.map(Number).join(',')})`, { truckId })
  const addonIds = [...new Set(input.items.flatMap(i => i.addonIds ?? []))]
  const addons = addonIds.length
    ? await query(conn, `SELECT * FROM produto_adicional WHERE excluido_em IS NULL AND id IN (${addonIds.map(Number).join(',')})`)
    : []
  const promos = await query(conn, `
    SELECT * FROM promocao WHERE truck_id = :truckId AND ativa = TRUE AND excluido_em IS NULL
       AND UTC_DATE() BETWEEN inicio AND fim ORDER BY criado_em DESC`, { truckId })

  let subtotalCents = 0
  const lines = input.items.map(item => {
    const p = products.find(x => x.id === item.productId)
    if (!p) throw unprocessable('Um dos produtos não existe mais neste cardápio. Atualize o carrinho.')
    if (!p.disponivel) throw unprocessable(`"${p.nome}" está indisponível no momento.`)
    const promo = promos.find(pr => pr.produto_id === p.id) ?? null
    const menuCents = toCents(p.preco)
    const baseCents = promo ? applyDiscountCents(menuCents, promo.tipo_desconto, promo.valor) : menuCents
    const chosen = (item.addonIds ?? []).map(id => {
      const a = addons.find(x => x.id === id && x.produto_id === p.id)
      if (!a || !a.disponivel) throw unprocessable(`Um adicional de "${p.nome}" está indisponível.`)
      return a
    })
    const finalCents = baseCents + chosen.reduce((s, a) => s + toCents(a.preco), 0)
    const lineCents = finalCents * item.quantity
    subtotalCents += lineCents
    return { product: p, promo, menuCents, baseCents, finalCents, lineCents, quantity: item.quantity, addons: chosen }
  })

  let discountCents = 0
  let coupon: any = null
  if (input.couponCode) {
    coupon = await queryOne(conn, 'SELECT * FROM cupom WHERE truck_id = :truckId AND codigo = :code FOR UPDATE', { truckId, code: input.couponCode.toUpperCase() })
    const today = new Date().toISOString().slice(0, 10)
    if (!coupon || !coupon.ativo) throw unprocessable('Cupom inválido.')
    if (coupon.validade && new Date(coupon.validade).toISOString().slice(0, 10) < today) throw unprocessable('Cupom expirado.')
    if (coupon.limite_usos !== null && coupon.usos >= coupon.limite_usos) throw unprocessable('Cupom esgotado.')
    if (subtotalCents < toCents(coupon.valor_minimo)) throw unprocessable(`Cupom válido para pedidos a partir de R$ ${Number(coupon.valor_minimo).toFixed(2)}.`)
    discountCents = subtotalCents - applyDiscountCents(subtotalCents, coupon.tipo_desconto, coupon.valor)
  }
  const totalCents = Math.max(0, subtotalCents - discountCents)
  if (totalCents <= 0) throw unprocessable('O valor do pedido precisa ser maior que zero.')
  return { lines, subtotalCents, discountCents, totalCents, coupon }
}

/** Estorna no gateway (fora da transação, pois é uma chamada externa). */
async function refundIfPaid(pedidoId: number) {
  const pg = await repo.payment(pool, pedidoId)
  if (!pg || pg.status !== 'ESTORNO_PENDENTE' || !pg.transacao_id) return
  const truck = await queryOne(pool, 'SELECT ft.* FROM food_truck ft JOIN pedido p ON p.truck_id = ft.id WHERE p.id = :pedidoId', { pedidoId })
  try {
    if (!truck || truck.gateway_provedor !== pg.provedor || truck.gateway_ambiente !== pg.ambiente) {
      throw new Error('A conta de pagamento do pedido deve estar conectada para estornar.')
    }
    await gatewayForTruck(truck).refund(pg.transacao_id, toCents(pg.valor), `cf-refund-${pedidoId}`)
    await withTransaction(async conn => {
      await execute(conn, `UPDATE pagamento SET status = 'ESTORNADO', ultimo_erro = NULL WHERE id = :id`, { id: pg.id })
      await execute(conn, `UPDATE pedido SET pagamento_status = 'ESTORNADO' WHERE id = :pedidoId`, { pedidoId })
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    logger.error({ pedidoId, err: msg }, 'Falha ao estornar pagamento')
    await withTransaction(async conn => {
      await execute(conn, 'UPDATE pagamento SET ultimo_erro = :msg WHERE id = :id', { id: pg.id, msg: msg.slice(0, 500) })
      await enqueueEvent(conn, 'pagamento.estorno_falhou', { tipo: 'pedido', id: pedidoId, truckId: truck?.id }, {
        pedidoId: String(pedidoId), foodTruck: truck?.nome, valor: Number(pg.valor), erro: msg.slice(0, 300),
      })
    })
  }
}

/**
 * Encerra o pedido (RECUSADO/CANCELADO): estorna estoque, devolve usos de
 * promoção/cupom e marca o pagamento para estorno se já estava aprovado.
 */
async function closeOrder(conn: PoolConnection, pedido: any, to: 'RECUSADO' | 'CANCELADO', userId: number | null, reason?: string) {
  await revertOrderConsumption(conn, pedido.id, userId)
  await releaseUsage(conn, pedido.id, pedido.cupom_id)
  let pagamentoStatus = pedido.pagamento_status
  if (pedido.pagamento_status === 'APROVADO') {
    pagamentoStatus = 'ESTORNO_PENDENTE'
    await execute(conn, `UPDATE pagamento SET status = 'ESTORNO_PENDENTE' WHERE pedido_id = :id`, { id: pedido.id })
  } else if (pedido.pagamento_status === 'PENDENTE') {
    pagamentoStatus = 'EXPIRADO'
    await execute(conn, `UPDATE pagamento SET status = 'EXPIRADO' WHERE pedido_id = :id AND status IN ('CRIADO','PENDENTE','RECUSADO')`, { id: pedido.id })
  }
  await execute(conn, `UPDATE pedido SET status = :to, motivo_recusa = :reason, pagamento_status = :ps WHERE id = :id`, {
    id: pedido.id, to, reason: reason ?? null, ps: pagamentoStatus,
  })
  return pagamentoStatus
}

export const ordersService = {
  async create(user: AuthUser, input: CreateOrderInput) {
    if (user.papel !== 'CLIENTE') throw forbidden('Apenas clientes podem fazer pedidos.')
    const truck = await queryOne(pool, 'SELECT * FROM food_truck WHERE id = :id AND excluido_em IS NULL', { id: input.foodTruckId })
    if (!truck) throw notFound('Food truck não encontrado.')
    if (!truck.aberto) throw conflict(`${truck.nome} está fechado no momento e não está recebendo pedidos.`)
    const payment = PAYMENT_CODE[input.paymentMethod]
    const accepts = await queryOne(pool, 'SELECT 1 AS ok FROM truck_forma_pagamento WHERE truck_id = :id AND forma = :payment', { id: truck.id, payment })
    if (!accepts || !supportsPayment(payment, truck.gateway_provedor)) throw unprocessable(`${truck.nome} não aceita ${input.paymentMethod}.`)
    const online = ONLINE_PAYMENTS.includes(payment)
    const gateway = online ? gatewayForTruck(truck) : null
    const client = await queryOne(pool, 'SELECT id, nome, email FROM usuario WHERE id = :id', { id: user.id })

    // A janela do Stripe deve ficar entre 30 minutos e 24 horas no momento da criação da sessão.
    const expiryMinutes = gateway?.provider === 'STRIPE'
      ? Math.min(Math.max(env.PAYMENT_EXPIRATION_MINUTES, 31), 1440)
      : env.PAYMENT_EXPIRATION_MINUTES
    const expiresAt = new Date(Date.now() + expiryMinutes * 60_000)
    const { pedidoId, priced } = await withTransaction(async conn => {
      const priced = await priceOrder(conn, truck.id, input)
      const r = await execute(conn, `
        INSERT INTO pedido (truck_id, cliente_id, status, forma_pagamento, pagamento_status, subtotal, desconto, taxa_servico, valor_total,
                            cupom_id, observacoes, truck_nome, cliente_nome, confirmado_em)
        VALUES (:truckId, :clienteId, :status, :forma, :ps, :subtotal, :desconto, 0, :total, :cupomId, :obs, :truckNome, :clienteNome, IF(:online, NULL, UTC_TIMESTAMP()))`, {
        truckId: truck.id, clienteId: user.id, status: online ? 'AGUARDANDO_PAGAMENTO' : 'NOVO', forma: payment,
        ps: online ? 'PENDENTE' : 'NAO_APLICAVEL', subtotal: centsToDecimal(priced.subtotalCents), desconto: centsToDecimal(priced.discountCents),
        total: centsToDecimal(priced.totalCents), cupomId: priced.coupon?.id ?? null, obs: input.notes?.trim() || null,
        truckNome: truck.nome, clienteNome: client!.nome, online,
      })
      const pedidoId = r.insertId
      for (const line of priced.lines) {
        const it = await execute(conn, `
          INSERT INTO item_pedido (pedido_id, produto_id, nome_produto, imagem_url, preco_cardapio, preco_unitario, preco_final_unitario, quantidade, subtotal, promocao_id)
          VALUES (:pedidoId, :produtoId, :nome, :img, :menu, :base, :final, :qtd, :sub, :promo)`, {
          pedidoId, produtoId: line.product.id, nome: line.product.nome, img: line.product.imagem_url, menu: centsToDecimal(line.menuCents),
          base: centsToDecimal(line.baseCents), final: centsToDecimal(line.finalCents), qtd: line.quantity, sub: centsToDecimal(line.lineCents),
          promo: line.promo?.id ?? null,
        })
        for (const a of line.addons) {
          await execute(conn, 'INSERT INTO item_pedido_adicional (item_pedido_id, adicional_id, nome, preco) VALUES (:item, :id, :nome, :preco)',
            { item: it.insertId, id: a.id, nome: a.nome, preco: a.preco })
        }
        if (line.promo) await execute(conn, 'UPDATE promocao SET usos = usos + 1 WHERE id = :id', { id: line.promo.id })
      }
      if (priced.coupon) await execute(conn, 'UPDATE cupom SET usos = usos + 1 WHERE id = :id', { id: priced.coupon.id })
      await history(conn, pedidoId, null, online ? 'AGUARDANDO_PAGAMENTO' : 'NOVO', user.id)
      if (online) {
        await execute(conn, `INSERT INTO pagamento (pedido_id, provedor, ambiente, status, valor, expira_em)
                             VALUES (:pedidoId, :provedor, :ambiente, 'CRIADO', :valor, :expira)`, {
          pedidoId, provedor: gateway!.provider, ambiente: truck.gateway_ambiente, valor: centsToDecimal(priced.totalCents), expira: expiresAt,
        })
      } else {
        await publishOrderEvent(conn, 'pedido.confirmado', pedidoId, truck.id)
      }
      return { pedidoId, priced }
    })

    let checkoutUrl: string | null = null
    if (online && gateway) {
      try {
        const chk = await gateway.createCheckout({
          orderId: pedidoId, truckId: truck.id, truckName: truck.nome, paymentMethod: payment, totalCents: priced.totalCents,
          discountCents: priced.discountCents,
          items: priced.lines.map(l => ({ id: String(l.product.id), title: l.product.nome, quantity: l.quantity, unitCents: l.finalCents })),
          customer: { name: client!.nome, email: client!.email },
          notificationUrl: `${env.PUBLIC_API_URL}/api/v1/payments/webhooks/${gateway.provider.toLowerCase()}/${truck.id}`,
          returnUrl: `${env.FRONTEND_URL}/client/order/${pedidoId}?pagamento=retorno`,
          expiresAt,
        })
        checkoutUrl = chk.checkoutUrl
        await execute(pool, `UPDATE pagamento SET status = 'PENDENTE', checkout_id = :cid, checkout_url = :url WHERE pedido_id = :pedidoId`,
          { cid: chk.checkoutId, url: chk.checkoutUrl, pedidoId })
      } catch (e) {
        // Sem página de pagamento não há como concluir: cancela e devolve os usos.
        await withTransaction(async conn => {
          const pedido = await repo.lock(conn, pedidoId)
          await closeOrder(conn, pedido, 'CANCELADO', null, 'Falha ao iniciar o pagamento')
          await execute(conn, `UPDATE pagamento SET status = 'FALHOU', ultimo_erro = :err WHERE pedido_id = :pedidoId`,
            { pedidoId, err: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
          await history(conn, pedidoId, 'AGUARDANDO_PAGAMENTO', 'CANCELADO', null, 'Falha ao criar checkout no gateway')
        })
        throw e
      }
    }
    const order = await this.get(pedidoId)
    return { order, checkoutUrl }
  },

  async get(id: number) {
    const row = await repo.find(pool, id)
    if (!row) throw notFound('Pedido não encontrado.')
    return (await repo.hydrate(pool, [row]))[0]
  },

  /** Cliente dono do pedido ou membro do truck. */
  async getForUser(user: AuthUser, id: number) {
    const row = await repo.find(pool, id)
    if (!row) throw notFound('Pedido não encontrado.')
    if (user.papel === 'CLIENTE') {
      if (row.cliente_id !== user.id) throw notFound('Pedido não encontrado.')
    } else {
      const member = await queryOne(pool, 'SELECT 1 AS ok FROM truck_membro WHERE truck_id = :t AND usuario_id = :u', { t: row.truck_id, u: user.id })
      if (!member) throw notFound('Pedido não encontrado.')
    }
    return (await repo.hydrate(pool, [row]))[0]
  },

  async listForClient(clienteId: number) {
    return repo.hydrate(pool, await repo.listForClient(pool, clienteId))
  },

  async listForTruck(truckId: number, opts: { from?: string; status?: OrderStatusLabel }) {
    const rows = await repo.listForTruck(pool, truckId, { from: opts.from, status: opts.status ? ORDER_STATUS_CODE[opts.status] : undefined })
    return repo.hydrate(pool, rows)
  },

  /** Fluxo operacional do food truck (aceitar, recusar, preparar, pronto, retirado, cancelar). */
  async updateStatus(truckId: number, user: AuthUser & { truckRole: 'GERENTE' | 'ATENDENTE' }, id: number, nextLabel: OrderStatusLabel, reason?: string) {
    const to = ORDER_STATUS_CODE[nextLabel]
    if (!to) throw badRequest('Status inválido.')
    let pagamentoStatus = ''
    await withTransaction(async conn => {
      const pedido = await repo.lock(conn, id)
      if (!pedido || pedido.truck_id !== truckId || !pedido.confirmado_em) throw notFound('Pedido não encontrado.')
      const from = pedido.status as OrderStatusCode
      if (from === to) return
      if (!ORDER_TRANSITIONS[from].includes(to)) {
        throw conflict(`Não é possível mudar de "${ORDER_STATUS_LABEL[from]}" para "${ORDER_STATUS_LABEL[to]}".`)
      }
      if ((to === 'RECUSADO' || to === 'CANCELADO') && !reason?.trim()) throw badRequest('Informe o motivo.')
      if (to === 'CANCELADO' && user.truckRole !== 'GERENTE') throw forbidden('Apenas o gerente pode cancelar um pedido já aceito.')

      if (to === 'ACEITO') await consumeForOrder(conn, id, user.id)  // pode lançar 409 (estoque insuficiente)
      if (to === 'RECUSADO' || to === 'CANCELADO') {
        pagamentoStatus = await closeOrder(conn, pedido, to, user.id, reason!.trim())
      } else {
        const stamp = { ACEITO: 'aceito_em', PRONTO: 'pronto_em', RETIRADO: 'retirado_em' }[to as string]
        await execute(conn, `UPDATE pedido SET status = :to ${stamp ? `, ${stamp} = UTC_TIMESTAMP()` : ''} WHERE id = :id`, { id, to })
      }
      await history(conn, id, from, to, user.id, reason)
      await addAudit(conn, {
        truckId, usuarioId: user.id, acao: 'Pedido atualizado', entidade: 'pedido', entidadeId: id,
        descricao: `Pedido #${shortId(id)} atualizado para "${ORDER_STATUS_LABEL[to]}".${reason ? ` Motivo: ${reason}` : ''}`,
      })
      const evt = EVENT_BY_STATUS[to]
      if (evt) await publishOrderEvent(conn, evt, id, truckId, { statusAnterior: from })
    }, user.id)
    if (pagamentoStatus === 'ESTORNO_PENDENTE') await refundIfPaid(id)
    return this.get(id)
  },

  /** O cliente pode desistir enquanto o truck ainda não aceitou. */
  async cancelByClient(user: AuthUser, id: number) {
    let pagamentoStatus = ''
    await withTransaction(async conn => {
      const pedido = await repo.lock(conn, id)
      if (!pedido || pedido.cliente_id !== user.id) throw notFound('Pedido não encontrado.')
      if (!['AGUARDANDO_PAGAMENTO', 'NOVO'].includes(pedido.status)) throw conflict('O pedido já foi aceito pelo food truck e não pode mais ser cancelado pelo app.')
      pagamentoStatus = await closeOrder(conn, pedido, 'CANCELADO', user.id, 'Cancelado pelo cliente')
      await history(conn, id, pedido.status, 'CANCELADO', user.id, 'Cancelado pelo cliente')
      if (pedido.confirmado_em) await publishOrderEvent(conn, 'pedido.cancelado', id, pedido.truck_id, { canceladoPor: 'cliente' })
    }, user.id)
    if (pagamentoStatus === 'ESTORNO_PENDENTE') await refundIfPaid(id)
    return this.get(id)
  },

  // ------------------------------------------------------------------
  // Pagamentos
  // ------------------------------------------------------------------

  /**
   * Aplica o resultado consultado no gateway (fonte da verdade). Idempotente:
   * notificações repetidas não confirmam o pedido duas vezes.
   */
  async applyPaymentResult(pedidoId: number, lookup: PaymentLookup, source: string) {
    let needsRefund = false
    await withTransaction(async conn => {
      const pedido = await repo.lock(conn, pedidoId)
      const pg = await repo.payment(conn, pedidoId, true)
      if (!pedido || !pg) return
      await execute(conn, 'UPDATE pagamento SET status_gateway = :sg, transacao_id = COALESCE(:tx, transacao_id) WHERE id = :id',
        { id: pg.id, sg: lookup.gatewayStatus, tx: lookup.transactionId || null })

      if (lookup.status === 'APROVADO') {
        if (lookup.amountCents !== toCents(pedido.valor_total)) {
          logger.error({ pedidoId, esperado: pedido.valor_total, recebido: lookup.amountCents / 100 }, 'Valor pago diverge do pedido')
          await execute(conn, `UPDATE pagamento SET ultimo_erro = 'Valor pago diverge do valor do pedido' WHERE id = :id`, { id: pg.id })
          return
        }
        if (pg.status === 'APROVADO' || pg.status === 'ESTORNADO' || pg.status === 'ESTORNO_PENDENTE') return // já processado
        if (pedido.status === 'AGUARDANDO_PAGAMENTO') {
          await execute(conn, `UPDATE pagamento SET status = 'APROVADO', aprovado_em = UTC_TIMESTAMP(), ultimo_erro = NULL WHERE id = :id`, { id: pg.id })
          await execute(conn, `UPDATE pedido SET status = 'NOVO', pagamento_status = 'APROVADO', confirmado_em = UTC_TIMESTAMP() WHERE id = :id`, { id: pedidoId })
          await history(conn, pedidoId, 'AGUARDANDO_PAGAMENTO', 'NOVO', null, `Pagamento aprovado (${source})`)
          await publishOrderEvent(conn, 'pedido.confirmado', pedidoId, pedido.truck_id)
        } else {
          // Pagou depois que o pedido expirou/foi cancelado: devolve o dinheiro.
          await execute(conn, `UPDATE pagamento SET status = 'ESTORNO_PENDENTE', aprovado_em = UTC_TIMESTAMP() WHERE id = :id`, { id: pg.id })
          await execute(conn, `UPDATE pedido SET pagamento_status = 'ESTORNO_PENDENTE' WHERE id = :id`, { id: pedidoId })
          needsRefund = true
        }
      } else if (lookup.status === 'RECUSADO') {
        if (pg.status === 'CRIADO' || pg.status === 'PENDENTE') {
          await execute(conn, `UPDATE pagamento SET status = 'RECUSADO' WHERE id = :id`, { id: pg.id })
        }
      } else if (lookup.status === 'ESTORNADO') {
        await execute(conn, `UPDATE pagamento SET status = 'ESTORNADO' WHERE id = :id`, { id: pg.id })
        await execute(conn, `UPDATE pedido SET pagamento_status = 'ESTORNADO' WHERE id = :id`, { id: pedidoId })
      }
    })
    if (needsRefund) await refundIfPaid(pedidoId)
  },

  /** Webhook do gateway de um food truck específico. */
  async handleWebhook(providerSlug: string, truckId: number, req: { headers: Record<string, any>; query: Record<string, unknown>; body: any; rawBody: string }) {
    const truck = await queryOne(pool, 'SELECT * FROM food_truck WHERE id = :truckId', { truckId })
    if (!truck || !truck.gateway_provedor || truck.gateway_provedor.toLowerCase() !== providerSlug) return { ignored: true }
    const gateway = gatewayForTruck(truck)
    if (!gateway.verifySignature(req)) throw forbidden('Assinatura da notificação inválida.')

    const dedupeKey = String(req.headers['x-request-id'] ?? '')
    if (dedupeKey) {
      const r = await execute(pool, 'INSERT IGNORE INTO webhook_recebido (provedor, chave) VALUES (:p, :k)', { p: truck.gateway_provedor, k: dedupeKey.slice(0, 190) })
      if (!r.affectedRows) return { duplicate: true }
    }
    const lookup = await gateway.lookupFromNotification({ query: req.query, body: req.body })
    if (!lookup?.orderId) return { ignored: true }
    const pedido = await repo.find(pool, lookup.orderId)
    if (!pedido || pedido.truck_id !== truckId) {
      logger.warn({ truckId, orderId: lookup.orderId }, 'Notificação de pagamento para pedido de outro estabelecimento')
      return { ignored: true }
    }
    if (gateway.provider === 'STRIPE') {
      const payment = await repo.payment(pool, lookup.orderId)
      if (payment?.provedor !== 'STRIPE' || payment.checkout_id !== req.body?.data?.object?.id) return { ignored: true }
    }
    await this.applyPaymentResult(lookup.orderId, lookup, 'webhook')
    return { processed: true }
  },

  /** Consulta ativa ao gateway quando o cliente volta do checkout (não depende do webhook). */
  async syncPayment(user: AuthUser, pedidoId: number) {
    const pedido = await repo.find(pool, pedidoId)
    if (!pedido || pedido.cliente_id !== user.id) throw notFound('Pedido não encontrado.')
    const pg = await repo.payment(pool, pedidoId)
    if (pg?.checkout_id && ['CRIADO', 'PENDENTE', 'RECUSADO'].includes(pg.status)) {
      const truck = await queryOne(pool, 'SELECT * FROM food_truck WHERE id = :id', { id: pedido.truck_id })
      try {
        const lookup = await gatewayForTruck(truck as any).lookupByCheckout(pg.checkout_id, pedidoId)
        if (lookup) await this.applyPaymentResult(pedidoId, { ...lookup, orderId: pedidoId }, 'retorno do checkout')
      } catch (e) {
        logger.warn({ pedidoId, err: e }, 'Não foi possível consultar o gateway no retorno do checkout')
      }
    }
    return this.get(pedidoId)
  },

  /** Job (disparado pelo n8n): cancela pedidos com pagamento não concluído no prazo. */
  async expirePendingPayments() {
    const rows = await query(pool, `
      SELECT pe.id, pe.truck_id, pg.checkout_id FROM pedido pe JOIN pagamento pg ON pg.pedido_id = pe.id
       WHERE pe.status = 'AGUARDANDO_PAGAMENTO' AND pg.expira_em < UTC_TIMESTAMP() LIMIT 200`)
    let expired = 0
    for (const r of rows) {
      // Última consulta antes de cancelar (o cliente pode ter pago no último minuto).
      const truck = await queryOne(pool, 'SELECT * FROM food_truck WHERE id = :id', { id: r.truck_id })
      try {
        if (r.checkout_id) {
          const lookup = await gatewayForTruck(truck as any).lookupByCheckout(r.checkout_id, r.id)
          if (lookup) await this.applyPaymentResult(r.id, { ...lookup, orderId: r.id }, 'conciliação')
        }
      } catch (e) {
        logger.warn({ pedidoId: r.id, err: e }, 'Conciliação falhou; o pedido será expirado mesmo assim')
      }
      await withTransaction(async conn => {
        const pedido = await repo.lock(conn, r.id)
        if (pedido?.status !== 'AGUARDANDO_PAGAMENTO') return
        await closeOrder(conn, pedido, 'CANCELADO', null, 'Pagamento não concluído no prazo')
        await history(conn, r.id, 'AGUARDANDO_PAGAMENTO', 'CANCELADO', null, 'Pagamento expirado')
        expired++
      })
    }
    return { checked: rows.length, expired }
  },

  /** Job: tenta novamente estornos que falharam. */
  async retryPendingRefunds() {
    const rows = await query(pool, `SELECT pedido_id FROM pagamento WHERE status = 'ESTORNO_PENDENTE' LIMIT 50`)
    for (const r of rows) await refundIfPaid(r.pedido_id)
    const left = await queryOne(pool, `SELECT COUNT(*) AS n FROM pagamento WHERE status = 'ESTORNO_PENDENTE'`)
    return { attempted: rows.length, stillPending: Number(left?.n ?? 0) }
  },

  /** Simulador (dev): registra a decisão e processa como se fosse um webhook. */
  async simulatorDecision(pedidoId: number, approve: boolean) {
    const pg = await repo.payment(pool, pedidoId)
    if (!pg || pg.provedor !== 'SIMULADOR') throw notFound('Pagamento simulado não encontrado.')
    await execute(pool, 'UPDATE pagamento SET status_gateway = :s WHERE id = :id', { id: pg.id, s: approve ? 'approved' : 'rejected' })
    await this.applyPaymentResult(pedidoId, {
      orderId: pedidoId, transactionId: `SIM-TX-${pedidoId}`, status: approve ? 'APROVADO' : 'RECUSADO',
      gatewayStatus: approve ? 'approved' : 'rejected', amountCents: toCents(pg.valor),
    }, 'simulador')
  },
}

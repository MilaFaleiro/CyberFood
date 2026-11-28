import bcrypt from 'bcryptjs'
import { env } from '../../config/env.js'
import { pool, query, queryOne, withTransaction, execute } from '../../db/pool.js'
import { encrypt } from '../../utils/crypto.js'
import { badRequest, conflict, notFound, unprocessable } from '../../utils/errors.js'
import { PAYMENT_CODE, type PaymentCode, type PaymentLabel } from '../../utils/domain.js'
import { supportsPayment } from '../../integrations/payments/index.js'
import { verifyStripeToken } from '../../integrations/payments/stripe.js'
import { gatewayFetch } from '../../integrations/payments/http.js'
import type { Provider } from '../../integrations/payments/types.js'
import { addAudit } from '../shared/audit.js'
import { toFoodTruckDto } from '../shared/mappers.js'
import { foodTrucksRepository as repo, type HoursInput } from './foodTrucks.repository.js'

async function hydrate(rows: any[], opts: { includePrivate?: boolean } = {}) {
  const ids = rows.map(r => r.id)
  const [hours, payments] = await Promise.all([repo.hoursFor(pool, ids), repo.paymentsFor(pool, ids)])
  return rows.map(r =>
    toFoodTruckDto(
      r,
      hours.filter(h => h.truck_id === r.id),
      payments.filter(p => p.truck_id === r.id).map(p => p.forma),
      opts,
    ),
  )
}

export const foodTrucksService = {
  async list() {
    return hydrate(await repo.listActive(pool))
  },

  async get(id: number, includePrivate = false) {
    const row = await repo.findById(pool, id)
    if (!row) throw notFound('Food truck não encontrado.')
    return (await hydrate([row], { includePrivate }))[0]
  },

  async update(truckId: number, userId: number, data: Record<string, any>) {
    const map: Record<string, string> = {
      name: 'nome', description: 'descricao', category: 'categoria', phone: 'telefone', whatsapp: 'whatsapp',
      location: 'localizacao', cep: 'cep', image: 'imagem_url', prepTime: 'tempo_preparo_label',
      latitude: 'latitude', longitude: 'longitude',
    }
    const fields: Record<string, unknown> = {}
    for (const [k, col] of Object.entries(map)) if (data[k] !== undefined) fields[col] = data[k] === '' && k === 'image' ? null : data[k]
    await withTransaction(async conn => {
      await repo.update(conn, truckId, fields)
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Informações do Food Truck atualizadas.' })
    }, userId)
    return this.get(truckId, true)
  },

  async setHours(truckId: number, userId: number, hours: HoursInput) {
    await withTransaction(async conn => {
      await repo.replaceHours(conn, truckId, hours)
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Horários de funcionamento atualizados.' })
    })
    return this.get(truckId, true)
  },

  async setPaymentMethods(truckId: number, userId: number, labels: PaymentLabel[]) {
    if (!labels.length) throw badRequest('Selecione ao menos uma forma de pagamento.')
    const truck = await repo.findById(pool, truckId)
    if (labels.some(label => !supportsPayment(PAYMENT_CODE[label], truck?.gateway_provedor))) {
      throw unprocessable('Escolha formas na retirada ou configure um provedor compatível com as formas online selecionadas.')
    }
    await withTransaction(async conn => {
      await repo.replacePayments(conn, truckId, labels)
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: `Formas de pagamento: ${labels.join(', ')}.` })
    })
    return this.get(truckId, true)
  },

  /**
   * Configura a conta do gateway (a "maquininha") do próprio food truck.
   * O token é validado no gateway antes de ser salvo e é guardado cifrado.
   */
  async setPaymentGateway(truckId: number, userId: number, input: {
    provider: Provider; environment: 'SANDBOX' | 'PRODUCAO'; accessToken?: string; webhookSecret?: string
  }) {
    if (input.provider === 'SIMULADOR' && !env.PAYMENT_FAKE_GATEWAY) throw unprocessable('Simulador indisponível neste ambiente.')
    const current = await repo.findById(pool, truckId)
    const changingProvider = current?.gateway_provedor !== input.provider
    if (input.provider !== 'SIMULADOR' && !input.accessToken && (changingProvider || !current?.gateway_token_cifrado)) {
      throw badRequest('Informe o Access Token do gateway.')
    }
    if (input.provider !== 'SIMULADOR' && current?.gateway_provedor === input.provider && current.gateway_ambiente !== input.environment && !input.accessToken) {
      throw badRequest('Informe a chave do novo ambiente.')
    }
    if (input.provider === 'STRIPE' && !input.webhookSecret && (changingProvider || !current?.gateway_segredo_webhook_cifrado || current.gateway_ambiente !== input.environment)) {
      throw badRequest('Informe o segredo de assinatura do webhook do Stripe.')
    }
    if (input.accessToken && input.provider !== 'SIMULADOR') await verifyGatewayToken(input.provider, input.environment, input.accessToken)

    const fields: Record<string, unknown> = { gateway_provedor: input.provider, gateway_ambiente: input.environment }
    if (input.provider === 'SIMULADOR') {
      fields.gateway_token_cifrado = null
      fields.gateway_segredo_webhook_cifrado = null
    } else {
      if (input.accessToken) fields.gateway_token_cifrado = encrypt(input.accessToken)
      if (changingProvider || input.webhookSecret !== undefined) fields.gateway_segredo_webhook_cifrado = input.webhookSecret ? encrypt(input.webhookSecret) : null
    }
    await withTransaction(async conn => {
      await repo.update(conn, truckId, fields)
      if (input.provider === 'STRIPE') {
        await execute(conn, "DELETE FROM truck_forma_pagamento WHERE truck_id = :truckId AND forma IN ('PIX', 'CARTAO_DEBITO')", { truckId })
        await ensurePickupWhenEmpty(conn, truckId)
      }
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: `Gateway de pagamento configurado (${input.provider}, ${input.environment}).` })
    })
    return {
      foodTruck: await this.get(truckId, true),
      webhookUrl: `${env.PUBLIC_API_URL}/api/v1/payments/webhooks/${input.provider.toLowerCase()}/${truckId}`,
    }
  },

  async removePaymentGateway(truckId: number, userId: number) {
    await withTransaction(async conn => {
      await repo.update(conn, truckId, { gateway_provedor: null, gateway_token_cifrado: null, gateway_segredo_webhook_cifrado: null })
      await execute(conn, `DELETE FROM truck_forma_pagamento WHERE truck_id = :truckId AND forma IN ('PIX', 'CARTAO_CREDITO', 'CARTAO_DEBITO')`, { truckId })
      await ensurePickupWhenEmpty(conn, truckId)
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Gateway de pagamento removido; pagamento online desativado.' })
    })
    return this.get(truckId, true)
  },

  async setNotifications(truckId: number, userId: number, n: { newOrders: boolean; lowStock: boolean; reviews: boolean; dailyReport: boolean }) {
    await repo.update(pool, truckId, {
      notif_novos_pedidos: n.newOrders, notif_estoque_baixo: n.lowStock, notif_avaliacoes: n.reviews, notif_relatorio_diario: n.dailyReport,
    })
    await addAudit(pool, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Preferências de notificação atualizadas.' })
    return this.get(truckId, true)
  },

  async setOpen(truckId: number, userId: number, isOpen: boolean) {
    await withTransaction(async conn => {
      await repo.update(conn, truckId, { aberto: isOpen })
      await addAudit(conn, {
        truckId, usuarioId: userId,
        acao: isOpen ? 'Food Truck aberto' : 'Food Truck fechado',
        descricao: isOpen ? 'Food Truck aberto para pedidos.' : 'Food Truck fechado para novos pedidos.',
      })
    })
    return this.get(truckId, true)
  },

  /** Troca de plano. A cobrança da assinatura do CyberFood fica fora do escopo atual. */
  async setPlan(truckId: number, userId: number, plan: string) {
    const plano = await queryOne(pool, 'SELECT * FROM plano WHERE codigo = :plan AND ativo = TRUE', { plan })
    if (!plano) throw badRequest('Plano inválido.')
    await withTransaction(async conn => {
      await execute(conn, `UPDATE assinatura SET status = 'ENCERRADA', fim_em = UTC_TIMESTAMP() WHERE truck_id = :truckId AND status = 'ATIVA'`, { truckId })
      await execute(conn, 'INSERT INTO assinatura (truck_id, plano_codigo, valor_mensal) VALUES (:truckId, :plan, :valor)', { truckId, plan, valor: plano.preco_mensal })
      await repo.update(conn, truckId, { plano_codigo: plan })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: `Plano de assinatura alterado para ${plan}.` })
    })
    return this.get(truckId, true)
  },

  async remove(truckId: number, userId: number, confirmName: string) {
    const truck = await repo.findById(pool, truckId)
    if (!truck) throw notFound()
    if (truck.nome !== confirmName) throw badRequest('Digite o nome exato do food truck para confirmar.')
    const active = await queryOne(pool, `SELECT COUNT(*) AS n FROM pedido WHERE truck_id = :truckId AND status IN ('AGUARDANDO_PAGAMENTO','NOVO','ACEITO','PREPARANDO','PRONTO')`, { truckId })
    if (Number(active?.n) > 0) throw conflict('Finalize ou recuse os pedidos em andamento antes de excluir o food truck.')
    await withTransaction(async conn => {
      // Exclusão lógica: pedidos e dados fiscais permanecem para histórico.
      await repo.update(conn, truckId, { excluido_em: new Date(), aberto: false, gateway_token_cifrado: null, gateway_segredo_webhook_cifrado: null })
      await execute(conn, `UPDATE usuario u JOIN truck_membro m ON m.usuario_id = u.id
                              SET u.ativo = FALSE WHERE m.truck_id = :truckId`, { truckId })
      await execute(conn, `UPDATE refresh_token r JOIN truck_membro m ON m.usuario_id = r.usuario_id
                              SET r.revogado_em = UTC_TIMESTAMP() WHERE m.truck_id = :truckId AND r.revogado_em IS NULL`, { truckId })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Food Truck excluído.' })
    })
  },

  // ---- Equipe (Atendente/Cozinha) ----
  async listStaff(truckId: number) {
    const rows = await query(pool, `
      SELECT u.id, u.nome, u.email, m.papel, m.criado_em FROM truck_membro m
        JOIN usuario u ON u.id = m.usuario_id WHERE m.truck_id = :truckId AND u.ativo = TRUE ORDER BY m.criado_em`, { truckId })
    return rows.map(r => ({ id: String(r.id), name: r.nome, email: r.email, role: r.papel === 'GERENTE' ? 'manager' : 'attendant', createdAt: new Date(r.criado_em).toISOString() }))
  },

  async addAttendant(truckId: number, userId: number, input: { name: string; email: string; password: string }) {
    if (await queryOne(pool, 'SELECT id FROM usuario WHERE email = :email', { email: input.email })) throw conflict('Este e-mail já está em uso.')
    const senhaHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS)
    await withTransaction(async conn => {
      const r = await execute(conn, `INSERT INTO usuario (nome, email, senha_hash, papel) VALUES (:nome, :email, :senhaHash, 'ATENDENTE')`,
        { nome: input.name, email: input.email, senhaHash })
      await repo.addMember(conn, truckId, r.insertId, 'ATENDENTE')
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Conta criada', descricao: `Atendente ${input.name} adicionado à equipe.` })
    })
    return this.listStaff(truckId)
  },

  async removeAttendant(truckId: number, userId: number, attendantId: number) {
    const m = await queryOne(pool, `SELECT papel FROM truck_membro WHERE truck_id = :truckId AND usuario_id = :attendantId`, { truckId, attendantId })
    if (!m || m.papel !== 'ATENDENTE') throw notFound('Atendente não encontrado.')
    await withTransaction(async conn => {
      await execute(conn, 'DELETE FROM truck_membro WHERE truck_id = :truckId AND usuario_id = :attendantId', { truckId, attendantId })
      await execute(conn, 'UPDATE usuario SET ativo = FALSE WHERE id = :attendantId', { attendantId })
      await execute(conn, 'UPDATE refresh_token SET revogado_em = UTC_TIMESTAMP() WHERE usuario_id = :attendantId AND revogado_em IS NULL', { attendantId })
      await addAudit(conn, { truckId, usuarioId: userId, acao: 'Configuração alterada', descricao: 'Atendente removido da equipe.' })
    })
    return this.listStaff(truckId)
  },

  /** Indica se o truck aceita a forma de pagamento. */
  async acceptsPayment(truckId: number, code: PaymentCode) {
    return !!(await queryOne(pool, 'SELECT 1 FROM truck_forma_pagamento WHERE truck_id = :truckId AND forma = :code', { truckId, code }))
  },
}

/** Faz uma chamada simples ao gateway para garantir que o token é válido antes de salvar. */
async function verifyGatewayToken(provider: Provider, environment: 'SANDBOX' | 'PRODUCAO', token: string) {
  if (env.NODE_ENV === 'test') return
  try {
    if (provider === 'STRIPE') {
      await verifyStripeToken(token, environment === 'PRODUCAO')
    } else if (provider === 'MERCADO_PAGO') {
      await gatewayFetch('Mercado Pago', 'https://api.mercadopago.com/users/me', { token })
    } else if (provider === 'PAGBANK') {
      const base = environment === 'SANDBOX' ? 'https://sandbox.api.pagseguro.com' : 'https://api.pagseguro.com'
      await gatewayFetch('PagBank', `${base}/public-keys`, { method: 'POST', token, body: { type: 'card' } })
    }
  } catch {
    throw unprocessable('Não foi possível validar o token no gateway. Confira se o Access Token e o ambiente (teste/produção) estão corretos.')
  }
}

async function ensurePickupWhenEmpty(db: import('../../db/pool.js').Db, truckId: number) {
  await execute(db, `INSERT INTO truck_forma_pagamento (truck_id, forma)
    SELECT :truckId, 'DINHEIRO' WHERE NOT EXISTS (
      SELECT 1 FROM truck_forma_pagamento WHERE truck_id = :truckId
    )`, { truckId })
}

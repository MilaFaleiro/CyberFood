import bcrypt from 'bcryptjs'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { pool, withTransaction } from '../../db/pool.js'
import { signAccessToken, type Papel } from '../../middlewares/auth.js'
import { randomToken, sha256 } from '../../utils/crypto.js'
import { conflict, forbidden, unauthorized, badRequest } from '../../utils/errors.js'
import type { PaymentLabel } from '../../utils/domain.js'
import { enqueueEvent } from '../../integrations/n8n/outbox.js'
import { addAudit } from '../shared/audit.js'
import { toUserDto } from '../shared/mappers.js'
import { DEFAULT_HOURS, foodTrucksRepository, type HoursInput } from '../foodTrucks/foodTrucks.repository.js'
import { authRepository as repo } from './auth.repository.js'

// Hash fixo usado quando o e-mail não existe: mantém o tempo de resposta
// parecido e evita enumeração de contas por timing.
const DUMMY_HASH = bcrypt.hashSync('cyberfood-dummy-password', 10)

async function issueSession(userId: number, papel: Papel) {
  const refreshToken = randomToken(48)
  await repo.insertRefresh(pool, userId, sha256(refreshToken), env.REFRESH_TOKEN_DAYS)
  const user = await repo.findById(pool, userId)
  const membership = await repo.membership(pool, userId)
  return {
    user: toUserDto(user, membership),
    accessToken: signAccessToken({ id: userId, papel }),
    refreshToken,
    expiresIn: env.JWT_EXPIRES_IN,
  }
}

export const authService = {
  async registerClient(input: { name: string; email: string; password: string; phone?: string }) {
    if (await repo.findByEmail(pool, input.email)) throw conflict('Este e-mail já está em uso.')
    const senhaHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS)
    const userId = await withTransaction(async conn => {
      const id = await repo.insertUser(conn, { nome: input.name, email: input.email, telefone: input.phone, senhaHash, papel: 'CLIENTE' })
      await addAudit(conn, { usuarioId: id, acao: 'Conta criada', descricao: `Conta de cliente criada (${input.email}).`, entidade: 'usuario', entidadeId: id })
      await enqueueEvent(conn, 'cliente.cadastrado', { tipo: 'usuario', id }, {
        cliente: { id: String(id), nome: input.name, email: input.email },
        loginUrl: `${env.FRONTEND_URL}/`,
      })
      return id
    })
    return issueSession(userId, 'CLIENTE')
  },

  async registerFoodTruck(input: {
    ownerName: string; email: string; password: string; phone?: string
    foodTruck: { name: string; cnpj: string; description?: string; category?: string; phone?: string; location?: string; image?: string; hours?: HoursInput; acceptedPayments?: PaymentLabel[] }
  }) {
    if (await repo.findByEmail(pool, input.email)) throw conflict('Este e-mail já está em uso.')
    if (await foodTrucksRepository.cnpjExists(pool, input.foodTruck.cnpj)) throw conflict('Este CNPJ já está cadastrado na plataforma.')
    const senhaHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS)

    const { userId } = await withTransaction(async conn => {
      const uid = await repo.insertUser(conn, { nome: input.ownerName, email: input.email, telefone: input.phone ?? input.foodTruck.phone, senhaHash, papel: 'GERENTE' })
      const ft = input.foodTruck
      const truckId = await foodTrucksRepository.insert(conn, {
        donoId: uid, nome: ft.name, cnpj: ft.cnpj, descricao: ft.description, categoria: ft.category,
        telefone: ft.phone, localizacao: ft.location, imagemUrl: ft.image,
      })
      await foodTrucksRepository.addMember(conn, truckId, uid, 'GERENTE')
      await foodTrucksRepository.replaceHours(conn, truckId, ft.hours ?? DEFAULT_HOURS)
      // Pagamento online só é habilitado depois de configurar o gateway do truck.
      await foodTrucksRepository.replacePayments(conn, truckId, ['Dinheiro na retirada'])
      await conn.query(`INSERT INTO assinatura (truck_id, plano_codigo, valor_mensal) VALUES (?, 'free', 0)`, [truckId])
      await addAudit(conn, { truckId, usuarioId: uid, acao: 'Food Truck criado', descricao: `Food Truck "${ft.name}" criado.`, entidade: 'food_truck', entidadeId: truckId })
      await enqueueEvent(conn, 'food_truck.cadastrado', { tipo: 'food_truck', id: truckId, truckId }, {
        foodTruck: { id: String(truckId), nome: ft.name },
        responsavel: { nome: input.ownerName, email: input.email },
        painelUrl: `${env.FRONTEND_URL}/manage`,
      })
      return { userId: uid, truckId }
    })
    return issueSession(userId, 'GERENTE')
  },

  async login(email: string, password: string, ip?: string) {
    const user = await repo.findByEmail(pool, email)
    const valid = await bcrypt.compare(password, user?.senha_hash ?? DUMMY_HASH)
    if (!user || !valid) {
      logger.warn({ email: email.replace(/^(.).*(@.*)$/, '$1***$2'), ip }, 'Tentativa de login inválida')
      throw unauthorized('E-mail ou senha incorretos.')
    }
    if (!user.ativo) throw forbidden('Conta desativada.')
    return issueSession(user.id, user.papel)
  },

  /** Rotação de refresh token: o token usado é revogado e um novo é emitido. */
  async refresh(refreshToken: string) {
    const result = await withTransaction(async conn => {
      const row = await repo.findRefresh(conn, sha256(refreshToken))
      if (!row) throw unauthorized('Sessão inválida.')
      if (row.revogado_em) return { reused: true as const, usuarioId: row.usuario_id }
      if (new Date(row.expira_em) < new Date()) throw unauthorized('Sessão expirada.')
      await repo.revokeRefresh(conn, row.id)
      const user = await repo.findById(conn, row.usuario_id)
      if (!user || !user.ativo) throw unauthorized('Sessão inválida.')
      return { reused: false as const, user }
    })
    if (result.reused) {
      // Reuso de token já rotacionado = possível roubo: derruba todas as sessões.
      await repo.revokeAllRefresh(pool, result.usuarioId)
      logger.warn({ userId: result.usuarioId }, 'Reuso de refresh token detectado; sessões revogadas')
      throw unauthorized('Sessão inválida.')
    }
    return issueSession(result.user.id, result.user.papel)
  },

  async logout(refreshToken?: string) {
    if (!refreshToken) return
    const row = await withTransaction(conn => repo.findRefresh(conn, sha256(refreshToken)))
    if (row) await repo.revokeRefresh(pool, row.id)
  },

  async me(userId: number) {
    const user = await repo.findById(pool, userId)
    if (!user) throw unauthorized()
    return toUserDto(user, await repo.membership(pool, userId))
  },

  async updateProfile(userId: number, data: { name: string; phone?: string }) {
    await repo.updateProfile(pool, userId, { nome: data.name, telefone: data.phone || null })
    return this.me(userId)
  },

  async changePassword(userId: number, current: string, next: string) {
    const user = await repo.findById(pool, userId)
    if (!user || !(await bcrypt.compare(current, user.senha_hash))) throw badRequest('Senha atual incorreta.')
    await withTransaction(async conn => {
      await repo.updatePassword(conn, userId, await bcrypt.hash(next, env.BCRYPT_ROUNDS))
      await repo.revokeAllRefresh(conn, userId)
    })
  },

  /** Sempre responde igual, exista ou não a conta (evita enumeração). */
  async forgotPassword(email: string) {
    const user = await repo.findByEmail(pool, email)
    if (!user || !user.ativo) return
    const token = randomToken(32)
    await withTransaction(async conn => {
      await repo.insertReset(conn, user.id, sha256(token), env.PASSWORD_RESET_MINUTES)
      await enqueueEvent(conn, 'usuario.senha_reset_solicitado', { tipo: 'usuario', id: user.id }, {
        usuario: { nome: user.nome, email: user.email },
        resetUrl: `${env.FRONTEND_URL}/reset-password?token=${token}`,
        expiraEmMinutos: env.PASSWORD_RESET_MINUTES,
      })
    })
  },

  async resetPassword(token: string, newPassword: string) {
    await withTransaction(async conn => {
      const row = await repo.findValidReset(conn, sha256(token))
      if (!row) throw badRequest('Link de recuperação inválido ou expirado.')
      await repo.updatePassword(conn, row.usuario_id, await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS))
      await repo.markResetUsed(conn, row.id)
      await repo.revokeAllRefresh(conn, row.usuario_id)
    })
  },

  async deleteAccount(userId: number, papel: Papel, password: string) {
    if (papel !== 'CLIENTE') throw forbidden('Contas de food truck são encerradas em Configurações > Excluir food truck.')
    const user = await repo.findById(pool, userId)
    if (!user || !(await bcrypt.compare(password, user.senha_hash))) throw badRequest('Senha incorreta.')
    await withTransaction(conn => repo.anonymize(conn, userId))
  },
}

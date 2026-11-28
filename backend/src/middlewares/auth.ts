import type { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { pool, queryOne } from '../db/pool.js'
import { forbidden, unauthorized, notFound } from '../utils/errors.js'

export type Papel = 'CLIENTE' | 'GERENTE' | 'ATENDENTE'
export type AuthUser = { id: number; papel: Papel }
export type TruckAccess = { id: number; nome: string; papel: 'GERENTE' | 'ATENDENTE'; plano: string }

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser
      truck?: TruckAccess
      requestId?: string
    }
  }
}

type JwtPayload = { sub: string; papel: Papel }

export function signAccessToken(user: AuthUser): string {
  return jwt.sign({ papel: user.papel }, env.JWT_SECRET, {
    subject: String(user.id),
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    issuer: 'cyberfood-api',
    audience: 'cyberfood-web',
    algorithm: 'HS256',
  })
}

function readUser(req: Request): AuthUser | null {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return null
  try {
    const payload = jwt.verify(header.slice(7), env.JWT_SECRET, {
      issuer: 'cyberfood-api',
      audience: 'cyberfood-web',
      algorithms: ['HS256'],
    }) as unknown as JwtPayload
    return { id: Number(payload.sub), papel: payload.papel }
  } catch {
    throw unauthorized('Sessão expirada ou inválida.')
  }
}

/** Exige um JWT válido. */
export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const user = readUser(req)
  if (!user) return next(unauthorized())
  req.user = user
  next()
}

/** Lê o JWT se existir (rotas públicas que se adaptam ao usuário). */
export function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const user = readUser(req)
    if (user) req.user = user
    next()
  } catch (e) {
    next(e)
  }
}

/** RBAC por papel global. */
export function requireRole(...papeis: Papel[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized())
    if (!papeis.includes(req.user.papel)) return next(forbidden())
    next()
  }
}

/**
 * Isolamento por estabelecimento: o usuário precisa ser membro do food truck
 * do parâmetro :truckId, com um dos papéis informados.
 */
export function requireTruckAccess(...papeis: Array<'GERENTE' | 'ATENDENTE'>) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.user) throw unauthorized()
      const truckId = Number(req.params.truckId)
      if (!Number.isInteger(truckId) || truckId <= 0) throw notFound('Food truck não encontrado.')
      const row = await queryOne(pool, `
        SELECT ft.id, ft.nome, ft.plano_codigo, m.papel
          FROM truck_membro m
          JOIN food_truck ft ON ft.id = m.truck_id AND ft.excluido_em IS NULL
         WHERE m.truck_id = :truckId AND m.usuario_id = :userId`, { truckId, userId: req.user.id })
      if (!row) throw forbidden('Você não tem acesso a este food truck.')
      if (!papeis.includes(row.papel)) throw forbidden('Seu perfil não permite esta ação.')
      req.truck = { id: row.id, nome: row.nome, papel: row.papel, plano: row.plano_codigo }
      next()
    } catch (e) {
      next(e)
    }
  }
}

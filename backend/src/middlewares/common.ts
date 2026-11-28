import crypto from 'node:crypto'
import type { NextFunction, Request, Response, RequestHandler } from 'express'
import { ZodError, type ZodType } from 'zod'
import { env } from '../config/env.js'
import { logger } from '../config/logger.js'
import { AppError, unauthorized, forbidden } from '../utils/errors.js'
import { safeEqual } from '../utils/crypto.js'

export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers['x-request-id']
  req.requestId = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID()
  res.setHeader('X-Request-Id', req.requestId)
  next()
}

/** Envolve handlers async para que erros cheguem ao errorHandler. */
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next)
  }

type Schemas = { body?: ZodType; query?: ZodType; params?: ZodType }

/** Valida e normaliza body/query/params com Zod. */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params) as Request['params']
      if (schemas.query) Object.defineProperty(req, 'query', { value: schemas.query.parse(req.query), writable: true })
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {})
      next()
    } catch (e) {
      next(e)
    }
  }
}

/** Resposta padronizada de sucesso. */
export const ok = (res: Response, data: unknown, status = 200) => res.status(status).json({ data })

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `Rota não encontrada: ${req.method} ${req.path}` } })
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues[0]?.message ?? 'Dados inválidos.',
        details: err.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
      },
    })
  }
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error({ err, requestId: req.requestId }, err.message)
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } })
  }
  const anyErr = err as { type?: string; status?: number; code?: string; sqlState?: string }
  if (anyErr?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'JSON inválido.' } })
  }
  if (anyErr?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Requisição muito grande.' } })
  }
  if (anyErr?.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'Registro duplicado.' } })
  }
  if (anyErr?.sqlState === '45000' || anyErr?.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    return res.status(409).json({ error: { code: 'INTEGRITY', message: 'Operação viola uma regra de integridade dos dados.' } })
  }
  logger.error({ err, requestId: req.requestId, path: req.path }, 'Erro não tratado')
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Erro interno. Tente novamente.',
      ...(env.NODE_ENV !== 'production' && err instanceof Error ? { details: err.message } : {}),
    },
  })
}

/**
 * Autenticação das rotas consumidas pelo n8n: chave no header X-Integration-Key
 * e (opcional) lista de IPs permitidos.
 */
export function integrationAuth(req: Request, _res: Response, next: NextFunction) {
  if (!env.N8N_API_KEY) return next(forbidden('Integração com n8n não configurada.'))
  const key = req.headers['x-integration-key']
  if (typeof key !== 'string' || !safeEqual(key, env.N8N_API_KEY)) return next(unauthorized('Chave de integração inválida.'))
  const allowed = env.N8N_ALLOWED_IPS.split(',').map(s => s.trim()).filter(Boolean)
  if (allowed.length > 0 && !allowed.includes(req.ip ?? '')) return next(forbidden('Origem não autorizada.'))
  next()
}

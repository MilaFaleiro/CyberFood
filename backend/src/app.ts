import express, { type Request } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { pinoHttp } from 'pino-http'
import { corsOrigins, env } from './config/env.js'
import { logger } from './config/logger.js'
import { pingDb } from './db/pool.js'
import { errorHandler, notFoundHandler, requestId } from './middlewares/common.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { publicRoutes } from './modules/public.routes.js'
import { clientRoutes } from './modules/client.routes.js'
import { manageRoutes } from './modules/manage.routes.js'
import { paymentsRoutes } from './modules/payments.routes.js'
import { n8nRoutes } from './integrations/n8n/n8n.routes.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  if (env.TRUST_PROXY) app.set('trust proxy', 1) // atrás do proxy do Railway / Nginx

  app.use(requestId)
  app.use(pinoHttp({
    logger,
    genReqId: req => (req as Request).requestId ?? '',
    autoLogging: { ignore: req => req.url === '/health' },
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    serializers: { req: r => ({ method: r.method, url: r.url, id: r.id }), res: r => ({ statusCode: r.statusCode }) },
  }))
  app.use(helmet())
  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || corsOrigins.includes(origin)),
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    maxAge: 600,
  }))
  // Guarda o corpo bruto (validação de assinatura dos webhooks)
  app.use(express.json({ limit: '200kb', verify: (req, _res, buf) => { (req as any).rawBody = buf.toString('utf8') } }))
  app.use(express.urlencoded({ extended: false, limit: '20kb' }))

  // Limite geral por IP (proteção contra abuso)
  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: env.NODE_ENV === 'test' ? 10_000 : 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Muitas requisições. Aguarde um instante.' } },
  }))

  app.get('/health', async (_req, res) => {
    const db = await pingDb()
    res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'down', database: db, uptime: Math.round(process.uptime()) })
  })

  const api = express.Router()
  api.use('/auth', authRoutes)
  api.use('/payments', paymentsRoutes)
  api.use('/integrations/n8n', n8nRoutes)
  api.use(publicRoutes)
  api.use(manageRoutes)
  api.use(clientRoutes)
  app.use('/api/v1', api)

  app.use(notFoundHandler)
  app.use(errorHandler)
  return app
}

import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler, integrationAuth, ok, validate } from '../../middlewares/common.js'
import { ordersService } from '../../modules/orders/orders.service.js'
import { dispatchOnce } from './dispatcher.js'
import { n8nService } from './n8n.service.js'

/**
 * API interna para o n8n (header X-Integration-Key).
 * O n8n orquestra; as regras de negócio continuam aqui no backend.
 */
export const n8nRoutes = Router()
n8nRoutes.use(integrationAuth)

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)

n8nRoutes.get('/reports/daily', validate({ query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) }),
  asyncHandler(async (req, res) => ok(res, await n8nService.dailyReports((req.query as any).date ?? yesterday()))))

n8nRoutes.get('/restock/summary', asyncHandler(async (_req, res) => ok(res, await n8nService.restockSummaries())))

n8nRoutes.get('/health', asyncHandler(async (_req, res) => ok(res, await n8nService.health())))

n8nRoutes.post('/jobs/expire-pending-payments', asyncHandler(async (_req, res) => ok(res, await ordersService.expirePendingPayments())))

n8nRoutes.post('/jobs/retry-refunds', asyncHandler(async (_req, res) => ok(res, await ordersService.retryPendingRefunds())))

n8nRoutes.post('/jobs/retry-failed-events', validate({ body: z.object({ eventIds: z.array(z.string().uuid()).max(100).optional() }) }),
  asyncHandler(async (req, res) => {
    const r = await n8nService.retryFailedEvents(req.body.eventIds)
    const flushed = await dispatchOnce()
    ok(res, { ...r, ...flushed })
  }))

n8nRoutes.post('/jobs/purge', validate({ body: z.object({ days: z.coerce.number().int().min(7).max(365).default(30) }) }),
  asyncHandler(async (req, res) => ok(res, await n8nService.purgeOldTechnicalData(req.body.days))))

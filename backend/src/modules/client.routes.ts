import { Router } from 'express'
import { z } from 'zod'
import { authenticate, requireRole } from '../middlewares/auth.js'
import { asyncHandler, ok, validate } from '../middlewares/common.js'
import { idParam, idParams, paymentLabel } from './shared/schemas.js'
import { ordersService } from './orders/orders.service.js'
import { favoritesService, feedbackService, reviewsService } from './engagement/engagement.service.js'

/** Rotas do cliente autenticado. */
export const clientRoutes = Router()
clientRoutes.use(['/orders', '/me', '/feedback'], authenticate)

const createOrder = z.object({
  foodTruckId: idParam,
  items: z.array(z.object({
    productId: idParam,
    quantity: z.coerce.number().int().min(1).max(50),
    addonIds: z.array(idParam).max(20).optional(),
  })).min(1, 'O carrinho está vazio.').max(50),
  notes: z.string().trim().max(500).optional(),
  paymentMethod: paymentLabel,
  couponCode: z.string().trim().max(30).optional(),
})

// ---- Pedidos ----
clientRoutes.post('/orders', requireRole('CLIENTE'), validate({ body: createOrder }),
  asyncHandler(async (req, res) => ok(res, await ordersService.create(req.user!, req.body), 201)))

clientRoutes.get('/me/orders', requireRole('CLIENTE'),
  asyncHandler(async (req, res) => ok(res, await ordersService.listForClient(req.user!.id))))

clientRoutes.get('/orders/:id', validate({ params: idParams }),
  asyncHandler(async (req, res) => ok(res, await ordersService.getForUser(req.user!, Number(req.params.id)))))

clientRoutes.post('/orders/:id/cancel', requireRole('CLIENTE'), validate({ params: idParams }),
  asyncHandler(async (req, res) => ok(res, await ordersService.cancelByClient(req.user!, Number(req.params.id)))))

// Retorno do checkout: consulta o gateway imediatamente (não espera o webhook).
clientRoutes.post('/orders/:id/payment/sync', requireRole('CLIENTE'), validate({ params: idParams }),
  asyncHandler(async (req, res) => ok(res, await ordersService.syncPayment(req.user!, Number(req.params.id)))))

clientRoutes.post('/orders/:id/review', requireRole('CLIENTE'),
  validate({ params: idParams, body: z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional().default('') }) }),
  asyncHandler(async (req, res) => ok(res, await reviewsService.create(req.user!.id, Number(req.params.id), req.body.rating, req.body.comment), 201)))

// ---- Favoritos ----
clientRoutes.get('/me/favorites', requireRole('CLIENTE'),
  asyncHandler(async (req, res) => ok(res, await favoritesService.list(req.user!.id))))
clientRoutes.put('/me/favorites/:id', requireRole('CLIENTE'), validate({ params: idParams }),
  asyncHandler(async (req, res) => ok(res, await favoritesService.add(req.user!.id, Number(req.params.id)))))
clientRoutes.delete('/me/favorites/:id', requireRole('CLIENTE'), validate({ params: idParams }),
  asyncHandler(async (req, res) => ok(res, await favoritesService.remove(req.user!.id, Number(req.params.id)))))

// ---- Feedback ----
clientRoutes.get('/me/feedback', requireRole('CLIENTE'),
  asyncHandler(async (req, res) => ok(res, await feedbackService.listMine(req.user!.id))))
clientRoutes.post('/feedback', requireRole('CLIENTE'), validate({
  body: z.object({
    foodTruckId: idParam.optional().nullable(),
    type: z.enum(['Reclamação', 'Sugestão', 'Elogio']),
    subject: z.string().trim().min(3).max(150),
    message: z.string().trim().min(5).max(5000),
  }),
}), asyncHandler(async (req, res) => ok(res, await feedbackService.create(req.user!.id, req.body), 201)))

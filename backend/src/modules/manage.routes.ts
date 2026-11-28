import { Router, type Request } from 'express'
import { z } from 'zod'
import { authenticate, requireTruckAccess } from '../middlewares/auth.js'
import { asyncHandler, ok, validate } from '../middlewares/common.js'
import { ORDER_STATUS_LABEL, INVENTORY_CATEGORIES, PLAN_CODES } from '../utils/domain.js'
import {
  dateOnly, email, idParam, money, operatingHours, password, paymentLabel, phone, quantity, truckItemParams, truckParams, url,
} from './shared/schemas.js'
import { listAudit } from './shared/audit.js'
import { pool } from '../db/pool.js'
import { foodTrucksService } from './foodTrucks/foodTrucks.service.js'
import { productsService } from './products/products.service.js'
import { inventoryService } from './inventory/inventory.service.js'
import { ordersService } from './orders/orders.service.js'
import { couponsService, promotionsService } from './promotions/promotions.service.js'
import { feedbackService } from './engagement/engagement.service.js'
import { reportsService } from './reports/reports.service.js'

/**
 * Painel do food truck: /manage/food-trucks/:truckId/...
 * Isolamento por estabelecimento + RBAC (GERENTE x ATENDENTE) em cada rota.
 */
export const manageRoutes = Router({ mergeParams: true })
manageRoutes.use('/manage', authenticate)

const manager = requireTruckAccess('GERENTE')
const staff = requireTruckAccess('GERENTE', 'ATENDENTE')
const T = (req: Request) => Number(req.params.truckId)
const U = (req: Request) => req.user!.id
const ID = (req: Request) => Number(req.params.id)
const base = '/manage/food-trucks/:truckId'

// ---------------- Food truck ----------------
manageRoutes.get(base, staff, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.get(T(req), true))))

manageRoutes.patch(base, manager, validate({
  params: truckParams,
  body: z.object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    category: z.string().trim().max(60).optional(),
    phone: phone.optional(),
    whatsapp: phone.optional(),
    location: z.string().trim().max(255).optional(),
    cep: z.string().regex(/^\d{5}-?\d{3}$/).transform(v => v.replace(/\D/g, '')).optional().or(z.literal('')),
    image: url.optional(),
    prepTime: z.string().trim().max(30).optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
  }),
}), asyncHandler(async (req, res) => ok(res, await foodTrucksService.update(T(req), U(req), req.body))))

manageRoutes.put(`${base}/hours`, manager, validate({ params: truckParams, body: z.object({ hours: operatingHours }) }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.setHours(T(req), U(req), req.body.hours))))

manageRoutes.put(`${base}/payment-methods`, manager, validate({ params: truckParams, body: z.object({ acceptedPayments: z.array(paymentLabel).min(1) }) }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.setPaymentMethods(T(req), U(req), req.body.acceptedPayments))))

manageRoutes.put(`${base}/payment-gateway`, manager, validate({
  params: truckParams,
  body: z.object({
    provider: z.enum(['MERCADO_PAGO', 'PAGBANK', 'SIMULADOR', 'STRIPE']),
    environment: z.enum(['SANDBOX', 'PRODUCAO']).default('SANDBOX'),
    accessToken: z.string().trim().min(10).max(500).optional(),
    webhookSecret: z.string().trim().max(200).optional(),
  }),
}), asyncHandler(async (req, res) => ok(res, await foodTrucksService.setPaymentGateway(T(req), U(req), req.body))))

manageRoutes.delete(`${base}/payment-gateway`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.removePaymentGateway(T(req), U(req)))))

manageRoutes.put(`${base}/notifications`, manager, validate({
  params: truckParams,
  body: z.object({ newOrders: z.boolean(), lowStock: z.boolean(), reviews: z.boolean(), dailyReport: z.boolean() }),
}), asyncHandler(async (req, res) => ok(res, await foodTrucksService.setNotifications(T(req), U(req), req.body))))

manageRoutes.put(`${base}/open`, staff, validate({ params: truckParams, body: z.object({ isOpen: z.boolean() }) }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.setOpen(T(req), U(req), req.body.isOpen))))

manageRoutes.put(`${base}/plan`, manager, validate({ params: truckParams, body: z.object({ plan: z.enum(PLAN_CODES) }) }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.setPlan(T(req), U(req), req.body.plan))))

manageRoutes.delete(base, manager, validate({ params: truckParams, body: z.object({ confirmName: z.string() }) }),
  asyncHandler(async (req, res) => { await foodTrucksService.remove(T(req), U(req), req.body.confirmName); ok(res, { deleted: true }) }))

// ---------------- Equipe ----------------
manageRoutes.get(`${base}/staff`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.listStaff(T(req)))))
manageRoutes.post(`${base}/staff`, manager, validate({ params: truckParams, body: z.object({ name: z.string().trim().min(2).max(150), email, password }) }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.addAttendant(T(req), U(req), req.body), 201)))
manageRoutes.delete(`${base}/staff/:id`, manager, validate({ params: truckItemParams }),
  asyncHandler(async (req, res) => ok(res, await foodTrucksService.removeAttendant(T(req), U(req), ID(req)))))

// ---------------- Produtos ----------------
const productBody = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(2000).optional(),
  price: money.refine(v => v > 0, 'O preço deve ser maior que zero.'),
  image: url.optional(),
  category: z.string().trim().max(40).optional(),
  ingredients: z.array(z.string().trim().max(80)).max(50).optional(),
  recipe: z.array(z.object({ inventoryItemId: idParam, quantity: quantity.refine(v => v > 0) })).max(50).optional(),
  addons: z.array(z.object({
    id: z.string().max(40).optional(),
    name: z.string().trim().min(1).max(80),
    price: money,
    inventoryItemId: idParam.optional().nullable().or(z.literal('')).transform(v => (v ? Number(v) : null)),
    consumeQty: quantity.optional().nullable(),
    available: z.boolean().optional(),
  })).max(30).optional(),
  averageDailyUsage: z.number().min(0).max(9999999.99).nullable().optional(),
  available: z.boolean().optional(),
})

manageRoutes.get(`${base}/products`, staff, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await productsService.listForTruck(T(req)))))
manageRoutes.post(`${base}/products`, manager, validate({ params: truckParams, body: productBody }),
  asyncHandler(async (req, res) => ok(res, await productsService.create(T(req), U(req), req.body), 201)))
manageRoutes.patch(`${base}/products/:id`, manager, validate({ params: truckItemParams, body: productBody.partial() }),
  asyncHandler(async (req, res) => ok(res, await productsService.update(T(req), U(req), ID(req), req.body))))
manageRoutes.delete(`${base}/products/:id`, manager, validate({ params: truckItemParams }),
  asyncHandler(async (req, res) => { await productsService.remove(T(req), U(req), ID(req)); ok(res, { deleted: true }) }))
manageRoutes.get(`${base}/products/:id/price-history`, manager, validate({ params: truckItemParams }),
  asyncHandler(async (req, res) => ok(res, await productsService.priceHistory(T(req), ID(req)))))

// ---------------- Estoque ----------------
const itemBody = z.object({
  name: z.string().trim().min(1).max(100),
  category: z.enum(INVENTORY_CATEGORIES).default('Outros'),
  quantity,
  unit: z.string().trim().min(1).max(10),
  minStock: quantity,
  maxStock: quantity,
})
manageRoutes.get(`${base}/inventory`, staff, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.list(T(req)))))
manageRoutes.post(`${base}/inventory`, manager, validate({ params: truckParams, body: itemBody }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.create(T(req), U(req), req.body), 201)))
manageRoutes.patch(`${base}/inventory/:id`, manager, validate({ params: truckItemParams, body: itemBody.partial() }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.update(T(req), U(req), ID(req), req.body))))
manageRoutes.delete(`${base}/inventory/:id`, manager, validate({ params: truckItemParams }),
  asyncHandler(async (req, res) => { await inventoryService.remove(T(req), U(req), ID(req)); ok(res, { deleted: true }) }))

manageRoutes.get(`${base}/batches`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.batches(T(req)))))
manageRoutes.get(`${base}/restocks`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.restocks(T(req)))))
manageRoutes.post(`${base}/restocks`, manager, validate({
  params: truckParams,
  body: z.object({
    inventoryItemId: idParam,
    quantity: quantity.refine(v => v > 0, 'Informe a quantidade.'),
    note: z.string().trim().max(255).optional(),
    expiresAt: dateOnly,
    restockedAt: z.string().datetime({ offset: true }).or(dateOnly).optional(),
    lotLabel: z.string().trim().max(60).optional(),
  }),
}), asyncHandler(async (req, res) => ok(res, await inventoryService.restock(T(req), U(req), req.body), 201)))
manageRoutes.get(`${base}/disposals`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.disposals(T(req)))))
manageRoutes.post(`${base}/disposals`, manager, validate({
  params: truckParams,
  body: z.object({
    inventoryItemId: idParam,
    batchId: idParam.optional().nullable(),
    quantity: quantity.refine(v => v > 0, 'Informe a quantidade.'),
    reason: z.string().trim().min(2).max(120),
    estimatedValue: money.optional(),
  }),
}), asyncHandler(async (req, res) => ok(res, await inventoryService.dispose(T(req), U(req), req.body), 201)))
manageRoutes.get(`${base}/stock-movements`, manager, validate({ params: truckParams, query: z.object({ inventoryItemId: idParam.optional() }) }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.movements(T(req), (req.query as any).inventoryItemId))))
manageRoutes.get(`${base}/restock-needs`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await inventoryService.restockNeeds(T(req)))))

// ---------------- Pedidos ----------------
const statusLabels = Object.values(ORDER_STATUS_LABEL) as [string, ...string[]]
manageRoutes.get(`${base}/orders`, staff, validate({ params: truckParams, query: z.object({ from: dateOnly.optional(), status: z.enum(statusLabels).optional() }) }),
  asyncHandler(async (req, res) => ok(res, await ordersService.listForTruck(T(req), req.query as any))))
manageRoutes.patch(`${base}/orders/:id/status`, staff, validate({
  params: truckItemParams,
  body: z.object({ status: z.enum(statusLabels), reason: z.string().trim().max(255).optional() }),
}), asyncHandler(async (req, res) =>
  ok(res, await ordersService.updateStatus(T(req), { ...req.user!, truckRole: req.truck!.papel }, ID(req), req.body.status, req.body.reason))))

// Atalho explícito para recusa (motivo obrigatório)
manageRoutes.post(`${base}/orders/:id/refuse`, staff, validate({
  params: truckItemParams,
  body: z.object({ reason: z.string().trim().min(3, 'Informe o motivo da recusa.').max(255) }),
}), asyncHandler(async (req, res) =>
  ok(res, await ordersService.updateStatus(T(req), { ...req.user!, truckRole: req.truck!.papel }, ID(req), 'Recusado', req.body.reason))))

// ---------------- Promoções e cupons ----------------
const promoBody = z.object({
  productId: idParam,
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(255).optional(),
  discountType: z.enum(['percentage', 'fixed']),
  discountValue: money.refine(v => v > 0, 'Informe o desconto.'),
  startDate: dateOnly,
  endDate: dateOnly,
  active: z.boolean().optional(),
})
manageRoutes.get(`${base}/promotions`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await promotionsService.listForTruck(T(req)))))
manageRoutes.get(`${base}/promotions/performance`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await promotionsService.performance(T(req)))))
manageRoutes.post(`${base}/promotions`, manager, validate({ params: truckParams, body: promoBody }),
  asyncHandler(async (req, res) => ok(res, await promotionsService.create(T(req), U(req), req.body), 201)))
manageRoutes.patch(`${base}/promotions/:id`, manager, validate({ params: truckItemParams, body: promoBody.partial() }),
  asyncHandler(async (req, res) => ok(res, await promotionsService.update(T(req), U(req), ID(req), req.body))))
manageRoutes.delete(`${base}/promotions/:id`, manager, validate({ params: truckItemParams }),
  asyncHandler(async (req, res) => { await promotionsService.remove(T(req), U(req), ID(req)); ok(res, { deleted: true }) }))

manageRoutes.get(`${base}/coupons`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await couponsService.list(T(req)))))
manageRoutes.post(`${base}/coupons`, manager, validate({
  params: truckParams,
  body: z.object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{3,30}$/, 'Código inválido.'),
    discountType: z.enum(['percentage', 'fixed']),
    discountValue: money.refine(v => v > 0),
    minOrderValue: money.optional(),
    expiresAt: dateOnly.nullable().optional(),
    usageLimit: z.coerce.number().int().positive().nullable().optional(),
    active: z.boolean().optional(),
  }),
}), asyncHandler(async (req, res) => ok(res, await couponsService.create(T(req), req.body), 201)))
manageRoutes.patch(`${base}/coupons/:id`, manager, validate({ params: truckItemParams, body: z.object({ active: z.boolean() }) }),
  asyncHandler(async (req, res) => ok(res, await couponsService.setActive(T(req), ID(req), req.body.active))))

// ---------------- Clientes, histórico, feedbacks e relatórios ----------------
manageRoutes.get(`${base}/customers`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await reportsService.customers(T(req)))))
manageRoutes.get(`${base}/audit-logs`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await listAudit(pool, T(req)))))
manageRoutes.get(`${base}/feedback`, manager, validate({ params: truckParams }),
  asyncHandler(async (req, res) => ok(res, await feedbackService.listForTruck(T(req)))))
manageRoutes.get(`${base}/reports/summary`, manager, validate({ params: truckParams, query: z.object({ from: dateOnly.optional(), to: dateOnly.optional() }) }),
  asyncHandler(async (req, res) => ok(res, await reportsService.summary(T(req), (req.query as any).from, (req.query as any).to))))

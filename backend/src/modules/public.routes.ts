import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { asyncHandler, ok, validate } from '../middlewares/common.js'
import { badGateway, notFound } from '../utils/errors.js'
import { idParams } from './shared/schemas.js'
import { foodTrucksService } from './foodTrucks/foodTrucks.service.js'
import { productsService } from './products/products.service.js'
import { promotionsService } from './promotions/promotions.service.js'
import { reviewsService } from './engagement/engagement.service.js'

export const publicRoutes = Router()

/**
 * Catálogo público em uma chamada: trucks, cardápios ativos, promoções vigentes
 * e avaliações recentes. Alimenta Home, página do truck e área do cliente.
 */
publicRoutes.get('/catalog', asyncHandler(async (_req, res) => {
  const [foodTrucks, products, promotions, reviews] = await Promise.all([
    foodTrucksService.list(),
    productsService.listPublic(),
    promotionsService.listActive(),
    reviewsService.listPublic(),
  ])
  res.setHeader('Cache-Control', 'public, max-age=15')
  ok(res, { foodTrucks, products, promotions, reviews })
}))

publicRoutes.get('/food-trucks', asyncHandler(async (_req, res) => ok(res, await foodTrucksService.list())))

publicRoutes.get('/food-trucks/:id', validate({ params: idParams }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const [foodTruck, products, promotions, reviews] = await Promise.all([
    foodTrucksService.get(id),
    productsService.listPublic(id),
    promotionsService.listActive(id),
    reviewsService.listPublic(id, 100),
  ])
  ok(res, { foodTruck, products, promotions, reviews })
}))

// ViaCEP (preenchimento de endereço). Proxy com limite para não expor o cliente a abuso.
const cepLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false })
publicRoutes.get('/cep/:cep', cepLimiter, validate({ params: z.object({ cep: z.string().regex(/^\d{5}-?\d{3}$/, 'CEP inválido.') }) }),
  asyncHandler(async (req, res) => {
    const cep = String(req.params.cep).replace(/\D/g, '')
    let data: any
    try {
      const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(6000) })
      data = await r.json()
    } catch {
      throw badGateway('Serviço de CEP indisponível. Preencha o endereço manualmente.')
    }
    if (data?.erro) throw notFound('CEP não encontrado.')
    ok(res, { cep, street: data.logradouro, district: data.bairro, city: data.localidade, state: data.uf })
  }))

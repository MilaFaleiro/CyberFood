import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { authenticate } from '../../middlewares/auth.js'
import { asyncHandler, ok, validate } from '../../middlewares/common.js'
import { cnpj, email, operatingHours, password, phone, url } from '../shared/schemas.js'
import { authService } from './auth.service.js'

// Limite agressivo nas rotas sensíveis (força bruta / spam de e-mail)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Muitas tentativas. Aguarde alguns minutos.' } },
})

const name = z.string().trim().min(2, 'Informe seu nome.').max(150)

const schemas = {
  registerClient: z.object({ name, email, password, phone: phone.optional() }),
  registerFoodTruck: z.object({
    ownerName: name,
    email,
    password,
    phone: phone.optional(),
    foodTruck: z.object({
      name: z.string().trim().min(2, 'Informe o nome do food truck.').max(120),
      cnpj,
      description: z.string().trim().max(2000).optional(),
      category: z.string().trim().max(60).optional(),
      phone: phone.optional(),
      location: z.string().trim().max(255).optional(),
      image: url.optional(),
      hours: operatingHours.optional(),
    }),
  }),
  login: z.object({ email, password: z.string().min(1).max(72) }),
  refresh: z.object({ refreshToken: z.string().min(20).max(200) }),
  logout: z.object({ refreshToken: z.string().max(200).optional() }),
  forgot: z.object({ email }),
  reset: z.object({ token: z.string().min(20).max(200), password }),
  profile: z.object({ name, phone: phone.optional() }),
  changePassword: z.object({ currentPassword: z.string().min(1).max(72), newPassword: password }),
  deleteAccount: z.object({ password: z.string().min(1).max(72) }),
}

export const authRoutes = Router()

authRoutes.post('/register/client', authLimiter, validate({ body: schemas.registerClient }),
  asyncHandler(async (req, res) => ok(res, await authService.registerClient(req.body), 201)))

authRoutes.post('/register/food-truck', authLimiter, validate({ body: schemas.registerFoodTruck }),
  asyncHandler(async (req, res) => ok(res, await authService.registerFoodTruck(req.body), 201)))

authRoutes.post('/login', authLimiter, validate({ body: schemas.login }),
  asyncHandler(async (req, res) => ok(res, await authService.login(req.body.email, req.body.password, req.ip))))

authRoutes.post('/refresh', validate({ body: schemas.refresh }),
  asyncHandler(async (req, res) => ok(res, await authService.refresh(req.body.refreshToken))))

authRoutes.post('/logout', validate({ body: schemas.logout }),
  asyncHandler(async (req, res) => { await authService.logout(req.body.refreshToken); ok(res, { loggedOut: true }) }))

authRoutes.post('/forgot-password', authLimiter, validate({ body: schemas.forgot }),
  asyncHandler(async (req, res) => {
    await authService.forgotPassword(req.body.email)
    ok(res, { message: 'Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha.' })
  }))

authRoutes.post('/reset-password', authLimiter, validate({ body: schemas.reset }),
  asyncHandler(async (req, res) => { await authService.resetPassword(req.body.token, req.body.password); ok(res, { reset: true }) }))

authRoutes.get('/me', authenticate, asyncHandler(async (req, res) => ok(res, await authService.me(req.user!.id))))

authRoutes.patch('/me', authenticate, validate({ body: schemas.profile }),
  asyncHandler(async (req, res) => ok(res, await authService.updateProfile(req.user!.id, req.body))))

authRoutes.post('/me/password', authenticate, validate({ body: schemas.changePassword }),
  asyncHandler(async (req, res) => {
    await authService.changePassword(req.user!.id, req.body.currentPassword, req.body.newPassword)
    ok(res, { changed: true })
  }))

authRoutes.delete('/me', authenticate, validate({ body: schemas.deleteAccount }),
  asyncHandler(async (req, res) => {
    await authService.deleteAccount(req.user!.id, req.user!.papel, req.body.password)
    ok(res, { deleted: true })
  }))

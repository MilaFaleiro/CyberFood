import { Router } from 'express'
import { z } from 'zod'
import { env } from '../config/env.js'
import { logger } from '../config/logger.js'
import { pool, queryOne } from '../db/pool.js'
import { asyncHandler, validate } from '../middlewares/common.js'
import { AppError, notFound } from '../utils/errors.js'
import { ordersService } from './orders/orders.service.js'

export const paymentsRoutes = Router()

/**
 * Notificações dos gateways (Mercado Pago / PagBank / Stripe). Cada food truck tem a
 * própria URL, pois cada um usa a própria conta. A origem é validada pela
 * assinatura (quando disponível) e, sobretudo, consultando o gateway com o
 * token do truck — o corpo recebido nunca é tomado como verdade.
 */
paymentsRoutes.post('/webhooks/:provider/:truckId',
  validate({ params: z.object({ provider: z.enum(['mercado_pago', 'pagbank', 'simulador', 'stripe']), truckId: z.coerce.number().int().positive() }) }),
  asyncHandler(async (req, res) => {
    try {
      const result = await ordersService.handleWebhook(String(req.params.provider), Number(req.params.truckId), {
        headers: req.headers, query: req.query as Record<string, unknown>, body: req.body, rawBody: (req as any).rawBody ?? '',
      })
      res.status(200).json({ data: result })
    } catch (e) {
      if (e instanceof AppError && e.status === 403) return res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: e.message } })
      // Erro temporário (gateway fora do ar etc.): 500 faz o gateway reenviar depois.
      logger.error({ err: e, provider: req.params.provider, truckId: req.params.truckId }, 'Falha ao processar webhook de pagamento')
      res.status(500).json({ error: { code: 'RETRY_LATER', message: 'Tente novamente.' } })
    }
  }))

// ------------------------------------------------------------------
// Simulador de "maquininha" para desenvolvimento (PAYMENT_FAKE_GATEWAY=true)
// ------------------------------------------------------------------
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

paymentsRoutes.get('/simulador/checkout/:orderId', asyncHandler(async (req, res) => {
  if (!env.PAYMENT_FAKE_GATEWAY) throw notFound()
  const orderId = Number(req.params.orderId)
  const row = await queryOne(pool, `SELECT pe.id, pe.truck_nome, pe.valor_total, pe.forma_pagamento, pg.status FROM pedido pe
                                     JOIN pagamento pg ON pg.pedido_id = pe.id WHERE pe.id = :orderId AND pg.provedor = 'SIMULADOR'`, { orderId })
  if (!row) throw notFound()
  const ret = String(req.query.return ?? env.FRONTEND_URL)
  const safeReturn = ret.startsWith(env.FRONTEND_URL) ? ret : env.FRONTEND_URL
  // form-action precisa liberar o frontend: o navegador aplica a regra também ao redirecionamento final
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(env.FRONTEND_URL).origin}`)
  res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Simulador de pagamento</title></head>
<body style="font-family:system-ui;background:#f4f4f5;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="background:#fff;padding:32px;border-radius:16px;max-width:380px;width:100%;box-shadow:0 10px 30px #0002">
<p style="margin:0 0 4px;color:#b45309;font-size:12px;font-weight:700">AMBIENTE DE TESTE — nenhum valor é cobrado</p>
<h1 style="margin:0 0 16px;font-size:20px">Simulador de pagamento</h1>
<p>${esc(row.truck_nome)} · Pedido #${row.id}</p>
<p style="font-size:28px;font-weight:800;margin:8px 0">R$ ${Number(row.valor_total).toFixed(2).replace('.', ',')}</p>
<p style="color:#71717a">Forma: ${esc(row.forma_pagamento)} · Status: ${esc(row.status)}</p>
<form method="post" action="/api/v1/payments/simulador/checkout/${row.id}/decisao">
<input type="hidden" name="return" value="${esc(safeReturn)}">
<button name="decisao" value="aprovar" style="width:100%;padding:12px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;margin-top:12px">Aprovar pagamento</button>
<button name="decisao" value="recusar" style="width:100%;padding:12px;border:0;border-radius:10px;background:#e4e4e7;margin-top:8px">Recusar pagamento</button>
</form></main></body></html>`)
}))

paymentsRoutes.post('/simulador/checkout/:orderId/decisao', asyncHandler(async (req, res) => {
  if (!env.PAYMENT_FAKE_GATEWAY) throw notFound()
  const orderId = Number(req.params.orderId)
  await ordersService.simulatorDecision(orderId, req.body?.decisao === 'aprovar')
  const ret = String(req.body?.return ?? '')
  res.redirect(303, ret.startsWith(env.FRONTEND_URL) ? ret : `${env.FRONTEND_URL}/client/order/${orderId}`)
}))

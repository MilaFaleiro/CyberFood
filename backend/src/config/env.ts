import 'dotenv/config'
import { z } from 'zod'

const bool = z
  .union([z.boolean(), z.string()])
  .transform(v => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3333),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // URL pública desta API (usada nas URLs de notificação dos gateways)
  PUBLIC_API_URL: z.string().url().default('http://localhost:3333'),
  // URL do frontend (retorno do checkout e links de e-mail)
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  TRUST_PROXY: bool.default(false),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string().default('cyberfood'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().default('db_cyberfood'),
  DB_POOL_SIZE: z.coerce.number().int().positive().default(10),
  DB_SSL: bool.default(false),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa ter ao menos 32 caracteres'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(30),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  PASSWORD_RESET_MINUTES: z.coerce.number().int().positive().default(30),

  // Chave de 32 bytes (base64 ou hex) para cifrar as credenciais dos gateways
  APP_ENCRYPTION_KEY: z.string().min(32),

  // n8n
  N8N_WEBHOOK_BASE_URL: z.string().default(''),          // ex.: https://n8n.seudominio.com/webhook
  N8N_WEBHOOK_TOKEN: z.string().default(''),             // enviado no header X-CyberFood-Token
  N8N_WEBHOOK_SECRET: z.string().default(''),            // HMAC-SHA256 do corpo
  N8N_API_KEY: z.string().default(''),                   // n8n -> backend (X-Integration-Key)
  N8N_ALLOWED_IPS: z.string().default(''),               // opcional, lista separada por vírgula
  OUTBOX_ENABLED: bool.default(true),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(3000),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().positive().default(8),

  // Pagamentos
  PAYMENT_EXPIRATION_MINUTES: z.coerce.number().int().positive().default(30),
  // Permite o modo "FAKE" (simulador local) — NUNCA habilitar em produção
  PAYMENT_FAKE_GATEWAY: bool.default(false),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Variáveis de ambiente inválidas:', parsed.error.flatten().fieldErrors)
  process.exit(1)
}

export const env = parsed.data

if (env.NODE_ENV === 'production' && env.PAYMENT_FAKE_GATEWAY) {
  // eslint-disable-next-line no-console
  console.error('PAYMENT_FAKE_GATEWAY não pode ser usado em produção.')
  process.exit(1)
}

export const corsOrigins = env.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)

import pino from 'pino'
import { env } from './env.js'

// Logs em JSON no stdout (compatível com Railway/Docker). Em desenvolvimento,
// rode com `| npx pino-pretty` para leitura humana.
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  base: { service: 'cyberfood-api' },
  redact: {
    // Nunca registrar dados sensíveis (RNF05 / LGPD)
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-integration-key"]',
      '*.password', '*.senha', '*.senha_hash', '*.accessToken', '*.refreshToken',
      '*.token', '*.gateway_token_cifrado',
    ],
    censor: '[REDACTED]',
  },
})

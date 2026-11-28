import { env } from './config/env.js'
import { logger } from './config/logger.js'
import { pool } from './db/pool.js'
import { createApp } from './app.js'
import { startDispatcher, stopDispatcher } from './integrations/n8n/dispatcher.js'

const app = createApp()
const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'CyberFood API no ar')
  startDispatcher()
})

async function shutdown(signal: string) {
  logger.info({ signal }, 'Encerrando...')
  stopDispatcher()
  server.close(async () => {
    await pool.end().catch(() => undefined)
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('unhandledRejection', err => logger.error({ err }, 'unhandledRejection'))

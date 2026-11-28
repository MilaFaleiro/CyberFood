// Variáveis de ambiente dos testes (banco separado: db_cyberfood_test)
process.env.NODE_ENV = 'test'
process.env.DB_NAME = process.env.TEST_DB_NAME ?? 'db_cyberfood_test'
process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1'
process.env.DB_USER = process.env.DB_USER ?? 'cyberfood'
process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'cyberfood_dev'
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123'
process.env.APP_ENCRYPTION_KEY = '0'.repeat(64)
process.env.PAYMENT_FAKE_GATEWAY = 'true'
process.env.OUTBOX_ENABLED = 'false'
process.env.N8N_API_KEY = 'test-integration-key'
process.env.N8N_WEBHOOK_BASE_URL = ''
process.env.BCRYPT_ROUNDS = '4'

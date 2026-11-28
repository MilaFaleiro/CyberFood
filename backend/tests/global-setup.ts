import { execSync } from 'node:child_process'

/** Recria o banco de testes com schema + rotinas + dados demo antes da suíte. */
export default function setup() {
  execSync('npx tsx scripts/db-setup.ts --reset --demo', {
    stdio: 'inherit',
    env: { ...process.env, DB_NAME: process.env.TEST_DB_NAME ?? 'db_cyberfood_test', NODE_ENV: 'test' },
  })
}

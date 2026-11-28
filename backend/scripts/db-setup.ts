/**
 * Cria o banco e executa os scripts SQL de /database.
 *
 *   npm run db:setup            -> schema + rotinas
 *   npm run db:setup -- --demo  -> + dados de demonstração
 *   npm run db:setup -- --reset -> APAGA o banco antes (somente desenvolvimento!)
 *
 * Usa um usuário com permissão de CREATE (DB_ADMIN_USER/DB_ADMIN_PASSWORD
 * ou, na falta deles, DB_USER/DB_PASSWORD).
 */
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.resolve(here, '../../database')
const args = new Set(process.argv.slice(2))

/** Divide um script respeitando blocos DELIMITER (procedures/triggers/functions). */
export function splitSql(sql: string): string[] {
  const statements: string[] = []
  let delimiter = ';'
  let buffer = ''
  for (const line of sql.split(/\r?\n/)) {
    const trimmed = line.trim()
    const m = /^DELIMITER\s+(\S+)/i.exec(trimmed)
    if (m) { delimiter = m[1]; continue }
    if (trimmed.startsWith('--') && !buffer.trim()) continue
    buffer += line + '\n'
    if (trimmed.endsWith(delimiter)) {
      const stmt = buffer.trim().slice(0, -delimiter.length).trim()
      if (stmt) statements.push(stmt)
      buffer = ''
    }
  }
  if (buffer.trim()) statements.push(buffer.trim())
  return statements
}

async function run() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_ADMIN_USER || process.env.DB_USER,
    password: process.env.DB_ADMIN_USER ? (process.env.DB_ADMIN_PASSWORD ?? '') : process.env.DB_PASSWORD,
    charset: 'utf8mb4',
    multipleStatements: false,
  })
  const dbName = process.env.DB_NAME ?? 'db_cyberfood'
  if (args.has('--reset')) {
    if (process.env.NODE_ENV === 'production') throw new Error('--reset bloqueado em produção.')
    await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``)
    console.log(`Banco ${dbName} removido.`)
  }
  const [exists] = await conn.query<any[]>('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [dbName])
  const files = ['01_schema.sql', ...(exists.length ? ['04_update_forecast_payments_plans.sql'] : []), '02_routines.sql', ...(args.has('--demo') ? ['03_seed_demo.sql'] : [])]
  for (const file of files) {
    if (file === '01_schema.sql' && exists.length) { console.log(`Banco ${dbName} já existe: pulando 01_schema.sql`); continue }
    const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/db_cyberfood/g, dbName)
    const statements = splitSql(sql)
    for (const stmt of statements) await conn.query(stmt)
    console.log(`OK ${file} (${statements.length} comandos)`)
  }
  await conn.end()
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  run().catch(e => { console.error(e); process.exit(1) })
}

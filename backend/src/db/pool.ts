import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise'
import { env } from '../config/env.js'

export const pool: Pool = mysql.createPool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  connectionLimit: env.DB_POOL_SIZE,
  waitForConnections: true,
  charset: 'utf8mb4',
  timezone: 'Z',               // datas sempre em UTC
  dateStrings: false,
  decimalNumbers: false,       // DECIMAL chega como string -> convertemos com toMoney()
  namedPlaceholders: true,     // consultas parametrizadas (proteção contra SQL Injection)
  ssl: env.DB_SSL ? { rejectUnauthorized: true } : undefined,
})

// Todas as datas do banco em UTC (CURRENT_TIMESTAMP/NOW() inclusive).
pool.pool.on('connection', conn => {
  conn.query("SET time_zone = '+00:00'")
})

export type Db = Pool | PoolConnection
export type Row = RowDataPacket & Record<string, any>

export async function query<T = Row>(db: Db, sql: string, params: Record<string, unknown> | unknown[] = {}): Promise<T[]> {
  const [rows] = await db.query<RowDataPacket[]>(sql, params as any)
  return rows as unknown as T[]
}

export async function queryOne<T = Row>(db: Db, sql: string, params: Record<string, unknown> | unknown[] = {}): Promise<T | null> {
  const rows = await query<T>(db, sql, params)
  return rows[0] ?? null
}

export async function execute(db: Db, sql: string, params: Record<string, unknown> | unknown[] = {}): Promise<ResultSetHeader> {
  const [res] = await db.query<ResultSetHeader>(sql, params as any)
  return res
}

/**
 * Executa `fn` dentro de uma transação. Commit se der certo, rollback se lançar.
 * `usuarioId` é exposto ao trigger de histórico de preço via @cf_usuario_id.
 */
export async function withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>, usuarioId?: number | null): Promise<T> {
  const conn = await pool.getConnection()
  try {
    await conn.query('SET @cf_usuario_id = ?', [usuarioId ?? null])
    await conn.beginTransaction()
    const result = await fn(conn)
    await conn.commit()
    return result
  } catch (err) {
    try { await conn.rollback() } catch { /* conexão pode ter caído */ }
    throw err
  } finally {
    conn.release()
  }
}

export async function pingDb(): Promise<boolean> {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}

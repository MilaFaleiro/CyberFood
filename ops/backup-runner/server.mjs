/**
 * Backup Runner do CyberFood (Automação 6).
 *
 * Serviço mínimo, sem dependências, acionado pelo n8n (workflow 06):
 *   POST /backup   (Authorization: Bearer $BACKUP_RUNNER_TOKEN)
 *
 * 1. mysqldump --single-transaction (consistente, sem travar o banco) + gzip
 * 2. envia para armazenamento externo com rclone (S3, Google Drive, R2...)
 * 3. aplica retenção (padrão 30 dias) no destino e no disco local
 * 4. responde JSON { ok, file, sizeBytes, durationMs } para o n8n alertar falhas
 *
 * Fica separado da API para que o n8n não precise de acesso ao banco nem de
 * executar comandos no servidor.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const {
  PORT = '8080',
  BACKUP_RUNNER_TOKEN = '',
  DB_HOST = 'mysql', DB_PORT = '3306', DB_USER = 'root', DB_PASSWORD = '', DB_NAME = 'db_cyberfood',
  BACKUP_DIR = '/backups',
  RCLONE_REMOTE = '',            // ex.: "s3:cyberfood-backups/mysql" ou "gdrive:CyberFood/backups"
  RETENTION_DAYS = '30',
  LOCAL_RETENTION_DAYS = '7',
} = process.env

if (BACKUP_RUNNER_TOKEN.length < 24) {
  console.error('Defina BACKUP_RUNNER_TOKEN (mín. 24 caracteres).')
  process.exit(1)
}

let running = false

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', opts.stdout ?? 'pipe', 'pipe'], env: { ...process.env, ...opts.env } })
    let err = ''
    p.stderr.on('data', d => { err += d })
    p.on('error', reject)
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`${cmd} saiu com código ${code}: ${err.slice(-500)}`))))
  })
}

async function backup() {
  const started = Date.now()
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const file = path.join(BACKUP_DIR, `${DB_NAME}-${stamp}.sql.gz`)

  // mysqldump | gzip > arquivo  (senha via MYSQL_PWD para não aparecer na lista de processos)
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file)
    const dump = spawn('mysqldump', [
      '-h', DB_HOST, '-P', DB_PORT, '-u', DB_USER,
      '--single-transaction', '--routines', '--triggers', '--events', '--no-tablespaces',
      '--default-character-set=utf8mb4', DB_NAME,
    ], { env: { ...process.env, MYSQL_PWD: DB_PASSWORD } })
    const gzip = spawn('gzip', ['-9'])
    let err = ''
    dump.stderr.on('data', d => { err += d })
    dump.stdout.pipe(gzip.stdin)
    gzip.stdout.pipe(out)
    dump.on('close', code => { if (code !== 0) reject(new Error('mysqldump falhou: ' + err.slice(-500))) })
    out.on('finish', resolve)
    out.on('error', reject)
  })
  const sizeBytes = fs.statSync(file).size
  if (sizeBytes < 200) throw new Error('Arquivo de backup vazio ou inválido.')
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

  let uploaded = false
  if (RCLONE_REMOTE) {
    await run('rclone', ['copy', file, RCLONE_REMOTE, '--retries', '3'])
    // Retenção no destino externo
    await run('rclone', ['delete', RCLONE_REMOTE, '--min-age', `${RETENTION_DAYS}d`, '--include', `${DB_NAME}-*.sql.gz`])
    uploaded = true
  }

  // Retenção local
  const limit = Date.now() - Number(LOCAL_RETENTION_DAYS) * 86_400_000
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    const full = path.join(BACKUP_DIR, f)
    if (f.endsWith('.sql.gz') && fs.statSync(full).mtimeMs < limit) fs.unlinkSync(full)
  }

  return { ok: true, file: path.basename(file), sizeBytes, sha256, uploaded, remote: RCLONE_REMOTE || null, durationMs: Date.now() - started }
}

const server = http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true })
  if (req.method !== 'POST' || req.url !== '/backup') return send(404, { ok: false, error: 'not found' })

  const auth = String(req.headers.authorization || '')
  const expected = `Bearer ${BACKUP_RUNNER_TOKEN}`
  if (auth.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(expected))) {
    return send(401, { ok: false, error: 'unauthorized' })
  }
  if (running) return send(409, { ok: false, error: 'Backup já em andamento.' })
  running = true
  try {
    const result = await backup()
    console.log(JSON.stringify({ level: 'info', msg: 'backup concluído', ...result }))
    send(200, result)
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'backup falhou', error: e.message }))
    send(500, { ok: false, error: e.message })
  } finally {
    running = false
  }
})

server.listen(Number(PORT), () => console.log(`backup-runner ouvindo na porta ${PORT}`))

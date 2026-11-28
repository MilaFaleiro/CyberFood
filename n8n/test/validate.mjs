/**
 * Valida os workflows do n8n sem precisar subir o n8n:
 *  1. estrutura (nomes únicos, conexões válidas, tipos/versões suportados, credenciais)
 *  2. executa os nós "Code" com eventos reais gerados pelo backend (sample-events.json)
 *
 *   node n8n/test/validate.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.resolve(here, '../workflows')
const events = JSON.parse(fs.readFileSync(path.join(here, 'sample-events.json'), 'utf8'))
const require = createRequire(import.meta.url)

const SUPPORTED = {
  'n8n-nodes-base.webhook': [2, 2.1, 2.2],
  'n8n-nodes-base.code': [2],
  'n8n-nodes-base.removeDuplicates': [2],
  'n8n-nodes-base.switch': [3, 3.1, 3.2, 3.3, 3.4, 3.5],
  'n8n-nodes-base.httpRequest': [4.1, 4.2, 4.3, 4.4, 4.5],
  'n8n-nodes-base.emailSend': [2, 2.1],
  'n8n-nodes-base.scheduleTrigger': [1, 1.1, 1.2, 1.3, 1.4],
  'n8n-nodes-base.errorTrigger': [1],
}

let failures = 0
const fail = (msg) => { failures++; console.error('  ✗', msg) }
const pass = (msg) => console.log('  ✓', msg)

const env = {
  CYBERFOOD_API_URL: 'http://api:3333/api/v1', CYBERFOOD_WEBHOOK_SECRET: 'segredo-teste',
  EVOLUTION_API_URL: 'http://evo', EVOLUTION_INSTANCE: 'cf', MAIL_FROM: 'a@b.com', ALERT_EMAIL: 'suporte@cyberfood.com.br', ALERT_WHATSAPP: '(71) 99999-0000',
}

function runCode(js, items, extra = {}) {
  const ctx = {
    $input: { all: () => items, first: () => items[0] },
    $env: env,
    require: (m) => { if (m !== 'crypto') throw new Error('módulo não permitido: ' + m); return require('crypto') },
    $getWorkflowStaticData: () => (extra.staticData ??= {}),
    $: (name) => ({ first: () => extra.nodes?.[name] }),
    Buffer, console, JSON, Math, Date, Number, String, Object, Array, Error,
  }
  return vm.runInNewContext(`(function(){ ${js} })()`, ctx, { timeout: 2000 })
}

function signed(ev) {
  const ts = String(Math.floor(Date.now() / 1000))
  const sig = 'sha256=' + crypto.createHmac('sha256', env.CYBERFOOD_WEBHOOK_SECRET).update(ts + '.' + JSON.stringify(ev)).digest('hex')
  return { json: { headers: { 'x-cyberfood-timestamp': ts, 'x-cyberfood-signature': sig }, body: ev } }
}

for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
  console.log(file)
  const wf = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
  const names = new Set()
  for (const n of wf.nodes) {
    if (names.has(n.name)) fail(`nome duplicado: ${n.name}`)
    names.add(n.name)
    if (!SUPPORTED[n.type]?.includes(n.typeVersion)) fail(`${n.name}: ${n.type} v${n.typeVersion} não suportado`)
    for (const c of Object.values(n.credentials ?? {})) if (!c.name) fail(`${n.name}: credencial sem nome`)
  }
  for (const [src, { main }] of Object.entries(wf.connections)) {
    if (!names.has(src)) fail(`conexão de nó inexistente: ${src}`)
    for (const out of main) for (const c of out) if (!names.has(c.node)) fail(`conexão para nó inexistente: ${c.node}`)
  }
  const triggers = wf.nodes.filter(n => /webhook|Trigger$/.test(n.type))
  if (!triggers.length) fail('workflow sem gatilho')
  if (!failures) pass(`${wf.nodes.length} nós, conexões e versões válidas`)

  // ---- execução dos nós Code ----
  const codeNodes = Object.fromEntries(wf.nodes.filter(n => n.type === 'n8n-nodes-base.code').map(n => [n.name, n.parameters.jsCode]))
  const verify = codeNodes['Validar assinatura']
  if (verify) {
    const ok = runCode(verify, [signed(events[0])])
    ok.length === 1 && ok[0].json.eventId === events[0].eventId ? pass('assinatura válida aceita') : fail('assinatura válida recusada')
    const bad = signed(events[0]); bad.json.headers['x-cyberfood-signature'] = 'sha256=' + '0'.repeat(64)
    try { runCode(verify, [bad]); fail('assinatura inválida foi aceita') } catch { pass('assinatura inválida rejeitada') }
  }
  const builder = Object.entries(codeNodes).find(([n]) => n !== 'Validar assinatura' && n !== 'Verificar resultado' && !n.startsWith('Avaliar'))
  if (builder && wf.nodes.some(n => n.type === 'n8n-nodes-base.webhook')) {
    const relevant = events.filter(e => {
      if (file.startsWith('01')) return e.type.startsWith('pedido.')
      if (file.startsWith('02')) return e.type === 'estoque.critico'
      if (file.startsWith('03')) return ['cliente.cadastrado', 'food_truck.cadastrado', 'usuario.senha_reset_solicitado'].includes(e.type)
      return true
    })
    const out = runCode(builder[1], relevant.map(e => ({ json: e })))
    const bad = out.filter(o => !o.json.to || !['email', 'whatsapp'].includes(o.json.channel) || (o.json.channel === 'email' && !o.json.html))
    if (!out.length) fail(`"${builder[0]}" não gerou mensagens`)
    else if (bad.length) fail(`"${builder[0]}" gerou mensagens incompletas`)
    else pass(`"${builder[0]}": ${out.length} mensagens (${[...new Set(out.map(o => o.json.channel))].join(' + ')}) para ${relevant.length} eventos`)
  }
  if (file.startsWith('04')) {
    const report = { data: { date: '2026-11-23', reports: [{ foodTruck: { id: '1', nome: 'Burger Express' }, gerente: { nome: 'Ana', email: 'a@b.com', whatsapp: '(11) 98765-4321' }, data: '2026-11-23', faturamento: 306.5, pedidos: 6, ticketMedio: 51.08, tempoMedioPreparoMin: 8, recusados: 1, cancelados: 0, porFormaPagamento: [{ method: 'PIX', orders: 4, revenue: 200 }], maisVendidos: [{ name: 'Smash', quantity: 5 }], estoque: { critical: 1, toRestock: 2, lotsExpiringIn3Days: 0 } }] } }
    const out = runCode(codeNodes['Montar relatórios'], [{ json: report }])
    out.length === 2 ? pass('relatório gera e-mail + WhatsApp') : fail('relatório não gerou as mensagens')
  }
  if (file.startsWith('05')) {
    const sum = { data: { summaries: [{ foodTruck: { nome: 'Burger' }, gerente: { email: 'a@b.com', whatsapp: null }, totalItens: 1, criticos: 1, itens: [{ name: 'Pão', level: 'Crítico', quantity: 2, unit: 'un', suggestedPurchase: 18 }] }] } }
    const out = runCode(codeNodes['Consolidar lista de compras'], [{ json: sum }])
    out.length === 1 && out[0].json.html.includes('Pão') ? pass('lista de compras consolidada') : fail('lista de compras inválida')
  }
  if (file.startsWith('06')) {
    const okRun = runCode(codeNodes['Verificar resultado'], [{ json: { ok: true } }])
    const failRun = runCode(codeNodes['Verificar resultado'], [{ json: { ok: false, error: 'mysqldump falhou' } }])
    okRun.length === 0 && failRun.length === 1 ? pass('alerta só quando o backup falha') : fail('lógica de alerta do backup')
  }
  if (file.startsWith('07')) {
    const js = codeNodes['Avaliar e evitar alertas repetidos']
    const extra = { staticData: {}, nodes: { 'Saúde da API': { json: { status: 'ok' } }, 'Saúde das integrações': { json: { data: { problems: ['2 evento(s) falharam'] } } } } }
    const a = runCode(js, [], extra)
    const b = runCode(js, [], extra)
    extra.nodes['Saúde das integrações'] = { json: { data: { problems: [] } } }
    const c = runCode(js, [], extra)
    a.length > 0 && b.length === 0 && c.length > 0 ? pass('alerta na falha, sem repetir, aviso de normalização') : fail(`deduplicação de alertas (${a.length},${b.length},${c.length})`)
  }
}

console.log(failures ? `\n${failures} falha(s)` : '\nTodos os workflows válidos.')
process.exit(failures ? 1 : 0)

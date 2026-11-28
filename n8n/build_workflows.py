"""
Gera os workflows do n8n do CyberFood (arquivos JSON importáveis).

    python3 n8n/build_workflows.py

Os JSONs ficam em n8n/workflows/. Variáveis usadas via $env (ver n8n/README.md):
  CYBERFOOD_API_URL, CYBERFOOD_WEBHOOK_SECRET, EVOLUTION_API_URL, EVOLUTION_INSTANCE,
  MAIL_FROM, ALERT_EMAIL, ALERT_WHATSAPP, BACKUP_RUNNER_URL
Credenciais (criar no n8n com estes NOMES):
  "CyberFood - Webhook Token"  (Header Auth: X-CyberFood-Token)
  "CyberFood - API Key"        (Header Auth: X-Integration-Key)
  "Evolution API"              (Header Auth: apikey)
  "Backup Runner"              (Header Auth: Authorization = Bearer <token>)
  "SMTP CyberFood"             (SMTP)
"""
import json
import os
import uuid

OUT = os.path.join(os.path.dirname(__file__), 'workflows')
os.makedirs(OUT, exist_ok=True)

CRED = {
    'webhook': {'httpHeaderAuth': {'id': 'cf-webhook-token', 'name': 'CyberFood - Webhook Token'}},
    'api': {'httpHeaderAuth': {'id': 'cf-api-key', 'name': 'CyberFood - API Key'}},
    'evolution': {'httpHeaderAuth': {'id': 'cf-evolution', 'name': 'Evolution API'}},
    'backup': {'httpHeaderAuth': {'id': 'cf-backup', 'name': 'Backup Runner'}},
    'smtp': {'smtp': {'id': 'cf-smtp', 'name': 'SMTP CyberFood'}},
}


def node(name, type_, version, params, pos, creds=None, **extra):
    n = {
        'parameters': params,
        'id': str(uuid.uuid5(uuid.NAMESPACE_URL, 'cyberfood/' + name + type_)),
        'name': name,
        'type': type_,
        'typeVersion': version,
        'position': pos,
    }
    if creds:
        n['credentials'] = creds
    n.update(extra)
    return n


def connect(*pairs):
    """pairs: (origem, destino) ou (origem, destino, indice_saida)"""
    conns = {}
    for p in pairs:
        src, dst = p[0], p[1]
        out = p[2] if len(p) > 2 else 0
        outs = conns.setdefault(src, {'main': []})['main']
        while len(outs) <= out:
            outs.append([])
        outs[out].append({'node': dst, 'type': 'main', 'index': 0})
    return conns


def workflow(name, nodes, connections, tags):
    return {
        'name': name,
        'nodes': nodes,
        'connections': connections,
        'active': False,
        'settings': {'executionOrder': 'v1', 'timezone': 'America/Sao_Paulo', 'saveManualExecutions': True},
        'tags': [{'name': t} for t in tags],
        'pinData': {},
        'meta': {'templateCredsSetupCompleted': False},
    }


def save(filename, wf):
    with open(os.path.join(OUT, filename), 'w', encoding='utf-8') as f:
        json.dump(wf, f, ensure_ascii=False, indent=2)
    print('ok', filename)


# ---------------------------------------------------------------------------
# Blocos reutilizados
# ---------------------------------------------------------------------------
def webhook(path, pos):
    return node(f'Webhook {path}', 'n8n-nodes-base.webhook', 2, {
        'httpMethod': 'POST',
        'path': path,
        'authentication': 'headerAuth',
        'responseMode': 'onReceived',
        'options': {},
    }, pos, CRED['webhook'], webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, 'cyberfood/wh/' + path)))


VERIFY_JS = r"""
// Valida a origem: assinatura HMAC-SHA256 do backend + janela de 5 minutos (anti-replay).
// Requer NODE_FUNCTION_ALLOW_BUILTIN=crypto e a variável CYBERFOOD_WEBHOOK_SECRET.
const crypto = require('crypto');
const secret = $env.CYBERFOOD_WEBHOOK_SECRET;
const out = [];
for (const item of $input.all()) {
  const h = item.json.headers || {};
  const body = item.json.body || {};
  if (secret) {
    const ts = String(h['x-cyberfood-timestamp'] || '');
    const sig = String(h['x-cyberfood-signature'] || '');
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(ts + '.' + JSON.stringify(body)).digest('hex');
    const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
    if (!fresh || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      throw new Error('Assinatura inválida ou evento expirado: ' + (body.eventId || 'sem id'));
    }
  }
  out.push({ json: body });
}
return out;
"""


def verify(pos):
    return node('Validar assinatura', 'n8n-nodes-base.code', 2, {'mode': 'runOnceForAllItems', 'jsCode': VERIFY_JS.strip()}, pos)


def dedupe(pos):
    # Evita processar o mesmo evento duas vezes (o backend entrega "pelo menos uma vez").
    return node('Ignorar eventos repetidos', 'n8n-nodes-base.removeDuplicates', 2, {
        'operation': 'removeItemsSeenInPreviousExecutions',
        'logic': 'removeItemsWithAlreadySeenKeyValues',
        'dedupeValue': '={{ $json.eventId }}',
        'options': {'historySize': 10000},
    }, pos)


def route_channel(pos):
    return node('Canal', 'n8n-nodes-base.switch', 3.2, {
        'rules': {'values': [
            {
                'conditions': {
                    'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict', 'version': 2},
                    'conditions': [{'leftValue': '={{ $json.channel }}', 'rightValue': 'whatsapp',
                                    'operator': {'type': 'string', 'operation': 'equals'}}],
                    'combinator': 'and',
                },
                'renameOutput': True, 'outputKey': 'whatsapp',
            },
            {
                'conditions': {
                    'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict', 'version': 2},
                    'conditions': [{'leftValue': '={{ $json.channel }}', 'rightValue': 'email',
                                    'operator': {'type': 'string', 'operation': 'equals'}}],
                    'combinator': 'and',
                },
                'renameOutput': True, 'outputKey': 'email',
            },
        ]},
        'options': {},
    }, pos)


def whatsapp(pos, name='Enviar WhatsApp (Evolution API)'):
    return node(name, 'n8n-nodes-base.httpRequest', 4.2, {
        'method': 'POST',
        'url': '={{ $env.EVOLUTION_API_URL }}/message/sendText/{{ $env.EVOLUTION_INSTANCE }}',
        'authentication': 'genericCredentialType',
        'genericAuthType': 'httpHeaderAuth',
        'sendBody': True,
        'specifyBody': 'json',
        'jsonBody': '={{ JSON.stringify({ number: $json.to, text: $json.text }) }}',
        'options': {'timeout': 15000},
    }, pos, CRED['evolution'], retryOnFail=True, maxTries=3, waitBetweenTries=5000, onError='continueRegularOutput')


def email(pos, name='Enviar e-mail'):
    return node(name, 'n8n-nodes-base.emailSend', 2.1, {
        'fromEmail': '={{ $env.MAIL_FROM }}',
        'toEmail': '={{ $json.to }}',
        'subject': '={{ $json.subject }}',
        'emailFormat': 'html',
        'html': '={{ $json.html }}',
        'options': {'appendAttribution': False},
    }, pos, CRED['smtp'], retryOnFail=True, maxTries=3, waitBetweenTries=5000, onError='continueRegularOutput')


def api_call(name, method, path, pos, body=None):
    params = {
        'method': method,
        'url': '={{ $env.CYBERFOOD_API_URL }}' + path,
        'authentication': 'genericCredentialType',
        'genericAuthType': 'httpHeaderAuth',
        'options': {'timeout': 30000},
    }
    if body is not None:
        params.update({'sendBody': True, 'specifyBody': 'json', 'jsonBody': body})
    return node(name, 'n8n-nodes-base.httpRequest', 4.2, params, pos, CRED['api'], retryOnFail=True, maxTries=3, waitBetweenTries=10000)


def code(name, js, pos):
    return node(name, 'n8n-nodes-base.code', 2, {'mode': 'runOnceForAllItems', 'jsCode': js.strip()}, pos)


def schedule(name, cron, pos):
    return node(name, 'n8n-nodes-base.scheduleTrigger', 1.2, {
        'rule': {'interval': [{'field': 'cronExpression', 'expression': cron}]},
    }, pos)


HELPERS_JS = r"""
const brl = v => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
// Telefone BR -> formato internacional só com dígitos (55 + DDD + número)
const phone = p => { const d = String(p || '').replace(/\D/g, ''); if (!d) return null; return d.startsWith('55') && d.length >= 12 ? d : '55' + d; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const layout = (title, body) => `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#18181b">
  <h2 style="color:#f97316;margin-bottom:4px">CyberFood</h2><h3 style="margin-top:0">${esc(title)}</h3>${body}
  <p style="color:#71717a;font-size:12px;margin-top:24px">Mensagem automática do CyberFood. Não responda este e-mail.</p></div>`;
const itens = p => (p.itens || []).map(i => `${i.quantidade}x ${i.nome}`).join(', ');
"""

# ---------------------------------------------------------------------------
# 01 — Pedidos
# ---------------------------------------------------------------------------
ORDERS_JS = HELPERS_JS + r"""
const out = [];
for (const { json: ev } of $input.all()) {
  const d = ev.data || {};
  const p = d.pedido || {}, c = d.cliente || {}, t = d.foodTruck || {};
  const clientPhone = phone(c.telefone), truckPhone = phone(t.whatsapp);
  const push = (channel, to, extra) => { if (to) out.push({ json: { channel, to, eventId: ev.eventId, type: ev.type, ...extra } }); };
  switch (ev.type) {
    case 'pedido.confirmado':
      if (t.notificarNovosPedidos) push('whatsapp', truckPhone, { text: `🔔 Novo pedido ${p.numero} no CyberFood\n${itens(p)}\nTotal: ${brl(p.total)} (${p.formaPagamento})${p.observacoes ? '\nObs.: ' + p.observacoes : ''}\nAbrir painel: ${t.painelUrl}` });
      push('email', c.email, { subject: `Pedido ${p.numero} confirmado — ${t.nome}`, html: layout(`Recebemos seu pedido ${p.numero}`, `<p>Olá, ${esc(c.nome)}! Seu pedido em <b>${esc(t.nome)}</b> foi enviado para a cozinha.</p><p>${esc(itens(p))}<br><b>Total: ${brl(p.total)}</b></p><p>Retirada: ${esc(t.endereco)}</p><p><a href="${p.acompanhamentoUrl}">Acompanhar pedido</a></p>`) });
      push('whatsapp', clientPhone, { text: `✅ ${t.nome} recebeu seu pedido ${p.numero}. Acompanhe: ${p.acompanhamentoUrl}` });
      break;
    case 'pedido.status_alterado':
      if (p.status === 'ACEITO') push('whatsapp', clientPhone, { text: `👨‍🍳 ${t.nome} aceitou seu pedido ${p.numero}.` });
      if (p.status === 'RETIRADO') push('email', c.email, { subject: `Obrigado pelo pedido ${p.numero}!`, html: layout('Bom apetite!', `<p>Que tal avaliar ${esc(t.nome)}? <a href="${p.acompanhamentoUrl}">Avaliar pedido</a></p>`) });
      break;
    case 'pedido.pronto':
      push('whatsapp', clientPhone, { text: `🍔 Seu pedido ${p.numero} está PRONTO para retirada em ${t.nome}!\n📍 ${t.endereco}` });
      push('email', c.email, { subject: `Pedido ${p.numero} pronto para retirada`, html: layout('Seu pedido está pronto!', `<p>Pode retirar em <b>${esc(t.nome)}</b> — ${esc(t.endereco)}.</p>`) });
      break;
    case 'pedido.recusado': {
      const refund = p.formaPagamento !== 'DINHEIRO' ? '<p>O valor pago será estornado automaticamente pela operadora de pagamento.</p>' : '';
      push('email', c.email, { subject: `Pedido ${p.numero} não pôde ser aceito`, html: layout('Pedido recusado', `<p>${esc(t.nome)} não conseguiu aceitar seu pedido.</p><p>Motivo: <b>${esc(p.motivoRecusa)}</b></p>${refund}`) });
      push('whatsapp', clientPhone, { text: `😕 ${t.nome} não pôde aceitar seu pedido ${p.numero}. Motivo: ${p.motivoRecusa}.${p.formaPagamento !== 'DINHEIRO' ? ' O valor será estornado.' : ''}` });
      break;
    }
    case 'pedido.cancelado':
      push('email', c.email, { subject: `Pedido ${p.numero} cancelado`, html: layout('Pedido cancelado', `<p>Seu pedido em ${esc(t.nome)} foi cancelado.${p.motivoRecusa ? ' Motivo: ' + esc(p.motivoRecusa) : ''}</p>`) });
      if (d.canceladoPor === 'cliente') push('whatsapp', truckPhone, { text: `❌ O cliente cancelou o pedido ${p.numero}.` });
      break;
  }
}
return out;
"""

n = [
    webhook('cyberfood-pedidos', [0, 300]),
    verify([220, 300]),
    dedupe([440, 300]),
    code('Montar notificações', ORDERS_JS, [660, 300]),
    route_channel([880, 300]),
    whatsapp([1100, 200]),
    email([1100, 400]),
]
save('01-pedidos.json', workflow('CyberFood · 01 Pedidos (confirmação, pronto, recusa)', n, connect(
    ('Webhook cyberfood-pedidos', 'Validar assinatura'),
    ('Validar assinatura', 'Ignorar eventos repetidos'),
    ('Ignorar eventos repetidos', 'Montar notificações'),
    ('Montar notificações', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'pedidos']))

# ---------------------------------------------------------------------------
# 02 — Estoque crítico
# ---------------------------------------------------------------------------
STOCK_JS = HELPERS_JS + r"""
const out = [];
for (const { json: ev } of $input.all()) {
  const d = ev.data || {};
  if (!d.notificar) continue; // gerente desativou alertas de estoque
  const lista = (d.insumos || []).map(i => `• ${i.nome}: ${i.quantidadeAtual} ${i.unidade} (mínimo ${i.estoqueMinimo}) → comprar ~${i.sugestaoCompra} ${i.unidade}`).join('\n');
  const rows = (d.insumos || []).map(i => `<tr><td>${esc(i.nome)}</td><td>${i.quantidadeAtual} ${esc(i.unidade)}</td><td>${i.estoqueMinimo}</td><td><b>${i.sugestaoCompra} ${esc(i.unidade)}</b></td></tr>`).join('');
  const base = { eventId: ev.eventId, type: ev.type };
  if (d.gerente?.email) out.push({ json: { ...base, channel: 'email', to: d.gerente.email, subject: `⚠️ Estoque crítico — ${d.foodTruck.nome}`,
    html: layout('Insumos no estoque mínimo', `<p>Olá, ${esc(d.gerente.nome)}. Estes insumos atingiram o estoque mínimo:</p><table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th>Insumo</th><th>Atual</th><th>Mínimo</th><th>Sugestão de compra</th></tr>${rows}</table>`) } });
  const wa = phone(d.gerente?.whatsapp);
  if (wa) out.push({ json: { ...base, channel: 'whatsapp', to: wa, text: `⚠️ Estoque crítico em ${d.foodTruck.nome}:\n${lista}` } });
}
return out;
"""
n = [
    webhook('cyberfood-estoque', [0, 300]),
    verify([220, 300]),
    dedupe([440, 300]),
    code('Montar alerta', STOCK_JS, [660, 300]),
    route_channel([880, 300]),
    whatsapp([1100, 200]),
    email([1100, 400]),
]
save('02-estoque-critico.json', workflow('CyberFood · 02 Estoque crítico', n, connect(
    ('Webhook cyberfood-estoque', 'Validar assinatura'),
    ('Validar assinatura', 'Ignorar eventos repetidos'),
    ('Ignorar eventos repetidos', 'Montar alerta'),
    ('Montar alerta', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'estoque']))

# ---------------------------------------------------------------------------
# 03 — Contas (boas-vindas e recuperação de senha)
# ---------------------------------------------------------------------------
ACCOUNTS_JS = HELPERS_JS + r"""
const out = [];
for (const { json: ev } of $input.all()) {
  const d = ev.data || {};
  const base = { eventId: ev.eventId, type: ev.type, channel: 'email' };
  if (ev.type === 'cliente.cadastrado') {
    out.push({ json: { ...base, to: d.cliente.email, subject: 'Bem-vindo(a) ao CyberFood! 🍔',
      html: layout(`Olá, ${d.cliente.nome}!`, `<p>Sua conta foi criada com sucesso com o e-mail <b>${esc(d.cliente.email)}</b>.</p><p>Agora é só escolher um food truck, pedir pelo app e retirar sem fila.</p><p><a href="${d.loginUrl}">Acessar o CyberFood</a></p><p style="font-size:12px;color:#71717a">Se não foi você, ignore esta mensagem.</p>`) } });
  } else if (ev.type === 'food_truck.cadastrado') {
    out.push({ json: { ...base, to: d.responsavel.email, subject: `${d.foodTruck.nome} está no CyberFood!`,
      html: layout('Cadastro do food truck confirmado', `<p>Olá, ${esc(d.responsavel.nome)}! O food truck <b>${esc(d.foodTruck.nome)}</b> foi cadastrado.</p><ol><li>Cadastre seus produtos e insumos</li><li>Conecte o pagamento online (Configurações → Pagamentos)</li><li>Abra o truck para receber pedidos</li></ol><p><a href="${d.painelUrl}">Abrir painel</a></p>`) } });
  } else if (ev.type === 'usuario.senha_reset_solicitado') {
    out.push({ json: { ...base, to: d.usuario.email, subject: 'Redefinição de senha — CyberFood',
      html: layout('Redefinir senha', `<p>Recebemos um pedido para redefinir a senha da sua conta.</p><p><a href="${d.resetUrl}">Clique aqui para criar uma nova senha</a> (válido por ${d.expiraEmMinutos} minutos).</p><p>Se não foi você, ignore este e-mail — sua senha continua a mesma.</p>`) } });
  }
}
return out;
"""
n = [
    webhook('cyberfood-contas', [0, 300]),
    verify([220, 300]),
    dedupe([440, 300]),
    code('Montar e-mail', ACCOUNTS_JS, [660, 300]),
    email([880, 300]),
]
save('03-contas.json', workflow('CyberFood · 03 Cadastro e senha', n, connect(
    ('Webhook cyberfood-contas', 'Validar assinatura'),
    ('Validar assinatura', 'Ignorar eventos repetidos'),
    ('Ignorar eventos repetidos', 'Montar e-mail'),
    ('Montar e-mail', 'Enviar e-mail'),
), ['cyberfood', 'contas']))

# ---------------------------------------------------------------------------
# 04 — Relatório diário
# ---------------------------------------------------------------------------
REPORT_JS = HELPERS_JS + r"""
const out = [];
const res = $input.first().json.data || {};
for (const r of res.reports || []) {
  const pay = (r.porFormaPagamento || []).map(x => `<li>${esc(x.method)}: ${x.orders} pedido(s) — ${brl(x.revenue)}</li>`).join('') || '<li>Sem vendas</li>';
  const top = (r.maisVendidos || []).map(x => `<li>${esc(x.name)} — ${x.quantity} un.</li>`).join('') || '<li>—</li>';
  const html = layout(`Resumo de ${res.date.split('-').reverse().join('/')} — ${r.foodTruck.nome}`, `
    <p><b>Faturamento:</b> ${brl(r.faturamento)}<br><b>Pedidos:</b> ${r.pedidos}<br><b>Ticket médio:</b> ${brl(r.ticketMedio)}<br>
    <b>Tempo médio de preparo:</b> ${r.tempoMedioPreparoMin ?? '—'} min<br><b>Recusados/cancelados:</b> ${r.recusados}/${r.cancelados}</p>
    <h4>Por forma de pagamento</h4><ul>${pay}</ul><h4>Mais vendidos</h4><ol>${top}</ol>
    <h4>Estoque</h4><p>${r.estoque.critical} insumo(s) crítico(s) · ${r.estoque.toRestock} para repor · ${r.estoque.lotsExpiringIn3Days} lote(s) vencendo em 3 dias</p>`);
  out.push({ json: { channel: 'email', to: r.gerente.email, subject: `📊 Relatório diário — ${r.foodTruck.nome}`, html } });
  const wa = phone(r.gerente.whatsapp);
  if (wa) out.push({ json: { channel: 'whatsapp', to: wa, text: `📊 ${r.foodTruck.nome} — ${res.date.split('-').reverse().join('/')}\nFaturamento: ${brl(r.faturamento)}\nPedidos: ${r.pedidos} · Ticket médio: ${brl(r.ticketMedio)}` } });
}
return out;
"""
n = [
    schedule('Todo dia às 06:30', '0 30 6 * * *', [0, 300]),
    api_call('Buscar relatório de ontem', 'GET', '/integrations/n8n/reports/daily', [220, 300]),
    code('Montar relatórios', REPORT_JS, [440, 300]),
    route_channel([660, 300]),
    whatsapp([880, 200]),
    email([880, 400]),
]
save('04-relatorio-diario.json', workflow('CyberFood · 04 Relatório diário de vendas', n, connect(
    ('Todo dia às 06:30', 'Buscar relatório de ontem'),
    ('Buscar relatório de ontem', 'Montar relatórios'),
    ('Montar relatórios', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'relatorios']))

# ---------------------------------------------------------------------------
# 05 — Reabastecimento
# ---------------------------------------------------------------------------
RESTOCK_JS = HELPERS_JS + r"""
const out = [];
for (const s of ($input.first().json.data || {}).summaries || []) {
  const rows = s.itens.map(i => `<tr><td>${esc(i.name)}</td><td>${esc(i.level)}</td><td>${i.quantity} ${esc(i.unit)}</td><td><b>${i.suggestedPurchase} ${esc(i.unit)}</b></td></tr>`).join('');
  out.push({ json: { channel: 'email', to: s.gerente.email, subject: `🛒 Lista de compras — ${s.foodTruck.nome} (${s.totalItens} itens)`,
    html: layout('Itens para reposição', `<p>${s.criticos} crítico(s). Sugestão = completar até o estoque máximo.</p><table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th>Insumo</th><th>Nível</th><th>Atual</th><th>Comprar</th></tr>${rows}</table>`) } });
  const wa = phone(s.gerente.whatsapp);
  if (wa) out.push({ json: { channel: 'whatsapp', to: wa, text: `🛒 Compras para ${s.foodTruck.nome}:\n` + s.itens.map(i => `• ${i.name}: ${i.suggestedPurchase} ${i.unit}`).join('\n') } });
}
return out;
"""
n = [
    schedule('Todo dia às 07:00', '0 0 7 * * *', [0, 300]),
    api_call('Buscar itens para repor', 'GET', '/integrations/n8n/restock/summary', [220, 300]),
    code('Consolidar lista de compras', RESTOCK_JS, [440, 300]),
    route_channel([660, 300]),
    whatsapp([880, 200]),
    email([880, 400]),
]
save('05-reabastecimento.json', workflow('CyberFood · 05 Reabastecimento (lista de compras)', n, connect(
    ('Todo dia às 07:00', 'Buscar itens para repor'),
    ('Buscar itens para repor', 'Consolidar lista de compras'),
    ('Consolidar lista de compras', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'estoque']))

# ---------------------------------------------------------------------------
# 06 — Backup
# ---------------------------------------------------------------------------
BACKUP_ALERT_JS = HELPERS_JS + r"""
const r = $input.first().json;
const ok = r && r.ok === true;
if (ok) return [];
return [{ json: { channel: 'email', to: $env.ALERT_EMAIL, subject: '🚨 Backup do CyberFood FALHOU',
  html: layout('Falha no backup', `<p>O backup agendado não foi concluído.</p><pre>${esc(JSON.stringify(r, null, 2)).slice(0, 3000)}</pre>`) } }];
"""
n = [
    schedule('Todo dia às 03:00', '0 0 3 * * *', [0, 300]),
    node('Executar backup', 'n8n-nodes-base.httpRequest', 4.2, {
        'method': 'POST',
        'url': '={{ $env.BACKUP_RUNNER_URL }}/backup',
        'authentication': 'genericCredentialType',
        'genericAuthType': 'httpHeaderAuth',
        'options': {'timeout': 900000, 'response': {'response': {'neverError': True}}},
    }, [220, 300], CRED['backup'], retryOnFail=True, maxTries=2, waitBetweenTries=60000, onError='continueRegularOutput'),
    code('Verificar resultado', BACKUP_ALERT_JS, [440, 300]),
    email([660, 300], 'Alertar falha'),
]
save('06-backup.json', workflow('CyberFood · 06 Backup diário do MySQL', n, connect(
    ('Todo dia às 03:00', 'Executar backup'),
    ('Executar backup', 'Verificar resultado'),
    ('Verificar resultado', 'Alertar falha'),
), ['cyberfood', 'infra']))

# ---------------------------------------------------------------------------
# 07 — Monitoramento
# ---------------------------------------------------------------------------
MONITOR_JS = HELPERS_JS + r"""
// Avalia a saúde e evita alertas repetidos: só avisa quando o estado muda
// ou, se continuar com problema, no máximo 1x por hora.
const state = $getWorkflowStaticData('global');
const health = $('Saúde da API').first().json;
const integ = $('Saúde das integrações').first().json;
const down = !health || health.status !== 'ok' || health.error;
const data = (integ && integ.data) || {};
const problems = down ? ['API ou banco de dados indisponível'] : (data.problems || []);
const now = Date.now();
const key = problems.join('|');
const changed = key !== (state.lastKey || '');
const stale = problems.length && now - (state.lastAlertAt || 0) > 3600000;
const out = [];
if (problems.length && (changed || stale)) {
  state.lastAlertAt = now;
  const html = layout('Problemas detectados no CyberFood', `<ul>${problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` +
    (data.failedEvents?.length ? `<h4>Eventos com falha</h4><pre>${esc(JSON.stringify(data.failedEvents, null, 2)).slice(0, 4000)}</pre>` : ''));
  if ($env.ALERT_EMAIL) out.push({ json: { channel: 'email', to: $env.ALERT_EMAIL, subject: '🚨 CyberFood: atenção necessária', html } });
  const wa = phone($env.ALERT_WHATSAPP);
  if (wa) out.push({ json: { channel: 'whatsapp', to: wa, text: '🚨 CyberFood:\n' + problems.join('\n') } });
} else if (!problems.length && state.lastKey) {
  if ($env.ALERT_EMAIL) out.push({ json: { channel: 'email', to: $env.ALERT_EMAIL, subject: '✅ CyberFood normalizado', html: layout('Tudo certo', '<p>Os problemas anteriores foram resolvidos.</p>') } });
}
state.lastKey = key;
return out;
"""
n = [
    schedule('A cada 5 minutos', '0 */5 * * * *', [0, 300]),
    node('Saúde da API', 'n8n-nodes-base.httpRequest', 4.2, {
        'url': '={{ $env.CYBERFOOD_API_URL.replace(/\\/api\\/v1$/, "") }}/health',
        'options': {'timeout': 10000, 'response': {'response': {'neverError': True}}},
    }, [220, 300], onError='continueRegularOutput', alwaysOutputData=True),
    api_call('Saúde das integrações', 'GET', '/integrations/n8n/health', [440, 300]),
    api_call('Reenviar eventos com falha', 'POST', '/integrations/n8n/jobs/retry-failed-events', [660, 120], '={{ {} }}'),
    api_call('Tentar estornos pendentes', 'POST', '/integrations/n8n/jobs/retry-refunds', [880, 120], '={{ {} }}'),
    code('Avaliar e evitar alertas repetidos', MONITOR_JS, [660, 400]),
    route_channel([880, 400]),
    whatsapp([1100, 320]),
    email([1100, 480]),
]
# a chamada de integrações não pode travar o fluxo se a API cair
n[2]['onError'] = 'continueRegularOutput'
n[2]['alwaysOutputData'] = True
n[3]['onError'] = 'continueRegularOutput'
n[4]['onError'] = 'continueRegularOutput'
save('07-monitoramento.json', workflow('CyberFood · 07 Monitoramento e novas tentativas', n, connect(
    ('A cada 5 minutos', 'Saúde da API'),
    ('Saúde da API', 'Saúde das integrações'),
    ('Saúde das integrações', 'Avaliar e evitar alertas repetidos'),
    ('Saúde das integrações', 'Reenviar eventos com falha'),
    ('Reenviar eventos com falha', 'Tentar estornos pendentes'),
    ('Avaliar e evitar alertas repetidos', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'infra']))

# ---------------------------------------------------------------------------
# 08 — Rotinas: expirar pagamentos não concluídos + limpeza técnica
# ---------------------------------------------------------------------------
n = [
    schedule('A cada 5 minutos', '0 */5 * * * *', [0, 200]),
    api_call('Expirar pagamentos pendentes', 'POST', '/integrations/n8n/jobs/expire-pending-payments', [220, 200], '={{ {} }}'),
    schedule('Domingo às 04:00', '0 0 4 * * 0', [0, 420]),
    api_call('Limpar dados técnicos antigos', 'POST', '/integrations/n8n/jobs/purge', [220, 420], '={{ { "days": 30 } }}'),
]
save('08-rotinas.json', workflow('CyberFood · 08 Rotinas (pagamentos expirados e limpeza)', n, connect(
    ('A cada 5 minutos', 'Expirar pagamentos pendentes'),
    ('Domingo às 04:00', 'Limpar dados técnicos antigos'),
), ['cyberfood', 'infra']))

# ---------------------------------------------------------------------------
# 09 — Monitor de falhas de integração (eventos do backend + erros do n8n)
# ---------------------------------------------------------------------------
INTEG_JS = HELPERS_JS + r"""
const out = [];
for (const { json } of $input.all()) {
  // Vem do webhook (evento do backend) ou do Error Trigger (falha de um workflow)
  const isEvent = !!json.type;
  const title = isEvent ? `Falha de integração: ${json.type}` : `Workflow com erro: ${json.workflow?.name || '?'}`;
  const detail = isEvent ? json.data : { node: json.execution?.lastNodeExecuted, erro: json.execution?.error?.message, url: json.execution?.url };
  if ($env.ALERT_EMAIL) out.push({ json: { channel: 'email', to: $env.ALERT_EMAIL, subject: '🚨 ' + title, html: layout(title, `<pre>${esc(JSON.stringify(detail, null, 2)).slice(0, 4000)}</pre>`) } });
  const wa = phone($env.ALERT_WHATSAPP);
  if (wa) out.push({ json: { channel: 'whatsapp', to: wa, text: '🚨 ' + title } });
}
return out;
"""
n = [
    webhook('cyberfood-monitoramento', [0, 200]),
    verify([220, 200]),
    dedupe([440, 200]),
    node('Erro em qualquer workflow', 'n8n-nodes-base.errorTrigger', 1, {}, [220, 440]),
    code('Montar alerta', INTEG_JS, [660, 300]),
    route_channel([880, 300]),
    whatsapp([1100, 200]),
    email([1100, 400]),
]
save('09-falhas-integracao.json', workflow('CyberFood · 09 Falhas de integração (Error Workflow)', n, connect(
    ('Webhook cyberfood-monitoramento', 'Validar assinatura'),
    ('Validar assinatura', 'Ignorar eventos repetidos'),
    ('Ignorar eventos repetidos', 'Montar alerta'),
    ('Erro em qualquer workflow', 'Montar alerta'),
    ('Montar alerta', 'Canal'),
    ('Canal', 'Enviar WhatsApp (Evolution API)', 0),
    ('Canal', 'Enviar e-mail', 1),
), ['cyberfood', 'infra']))

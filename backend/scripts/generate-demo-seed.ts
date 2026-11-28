/**
 * Gera database/03_seed_demo.sql a partir dos dados simulados que o frontend
 * usava no localStorage (frontend/src/lib/seed.ts), para que a demo continue
 * idêntica — agora persistida no MySQL.
 *
 *   npx tsx scripts/generate-demo-seed.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import {
  DEMO_FOOD_TRUCKS, DEMO_PRODUCTS, DEMO_INVENTORY, DEMO_REVIEWS, DEMO_ORDERS, DEMO_USERS,
} from '../../frontend/src/lib/seed.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.resolve(here, '../../database/03_seed_demo.sql')

const s = (v: unknown) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`)
const n = (v: number | null | undefined) => (v === null || v === undefined ? 'NULL' : String(v))
const dt = (iso: string) => s(new Date(iso).toISOString().slice(0, 19).replace('T', ' '))
const PAY: Record<string, string> = { PIX: 'PIX', 'Cartão de crédito': 'CARTAO_CREDITO', 'Cartão de débito': 'CARTAO_DEBITO', 'Dinheiro na retirada': 'DINHEIRO' }
const STATUS: Record<string, string> = { Novo: 'NOVO', Aceito: 'ACEITO', Preparando: 'PREPARANDO', 'Pronto para retirada': 'PRONTO', Retirado: 'RETIRADO' }

const lines: string[] = [
  '-- Gerado por backend/scripts/generate-demo-seed.ts — dados de DEMONSTRAÇÃO (não usar em produção)',
  '-- Senha de todas as contas demo: senha123',
  'SET NAMES utf8mb4;',
  'USE db_cyberfood;',
  'SET FOREIGN_KEY_CHECKS = 0;',
  'SET @cf_usuario_id = NULL;',
]

// ---- IDs numéricos estáveis ----
const userIds = new Map<string, number>()
const truckIds = new Map<string, number>()
const productIds = new Map<string, number>()
const invIds = new Map<string, number>()
const addonIds = new Map<string, number>()
const orderIds = new Map<string, number>()

const hash = bcrypt.hashSync('senha123', 10)

// Usuários (inclui clientes citados nas avaliações/pedidos que não estavam em DEMO_USERS)
const users = [...DEMO_USERS.map(u => ({ id: u.id, name: u.name, email: u.email, type: u.type, createdAt: u.createdAt }))]
for (const r of [...DEMO_REVIEWS, ...DEMO_ORDERS]) {
  if (!users.find(u => u.id === r.clientId)) {
    users.push({ id: r.clientId, name: r.clientName, email: `${r.clientId}@demo.com`, type: 'client', createdAt: '2024-04-01T10:00:00Z' })
  }
}
users.forEach((u, i) => userIds.set(u.id, i + 1))
for (const u of users) {
  lines.push(`INSERT INTO usuario (id, nome, email, senha_hash, papel, aceite_termos_em, criado_em) VALUES (${userIds.get(u.id)}, ${s(u.name)}, ${s(u.email)}, ${s(hash)}, '${u.type === 'owner' ? 'GERENTE' : 'CLIENTE'}', ${dt(u.createdAt)}, ${dt(u.createdAt)});`)
}

DEMO_FOOD_TRUCKS.forEach((t, i) => truckIds.set(t.id, i + 1))
for (const t of DEMO_FOOD_TRUCKS) {
  const id = truckIds.get(t.id)!
  const online = t.acceptedPayments.some(p => p !== 'Dinheiro na retirada')
  lines.push(`INSERT INTO food_truck (id, dono_id, nome, cnpj, descricao, categoria, telefone, whatsapp, localizacao, imagem_url, aberto, tempo_preparo_label, plano_codigo, demo, nota_media, total_avaliacoes, gateway_provedor, gateway_ambiente, criado_em) VALUES (${id}, ${userIds.get(t.ownerId)}, ${s(t.name)}, ${s(t.cnpj.replace(/\D/g, ''))}, ${s(t.description)}, ${s(t.category)}, ${s(t.phone)}, ${s(t.phone)}, ${s(t.location)}, ${s(t.image)}, ${t.isOpen ? 1 : 0}, ${s(t.prepTime)}, ${s(t.subscriptionPlan)}, 1, ${t.avgRating}, ${t.totalReviews}, ${online ? "'SIMULADOR'" : 'NULL'}, 'SANDBOX', ${dt(t.createdAt)});`)
  lines.push(`INSERT INTO truck_membro (truck_id, usuario_id, papel) VALUES (${id}, ${userIds.get(t.ownerId)}, 'GERENTE');`)
  lines.push(`INSERT INTO assinatura (truck_id, plano_codigo, valor_mensal, inicio_em) SELECT ${id}, codigo, preco_mensal, ${dt(t.createdAt)} FROM plano WHERE codigo = ${s(t.subscriptionPlan)};`)
  for (const [dia, h] of Object.entries(t.hours)) {
    lines.push(`INSERT INTO horario_funcionamento (truck_id, dia, aberto, inicio, fim) VALUES (${id}, '${dia}', ${h.open ? 1 : 0}, '${h.start}', '${h.end}');`)
  }
  for (const p of t.acceptedPayments) lines.push(`INSERT INTO truck_forma_pagamento (truck_id, forma) VALUES (${id}, '${PAY[p]}');`)
}

DEMO_INVENTORY.forEach((it, i) => invIds.set(it.id, i + 1))
for (const it of DEMO_INVENTORY) {
  lines.push(`INSERT INTO insumo (id, truck_id, nome, categoria, unidade_medida, quantidade_atual, estoque_minimo, estoque_maximo) VALUES (${invIds.get(it.id)}, ${truckIds.get(it.foodTruckId)}, ${s(it.name)}, ${s(it.category)}, ${s(it.unit)}, ${it.quantity}, ${it.minStock}, ${it.maxStock});`)
  if (it.quantity > 0) lines.push(`INSERT INTO movimentacao_estoque (truck_id, insumo_id, tipo, quantidade, saldo_apos, observacao) VALUES (${truckIds.get(it.foodTruckId)}, ${invIds.get(it.id)}, 'ENTRADA', ${it.quantity}, ${it.quantity}, 'Saldo inicial (demo)');`)
}

let addonSeq = 1
DEMO_PRODUCTS.forEach((p, i) => productIds.set(p.id, i + 1))
for (const p of DEMO_PRODUCTS) {
  const id = productIds.get(p.id)!
  lines.push(`INSERT INTO produto (id, truck_id, nome, descricao, preco, imagem_url, categoria, ingredientes, disponivel, criado_em) VALUES (${id}, ${truckIds.get(p.foodTruckId)}, ${s(p.name)}, ${s(p.description)}, ${p.price.toFixed(2)}, ${s(p.image)}, ${s(p.category)}, ${s(JSON.stringify(p.ingredients ?? []))}, ${p.available ? 1 : 0}, ${dt(p.createdAt)});`)
  for (const r of p.recipe ?? []) {
    if (invIds.has(r.inventoryItemId)) lines.push(`INSERT INTO ficha_tecnica (produto_id, insumo_id, quantidade) VALUES (${id}, ${invIds.get(r.inventoryItemId)}, ${r.quantity});`)
  }
  for (const a of p.addons ?? []) {
    addonIds.set(a.id, addonSeq)
    const inv = a.inventoryItemId && invIds.has(a.inventoryItemId) ? invIds.get(a.inventoryItemId) : null
    lines.push(`INSERT INTO produto_adicional (id, produto_id, nome, preco, insumo_id, qtd_consumo, disponivel) VALUES (${addonSeq}, ${id}, ${s(a.name)}, ${a.price.toFixed(2)}, ${n(inv)}, ${inv ? n(a.consumeQty) : 'NULL'}, ${a.available ? 1 : 0});`)
    addonSeq++
  }
}

DEMO_ORDERS.forEach((o, i) => orderIds.set(o.id, i + 1))
let itemSeq = 1
for (const o of DEMO_ORDERS) {
  const id = orderIds.get(o.id)!
  const status = STATUS[o.status] ?? 'RETIRADO'
  const total = o.items.reduce((sum, it) => sum + it.finalPrice * it.quantity, 0)
  lines.push(`INSERT INTO pedido (id, truck_id, cliente_id, status, forma_pagamento, pagamento_status, subtotal, desconto, taxa_servico, valor_total, observacoes, truck_nome, cliente_nome, estoque_baixado_em, criado_em, confirmado_em, aceito_em, pronto_em, retirado_em) VALUES (${id}, ${truckIds.get(o.foodTruckId)}, ${userIds.get(o.clientId)}, '${status}', '${PAY[o.paymentMethod]}', '${PAY[o.paymentMethod] === 'DINHEIRO' ? 'NAO_APLICAVEL' : 'APROVADO'}', ${total.toFixed(2)}, 0, 0, ${total.toFixed(2)}, ${s(o.notes || null)}, ${s(o.foodTruckName)}, ${s(o.clientName)}, ${status === 'RETIRADO' ? dt(o.createdAt) : 'NULL'}, ${dt(o.createdAt)}, ${dt(o.createdAt)}, ${status === 'RETIRADO' ? dt(o.createdAt) : 'NULL'}, ${status === 'RETIRADO' ? dt(o.updatedAt) : 'NULL'}, ${status === 'RETIRADO' ? dt(o.updatedAt) : 'NULL'});`)
  for (const it of o.items) {
    lines.push(`INSERT INTO item_pedido (id, pedido_id, produto_id, nome_produto, imagem_url, preco_cardapio, preco_unitario, preco_final_unitario, quantidade, subtotal) VALUES (${itemSeq}, ${id}, ${productIds.get(it.productId)}, ${s(it.name)}, ${s(it.image)}, ${it.price.toFixed(2)}, ${it.price.toFixed(2)}, ${it.finalPrice.toFixed(2)}, ${it.quantity}, ${(it.finalPrice * it.quantity).toFixed(2)});`)
    for (const a of it.addons ?? []) lines.push(`INSERT INTO item_pedido_adicional (item_pedido_id, adicional_id, nome, preco) VALUES (${itemSeq}, ${n(addonIds.get(a.addonId))}, ${s(a.name)}, ${a.price.toFixed(2)});`)
    itemSeq++
  }
  lines.push(`INSERT INTO pedido_status_historico (pedido_id, status_anterior, status_novo, observacao, criado_em) VALUES (${id}, NULL, '${status}', 'Importado da demo', ${dt(o.createdAt)});`)
}

const usedOrders = new Set<number>()
for (const r of DEMO_REVIEWS) {
  let pedido = orderIds.get(r.orderId)
  if (pedido && usedOrders.has(pedido)) pedido = undefined
  if (pedido) usedOrders.add(pedido)
  lines.push(`INSERT INTO avaliacao (truck_id, cliente_id, pedido_id, nota, comentario, cliente_nome, criado_em) VALUES (${truckIds.get(r.foodTruckId)}, ${userIds.get(r.clientId)}, ${n(pedido ?? null)}, ${r.rating}, ${s(r.comment)}, ${s(r.clientName)}, ${dt(r.createdAt)});`)
}

lines.push('SET FOREIGN_KEY_CHECKS = 1;', '')
fs.writeFileSync(out, lines.join('\n'))
console.log(`OK: ${out} (${users.length} usuários, ${DEMO_FOOD_TRUCKS.length} trucks, ${DEMO_PRODUCTS.length} produtos, ${DEMO_ORDERS.length} pedidos)`)

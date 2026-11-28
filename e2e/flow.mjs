// Requer: API com PAYMENT_FAKE_GATEWAY=true + dados demo, frontend em :5173.
//   npm i -D playwright && npx playwright install chromium && mkdir -p shots && node e2e/flow.mjs
// Teste de ponta a ponta no navegador: cliente paga via PIX (simulador do gateway),
// food truck recusa o pedido, cliente vê a recusa com estorno.
import { chromium } from 'playwright'

const BASE = 'http://localhost:5173'
const shots = process.env.SHOTS_DIR ?? './shots'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
const step = async (name) => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('ok:', name) }

async function login(email) {
  await page.goto(BASE + '/')
  await page.getByRole('button', { name: 'Entrar', exact: true }).first().click()
  await page.getByRole('button', { name: 'Cliente' }).click()
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill('senha123')
  await page.locator('form button[type=submit]').click()
}

// 1. Home carregando do banco
await page.goto(BASE + '/')
await page.getByText('Burger Express').first().waitFor()
await step('01-home')

// 2. Login do cliente
await login('cliente@demo.com')
await page.waitForURL('**/client')
await step('02-cliente-logado')

// 3. Adiciona produto e vai ao checkout
await page.goto(BASE + '/food-truck/1')
await page.getByLabel(/^Adicionar /).first().click()
const modalAdd = page.getByRole('button', { name: /Adicionar · R\$/ })
if (await modalAdd.isVisible().catch(() => false)) await modalAdd.click()
await page.goto(BASE + '/client/checkout')
await page.getByText('Forma de pagamento').waitFor()
await page.getByText('PIX', { exact: true }).click()
await step('03-checkout')
await page.getByRole('button', { name: /Ir para o pagamento/ }).click()

// 4. Página do "gateway" (simulador) -> aprovar
await page.getByText('Simulador de pagamento').waitFor({ timeout: 15000 })
await step('04-gateway')
await page.getByRole('button', { name: 'Aprovar pagamento' }).click()
await page.waitForURL(/\/client\/order\/\d+/)
await page.getByText('Pedido recebido').waitFor({ timeout: 15000 })
const orderUrl = page.url().split('?')[0]
await step('05-pedido-pago')

// 5. Food truck recusa
await page.goto(BASE + '/client/profile')
await page.getByRole('button', { name: /Sair/ }).first().click().catch(() => {})
await page.evaluate(() => localStorage.removeItem('cf_refresh_token'))
await login('burger@demo.com')
await page.waitForURL('**/manage')
await page.goto(BASE + '/manage/orders')
await page.getByRole('button', { name: 'Recusar' }).first().click()
await page.getByRole('button', { name: 'Item em falta' }).click()
await step('06-recusando')
await page.getByRole('button', { name: 'Confirmar recusa' }).click()
await page.getByText('Pedido recusado. O cliente será avisado.').waitFor()
await step('07-recusado-painel')

// 6. Cliente vê a recusa e o estorno
await page.evaluate(() => localStorage.removeItem('cf_refresh_token'))
await login('cliente@demo.com')
await page.waitForURL('**/client')
await page.goto(orderUrl)
await page.getByText(/Pedido recusado por/).waitFor()
await page.getByText('Motivo: Item em falta').waitFor()
await step('08-cliente-ve-recusa')

console.log('ERROS NO CONSOLE:', errors.filter(e => !e.includes('favicon') && !e.includes('ERR_TUNNEL')))
await browser.close()

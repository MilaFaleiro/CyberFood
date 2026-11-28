# CyberFood — Documentação da API REST

Base: `{PUBLIC_API_URL}/api/v1` · JSON UTF-8 · datas ISO-8601 em UTC · valores em reais (número com 2 casas).

## Convenções

**Sucesso**
```json
{ "data": { ... } }
```
**Erro**
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Informe um e-mail válido.", "details": [{ "path": "email", "message": "..." }] } }
```

| HTTP | Quando |
|---|---|
| 400 | validação (Zod) / JSON inválido |
| 401 | sem token, token expirado, credenciais erradas |
| 403 | perfil sem permissão ou truck de outro estabelecimento |
| 404 | recurso inexistente **ou de outro usuário** (não revela existência) |
| 409 | conflito de regra: e-mail/CNPJ duplicado, transição de status inválida, estoque insuficiente |
| 422 | regra de negócio: truck sem gateway, cupom inválido, produto indisponível |
| 429 | limite de requisições (geral 300/min por IP; login/cadastro 20 a cada 15 min) |
| 502 | gateway de pagamento indisponível |

**Autenticação:** `Authorization: Bearer <accessToken>` (JWT HS256, 15 min). Renove com `POST /auth/refresh` (rotação: o refresh token usado é revogado; reutilizar um token antigo derruba todas as sessões).

**Perfis:** `CLIENTE`, `GERENTE` (dono), `ATENDENTE` (cozinha). Rotas `/manage/food-trucks/{truckId}/...` exigem vínculo com o truck.

---

## Autenticação — `/auth`

| Método | Rota | Acesso | Descrição |
|---|---|---|---|
| POST | `/auth/register/client` | público | `{ name, email, password, phone? }` → sessão |
| POST | `/auth/register/food-truck` | público | `{ ownerName, email, password, foodTruck: { name, cnpj, description?, category?, phone?, location?, image?, hours? } }` |
| POST | `/auth/login` | público | `{ email, password }` |
| POST | `/auth/refresh` | público | `{ refreshToken }` |
| POST | `/auth/logout` | público | `{ refreshToken }` |
| POST | `/auth/forgot-password` | público | `{ email }` — sempre 200 (não revela se existe) |
| POST | `/auth/reset-password` | público | `{ token, password }` — token de uso único, 30 min |
| GET | `/auth/me` | logado | usuário atual |
| PATCH | `/auth/me` | logado | `{ name, phone? }` |
| POST | `/auth/me/password` | logado | `{ currentPassword, newPassword }` (revoga outras sessões) |
| DELETE | `/auth/me` | cliente | `{ password }` — anonimiza a conta (LGPD) |

Exemplo — login:
```http
POST /api/v1/auth/login
{ "email": "cliente@demo.com", "password": "senha123" }
```
```json
{ "data": {
  "user": { "id": "6", "name": "Maria Santos", "email": "cliente@demo.com", "type": "client", "role": "client", "createdAt": "2024-04-01T10:00:00.000Z" },
  "accessToken": "eyJhbGciOi...", "refreshToken": "q3V0...", "expiresIn": "15m"
} }
```

## Público

| Método | Rota | Descrição |
|---|---|---|
| GET | `/catalog` | `{ foodTrucks, products, promotions, reviews }` — cardápios ativos e promoções vigentes |
| GET | `/food-trucks` | lista de trucks |
| GET | `/food-trucks/{id}` | `{ foodTruck, products, promotions, reviews }` |
| GET | `/cep/{cep}` | ViaCEP → `{ cep, street, district, city, state }` |
| GET | `/health` (sem `/api/v1`) | `{ status, database, uptime }` |

## Cliente

| Método | Rota | Descrição |
|---|---|---|
| POST | `/orders` | cria pedido (valores calculados **no servidor**) |
| GET | `/me/orders` | histórico |
| GET | `/orders/{id}` | detalhe (cliente dono ou equipe do truck) |
| POST | `/orders/{id}/cancel` | cancela se ainda *Aguardando pagamento* ou *Novo* |
| POST | `/orders/{id}/payment/sync` | consulta o gateway ao voltar do checkout |
| POST | `/orders/{id}/review` | `{ rating 1-5, comment? }` — só após *Retirado*, 1 por pedido |
| GET / PUT / DELETE | `/me/favorites[/{truckId}]` | favoritos |
| GET / POST | `/me/feedback`, `/feedback` | `{ foodTruckId?, type: Reclamação|Sugestão|Elogio, subject, message }` |

Exemplo — pedido com PIX (redirecionamento):
```http
POST /api/v1/orders
Authorization: Bearer <token>
{ "foodTruckId": "1", "paymentMethod": "PIX", "notes": "sem cebola",
  "items": [{ "productId": "1", "quantity": 2, "addonIds": ["1"] }], "couponCode": null }
```
```json
{ "data": {
  "order": {
    "id": "6", "foodTruckName": "Burger Express", "status": "Aguardando pagamento",
    "items": [{ "itemId": "7", "productId": "1", "name": "Smash Burger Clássico", "price": 28.9, "quantity": 2,
                "addons": [{ "addonId": "1", "name": "Bacon extra", "price": 5 }], "finalPrice": 33.9 }],
    "subtotal": 67.8, "discount": 0, "total": 67.8,
    "paymentMethod": "PIX", "paymentStatus": "PENDENTE", "paymentProvider": "Mercado Pago",
    "checkoutUrl": "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=..."
  },
  "checkoutUrl": "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=..."
} }
```
Com `"Dinheiro na retirada"` o pedido nasce como `"Novo"` e `checkoutUrl` é `null`.

**Status do pedido:** `Aguardando pagamento → Novo → Aceito → Preparando → Pronto para retirada → Retirado`, além de `Recusado` (pela loja, a partir de *Novo*) e `Cancelado`.

## Painel do food truck — `/manage/food-trucks/{truckId}`

G = gerente · A = atendente

| Método | Rota | Perfil | Descrição |
|---|---|---|---|
| GET | `` | G A | dados completos (inclui status do gateway, sem segredos) |
| PATCH | `` | G | `{ name, description, category, phone, whatsapp, location, cep, image, prepTime }` |
| PUT | `/hours` | G | `{ hours: { seg: { open, start, end }, ... } }` |
| PUT | `/payment-methods` | G | `{ acceptedPayments: ["PIX", "Cartão de crédito", "Cartão de débito", "Dinheiro na retirada"] }` |
| PUT | `/payment-gateway` | G | `{ provider: MERCADO_PAGO|PAGBANK, environment: SANDBOX|PRODUCAO, accessToken, webhookSecret? }` → `{ foodTruck, webhookUrl }` |
| DELETE | `/payment-gateway` | G | desconecta e desativa PIX/cartão |
| PUT | `/notifications` | G | `{ newOrders, lowStock, reviews, dailyReport }` |
| PUT | `/open` | G A | `{ isOpen }` |
| PUT | `/plan` | G | `{ plan: free|essential|professional }` |
| DELETE | `` | G | `{ confirmName }` — exclusão lógica |
| GET/POST/DELETE | `/staff[/{id}]` | G | atendentes `{ name, email, password }` |
| GET | `/orders?status=&from=` | G A | pedidos que entraram na fila |
| PATCH | `/orders/{id}/status` | G A | `{ status, reason? }` (cancelar após aceito: só G) |
| POST | `/orders/{id}/refuse` | G A | `{ reason }` — recusa + estorno automático se pago |
| GET/POST | `/products` | G A / G | produto com `recipe` (ficha técnica) e `addons` |
| PATCH/DELETE | `/products/{id}` | G | edição parcial / exclusão lógica |
| GET | `/products/{id}/price-history` | G | histórico de preços |
| GET/POST | `/inventory` | G A / G | `{ name, category, quantity, unit, minStock, maxStock }` |
| PATCH/DELETE | `/inventory/{id}` | G | mudança de quantidade vira movimentação de ajuste |
| GET/POST | `/restocks` | G | `{ inventoryItemId, quantity, expiresAt, note?, lotLabel?, restockedAt? }` (cria lote) |
| GET/POST | `/disposals` | G | `{ inventoryItemId, batchId?, quantity, reason, estimatedValue? }` |
| GET | `/batches`, `/stock-movements`, `/restock-needs` | G | lotes, movimentações, itens para repor |
| GET/POST/PATCH/DELETE | `/promotions[/{id}]` | G | `{ productId, name, discountType: percentage|fixed, discountValue, startDate, endDate, active }` |
| GET | `/promotions/performance` | G | usos, receita e desconto concedido |
| GET/POST/PATCH | `/coupons[/{id}]` | G | cupons de desconto |
| GET | `/customers`, `/audit-logs`, `/feedback` | G | clientes, histórico, feedbacks |
| GET | `/reports/summary?from=&to=` | G | faturamento, pedidos, ticket médio, tempo médio de preparo, por forma de pagamento, mais vendidos, por dia, indicadores de estoque |

Exemplo — recusar pedido:
```http
POST /api/v1/manage/food-trucks/1/orders/5/refuse
{ "reason": "Item em falta" }
```
```json
{ "data": { "id": "5", "status": "Recusado", "refusalReason": "Item em falta", "paymentStatus": "ESTORNADO", "...": "..." } }
```

Exemplo — aceitar sem estoque:
```json
{ "error": { "code": "CONFLICT",
  "message": "Estoque insuficiente para aceitar o pedido: Pão. Ajuste o estoque ou recuse o pedido.",
  "details": { "shortages": [{ "inventoryItemId": "1", "name": "Pão", "available": 3, "required": 5, "unit": "un" }] } } }
```

## Pagamentos

| Método | Rota | Descrição |
|---|---|---|
| POST | `/payments/webhooks/{mercado_pago|pagbank}/{truckId}` | notificação do gateway (enviada automaticamente em cada cobrança) |
| GET/POST | `/payments/simulador/...` | página de teste — **só** com `PAYMENT_FAKE_GATEWAY=true` |

## Integração n8n — `/integrations/n8n` (header `X-Integration-Key`)

| Método | Rota | Usado pelo workflow |
|---|---|---|
| GET | `/reports/daily?date=AAAA-MM-DD` | 04 Relatório diário |
| GET | `/restock/summary` | 05 Reabastecimento |
| GET | `/health` | 07 Monitoramento |
| POST | `/jobs/retry-failed-events` `{ eventIds? }` | 07 Monitoramento |
| POST | `/jobs/retry-refunds` | 07 Monitoramento |
| POST | `/jobs/expire-pending-payments` | 08 Rotinas |
| POST | `/jobs/purge` `{ days }` | 08 Rotinas |

Eventos enviados ao n8n: ver [`n8n/README.md`](../n8n/README.md).

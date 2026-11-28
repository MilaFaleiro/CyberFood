# CyberFood — Arquitetura e decisões técnicas (Etapa 1)

## 1. Diagnóstico do que existia

| Origem | Situação encontrada |
|---|---|
| **Frontend** (React 19 + Vite + Tailwind) | 30 telas (cliente, gestão, público). Todo dado vivia no `localStorage` via `lib/storage.ts`, populado por `lib/seed.ts`. Senhas em texto puro, login comparando strings no navegador, pedidos e estoque calculados no cliente. |
| **Documentação (PDF)** | Requisitos RF01–RF10, RNF01–RNF05, casos de uso, segurança (JWT, bcrypt, RBAC, LGPD), integrações (Mercado Pago/PagBank, Evolution API, SMTP, ViaCEP), backup diário com retenção de 30 dias. |
| **Scripts SQL oficiais** (Drive) | 9 tabelas, 3 views, 2 procedures, 3 triggers, 2 functions. |

### Inconsistências encontradas e como foram resolvidas

| # | Problema | Decisão |
|---|---|---|
| 1 | `Produto`, `Insumos` e `Pedido` sem vínculo com `Food_Truck` (impossível isolar estabelecimentos) | Toda entidade operacional tem `truck_id`; middleware `requireTruckAccess` valida o vínculo em cada rota |
| 2 | Só existia `Cliente`; sem dono/atendente nem papéis | Tabela única `usuario` com `papel` (CLIENTE/GERENTE/ATENDENTE) + `truck_membro` |
| 3 | Status divergentes (banco × manual × frontend) e sem "Aceito" | `AGUARDANDO_PAGAMENTO, NOVO, ACEITO, PREPARANDO, PRONTO, RETIRADO, RECUSADO, CANCELADO`; a API devolve os rótulos que o frontend já usava |
| 4 | `Produto.preco DECIMAL(8,2)` (viola RNF03) | Todos os valores em `DECIMAL(10,2)`; cálculos em centavos inteiros no backend |
| 5 | `Itens_Pedidos` com PK (produto, pedido) — impede o mesmo produto com adicionais diferentes | `item_pedido` com PK própria + `item_pedido_adicional` |
| 6 | Trigger de baixa de estoque permitia estoque negativo, sem histórico e sem estorno | Baixa transacional no service (FEFO por lote), `CHECK (quantidade_atual >= 0)`, `movimentacao_estoque`, estorno idempotente |
| 7 | Trigger que soma `valor_total` + procedure de 1 item só | Removidos; o service calcula tudo e um trigger impede reescrever valores |
| 8 | Três critérios de "estoque crítico" (ponto crítico, mínimo, % do máximo) | `estoque_minimo` dispara o alerta; faixas Alto/Médio/Baixo (% do máximo) da tela mantidas na `fn_nivel_estoque` |
| 9 | Promoções, cupons, favoritos, lotes, descartes, auditoria, planos, feedback não existiam no banco | Tabelas criadas |
| 10 | `Pedido ON DELETE CASCADE` com cliente apagava histórico financeiro | `RESTRICT` + exclusão de conta = anonimização (LGPD) |
| 11 | Frontend baixava estoque só no "Retirado" | Baixa ao **aceitar** (o truck se compromete a produzir); estorno se cancelar |
| 12 | PDF fala em "taxa de entrega", mas o produto é só retirada | Mantido só retirada (`taxa_servico = 0`) |
| 13 | PDF prevê VPS/Nginx/`/var/log`; roadmap usa Railway | Logs JSON no stdout (Railway/Docker), backup externo via n8n + backup-runner |

## 2. Arquitetura

```
 React (Vite) ──HTTPS/JSON──▶ API Express (TypeScript) ──▶ MySQL 8
      │  redireciona                 │  ▲         │ outbox_evento (mesma transação)
      ▼                              │  │         ▼
 Checkout do gateway do truck ──webhook──┘   Despachante ──HMAC──▶ n8n ──▶ WhatsApp / E-mail
 (Mercado Pago / PagBank)                         ▲                 │
                                                  └── API interna ◀─┘ (X-Integration-Key)
                                                        backup-runner ◀─ n8n (agendado)
```

* **Backend = regras de negócio, validação, autenticação e persistência.**
* **n8n = orquestração** (notificações, relatórios, rotinas agendadas, monitoramento). O n8n **não acessa o banco**: recebe eventos assinados e consulta endpoints autenticados que devolvem só o necessário.

### Estrutura do backend

```
backend/src
├── config/         env (validado com Zod), logger (pino, com redaction)
├── db/             pool MySQL (placeholders nomeados), transações
├── middlewares/    auth (JWT, RBAC, isolamento por truck), validação, erros
├── modules/
│   ├── auth/              cadastro, login, refresh, recuperação de senha, LGPD
│   ├── foodTrucks/        dados, horários, formas de pagamento, gateway, equipe, plano
│   ├── products/          cardápio, ficha técnica, adicionais, histórico de preço
│   ├── inventory/         insumos, lotes, reabastecimento, descarte, baixa FEFO
│   ├── orders/            pedido, máquina de estados, recusa, pagamento
│   ├── promotions/        promoções e cupons
│   ├── engagement/        favoritos, avaliações, feedback
│   ├── reports/           indicadores
│   ├── shared/            mappers (DTO = tipos do frontend), auditoria, schemas
│   └── *.routes.ts        public / client / manage / payments
├── integrations/
│   ├── payments/          Mercado Pago, PagBank, simulador (dev)
│   └── n8n/               outbox, despachante, rotas internas
└── server.ts / app.ts
```

## 3. Pagamento online por redirecionamento (requisito adicional)

Cada food truck conecta **a conta da própria maquininha** (Mercado Pago ou PagBank) em *Configurações → Pagamentos*. O Access Token é validado no gateway e salvo **cifrado (AES-256-GCM)**; nunca volta para o navegador.

1. Cliente escolhe PIX, crédito ou débito → `POST /orders`.
2. Backend recalcula os valores, grava o pedido como **Aguardando pagamento** e cria o checkout no gateway do truck (Checkout Pro / Checkout PagBank) restrito à forma escolhida.
3. Frontend redireciona para `checkoutUrl` (página do gateway).
4. Gateway notifica `POST /api/v1/payments/webhooks/{provedor}/{truckId}`. O backend valida a assinatura (quando há) e **consulta o pagamento na API do gateway** — o corpo recebido nunca é tomado como verdade — e confere o valor.
5. Aprovado → pedido vira **Novo**, aparece para a cozinha e o evento `pedido.confirmado` vai para o n8n.
6. Ao voltar do checkout, o frontend chama `/orders/{id}/payment/sync` (não depende do webhook chegar).
7. Não pago em 30 min → o n8n chama o job que faz uma última conciliação e cancela.

"Dinheiro na retirada" continua sem gateway: o pedido entra direto como **Novo**.

## 4. Recusa de pedido pela loja (requisito adicional)

* Botão **Recusar** em todo pedido *Novo* no quadro de pedidos, com motivos rápidos ou texto livre (obrigatório).
* `POST /manage/food-trucks/{id}/orders/{orderId}/refuse` (gerente ou atendente).
* Efeitos, na mesma transação: status **Recusado**, motivo gravado, usos de promoção/cupom devolvidos, pagamento marcado para estorno, evento `pedido.recusado` (cliente avisado por e-mail/WhatsApp com o motivo).
* Se já estava pago, o estorno é feito no gateway logo em seguida; se falhar, fica `ESTORNO_PENDENTE`, o n8n tenta de novo e alerta o suporte.
* Depois de aceito, só o **gerente** pode cancelar (com estorno de estoque e de pagamento).

## 5. Views, procedures e triggers — o que ficou no banco

| Objeto | Onde ficou | Por quê |
|---|---|---|
| `vw_cardapio_digital`, `vw_monitor_cozinha`, `vw_estoque_alerta`, `vw_ficha_tecnica`, `vw_vendas_diarias` | MySQL | Leitura reaproveitável; `vw_estoque_alerta` alimenta a automação de reabastecimento |
| `sp_relatorio_diario(truck, data)` | MySQL | Consulta de fechamento, agora por truck |
| `fn_nivel_estoque`, `fn_ticket_medio_cliente` | MySQL | Regras de leitura puras |
| `trg_item_pedido_imutavel`, `trg_pedido_valores_imutaveis` | MySQL | Garante RNF04 mesmo para quem escreve fora da API |
| `trg_produto_historico_preco` | MySQL | RF04: histórico de preço grava sempre |
| Criação de pedido, cálculo de valores, baixa/estorno de estoque, alertas | Backend (transação) | Precisa de validação, mensagens de erro, idempotência e outbox |

## 6. Mapeamento localStorage → API

| Antes (`AppContext` / `storage.ts`) | Agora |
|---|---|
| `cf_users`, `login`, `registerClient`, `registerFoodTruck` | `POST /auth/login`, `/auth/register/client`, `/auth/register/food-truck`, `/auth/refresh`, `/auth/me` |
| `cf_food_trucks`, `cf_products`, `cf_reviews`, promoções ativas | `GET /catalog` (uma chamada) e `GET /food-trucks/{id}` |
| `placeOrder`, `cf_orders` | `POST /orders`, `GET /me/orders`, `GET /orders/{id}` |
| `updateOrderStatus` | `PATCH /manage/food-trucks/{id}/orders/{orderId}/status`, `POST .../refuse` |
| `cf_favorites` | `GET/PUT/DELETE /me/favorites/{truckId}` |
| `addReview` | `POST /orders/{id}/review` |
| `cf_inventory`, `restock`, `registerDisposal`, `cf_inventory_batches` | `/manage/.../inventory`, `/restocks`, `/disposals`, `/batches` |
| `cf_promotions` | `/manage/.../promotions` |
| `cf_audit_logs`, `addAuditLog` | gravado pelo backend; `GET /manage/.../audit-logs` |
| `updateFoodTruck`, `toggleFoodTruckOpen`, `upgradePlan`, `deleteFoodTruck` | `PATCH /manage/food-trucks/{id}`, `/hours`, `/payment-methods`, `/open`, `/plan`, `DELETE` |
| `cf_feedback` | `POST /feedback` |
| `cf_theme`, `cf_cart` | **continuam locais** (preferência do aparelho e carrinho em montagem) |

Os dados antigos do protótipo (inclusive as senhas em texto puro) são apagados do navegador no primeiro carregamento.

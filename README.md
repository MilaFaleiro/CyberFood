# CyberFood — aplicação completa

Plataforma de pedidos para food trucks: **React + Vite** (frontend existente, agora integrado), **Node.js + Express + TypeScript** (API REST), **MySQL 8** e **n8n** (automações).

```
cyberfood/
├── backend/        API REST (src/), testes (tests/), scripts de banco (scripts/)
├── frontend/       app React original, conectado à API (src/lib/api.ts + AppContext)
├── database/       01_schema.sql · 02_routines.sql · 03_seed_demo.sql · 04_update_forecast_payments_plans.sql
├── n8n/            workflows JSON + gerador + validador
├── ops/            backup-runner (mysqldump + rclone) e restore.sh
├── docs/           ARQUITETURA.md (diagnóstico e decisões) · API.md (endpoints)
├── docker-compose.yml
└── .env.example
```

## Rodar com Docker (tudo de uma vez)

```bash
cp .env.example .env            # preencha senhas e segredos
docker compose up -d --build
```
* Site: http://localhost:5173 · API: http://localhost:3333 · n8n: http://localhost:5678
* O MySQL é criado com schema, rotinas e dados de demonstração.
* Depois configure o n8n: [`n8n/README.md`](n8n/README.md).

## Rodar sem Docker (desenvolvimento)

Pré-requisitos: Node.js 20+, pnpm, MySQL 8.0.16+ (ou 8.4 LTS).

### 1. Banco
```sql
CREATE USER 'cyberfood'@'%' IDENTIFIED BY 'sua-senha';
GRANT ALL ON db_cyberfood.* TO 'cyberfood'@'%';
GRANT ALL ON db_cyberfood_test.* TO 'cyberfood'@'%';   -- para os testes
SET GLOBAL log_bin_trust_function_creators = 1;          -- permite criar functions/triggers sem SUPER
```

### 2. API
```bash
cd backend
cp ../.env.example .env         # ajuste DB_*, gere JWT_SECRET e APP_ENCRYPTION_KEY
#   para testar pagamentos sem conta real: PAYMENT_FAKE_GATEWAY=true e NODE_ENV=development
npm install
npm run db:setup -- --demo      # cria o banco + dados de demonstração
npm run dev                     # http://localhost:3333
```
Alternativa ao script: executar `database/01_schema.sql`, `02_routines.sql` e (opcional) `03_seed_demo.sql` no MySQL Workbench/CLI, nessa ordem.

### 3. Frontend
```bash
cd frontend
cp .env.example .env.local      # VITE_API_URL=http://localhost:3333/api/v1
pnpm install
PORT=5173 pnpm dev
```

### Contas de demonstração (senha `senha123`)
| Perfil | E-mail |
|---|---|
| Cliente | `cliente@demo.com` |
| Gerente — Burger Express | `burger@demo.com` (também `taco@`, `pizza@`, `asia@`, `banana@demo.com`) |

Os trucks de demonstração usam o **simulador de pagamento** (só funciona com `PAYMENT_FAKE_GATEWAY=true`). Em produção, cada truck conecta a própria conta em *Configurações → Pagamentos*.

Para atualizar um banco existente, execute `npm run db:setup` sem `--reset` ou aplique `database/04_update_forecast_payments_plans.sql` no MySQL antes de atualizar a API.

## Pagamentos e planos

PIX e cartão online redirecionam o cliente para a página do gateway **do próprio food truck**. Mercado Pago e PagBank continuam disponíveis. O Stripe Checkout aceita cartão de crédito nesta integração. O gerente também pode habilitar PIX, cartão ou dinheiro na retirada. Esses pedidos entram na fila imediatamente e o pagamento é feito no food truck, inclusive com uma maquininha de outro provedor. No pagamento online, o pedido só vai para a cozinha depois da confirmação, validada consultando a API do gateway. Detalhes em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md#3-pagamento-online-por-redirecionamento-requisito-adicional).

Para testar um provedor, use o ambiente de teste e as credenciais de teste fornecidas pelo próprio provedor.

- **Mercado Pago e PagBank** — em *Configurações → Pagamentos*, selecione o provedor e o ambiente de teste. O painel indica onde encontrar o token. Use uma URL pública HTTPS para que o provedor possa enviar notificações.
- **Stripe** — no painel da Stripe, habilite o modo de teste e cadastre a URL de webhook exibida em *Configurações → Pagamentos → Stripe*. Selecione o evento `checkout.session.completed`. No CyberFood, salve a chave secreta de teste e o segredo de assinatura desse webhook. Habilite *Cartão de crédito online* nas formas aceitas. O cadastro valida a chave e o ambiente, e a confirmação do pedido consulta a Stripe pelo servidor.

Os valores mensais exibidos são R$ 0,00 (Gratuito), R$ 160,00 (Essencial) e R$ 300,00 (Profissional). A troca do plano é registrada no sistema sem cobrança automática.

## Testes

```bash
cd backend && npm test              # 30 testes de integração com MySQL real (banco db_cyberfood_test)
node n8n/test/validate.mjs          # valida os 9 workflows do n8n
node e2e/flow.mjs                   # navegador: pedido PIX -> gateway -> recusa pela loja (Playwright)
cd frontend && npx tsc --noEmit && pnpm build
```
Os testes cobrem: cadastro/login, hash de senha, rotação de refresh token, RBAC e isolamento entre trucks, recuperação de senha, LGPD, cálculo de preço no servidor, promoções, recusa, baixa de estoque por ficha técnica (FEFO), estoque insuficiente, estorno, preço histórico imutável, pagamento por redirecionamento, expiração, assinatura do Mercado Pago e entrega à outbox com HMAC.

## Deploy no Railway

Crie um projeto com 5 serviços:
1. **MySQL** (plugin do Railway). Rode `npm run db:setup` uma vez apontando para ele (sem `--demo` em produção).
2. **API** — raiz `backend/`, Dockerfile. Variáveis do `.env.example` com `TRUST_PROXY=true`, `PUBLIC_API_URL` = domínio público da API, `CORS_ORIGINS` = domínio do site.
3. **Web** — raiz `frontend/`, Dockerfile, build arg `VITE_API_URL=https://<api>/api/v1`.
4. **n8n** — imagem `n8nio/n8n:2.49.5` com volume em `/home/node/.n8n` e as variáveis de `n8n/README.md`.
5. **Backup** — raiz `ops/backup-runner/`, variáveis `BACKUP_RUNNER_TOKEN`, `DB_*`, `RCLONE_REMOTE` e `RCLONE_CONFIG_*` (ver docker-compose).

## Segurança e LGPD — resumo
* Senhas com bcrypt (custo 12); JWT de 15 min + refresh token opaco com hash no banco, rotação e detecção de reuso.
* RBAC (Cliente / Gerente / Atendente) e isolamento por food truck em todas as rotas do painel.
* Consultas 100% parametrizadas; validação de entrada com Zod; Helmet; CORS restrito; rate limit.
* Tokens dos gateways cifrados (AES-256-GCM); nenhum dado de cartão passa pelo CyberFood.
* Logs JSON sem senhas/tokens; e-mail mascarado em tentativas de login inválidas.
* Exclusão de conta = anonimização (pedidos preservados para fins fiscais); o painel do truck não vê e-mail/telefone do cliente.

## Pendências conhecidas
* Cobrança da **assinatura do CyberFood** (planos) não está integrada a gateway — a troca de plano é registrada, sem cobrança.
* Telas ainda sem interface para recursos que a API já oferece: cupons, equipe de atendentes, preferências de notificação, edição de perfil/senha e relatórios do servidor (`/reports/summary`). As páginas de análise atuais calculam no navegador a partir dos pedidos reais do banco.
* Atualização dos pedidos por *polling* a cada 10 s (sem WebSocket).
* Os relatórios usam datas em UTC.

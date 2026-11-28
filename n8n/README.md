# Automações do CyberFood no n8n

O n8n é a **camada de orquestração**: recebe eventos do backend e executa rotinas agendadas.
Regras de negócio, validação e banco continuam no backend — o n8n **não acessa o MySQL**.

## Workflows (pasta `workflows/`)

| Arquivo | Gatilho | O que faz |
|---|---|---|
| `01-pedidos.json` | webhook `cyberfood-pedidos` | Novo pedido → WhatsApp para o truck + e-mail/WhatsApp de confirmação ao cliente; pedido pronto → aviso de retirada; recusa/cancelamento → aviso com motivo e estorno |
| `02-estoque-critico.json` | webhook `cyberfood-estoque` | Insumo atingiu o mínimo → alerta ao gerente com quantidade atual, mínima e sugestão de compra (sem duplicar: o backend só envia quando o insumo cruza o mínimo) |
| `03-contas.json` | webhook `cyberfood-contas` | Boas-vindas do cliente, confirmação de cadastro do food truck, link de recuperação de senha |
| `04-relatorio-diario.json` | todo dia 06:30 | Faturamento, pedidos, ticket médio, tempo de preparo, formas de pagamento, mais vendidos e estoque do dia anterior, por truck |
| `05-reabastecimento.json` | todo dia 07:00 | Lista de compras consolidada por truck |
| `06-backup.json` | todo dia 03:00 | Aciona o backup-runner (mysqldump → armazenamento externo, retenção de 30 dias) e alerta se falhar |
| `07-monitoramento.json` | a cada 5 min | Verifica API, banco, fila de eventos, estornos pendentes; reenvia eventos com falha; alerta só quando o estado muda (no máx. 1x/h) |
| `08-rotinas.json` | a cada 5 min / domingo 04:00 | Cancela pedidos com pagamento não concluído no prazo; limpa dados técnicos antigos |
| `09-falhas-integracao.json` | webhook `cyberfood-monitoramento` + Error Trigger | Alerta de estorno que falhou no gateway e de erro em qualquer workflow |

## Como o backend fala com o n8n

* Os eventos são gravados na tabela `outbox_evento` **na mesma transação** da operação (Outbox Pattern) e enviados por um despachante com até 8 tentativas e backoff exponencial. Nada se perde se o n8n estiver fora do ar.
* Cada requisição leva:
  * `X-CyberFood-Token` — validado pela credencial *Header Auth* do nó Webhook;
  * `X-CyberFood-Signature: sha256=<HMAC(timestamp.corpo)>` e `X-CyberFood-Timestamp` — validados no nó **Validar assinatura** (rejeita eventos alterados ou com mais de 5 min);
  * `X-CyberFood-Event-Id` / `eventId` — o nó **Ignorar eventos repetidos** descarta duplicatas.
* Formato:
```json
{ "eventId": "uuid", "type": "pedido.confirmado", "occurredAt": "2026-11-24T22:10:00.000Z", "attempt": 1,
  "data": { "pedido": { "numero": "#000042", "total": 47.0, "itens": [...], "acompanhamentoUrl": "..." },
            "cliente": { "nome": "...", "email": "...", "telefone": "..." },
            "foodTruck": { "nome": "...", "endereco": "...", "whatsapp": "...", "notificarNovosPedidos": true } } }
```
Tipos: `pedido.confirmado`, `pedido.status_alterado`, `pedido.pronto`, `pedido.recusado`, `pedido.cancelado`, `estoque.critico`, `cliente.cadastrado`, `food_truck.cadastrado`, `usuario.senha_reset_solicitado`, `pagamento.estorno_falhou`. Exemplos reais em `test/sample-events.json`.

## Configuração passo a passo

### 1. Variáveis de ambiente do n8n
(já definidas no `docker-compose.yml`; no Railway, cadastre no serviço do n8n)

| Variável | Exemplo |
|---|---|
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` | `false` (os workflows leem `$env`) |
| `NODE_FUNCTION_ALLOW_BUILTIN` | `crypto` (validação HMAC) |
| `GENERIC_TIMEZONE` | `America/Sao_Paulo` |
| `CYBERFOOD_API_URL` | `https://api.seudominio.com/api/v1` |
| `CYBERFOOD_WEBHOOK_SECRET` | mesmo valor de `N8N_WEBHOOK_SECRET` da API |
| `EVOLUTION_API_URL` / `EVOLUTION_INSTANCE` | URL da Evolution API e nome da instância conectada ao WhatsApp |
| `MAIL_FROM` | `CyberFood <nao-responda@seudominio.com.br>` |
| `ALERT_EMAIL` / `ALERT_WHATSAPP` | quem recebe alertas técnicos |
| `BACKUP_RUNNER_URL` | `http://backup:8080` |

### 2. Credenciais (Settings → Credentials) — use exatamente estes nomes

| Nome | Tipo | Valor |
|---|---|---|
| `CyberFood - Webhook Token` | Header Auth | Name `X-CyberFood-Token`, Value = `N8N_WEBHOOK_TOKEN` da API |
| `CyberFood - API Key` | Header Auth | Name `X-Integration-Key`, Value = `N8N_API_KEY` da API |
| `Evolution API` | Header Auth | Name `apikey`, Value = chave da Evolution API |
| `Backup Runner` | Header Auth | Name `Authorization`, Value `Bearer <BACKUP_RUNNER_TOKEN>` |
| `SMTP CyberFood` | SMTP | host, porta, usuário e senha de app (ex.: Gmail, SendGrid) |

### 3. Importar
* Interface: **Workflows → Import from File** em cada JSON; ou
* CLI: `docker compose exec n8n n8n import:workflow --separate --input=/workflows`

Depois de importar, abra cada workflow, confirme as credenciais nos nós (o n8n pede para selecionar quando o ID não existe) e **ative**.

### 4. Error Workflow
Em cada workflow: **Settings → Error workflow → "CyberFood · 09 Falhas de integração"**.

### 5. Na API
```
N8N_WEBHOOK_BASE_URL=https://n8n.seudominio.com/webhook
N8N_WEBHOOK_TOKEN=...      N8N_WEBHOOK_SECRET=...      N8N_API_KEY=...
```

## Testar

```bash
node n8n/test/validate.mjs                  # estrutura + lógica dos nós Code com eventos reais
python3 n8n/build_workflows.py              # regenera os JSONs após editar o gerador
```
Teste ponta a ponta: com tudo no ar, faça um pedido no site; o evento aparece em **Executions** do workflow 01. Eventos não entregues ficam visíveis em `GET /api/v1/integrations/n8n/health`.

> A versão da Evolution API usada nos exemplos é a v2 (`POST /message/sendText/{instância}` com `{ number, text }`). Na v1 o corpo é `{ number, textMessage: { text } }` — ajuste o nó "Enviar WhatsApp".

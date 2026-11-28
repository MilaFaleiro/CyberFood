-- =====================================================================
-- CyberFood — Modelo físico (MySQL 8.0.16+ / 8.4 LTS)
-- Evolução do "ScriptCriacao_ATUALIZADO_CyberFood.sql" da documentação.
--
-- Principais mudanças em relação ao script original (ver docs/ARQUITETURA.md):
--  * Multi-estabelecimento: produto, insumo, pedido etc. pertencem a um food_truck.
--  * Usuário único com papel (CLIENTE / GERENTE / ATENDENTE) + equipe por truck.
--  * Todos os valores monetários em DECIMAL(10,2) (RNF03).
--  * item_pedido com PK própria (o mesmo produto pode aparecer com adicionais
--    diferentes) e preço congelado no momento da venda (RNF04).
--  * Estoque nunca negativo (CHECK) + movimentações registradas.
--  * Pedido não é apagado em cascata com o cliente (LGPD = anonimizar).
--  * Tabelas para pagamentos, promoções, cupons, lotes, descartes,
--    favoritos, feedbacks, auditoria, planos e outbox de eventos (n8n).
-- =====================================================================

SET NAMES utf8mb4;

CREATE DATABASE IF NOT EXISTS db_cyberfood
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_0900_ai_ci;
USE db_cyberfood;

-- ---------------------------------------------------------------------
-- Usuários e autenticação
-- ---------------------------------------------------------------------
CREATE TABLE usuario (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nome             VARCHAR(150) NOT NULL,
  email            VARCHAR(254) NOT NULL,
  telefone         VARCHAR(20)  NULL,
  senha_hash       VARCHAR(100) NOT NULL,            -- bcrypt (nunca texto puro)
  papel            ENUM('CLIENTE','GERENTE','ATENDENTE') NOT NULL DEFAULT 'CLIENTE',
  ativo            BOOLEAN NOT NULL DEFAULT TRUE,
  aceite_termos_em DATETIME NULL,                    -- LGPD: registro do consentimento
  anonimizado_em   DATETIME NULL,                    -- LGPD: exclusão de conta = anonimização
  criado_em        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_usuario_email UNIQUE (email)
) ENGINE=InnoDB;

CREATE TABLE refresh_token (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  usuario_id   INT UNSIGNED NOT NULL,
  token_hash   CHAR(64) NOT NULL,                     -- SHA-256 do token opaco
  expira_em    DATETIME NOT NULL,
  revogado_em  DATETIME NULL,
  criado_em    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_refresh_hash UNIQUE (token_hash),
  CONSTRAINT fk_refresh_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id) ON DELETE CASCADE,
  INDEX ix_refresh_usuario (usuario_id)
) ENGINE=InnoDB;

CREATE TABLE recuperacao_senha (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  usuario_id  INT UNSIGNED NOT NULL,
  token_hash  CHAR(64) NOT NULL,
  expira_em   DATETIME NOT NULL,
  usado_em    DATETIME NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_recuperacao_hash UNIQUE (token_hash),
  CONSTRAINT fk_recuperacao_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Planos e Food Trucks
-- ---------------------------------------------------------------------
CREATE TABLE plano (
  codigo        VARCHAR(20) PRIMARY KEY,               -- free | essential | professional
  nome          VARCHAR(60) NOT NULL,
  preco_mensal  DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  ativo         BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

CREATE TABLE food_truck (
  id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dono_id                 INT UNSIGNED NOT NULL,
  nome                    VARCHAR(120) NOT NULL,
  cnpj                    CHAR(14) NOT NULL,             -- somente dígitos
  descricao               TEXT NULL,
  categoria               VARCHAR(60) NOT NULL DEFAULT 'Outros',
  telefone                VARCHAR(20) NULL,
  whatsapp                VARCHAR(20) NULL,              -- para notificações (n8n)
  localizacao             VARCHAR(255) NULL,             -- endereço / localização atual (RF05)
  cep                     CHAR(8) NULL,
  latitude                DECIMAL(9,6) NULL,
  longitude               DECIMAL(9,6) NULL,
  imagem_url              VARCHAR(500) NULL,
  aberto                  BOOLEAN NOT NULL DEFAULT FALSE,
  tempo_preparo_label     VARCHAR(30) NOT NULL DEFAULT '15–25 min',
  plano_codigo            VARCHAR(20) NOT NULL DEFAULT 'free',
  demo                    BOOLEAN NOT NULL DEFAULT FALSE,
  nota_media              DECIMAL(3,2) NOT NULL DEFAULT 0.00,
  total_avaliacoes        INT UNSIGNED NOT NULL DEFAULT 0,
  -- Gateway de pagamento PRÓPRIO do food truck (a "maquininha" dele)
  gateway_provedor        ENUM('MERCADO_PAGO','PAGBANK','SIMULADOR','STRIPE') NULL,   -- SIMULADOR: somente desenvolvimento
  gateway_ambiente        ENUM('SANDBOX','PRODUCAO') NOT NULL DEFAULT 'SANDBOX',
  gateway_token_cifrado   TEXT NULL,                     -- AES-256-GCM, nunca exposto
  gateway_segredo_webhook_cifrado TEXT NULL,
  -- Preferências de notificação (tela Configurações)
  notif_novos_pedidos     BOOLEAN NOT NULL DEFAULT TRUE,
  notif_estoque_baixo     BOOLEAN NOT NULL DEFAULT TRUE,
  notif_avaliacoes        BOOLEAN NOT NULL DEFAULT TRUE,
  notif_relatorio_diario  BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em               DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  excluido_em             DATETIME NULL,
  CONSTRAINT uq_food_truck_cnpj UNIQUE (cnpj),
  CONSTRAINT fk_truck_dono  FOREIGN KEY (dono_id) REFERENCES usuario(id) ON DELETE RESTRICT,
  CONSTRAINT fk_truck_plano FOREIGN KEY (plano_codigo) REFERENCES plano(codigo),
  CONSTRAINT ck_truck_nota CHECK (nota_media BETWEEN 0 AND 5),
  INDEX ix_truck_aberto (aberto, excluido_em)
) ENGINE=InnoDB;

-- Equipe do food truck (gerente e atendentes/cozinha)
CREATE TABLE truck_membro (
  truck_id    INT UNSIGNED NOT NULL,
  usuario_id  INT UNSIGNED NOT NULL,
  papel       ENUM('GERENTE','ATENDENTE') NOT NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (truck_id, usuario_id),
  CONSTRAINT fk_membro_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_membro_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id)   ON DELETE CASCADE,
  INDEX ix_membro_usuario (usuario_id)
) ENGINE=InnoDB;

-- Substitui o VARCHAR único "horario_funcionamento" por um registro por dia
CREATE TABLE horario_funcionamento (
  truck_id  INT UNSIGNED NOT NULL,
  dia       ENUM('seg','ter','qua','qui','sex','sab','dom') NOT NULL,
  aberto    BOOLEAN NOT NULL DEFAULT TRUE,
  inicio    TIME NOT NULL,
  fim       TIME NOT NULL,
  PRIMARY KEY (truck_id, dia),
  CONSTRAINT fk_horario_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE truck_forma_pagamento (
  truck_id  INT UNSIGNED NOT NULL,
  forma     ENUM('PIX','CARTAO_CREDITO','CARTAO_DEBITO','DINHEIRO','PIX_RETIRADA','CARTAO_RETIRADA') NOT NULL,
  PRIMARY KEY (truck_id, forma),
  CONSTRAINT fk_forma_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Histórico de assinaturas (troca de plano)
CREATE TABLE assinatura (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id      INT UNSIGNED NOT NULL,
  plano_codigo  VARCHAR(20) NOT NULL,
  valor_mensal  DECIMAL(10,2) NOT NULL,
  status        ENUM('ATIVA','ENCERRADA') NOT NULL DEFAULT 'ATIVA',
  inicio_em     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fim_em        DATETIME NULL,
  CONSTRAINT fk_assinatura_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_assinatura_plano FOREIGN KEY (plano_codigo) REFERENCES plano(codigo),
  INDEX ix_assinatura_truck (truck_id, status)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Estoque: insumos, ficha técnica, lotes, reabastecimentos, descartes
-- ---------------------------------------------------------------------
CREATE TABLE insumo (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id           INT UNSIGNED NOT NULL,
  nome               VARCHAR(100) NOT NULL,
  categoria          ENUM('Vegetais','Perecíveis','Laticínios','Carnes','Bebidas','Outros') NOT NULL DEFAULT 'Outros',
  unidade_medida     VARCHAR(10) NOT NULL,                      -- kg, g, L, ml, un...
  quantidade_atual   DECIMAL(12,3) NOT NULL DEFAULT 0.000,
  estoque_minimo     DECIMAL(12,3) NOT NULL DEFAULT 0.000,
  estoque_maximo     DECIMAL(12,3) NOT NULL DEFAULT 0.000,
  custo_unitario     DECIMAL(10,2) NULL,
  alerta_enviado_em  DATETIME NULL,     -- evita alertas duplicados de estoque crítico
  criado_em          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  excluido_em        DATETIME NULL,
  CONSTRAINT fk_insumo_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT ck_insumo_qtd_nao_negativa CHECK (quantidade_atual >= 0),
  CONSTRAINT ck_insumo_limites CHECK (estoque_minimo >= 0 AND estoque_maximo >= 0),
  INDEX ix_insumo_truck (truck_id, excluido_em)
) ENGINE=InnoDB;

CREATE TABLE lote (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id           INT UNSIGNED NOT NULL,
  insumo_id          INT UNSIGNED NOT NULL,
  rotulo             VARCHAR(60) NULL,
  quantidade_inicial DECIMAL(12,3) NOT NULL,
  quantidade_restante DECIMAL(12,3) NOT NULL,
  validade           DATE NOT NULL,
  entrada_em         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_lote_truck  FOREIGN KEY (truck_id)  REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_lote_insumo FOREIGN KEY (insumo_id) REFERENCES insumo(id) ON DELETE CASCADE,
  CONSTRAINT ck_lote_qtd CHECK (quantidade_restante >= 0 AND quantidade_inicial > 0),
  INDEX ix_lote_fefo (insumo_id, validade, entrada_em)
) ENGINE=InnoDB;

CREATE TABLE reabastecimento (
  id                     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id               INT UNSIGNED NOT NULL,
  insumo_id              INT UNSIGNED NOT NULL,
  lote_id                INT UNSIGNED NULL,
  quantidade             DECIMAL(12,3) NOT NULL,
  quantidade_resultante  DECIMAL(12,3) NOT NULL,
  validade               DATE NULL,
  observacao             VARCHAR(255) NULL,
  usuario_id             INT UNSIGNED NULL,
  realizado_em           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_reab_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_reab_insumo  FOREIGN KEY (insumo_id)  REFERENCES insumo(id) ON DELETE CASCADE,
  CONSTRAINT fk_reab_lote    FOREIGN KEY (lote_id)    REFERENCES lote(id) ON DELETE SET NULL,
  CONSTRAINT fk_reab_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id) ON DELETE SET NULL,
  CONSTRAINT ck_reab_qtd CHECK (quantidade > 0),
  INDEX ix_reab_truck (truck_id, realizado_em)
) ENGINE=InnoDB;

CREATE TABLE descarte (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id        INT UNSIGNED NOT NULL,
  insumo_id       INT UNSIGNED NOT NULL,
  lote_id         INT UNSIGNED NULL,
  quantidade      DECIMAL(12,3) NOT NULL,
  unidade_medida  VARCHAR(10) NOT NULL,
  motivo          VARCHAR(120) NOT NULL,
  valor_estimado  DECIMAL(10,2) NULL,
  usuario_id      INT UNSIGNED NULL,
  criado_em       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_desc_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_desc_insumo  FOREIGN KEY (insumo_id)  REFERENCES insumo(id) ON DELETE CASCADE,
  CONSTRAINT fk_desc_lote    FOREIGN KEY (lote_id)    REFERENCES lote(id) ON DELETE SET NULL,
  CONSTRAINT fk_desc_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id) ON DELETE SET NULL,
  CONSTRAINT ck_desc_qtd CHECK (quantidade > 0),
  INDEX ix_desc_truck (truck_id, criado_em)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Catálogo
-- ---------------------------------------------------------------------
CREATE TABLE produto (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id       INT UNSIGNED NOT NULL,
  nome           VARCHAR(100) NOT NULL,
  descricao      TEXT NULL,
  preco          DECIMAL(10,2) NOT NULL,                  -- preço atual do cardápio
  imagem_url     VARCHAR(500) NULL,
  categoria      VARCHAR(40) NOT NULL DEFAULT 'Outros',
  ingredientes   JSON NULL,                               -- lista textual exibida no cardápio
  tempo_preparo_min SMALLINT UNSIGNED NULL,
  media_uso_diario DECIMAL(9,2) UNSIGNED NULL,
  disponivel     BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  excluido_em    DATETIME NULL,                           -- exclusão lógica (pedidos antigos referenciam)
  CONSTRAINT fk_produto_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT ck_produto_preco CHECK (preco >= 0),
  INDEX ix_produto_cardapio (truck_id, excluido_em, disponivel)
) ENGINE=InnoDB;

CREATE TABLE historico_preco (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  produto_id       INT UNSIGNED NOT NULL,
  preco_anterior   DECIMAL(10,2) NOT NULL,
  preco_novo       DECIMAL(10,2) NOT NULL,
  usuario_id       INT UNSIGNED NULL,
  alterado_em      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hpreco_produto FOREIGN KEY (produto_id) REFERENCES produto(id) ON DELETE CASCADE,
  INDEX ix_hpreco_produto (produto_id, alterado_em)
) ENGINE=InnoDB;

-- Ficha técnica (antiga tabela "Utiliza")
CREATE TABLE ficha_tecnica (
  produto_id  INT UNSIGNED NOT NULL,
  insumo_id   INT UNSIGNED NOT NULL,
  quantidade  DECIMAL(10,3) NOT NULL,
  PRIMARY KEY (produto_id, insumo_id),
  CONSTRAINT fk_ficha_produto FOREIGN KEY (produto_id) REFERENCES produto(id) ON DELETE CASCADE,
  CONSTRAINT fk_ficha_insumo  FOREIGN KEY (insumo_id)  REFERENCES insumo(id)  ON DELETE RESTRICT,
  CONSTRAINT ck_ficha_qtd CHECK (quantidade > 0)
) ENGINE=InnoDB;

CREATE TABLE produto_adicional (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  produto_id   INT UNSIGNED NOT NULL,
  nome         VARCHAR(80) NOT NULL,
  preco        DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  insumo_id    INT UNSIGNED NULL,               -- consumo opcional de estoque
  qtd_consumo  DECIMAL(10,3) NULL,
  disponivel   BOOLEAN NOT NULL DEFAULT TRUE,
  excluido_em  DATETIME NULL,
  CONSTRAINT fk_adic_produto FOREIGN KEY (produto_id) REFERENCES produto(id) ON DELETE CASCADE,
  CONSTRAINT fk_adic_insumo  FOREIGN KEY (insumo_id)  REFERENCES insumo(id)  ON DELETE SET NULL,
  CONSTRAINT ck_adic_preco CHECK (preco >= 0)
) ENGINE=InnoDB;

CREATE TABLE promocao (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id       INT UNSIGNED NOT NULL,
  produto_id     INT UNSIGNED NOT NULL,
  nome           VARCHAR(100) NOT NULL,
  descricao      VARCHAR(255) NULL,
  tipo_desconto  ENUM('PERCENTUAL','FIXO') NOT NULL,
  valor          DECIMAL(10,2) NOT NULL,
  inicio         DATE NOT NULL,
  fim            DATE NOT NULL,
  ativa          BOOLEAN NOT NULL DEFAULT TRUE,
  usos           INT UNSIGNED NOT NULL DEFAULT 0,
  criado_em      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  excluido_em    DATETIME NULL,
  CONSTRAINT fk_promo_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_promo_produto FOREIGN KEY (produto_id) REFERENCES produto(id)    ON DELETE CASCADE,
  CONSTRAINT ck_promo_valor CHECK (valor > 0 AND (tipo_desconto <> 'PERCENTUAL' OR valor <= 100)),
  CONSTRAINT ck_promo_periodo CHECK (fim >= inicio),
  INDEX ix_promo_vigente (truck_id, ativa, inicio, fim)
) ENGINE=InnoDB;

CREATE TABLE cupom (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id       INT UNSIGNED NOT NULL,
  codigo         VARCHAR(30) NOT NULL,
  tipo_desconto  ENUM('PERCENTUAL','FIXO') NOT NULL,
  valor          DECIMAL(10,2) NOT NULL,
  valor_minimo   DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  validade       DATE NULL,
  limite_usos    INT UNSIGNED NULL,
  usos           INT UNSIGNED NOT NULL DEFAULT 0,
  ativo          BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_cupom_codigo UNIQUE (truck_id, codigo),
  CONSTRAINT fk_cupom_truck FOREIGN KEY (truck_id) REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT ck_cupom_valor CHECK (valor > 0 AND (tipo_desconto <> 'PERCENTUAL' OR valor <= 100))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Pedidos e pagamentos
-- ---------------------------------------------------------------------
CREATE TABLE pedido (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id            INT UNSIGNED NOT NULL,
  cliente_id          INT UNSIGNED NOT NULL,
  status              ENUM('AGUARDANDO_PAGAMENTO','NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO','RECUSADO','CANCELADO')
                        NOT NULL DEFAULT 'NOVO',
  forma_pagamento     ENUM('PIX','CARTAO_CREDITO','CARTAO_DEBITO','DINHEIRO','PIX_RETIRADA','CARTAO_RETIRADA') NOT NULL,
  pagamento_status    ENUM('NAO_APLICAVEL','PENDENTE','APROVADO','RECUSADO','EXPIRADO','ESTORNADO','ESTORNO_PENDENTE')
                        NOT NULL DEFAULT 'NAO_APLICAVEL',
  subtotal            DECIMAL(10,2) NOT NULL,
  desconto            DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  taxa_servico        DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  valor_total         DECIMAL(10,2) NOT NULL,
  cupom_id            INT UNSIGNED NULL,
  observacoes         VARCHAR(500) NULL,
  motivo_recusa       VARCHAR(255) NULL,
  -- snapshots para histórico (o nome do truck/cliente pode mudar depois)
  truck_nome          VARCHAR(120) NOT NULL,
  cliente_nome        VARCHAR(150) NOT NULL,
  estoque_baixado_em  DATETIME NULL,       -- idempotência da baixa de estoque
  criado_em           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  confirmado_em       DATETIME NULL,       -- entrou na fila do truck (pago ou dinheiro)
  aceito_em           DATETIME NULL,
  pronto_em           DATETIME NULL,
  retirado_em         DATETIME NULL,
  CONSTRAINT fk_pedido_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pedido_cliente FOREIGN KEY (cliente_id) REFERENCES usuario(id)    ON DELETE RESTRICT,
  CONSTRAINT fk_pedido_cupom   FOREIGN KEY (cupom_id)   REFERENCES cupom(id)      ON DELETE SET NULL,
  CONSTRAINT ck_pedido_valores CHECK (subtotal >= 0 AND desconto >= 0 AND taxa_servico >= 0 AND valor_total >= 0),
  INDEX ix_pedido_truck_status (truck_id, status, criado_em),
  INDEX ix_pedido_cliente (cliente_id, criado_em),
  INDEX ix_pedido_aguardando (status, criado_em)
) ENGINE=InnoDB;

CREATE TABLE item_pedido (
  id                     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  pedido_id              INT UNSIGNED NOT NULL,
  produto_id             INT UNSIGNED NOT NULL,
  nome_produto           VARCHAR(100) NOT NULL,        -- snapshot
  imagem_url             VARCHAR(500) NULL,            -- snapshot
  preco_cardapio         DECIMAL(10,2) NOT NULL,       -- preço de tabela no momento da venda
  preco_unitario         DECIMAL(10,2) NOT NULL,       -- após promoção, sem adicionais
  preco_final_unitario   DECIMAL(10,2) NOT NULL,       -- com adicionais
  quantidade             INT UNSIGNED NOT NULL,
  subtotal               DECIMAL(10,2) NOT NULL,
  promocao_id            INT UNSIGNED NULL,
  CONSTRAINT fk_item_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedido(id)   ON DELETE CASCADE,
  CONSTRAINT fk_item_produto FOREIGN KEY (produto_id) REFERENCES produto(id)  ON DELETE RESTRICT,
  CONSTRAINT fk_item_promo   FOREIGN KEY (promocao_id) REFERENCES promocao(id) ON DELETE SET NULL,
  CONSTRAINT ck_item_qtd CHECK (quantidade > 0),
  INDEX ix_item_pedido (pedido_id),
  INDEX ix_item_produto (produto_id)
) ENGINE=InnoDB;

CREATE TABLE item_pedido_adicional (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item_pedido_id  INT UNSIGNED NOT NULL,
  adicional_id    INT UNSIGNED NULL,
  nome            VARCHAR(80) NOT NULL,
  preco           DECIMAL(10,2) NOT NULL,
  CONSTRAINT fk_itemadic_item FOREIGN KEY (item_pedido_id) REFERENCES item_pedido(id) ON DELETE CASCADE,
  CONSTRAINT fk_itemadic_adic FOREIGN KEY (adicional_id) REFERENCES produto_adicional(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE pedido_status_historico (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  pedido_id        INT UNSIGNED NOT NULL,
  status_anterior  VARCHAR(30) NULL,
  status_novo      VARCHAR(30) NOT NULL,
  usuario_id       INT UNSIGNED NULL,          -- NULL = sistema/gateway
  observacao       VARCHAR(255) NULL,
  criado_em        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hist_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedido(id)  ON DELETE CASCADE,
  CONSTRAINT fk_hist_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id) ON DELETE SET NULL,
  INDEX ix_hist_pedido (pedido_id, criado_em)
) ENGINE=InnoDB;

CREATE TABLE pagamento (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  pedido_id           INT UNSIGNED NOT NULL,
  provedor            ENUM('MERCADO_PAGO','PAGBANK','SIMULADOR','STRIPE') NOT NULL,
  ambiente            ENUM('SANDBOX','PRODUCAO') NOT NULL,
  checkout_id         VARCHAR(120) NULL,       -- preference id (MP) / checkout id (PagBank)
  checkout_url        VARCHAR(1000) NULL,      -- página do gateway para onde o cliente é redirecionado
  transacao_id        VARCHAR(120) NULL,       -- payment id (MP) / charge id (PagBank)
  status              ENUM('CRIADO','PENDENTE','APROVADO','RECUSADO','EXPIRADO','ESTORNADO','ESTORNO_PENDENTE','FALHOU')
                        NOT NULL DEFAULT 'CRIADO',
  valor               DECIMAL(10,2) NOT NULL,
  status_gateway      VARCHAR(40) NULL,
  ultimo_erro         VARCHAR(500) NULL,
  expira_em           DATETIME NULL,
  aprovado_em         DATETIME NULL,
  criado_em           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_pagamento_pedido UNIQUE (pedido_id),
  CONSTRAINT fk_pagamento_pedido FOREIGN KEY (pedido_id) REFERENCES pedido(id) ON DELETE CASCADE,
  INDEX ix_pagamento_transacao (provedor, transacao_id),
  INDEX ix_pagamento_checkout (provedor, checkout_id)
) ENGINE=InnoDB;

-- Idempotência de notificações recebidas dos gateways
CREATE TABLE webhook_recebido (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provedor           VARCHAR(30) NOT NULL,
  chave              VARCHAR(190) NOT NULL,
  recebido_em        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_webhook_chave UNIQUE (provedor, chave)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Relacionamento com clientes
-- ---------------------------------------------------------------------
CREATE TABLE favorito (
  cliente_id  INT UNSIGNED NOT NULL,
  truck_id    INT UNSIGNED NOT NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (cliente_id, truck_id),
  CONSTRAINT fk_fav_cliente FOREIGN KEY (cliente_id) REFERENCES usuario(id)    ON DELETE CASCADE,
  CONSTRAINT fk_fav_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE avaliacao (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id    INT UNSIGNED NOT NULL,
  cliente_id  INT UNSIGNED NOT NULL,
  pedido_id   INT UNSIGNED NULL,
  nota        TINYINT UNSIGNED NOT NULL,
  comentario  TEXT NULL,
  cliente_nome VARCHAR(150) NOT NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_avaliacao_pedido UNIQUE (pedido_id),       -- uma avaliação por pedido
  CONSTRAINT fk_aval_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_aval_cliente FOREIGN KEY (cliente_id) REFERENCES usuario(id)    ON DELETE CASCADE,
  CONSTRAINT fk_aval_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedido(id)     ON DELETE SET NULL,
  CONSTRAINT ck_aval_nota CHECK (nota BETWEEN 1 AND 5),
  INDEX ix_aval_truck (truck_id, criado_em)
) ENGINE=InnoDB;

CREATE TABLE feedback (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cliente_id  INT UNSIGNED NOT NULL,
  truck_id    INT UNSIGNED NULL,
  tipo        ENUM('Reclamação','Sugestão','Elogio') NOT NULL,
  assunto     VARCHAR(150) NOT NULL,
  mensagem    TEXT NOT NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_feedback_cliente FOREIGN KEY (cliente_id) REFERENCES usuario(id)    ON DELETE CASCADE,
  CONSTRAINT fk_feedback_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Auditoria, movimentações e eventos
-- ---------------------------------------------------------------------
CREATE TABLE movimentacao_estoque (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id     INT UNSIGNED NOT NULL,
  insumo_id    INT UNSIGNED NOT NULL,
  lote_id      INT UNSIGNED NULL,
  tipo         ENUM('ENTRADA','CONSUMO','ESTORNO','DESCARTE','AJUSTE') NOT NULL,
  quantidade   DECIMAL(12,3) NOT NULL,      -- positiva = entrada, negativa = saída
  saldo_apos   DECIMAL(12,3) NOT NULL,
  pedido_id    INT UNSIGNED NULL,
  usuario_id   INT UNSIGNED NULL,
  observacao   VARCHAR(255) NULL,
  criado_em    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mov_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_mov_insumo  FOREIGN KEY (insumo_id)  REFERENCES insumo(id)     ON DELETE CASCADE,
  CONSTRAINT fk_mov_lote    FOREIGN KEY (lote_id)    REFERENCES lote(id)       ON DELETE SET NULL,
  CONSTRAINT fk_mov_pedido  FOREIGN KEY (pedido_id)  REFERENCES pedido(id)     ON DELETE SET NULL,
  CONSTRAINT fk_mov_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id)    ON DELETE SET NULL,
  INDEX ix_mov_insumo (insumo_id, criado_em),
  INDEX ix_mov_pedido (pedido_id)
) ENGINE=InnoDB;

CREATE TABLE log_auditoria (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  truck_id    INT UNSIGNED NULL,
  usuario_id  INT UNSIGNED NULL,
  acao        VARCHAR(60) NOT NULL,          -- mesmas ações do tipo AuditAction do frontend
  entidade    VARCHAR(40) NULL,
  entidade_id VARCHAR(40) NULL,
  descricao   VARCHAR(500) NOT NULL,
  ip          VARCHAR(45) NULL,
  criado_em   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_truck   FOREIGN KEY (truck_id)   REFERENCES food_truck(id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id)    ON DELETE SET NULL,
  INDEX ix_audit_truck (truck_id, criado_em)
) ENGINE=InnoDB;

-- Outbox Pattern: eventos gravados na MESMA transação da operação de negócio
-- e entregues ao n8n por um despachante com retentativas.
CREATE TABLE outbox_evento (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  evento_id             CHAR(36) NOT NULL,                 -- UUID (idempotência no n8n)
  tipo                  VARCHAR(60) NOT NULL,              -- ex.: pedido.confirmado
  agregado              VARCHAR(40) NOT NULL,
  agregado_id           VARCHAR(40) NOT NULL,
  truck_id              INT UNSIGNED NULL,
  payload               JSON NOT NULL,
  status                ENUM('PENDENTE','PROCESSANDO','ENVIADO','FALHOU') NOT NULL DEFAULT 'PENDENTE',
  tentativas            SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  proxima_tentativa_em  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ultimo_erro           VARCHAR(500) NULL,
  criado_em             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  enviado_em            DATETIME NULL,
  CONSTRAINT uq_outbox_evento UNIQUE (evento_id),
  INDEX ix_outbox_fila (status, proxima_tentativa_em)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Dados de referência (necessários também em produção)
-- ---------------------------------------------------------------------
INSERT INTO plano (codigo, nome, preco_mensal) VALUES
  ('free',         'Gratuito',     0.00),
  ('essential',    'Essencial',  160.00),
  ('professional', 'Profissional', 300.00);

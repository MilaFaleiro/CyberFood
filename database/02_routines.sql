-- =====================================================================
-- CyberFood — Views, functions, procedures e triggers
--
-- Divisão de responsabilidades (ver docs/ARQUITETURA.md):
--  * NO BANCO: o que protege a integridade independentemente de quem
--    escreve (imutabilidade do preço vendido, histórico de preço) e
--    consultas de leitura reaproveitáveis (views / relatório diário).
--  * NO BACKEND (services, em transação): criação de pedido, cálculo de
--    valores, baixa/estorno de estoque FEFO, alertas e eventos do outbox.
--    Os antigos triggers "trg_after_insert_item_atualiza_pedido" e
--    "trg_after_insert_item_baixa_estoque" e a "sp_criar_pedido_rapido"
--    foram substituídos pela camada de serviço (permitiam estoque negativo,
--    pedido com 1 item só e não registravam movimentação).
-- =====================================================================
SET NAMES utf8mb4;
USE db_cyberfood;

-- ---------------------------------------------------------------------
-- FUNCTIONS
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS fn_nivel_estoque;
DELIMITER $$
-- Mesma régua da tela de Estoque: Alto (>50%), Médio (21–50%), Baixo (≤20%)
-- e "Crítico" quando atinge o estoque mínimo.
CREATE FUNCTION fn_nivel_estoque(p_qtd DECIMAL(12,3), p_min DECIMAL(12,3), p_max DECIMAL(12,3))
RETURNS VARCHAR(10)
DETERMINISTIC NO SQL
BEGIN
  DECLARE v_pct DECIMAL(9,2);
  IF p_qtd <= p_min THEN RETURN 'Crítico'; END IF;
  IF p_max IS NULL OR p_max <= 0 THEN RETURN 'Alto'; END IF;
  SET v_pct = (p_qtd / p_max) * 100;
  IF v_pct > 50 THEN RETURN 'Alto';
  ELSEIF v_pct > 20 THEN RETURN 'Médio';
  ELSE RETURN 'Baixo';
  END IF;
END$$
DELIMITER ;

DROP FUNCTION IF EXISTS fn_ticket_medio_cliente;
DELIMITER $$
CREATE FUNCTION fn_ticket_medio_cliente(p_cliente_id INT UNSIGNED)
RETURNS DECIMAL(10,2)
READS SQL DATA
BEGIN
  DECLARE v_media DECIMAL(10,2);
  SELECT AVG(valor_total) INTO v_media
    FROM pedido
   WHERE cliente_id = p_cliente_id AND status = 'RETIRADO';
  RETURN IFNULL(v_media, 0.00);
END$$
DELIMITER ;

-- ---------------------------------------------------------------------
-- VIEWS
-- ---------------------------------------------------------------------
-- Cardápio digital (RF08 / Caso de uso 2): só produtos ativos de trucks ativos,
-- já com o preço promocional vigente.
CREATE OR REPLACE VIEW vw_cardapio_digital AS
SELECT
  p.truck_id,
  ft.nome                         AS truck_nome,
  p.id                            AS produto_id,
  p.nome                          AS nome_produto,
  p.descricao,
  p.categoria,
  p.preco                         AS preco_cardapio,
  CASE
    WHEN pr.id IS NULL THEN p.preco
    WHEN pr.tipo_desconto = 'PERCENTUAL' THEN ROUND(p.preco * (1 - pr.valor / 100), 2)
    ELSE GREATEST(0, p.preco - pr.valor)
  END                              AS preco_atual,
  pr.id                            AS promocao_id,
  p.tempo_preparo_min,
  IF(ft.aberto, 'Disponível', 'Truck fechado') AS disponibilidade
FROM produto p
JOIN food_truck ft ON ft.id = p.truck_id AND ft.excluido_em IS NULL
LEFT JOIN promocao pr
       ON pr.id = (SELECT pr2.id FROM promocao pr2
                    WHERE pr2.produto_id = p.id AND pr2.ativa = TRUE AND pr2.excluido_em IS NULL
                      AND CURRENT_DATE BETWEEN pr2.inicio AND pr2.fim
                    ORDER BY pr2.criado_em DESC LIMIT 1)
WHERE p.excluido_em IS NULL AND p.disponivel = TRUE;

-- Monitor da cozinha (RF09 / Caso de uso 4): pedidos na fila e em preparo.
CREATE OR REPLACE VIEW vw_monitor_cozinha AS
SELECT
  pe.truck_id,
  pe.id                  AS pedido_id,
  pe.status,
  pe.cliente_nome,
  pe.confirmado_em,
  TIMESTAMPDIFF(MINUTE, pe.confirmado_em, NOW()) AS minutos_na_fila,
  ip.nome_produto,
  ip.quantidade,
  pe.observacoes
FROM pedido pe
JOIN item_pedido ip ON ip.pedido_id = pe.id
WHERE pe.status IN ('NOVO','ACEITO','PREPARANDO');

-- Alerta de estoque (RF07 / RF10 / Caso de uso 5).
CREATE OR REPLACE VIEW vw_estoque_alerta AS
SELECT
  i.truck_id,
  i.id                 AS insumo_id,
  i.nome               AS nome_insumo,
  i.quantidade_atual,
  i.estoque_minimo,
  i.estoque_maximo,
  i.unidade_medida,
  GREATEST(i.estoque_maximo - i.quantidade_atual, 0) AS sugestao_compra,
  fn_nivel_estoque(i.quantidade_atual, i.estoque_minimo, i.estoque_maximo) AS nivel
FROM insumo i
WHERE i.excluido_em IS NULL
  AND (i.quantidade_atual <= i.estoque_minimo
       OR (i.estoque_maximo > 0 AND i.quantidade_atual < i.estoque_maximo * 0.5));

-- Ficha técnica legível (Caso de uso 6).
CREATE OR REPLACE VIEW vw_ficha_tecnica AS
SELECT p.truck_id, p.id AS produto_id, p.nome AS nome_produto,
       i.id AS insumo_id, i.nome AS nome_insumo, f.quantidade, i.unidade_medida
FROM ficha_tecnica f
JOIN produto p ON p.id = f.produto_id
JOIN insumo  i ON i.id = f.insumo_id;

-- Vendas consolidadas por dia (base dos relatórios).
CREATE OR REPLACE VIEW vw_vendas_diarias AS
SELECT
  truck_id,
  DATE(confirmado_em)                       AS dia,
  COUNT(*)                                  AS pedidos,
  SUM(valor_total)                          AS faturamento,
  ROUND(AVG(valor_total), 2)                AS ticket_medio
FROM pedido
WHERE status IN ('NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO')
GROUP BY truck_id, DATE(confirmado_em);

-- ---------------------------------------------------------------------
-- PROCEDURE: fechamento do dia por forma de pagamento (evolução da
-- sp_relatorio_diario original, agora filtrando por food truck).
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_relatorio_diario;
DELIMITER $$
CREATE PROCEDURE sp_relatorio_diario(IN p_truck_id INT UNSIGNED, IN p_data DATE)
BEGIN
  SELECT forma_pagamento,
         COUNT(*)          AS total_pedidos,
         SUM(valor_total)  AS faturamento_bruto
    FROM pedido
   WHERE truck_id = p_truck_id
     AND DATE(confirmado_em) = p_data
     AND status IN ('NOVO','ACEITO','PREPARANDO','PRONTO','RETIRADO')
   GROUP BY forma_pagamento;
END$$
DELIMITER ;

-- ---------------------------------------------------------------------
-- TRIGGERS
-- ---------------------------------------------------------------------
-- RNF04: o preço registrado num item vendido nunca muda.
DROP TRIGGER IF EXISTS trg_item_pedido_imutavel;
DELIMITER $$
CREATE TRIGGER trg_item_pedido_imutavel
BEFORE UPDATE ON item_pedido
FOR EACH ROW
BEGIN
  IF NEW.preco_cardapio <> OLD.preco_cardapio
     OR NEW.preco_unitario <> OLD.preco_unitario
     OR NEW.preco_final_unitario <> OLD.preco_final_unitario
     OR NEW.quantidade <> OLD.quantidade
     OR NEW.subtotal <> OLD.subtotal THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Itens de pedido são imutáveis (integridade histórica).';
  END IF;
END$$
DELIMITER ;

-- RNF03/RNF04: os valores do pedido não podem ser reescritos depois de criados.
DROP TRIGGER IF EXISTS trg_pedido_valores_imutaveis;
DELIMITER $$
CREATE TRIGGER trg_pedido_valores_imutaveis
BEFORE UPDATE ON pedido
FOR EACH ROW
BEGIN
  IF NEW.subtotal <> OLD.subtotal OR NEW.desconto <> OLD.desconto
     OR NEW.taxa_servico <> OLD.taxa_servico OR NEW.valor_total <> OLD.valor_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Valores do pedido são imutáveis.';
  END IF;
END$$
DELIMITER ;

-- RF04: histórico de preços gravado no banco mesmo se alguém alterar
-- o preço fora da API. O backend informa o usuário via @cf_usuario_id.
DROP TRIGGER IF EXISTS trg_produto_historico_preco;
DELIMITER $$
CREATE TRIGGER trg_produto_historico_preco
AFTER UPDATE ON produto
FOR EACH ROW
BEGIN
  IF NEW.preco <> OLD.preco THEN
    INSERT INTO historico_preco (produto_id, preco_anterior, preco_novo, usuario_id)
    VALUES (NEW.id, OLD.preco, NEW.preco, @cf_usuario_id);
  END IF;
END$$
DELIMITER ;

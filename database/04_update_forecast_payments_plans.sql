-- Atualiza instalações existentes e preserva os pedidos e produtos atuais.
USE db_cyberfood;

SET @sql = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'produto' AND COLUMN_NAME = 'media_uso_diario'),
  'SELECT 1',
  'ALTER TABLE produto ADD COLUMN media_uso_diario DECIMAL(9,2) UNSIGNED NULL'
);
PREPARE upgrade_statement FROM @sql;
EXECUTE upgrade_statement;
DEALLOCATE PREPARE upgrade_statement;

ALTER TABLE food_truck
  MODIFY gateway_provedor ENUM('MERCADO_PAGO','PAGBANK','SIMULADOR','STRIPE') NULL;
ALTER TABLE pagamento
  MODIFY provedor ENUM('MERCADO_PAGO','PAGBANK','SIMULADOR','STRIPE') NOT NULL;
ALTER TABLE truck_forma_pagamento
  MODIFY forma ENUM('PIX','CARTAO_CREDITO','CARTAO_DEBITO','DINHEIRO','PIX_RETIRADA','CARTAO_RETIRADA') NOT NULL;
ALTER TABLE pedido
  MODIFY forma_pagamento ENUM('PIX','CARTAO_CREDITO','CARTAO_DEBITO','DINHEIRO','PIX_RETIRADA','CARTAO_RETIRADA') NOT NULL;
UPDATE plano SET preco_mensal = CASE codigo
  WHEN 'free' THEN 0.00 WHEN 'essential' THEN 160.00 WHEN 'professional' THEN 300.00 END
WHERE codigo IN ('free','essential','professional');

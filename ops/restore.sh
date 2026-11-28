#!/usr/bin/env sh
# Restaura um backup gerado pelo backup-runner.
#   ./ops/restore.sh db_cyberfood-2026-11-24T03-00-00.sql.gz
# Variáveis: DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME
set -eu
FILE="$1"
: "${DB_HOST:=127.0.0.1}" "${DB_PORT:=3306}" "${DB_USER:=root}" "${DB_NAME:=db_cyberfood}"
echo "Restaurando $FILE em $DB_NAME@$DB_HOST ..."
MYSQL_PWD="${DB_PASSWORD:-}" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -e "CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4"
gunzip -c "$FILE" | MYSQL_PWD="${DB_PASSWORD:-}" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME"
echo "OK"

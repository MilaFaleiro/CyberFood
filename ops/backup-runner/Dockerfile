FROM node:22-alpine
# mysqldump (cliente MariaDB, compatível com MySQL 8) + rclone para armazenamento externo
RUN apk add --no-cache mariadb-client rclone gzip
WORKDIR /app
COPY server.mjs .
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]

FROM node:20-alpine

WORKDIR /app

# Instala dependências primeiro para aproveitar o cache de camadas
COPY package*.json ./
RUN npm install --omit=dev

# Copia o restante do código
COPY . .

# Executa como usuário não-root (já existe na imagem oficial)
USER node

CMD ["node", "index.js"]

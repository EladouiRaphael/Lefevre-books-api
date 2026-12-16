FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm commande-qui-n-existe-pas
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
EXPOSE 3000
# Ne pas tourner en root dans le container
USER node
# 1) migrations + seed idempotent  2) démarrage de l'API
CMD ["sh", "-c", "node dist/seed.js && node dist/index.js"]

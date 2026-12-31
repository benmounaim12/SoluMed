# Image unique (interface + API) pour un serveur VPS ou n'importe quel hébergeur Docker.
FROM node:22-alpine AS ui
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --include=dev
COPY frontend ./
ARG BUILD_SCRIPT=build
ARG MARQUE=solumed
ENV VITE_MARQUE=${MARQUE}
RUN npm run ${BUILD_SCRIPT}  # écrit dans /app/backend/public

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY backend ./
COPY --from=ui /app/backend/public ./public
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]

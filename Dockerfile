# Stage 1: Build frontend bundle (dist/)
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json vite.config.ts index.html styles.css ./
COPY public ./public
COPY src ./src
COPY server ./server

RUN NODE_OPTIONS="--max-old-space-size=2048" npx tsc --noEmit && NODE_OPTIONS="--max-old-space-size=2048" npx vite build

# Stage 2: Minimal hardened production runtime
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV EMBEDDED_WORKER=true
ENV SQLITE_WAL_PATH=/app/.orbit-data/relay-wal.sqlite

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
  && mkdir -p /app/.orbit-data \
  && chown node:node /app/.orbit-data

# Keep dist/ and server/ owned by root:root (read-only for non-root node user)
COPY --from=builder /app/dist ./dist
COPY server ./server

USER node
EXPOSE 8080

HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1

CMD ["node", "server/index.mjs"]

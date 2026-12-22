# =========================================================================
# Stage 1: Build Frontend Bundle with Parcel (glibc for native Parcel deps)
# =========================================================================
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# =========================================================================
# Stage 2: Lean Production Runtime (Express + MySQL client + static dist/)
# =========================================================================
FROM node:22-alpine AS runner

RUN apk add --no-cache tzdata

ENV NODE_ENV=production \
    TZ=Asia/Ho_Chi_Minh \
    PORT=3000 \
    NODE_OPTIONS="--max-old-space-size=128"

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node server.js ./
COPY --from=builder --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

# Use BusyBox wget (~1MB RAM) instead of spawning a second Node process (~40MB spike)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
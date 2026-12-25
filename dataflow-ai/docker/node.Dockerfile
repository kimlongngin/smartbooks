# API + worker + migration image (TypeScript executed with tsx; workspace packages are consumed as source)
FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
COPY packages/etl-engine/package.json packages/etl-engine/
COPY packages/dashboard-engine/package.json packages/dashboard-engine/
RUN npm ci --include=dev --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npx prisma generate --schema packages/database/prisma/schema.prisma
RUN mkdir -p /data/uploads && chown -R node:node /data /app
USER node
EXPOSE 4000

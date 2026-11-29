# Stage 1: Compile Judge Worker TypeScript output
FROM node:22.14-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY gateway/package.json ./gateway/package.json
COPY web/package.json ./web/package.json
COPY judge/package.json ./judge/package.json
RUN npm ci --workspace=judge --include-workspace-root=false

COPY judge ./judge
RUN npm run build --workspace=judge

# Stage 2: Grab static Docker CLI binary (client-only; talks to internal docker-socket-proxy)
FROM docker:27.5.1-cli AS docker-cli

# Stage 3: Minimal non-root runtime with Docker CLI and zero LLM provider secrets
FROM node:22.14-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

COPY package.json package-lock.json ./
COPY gateway/package.json ./gateway/package.json
COPY web/package.json ./web/package.json
COPY judge/package.json ./judge/package.json
RUN npm ci --omit=dev --workspace=judge --include-workspace-root=false

COPY --from=builder /app/judge/dist ./judge/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/judge
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "const fs=require('node:fs');const p=process.env.HEALTH_FILE_PATH||'/tmp/judge-worker.healthy';try{const ts=Number(fs.readFileSync(p,'utf8').trim());process.exit(Number.isFinite(ts)&&Date.now()-ts<45000?0:1);}catch{process.exit(1);}"]
CMD ["node", "dist/main.js"]

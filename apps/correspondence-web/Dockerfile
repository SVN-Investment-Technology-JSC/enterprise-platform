# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /workspace
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
COPY --parents package.json pnpm-lock.yaml pnpm-workspace.yaml apps/*/package.json packages/*/*/package.json ./
RUN corepack enable && corepack install --global pnpm@10.33.1 && pnpm config set store-dir /pnpm/store
RUN --mount=type=cache,id=enterprise-platform-pnpm,target=/pnpm/store,sharing=locked pnpm install --frozen-lockfile
COPY . .
ENV NEXT_BUILD_OUTPUT=standalone
RUN --mount=type=secret,id=NX_CLOUD_ACCESS_TOKEN \
    sh -ec 'if [ -s /run/secrets/NX_CLOUD_ACCESS_TOKEN ]; then export NX_CLOUD_ACCESS_TOKEN="$(cat /run/secrets/NX_CLOUD_ACCESS_TOKEN)"; fi; pnpm nx run correspondence-web:build --skip-nx-cache'
# Dừng ngay nếu next build thiếu output: `mkdir -p` bên dưới sẽ tự dựng thư mục standalone nên nếu không kiểm tra thì lỗi
# chỉ lộ ra rất muộn, ở bước COPY .next/static, với thông báo khó hiểu.
# Trace standalone chỉ giữ lại bản cjs của @swc/helpers, còn require-hook của
# Next lại nạp bản esm lúc khởi động, nên phải bù đủ package vào output.
RUN set -eu; \
    for need in apps/correspondence-web/.next/standalone/apps/correspondence-web/server.js apps/correspondence-web/.next/static; do \
      if [ ! -e "$need" ]; then \
        echo "LỖI: next build của correspondence-web không sinh $need (build bị bỏ qua hoặc lỗi âm thầm)" >&2; \
        ls -la apps/correspondence-web/.next 2>&1 >&2 || true; exit 1; \
      fi; \
    done; \
    helpers=$(ls -d node_modules/.pnpm/@swc+helpers@*/node_modules/@swc/helpers | head -1); \
    target=apps/correspondence-web/.next/standalone/$helpers; \
    mkdir -p "$target"; \
    cp -R "$helpers/." "$target/"; \
    mv apps/correspondence-web/.next/standalone/node_modules apps/correspondence-web/.next/standalone-node-modules

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3013
WORKDIR /app
COPY --from=build --chown=node:node /workspace/apps/correspondence-web/.next/standalone-node-modules ./node_modules
COPY --from=build --chown=node:node /workspace/apps/correspondence-web/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/correspondence-web/public ./apps/correspondence-web/public
COPY --from=build --chown=node:node /workspace/apps/correspondence-web/.next/static ./apps/correspondence-web/.next/static
USER node
EXPOSE 3013
HEALTHCHECK --interval=15s --timeout=3s --start-period=25s --start-interval=2s CMD node -e "fetch('http://127.0.0.1:3013/modules/correspondence').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "apps/correspondence-web/server.js"]

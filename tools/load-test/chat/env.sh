# Biến môi trường cho bài đo tải chat (nạp bằng: source tools/load-test/chat/env.sh).
# Mọi giá trị mặc định đều trỏ vào hạ tầng tạm của docker-compose.yml (127.0.0.1), KHÔNG phải DB thật.
# KHÔNG ghi mật khẩu vào repo: lần đầu nạp, script sinh ngẫu nhiên các khoá thử và lưu vào tệp riêng (quyền 600, ngoài repo, mặc định
# ${TMPDIR:-/tmp}/chat-load-secrets.env); các lần sau dùng lại. Ghi đè bằng biến LOAD_* / INTERNAL_SERVICE_TOKEN / SEED_SUPERADMIN_PASSWORD.
LOAD_SECRETS_FILE="${LOAD_SECRETS_FILE:-${TMPDIR:-/tmp}/chat-load-secrets.env}"
if [ ! -f "$LOAD_SECRETS_FILE" ]; then
  ( umask 077
    {
      echo "LOAD_PG_PASSWORD=$(openssl rand -hex 16)"
      echo "LOAD_USER_PASSWORD=Lt-$(openssl rand -hex 10)-9A"
      echo "INTERNAL_SERVICE_TOKEN=$(openssl rand -hex 24)"
      echo "SEED_SUPERADMIN_PASSWORD=Sa-$(openssl rand -hex 10)-9A"
    } > "$LOAD_SECRETS_FILE" )
fi
set -a; . "$LOAD_SECRETS_FILE"; set +a
export LOAD_PG_PASSWORD
export LOAD_PG_PORT="${LOAD_PG_PORT:-55473}"
export LOAD_TENANT_DB="${LOAD_TENANT_DB:-tenant_loadtest}"
export LOAD_TENANT_SLUG="${LOAD_TENANT_SLUG:-loadtest}"
export LOAD_USER_PASSWORD
export LOAD_API_PORT="${LOAD_API_PORT:-3399}"
export LOAD_REALTIME_PORT="${LOAD_REALTIME_PORT:-3398}"
export LOAD_ORIGIN="${LOAD_ORIGIN:-http://localhost:8090}"

export PLATFORM_DATABASE_URL="postgresql://postgres:${LOAD_PG_PASSWORD}@127.0.0.1:${LOAD_PG_PORT}/platform"
export TENANT_DATABASE_URL_TEMPLATE="postgresql://postgres:${LOAD_PG_PASSWORD}@127.0.0.1:${LOAD_PG_PORT}/{databaseName}"
export TENANT_DATABASE_ADMIN_URL="postgresql://postgres:${LOAD_PG_PASSWORD}@127.0.0.1:${LOAD_PG_PORT}/postgres"
export RABBITMQ_URL="amqp://platform:${LOAD_PG_PASSWORD}@127.0.0.1:56720"
export VALKEY_URL="redis://127.0.0.1:56380"
export INTERNAL_SERVICE_TOKEN
export SEED_SUPERADMIN_PASSWORD
export PLATFORM_INTERNAL_URL="http://127.0.0.1:${LOAD_API_PORT}"
export PLATFORM_JWKS_URL="http://127.0.0.1:${LOAD_API_PORT}/api/auth/v1/jwks"
export REALTIME_ALLOWED_ORIGINS="${LOAD_ORIGIN}"
export REALTIME_DELIVERY_ENABLED=true
export REALTIME_MUTATIONS_ENABLED=true
export AUTH_COOKIE_SECURE=false
export AUTH_RATE_LIMIT_ENABLED=false
export NODE_ENV=production
export NODE_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/node_modules/.pnpm/node_modules"

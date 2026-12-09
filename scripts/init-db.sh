#!/usr/bin/env bash
# One-time (idempotent) schema initialization for the self-hosted stack.
#
# It reuses the project's own setup_runner instead of re-implementing the
# migration order:
#   POST /execute/00  -> 00_create_anon.sql + 00_postgrest_setup.sql
#                        (creates pgcrypto and the anon/authenticated roles
#                         BEFORE 01_schema.sql tries to grant to them)
#   POST /execute     -> 01_schema.sql, 02_postgrest_setup.sql, 03..14
#
# setup_runner is not exposed through nginx; this script talks to it from
# inside the Docker network, so the destructive /reset endpoint is never
# reachable from the internet.
#
# Usage (on the EC2 host, inside the project directory):
#   bash scripts/init-db.sh
#
# Optional:
#   COMPOSE_FILE=docker-compose.prod.yaml bash scripts/init-db.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yaml}"
COMPOSE=(docker compose -f "$COMPOSE_FILE")

if [[ ! -f .env ]]; then
  echo "Hata: .env bulunamadı. 'cp env.prod.example .env' ile oluşturup doldurun." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${DB_USER:?.env içinde DB_USER yok}"
: "${DB_NAME:?.env içinde DB_NAME yok}"

echo "==> db başlatılıyor"
"${COMPOSE[@]}" up -d db

echo "==> db'nin hazır olması bekleniyor"
db_ready=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T db pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
    db_ready=1
    break
  fi
  sleep 2
done
if [[ "$db_ready" -ne 1 ]]; then
  echo "Hata: db 120 saniye içinde hazır olmadı. 'docker compose -f $COMPOSE_FILE logs db' çıktısına bak." >&2
  exit 1
fi

if "${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc \
  "SELECT to_regclass('public.system_init') IS NOT NULL;" | grep -q '^t$'; then
  echo "==> Veritabanı zaten kurulmuş (public.system_init mevcut). Atlanıyor."
  exit 0
fi

echo "==> setup_runner başlatılıyor"
"${COMPOSE[@]}" up -d --build setup_runner

echo "==> setup_runner hazır olması bekleniyor"
runner_ready=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T setup_runner node -e \
    'fetch("http://127.0.0.1:3098/status").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))' \
    >/dev/null 2>&1; then
    runner_ready=1
    break
  fi
  sleep 2
done
if [[ "$runner_ready" -ne 1 ]]; then
  echo "Hata: setup_runner hazır olmadı. Loglara bak:" >&2
  echo "  docker compose -f $COMPOSE_FILE logs setup_runner" >&2
  exit 1
fi

run_endpoint() {
  local endpoint="$1"
  echo "==> POST $endpoint"
  "${COMPOSE[@]}" exec -T -e ENDPOINT="$endpoint" setup_runner node -e '
    const endpoint = process.env.ENDPOINT;
    fetch("http://127.0.0.1:3098" + endpoint, { method: "POST" })
      .then(async (res) => {
        const body = await res.text();
        console.log(body);
        process.exit(res.ok ? 0 : 1);
      })
      .catch((err) => {
        console.error(err.message);
        process.exit(1);
      });
  '
}

# Roles must exist before 01_schema.sql runs its GRANT statements.
run_endpoint /execute/00
# Everything else (01..14). Re-running 00_postgrest_setup.sql inside here is
# harmless: psql keeps going and only logs "role already exists".
run_endpoint /execute

echo "==> Doğrulama"
"${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d "$DB_NAME" \
  -c "SELECT count(*) AS soru_sayisi FROM public.questions;" \
  -c "SELECT email, role FROM public.users ORDER BY created;"

echo
echo "Veritabanı kurulumu tamamlandı."
echo "Varsayılan admin hesabı varsa şifresini HEMEN değiştir."

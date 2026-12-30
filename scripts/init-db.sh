#!/usr/bin/env bash
# One-time (idempotent) schema initialization / repair for the self-hosted stack.
#
# It reuses the project's own setup_runner instead of re-implementing the
# migration order:
#   POST /execute/00  -> 00_create_anon.sql
#                        (pgcrypto + anon/authenticated roles, BEFORE
#                         01_schema.sql tries to grant/own objects to them)
#   POST /execute     -> 01_schema.sql, 02_postgrest_setup.sql, 03..17
#   POST /execute/02  -> repair the api schema/functions/grants on an
#                        already-populated database (for example after a dump
#                        restore, which does not recreate cluster roles)
#   POST /execute/migrations -> idempotent 15_*.sql (and later) migrations,
#                        including 18_security_hardening.sql which re-applies
#                        the hardened 02_postgrest_setup.sql baseline,
#                        applied on every run so existing databases stay current
#
# setup_runner is not exposed through nginx; this script talks to it from
# inside the Docker network, so the destructive /reset endpoint is never
# reachable from the internet.
#
# Usage (on the EC2 host, inside the project directory):
#   bash scripts/init-db.sh
#
# Optional:
#   COMPOSE_FILE=docker-compose-prod.yaml bash scripts/init-db.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose-prod.yaml}"
COMPOSE=(docker compose -f "$COMPOSE_FILE")

if [[ ! -f .env ]]; then
  echo "Hata: .env bulunamadı. 'cp env.example .env' ile oluşturup doldurun." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${DB_USER:?.env içinde DB_USER yok}"
: "${DB_NAME:?.env içinde DB_NAME yok}"

db_query() {
  "${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" | tr -d '\r\n'
}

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

initialized="$(db_query "SELECT to_regclass('public.system_init') IS NOT NULL;")"
schema_loaded="$(db_query "SELECT (to_regclass('public.users') IS NOT NULL AND to_regclass('public.questions') IS NOT NULL AND to_regclass('public.participants') IS NOT NULL);")"

# A restored dump has the tables but not the cluster roles (and may not have
# public.system_init if it came from an older installation). Always ensure
# pgcrypto + anon/authenticated exist, even when the schema is already loaded.
run_endpoint /execute/00

if [[ "$initialized" == "t" || "$schema_loaded" == "t" ]]; then
  # A restore with --no-privileges also drops the GRANTs, so always re-apply
  # the API objects and privileges. 02_postgrest_setup.sql is idempotent and
  # never touches application data.
  echo "==> Veritabanı zaten kurulmuş; API nesneleri ve izinler doğrulanıyor."
  run_endpoint /execute/02

  if [[ "$initialized" != "t" ]]; then
    echo "    Not: public.system_init yok; temel tablolar mevcut olduğu için"
    echo "    veri betikleri çalıştırılmadı."
  fi
else
  echo "==> Yeni kurulum: 01..17 betikleri çalıştırılıyor."
  run_endpoint /execute
fi

# Incremental migrations (15_*.sql and later) are idempotent and must also run
# on existing databases, otherwise new columns/tables never reach production.
echo "==> Artımlı migration'lar uygulanıyor"
run_endpoint /execute/migrations

# PostgREST builds its schema cache at startup. If the roles did not exist
# when it started, the cache is unusable until the container is restarted.
# Grant changes are not picked up automatically either. Recreate (not just
# restart) so changes to PGRST_DB_SCHEMAS in docker-compose*.yaml are applied;
# `restart` reuses the old container environment. On a fresh install the api
# container may not exist yet, and `up` handles that too.
echo "==> api yeniden oluşturuluyor (PostgREST şema önbelleği + yapılandırma)"
if ! "${COMPOSE[@]}" up -d --force-recreate --no-deps api; then
  echo "Uyarı: api yeniden oluşturulamadı. Elle çalıştırın: docker compose -f $COMPOSE_FILE up -d --force-recreate --no-deps api" >&2
  exit 1
fi

echo "==> Doğrulama"
api_ready="$(db_query "SELECT (to_regprocedure('api.login(text,text)') IS NOT NULL AND to_regprocedure('public.login(text,text)') IS NOT NULL);")"
anon_can_read="$(db_query "SELECT has_table_privilege('anon', 'public.page_content', 'SELECT');")"
if [[ "$api_ready" != "t" || "$anon_can_read" != "t" ]]; then
  echo "Hata: API onarımı doğrulanamadı (login fonksiyonları=$api_ready, anon page_content SELECT=$anon_can_read)." >&2
  echo "  docker compose -f $COMPOSE_FILE logs setup_runner" >&2
  echo "  docker compose -f $COMPOSE_FILE logs api" >&2
  exit 1
fi

"${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d "$DB_NAME" \
  -c "SELECT count(*) AS soru_sayisi FROM public.questions;" \
  -c "SELECT email, role FROM public.users ORDER BY created;"

echo
echo "Veritabanı kurulumu tamamlandı."
echo "Varsayılan admin hesabı varsa şifresini HEMEN değiştir."

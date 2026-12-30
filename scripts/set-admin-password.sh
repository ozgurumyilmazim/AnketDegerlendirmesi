#!/usr/bin/env bash
# Set a strong bcrypt (cost 12) password for an existing user and reactivate it.
# Usage:
#   bash scripts/set-admin-password.sh admin@psikolog.com
#   NEW_PASSWORD='...' bash scripts/set-admin-password.sh admin@psikolog.com
# If NEW_PASSWORD is not set, a random password is generated and printed once.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

EMAIL="${1:-}"
if [[ -z "$EMAIL" ]]; then
  echo "Kullanım: bash scripts/set-admin-password.sh <email>" >&2
  exit 1
fi

if [[ ! -f .env ]]; then
  echo "Hata: .env bulunamadı." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${DB_USER:?.env içinde DB_USER yok}"
: "${DB_NAME:?.env içinde DB_NAME yok}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose-prod.yaml}"
COMPOSE=(docker compose -f "$COMPOSE_FILE")

if [[ -z "${NEW_PASSWORD:-}" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    NEW_PASSWORD="$(openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c 24)"
  else
    NEW_PASSWORD="$(python3 -c "import secrets,string; print(''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(24)))")"
  fi
  echo "Yeni parola (yalnızca bir kez gösterilir): $NEW_PASSWORD"
fi

if [[ "${#NEW_PASSWORD}" -lt 8 ]]; then
  echo "Hata: Parola en az 8 karakter olmalı." >&2
  exit 1
fi

# Pass values as PostgreSQL GUCs through PGOPTIONS so no secret appears in a
# temporary SQL file.
RESULT="$("${COMPOSE[@]}" exec -T \
  -e PGOPTIONS="-c app.set_email=$EMAIL -c app.set_password=$NEW_PASSWORD" \
  db psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -tA -c \
  "UPDATE public.users SET password_hash = crypt(current_setting('app.set_password'), gen_salt('bf', 12)), is_active = true, token_version = token_version + 1, updated = now() WHERE lower(email) = lower(current_setting('app.set_email')) RETURNING email || ' | ' || role || ' | token_version=' || token_version;")"

if [[ -z "$RESULT" ]]; then
  echo "Hata: '$EMAIL' kullanıcısı bulunamadı." >&2
  exit 1
fi

echo "Güncellendi: $RESULT"
echo "Yeni parola ile giriş yapabilirsiniz."

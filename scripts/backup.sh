#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

BACKUP_DIR="$PROJECT_ROOT/backups"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

for arg in "$@"; do
  case "$arg" in
    --keep-days=*)
      RETENTION_DAYS="${arg#*=}"
      ;;
  esac
done

mkdir -p "$BACKUP_DIR"

if ! docker compose ps --status running --services | grep -qx "db"; then
  echo "Hata: 'db' servisi çalışmıyor. Önce 'docker compose up -d' çalıştırın." >&2
  exit 1
fi

TIMESTAMP="$(date '+%Y%m%d_%H%M%S')"
DB_NAME="$(docker compose exec -T db printenv POSTGRES_DB | tr -d '\r')"
DUMP_FILE="${DB_NAME}_${TIMESTAMP}.dump"
GLOBALS_FILE="globals_${TIMESTAMP}.sql"

echo "Veritabanı yedekleniyor: $DB_NAME -> backups/$DUMP_FILE"
docker compose exec -T \
  -e DUMP_PATH="/backups/$DUMP_FILE" \
  -e GLOBALS_PATH="/backups/$GLOBALS_FILE" \
  db sh -c '
    set -e
    PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -Fc -f "$DUMP_PATH" "$POSTGRES_DB"
    PGPASSWORD="$POSTGRES_PASSWORD" pg_dumpall -U "$POSTGRES_USER" --globals-only -f "$GLOBALS_PATH"
  '

if [[ ! -s "$BACKUP_DIR/$DUMP_FILE" ]]; then
  echo "Hata: Yedek dosyası oluşturulamadı veya boş: $BACKUP_DIR/$DUMP_FILE" >&2
  exit 1
fi

if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] && [[ "$RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name '*.dump' -o -name '*.backup' -o -name '*.sql' -o -name '*.sql.gz' \) -mtime +"$RETENTION_DAYS" -delete
fi

echo "Yedekleme tamamlandı:"
echo "  - $BACKUP_DIR/$DUMP_FILE"
echo "  - $BACKUP_DIR/$GLOBALS_FILE"

#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

BACKUP_DIR="$PROJECT_ROOT/backups"
AUTO_YES=0
TARGET_ARG=""

for arg in "$@"; do
  case "$arg" in
    --yes|-y)
      AUTO_YES=1
      ;;
    *)
      TARGET_ARG="$arg"
      ;;
  esac
done

if [[ -z "$TARGET_ARG" ]]; then
  echo "Kullanım: $0 <yedek-dosyası> [--yes]" >&2
  echo "Örnek:    $0 mmpi_db_20261205_154500.dump" >&2
  echo "" >&2
  echo "Mevcut yedekler ($BACKUP_DIR):" >&2
  ls -lh "$BACKUP_DIR" 2>/dev/null || true
  exit 1
fi

BASENAME="$(basename "$TARGET_ARG")"
HOST_FILE="$BACKUP_DIR/$BASENAME"

if [[ ! -f "$HOST_FILE" ]]; then
  echo "Hata: Yedek dosyası '$BACKUP_DIR' içinde bulunamadı: $BASENAME" >&2
  exit 1
fi

if ! docker compose ps --status running --services | grep -qx "db"; then
  echo "Hata: 'db' servisi çalışmıyor. Önce 'docker compose up -d' çalıştırın." >&2
  exit 1
fi

DB_NAME="$(docker compose exec -T db printenv POSTGRES_DB | tr -d '\r')"

if [[ "$AUTO_YES" -ne 1 ]]; then
  read -r -p "'$DB_NAME' veritabanı '$BASENAME' yedeğinden geri yüklenecek. Mevcut veriler silinebilir. Devam? (e/h): " confirm
  case "${confirm,,}" in
    e|evet|y|yes) ;;
    *)
      echo "İptal edildi."
      exit 0
      ;;
  esac
fi

cleanup() {
  echo "Bağımlı servisler yeniden başlatılıyor..."
  docker compose start api setup_runner >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Bağımlı servisler durduruluyor (api, setup_runner)..."
docker compose stop api setup_runner

echo "Aktif veritabanı bağlantıları kapatılıyor..."
printf '%s\n' "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'target_db' AND pid <> pg_backend_pid();" | \
  docker compose exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -v target_db="$POSTGRES_DB"'

echo "Geri yükleniyor: /backups/$BASENAME -> $DB_NAME"
case "$BASENAME" in
  *.dump|*.backup|*.tar)
    docker compose exec -T -e BACKUP_PATH="/backups/$BASENAME" db sh -c '
      PGPASSWORD="$POSTGRES_PASSWORD" pg_restore --clean --if-exists --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$BACKUP_PATH"
    '
    ;;
  *.sql)
    docker compose exec -T -e BACKUP_PATH="/backups/$BASENAME" db sh -c '
      PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$BACKUP_PATH"
    '
    ;;
  *.sql.gz)
    docker compose exec -T -e BACKUP_PATH="/backups/$BASENAME" db sh -c '
      gunzip -c "$BACKUP_PATH" | PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
    '
    ;;
  *)
    echo "Hata: Desteklenmeyen yedek formatı: $BASENAME (.dump, .backup, .tar, .sql, .sql.gz)" >&2
    exit 1
    ;;
esac

echo "Geri yükleme tamamlandı."

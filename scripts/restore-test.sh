#!/bin/sh
# Automated backup restore drill.
#
# Restores the latest (or a specified) .dump into a temporary database on the
# same PostgreSQL cluster, runs schema/data smoke checks, drops the temporary
# database and reports the result. It NEVER touches the live database.
#
# Default schedule inside db_backup: weekly, Sunday 04:00
# (BACKUP_RESTORE_TEST_CRON; set to "off" to disable).
#
# Container usage:
#   /bin/sh /usr/local/bin/restore-test.sh [--latest] [yedek-dosyası]
#
# Host usage (delegates to the db_backup container):
#   bash scripts/restore-test.sh
#   bash scripts/restore-test.sh mmpi_db_20261205_154500.dump

set -eu
umask 077
export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

# Host convenience wrapper: use docker compose when psql / PG* env is not
# available locally. Inside the db_backup container PGHOST is set (db), so this
# branch is skipped and the test runs directly against the DB network.
if [ "${BACKUP_RESTORE_TEST_IN_CONTAINER:-0}" != "1" ] &&
  { [ -z "${PGHOST:-}" ] || ! command -v psql >/dev/null 2>&1; }; then
  PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." 2>/dev/null && pwd || true)"
  if [ -n "$PROJECT_ROOT" ] && [ -f "$PROJECT_ROOT/docker-compose-prod.yaml" ]; then
    cd "$PROJECT_ROOT"
    exec docker compose run --rm \
      -e BACKUP_RESTORE_TEST_IN_CONTAINER=1 \
      --entrypoint /bin/sh \
      db_backup /usr/local/bin/restore-test.sh "$@"
  fi
  echo "Hata: psql bulunamadı ve db_backup container'ına yönlendirilemedi." >&2
  exit 1
fi

if [ -f "$SCRIPT_DIR/backup-notify.sh" ]; then
  . "$SCRIPT_DIR/backup-notify.sh"
elif [ -f "/usr/local/bin/backup-notify.sh" ]; then
  . "/usr/local/bin/backup-notify.sh"
else
  backup_log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
  backup_notify_success_enabled() { return 0; }
  backup_send_email() { return 0; }
fi

usage() {
  cat <<'USAGE'
Kullanım: restore-test.sh [--latest] [yedek-dosyası]

  --latest (varsayılan) : backups/ içindeki en yeni .dump dosyasını test eder.
  yedek-dosyası         : backups/ içindeki belirli bir .dump dosyasını test eder.

Test akışı:
  1. Arşivi pg_restore --list ve varsa SHA-256 ile doğrular
  2. Geçici bir veritabanına geri yükler (canlı DB'ye dokunmaz)
  3. Temel tablo, satır sayısı ve login fonksiyonu kontrollerini çalıştırır
  4. Geçici veritabanını her durumda siler
  5. Sonucu BACKUP_ALERT_EMAILS adreslerine e-posta ile bildirir
USAGE
}

BACKUP_DIR="${BACKUP_DIR:-/backups}"
ADMIN_DB="${BACKUP_RESTORE_TEST_ADMIN_DB:-postgres}"
PGDATABASE="${PGDATABASE:-mmpi_db}"
HOST_NAME="$(hostname 2>/dev/null || echo unknown)"
START_TIME="$(date +%s)"
DUMP_PATH=""

if [ $# -gt 0 ]; then
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --latest)
      DUMP_PATH=""
      ;;
    -*)
      echo "Hata: Bilinmeyen seçenek: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      DUMP_PATH="$BACKUP_DIR/$(basename -- "$1")"
      if [ ! -f "$DUMP_PATH" ]; then
        echo "Hata: Yedek dosyası bulunamadı: $DUMP_PATH" >&2
        exit 2
      fi
      ;;
  esac
fi

if [ -z "$DUMP_PATH" ]; then
  DUMP_PATH="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -n 1 || true)"
fi

if [ -z "$DUMP_PATH" ] || [ ! -f "$DUMP_PATH" ]; then
  echo "Hata: $BACKUP_DIR içinde .dump yedeği bulunamadı." >&2
  backup_send_email \
    "[MMPI Restore Test] FAILED - no backup found @ ${HOST_NAME}" \
    "$(printf '%s\n' \
      "Geri yükleme testi başlatılamadı: yedek dosyası bulunamadı." \
      "Sunucu: $HOST_NAME" \
      "Dizin: $BACKUP_DIR")" || true
  exit 1
fi

DUMP_NAME="$(basename -- "$DUMP_PATH")"
LOG_FILE="$(mktemp /tmp/restore-test.XXXXXX)"
TEMP_DB="$(printf '%s' "$PGDATABASE" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_' '_' | cut -c1-32)_rt_$(date '+%Y%m%d_%H%M%S')_$$"

drop_temp_db() {
  if [ -n "${TEMP_DB:-}" ]; then
    psql -d "$ADMIN_DB" -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS \"$TEMP_DB\" WITH (FORCE)" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  drop_temp_db
  rm -f "$LOG_FILE"
}
trap cleanup EXIT

perform_restore_test() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Geri yükleme testi başlatılıyor: $DUMP_NAME -> geçici DB $TEMP_DB"

  if [ -f "$DUMP_PATH.sha256" ]; then
    echo "  SHA-256 doğrulanıyor..."
    ( cd "$BACKUP_DIR" && sha256sum -c "$DUMP_NAME.sha256" )
  else
    echo "  Uyarı: ${DUMP_NAME}.sha256 bulunamadı; checksum doğrulaması atlandı."
  fi

  echo "  Arşiv bütünlüğü doğrulanıyor (pg_restore --list)..."
  pg_restore --list "$DUMP_PATH" >/dev/null

  echo "  Geçici veritabanı oluşturuluyor..."
  psql -d "$ADMIN_DB" -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$TEMP_DB\"" >/dev/null

  echo "  Yedek geçici veritabanına geri yükleniyor..."
  pg_restore --no-owner --no-privileges --exit-on-error \
    -d "$TEMP_DB" "$DUMP_PATH"

  echo "  Şema kontrolleri..."
  MISSING_TABLES="$(psql -d "$TEMP_DB" -v ON_ERROR_STOP=1 -tAc \
    "SELECT string_agg(t, ',') FROM unnest(ARRAY['questions','users','participants','test_results','reports','page_content','settings','sessions']) AS t WHERE to_regclass('public.' || t) IS NULL;" | tr -d ' \r\n')"
  if [ -n "$MISSING_TABLES" ]; then
    echo "  Hata: Geri yüklenen veritabanında eksik tablolar: $MISSING_TABLES" >&2
    exit 1
  fi

  QUESTIONS="$(psql -d "$TEMP_DB" -v ON_ERROR_STOP=1 -tAc \
    "SELECT count(*) FROM public.questions;" | tr -d ' \r\n')"
  USERS="$(psql -d "$TEMP_DB" -v ON_ERROR_STOP=1 -tAc \
    "SELECT count(*) FROM public.users;" | tr -d ' \r\n')"
  echo "  Satır sayıları: questions=$QUESTIONS, users=$USERS"

  case "$QUESTIONS" in
    ''|*[!0-9]*)
      echo "  Hata: questions sayısı okunamadı: '$QUESTIONS'" >&2
      exit 1
      ;;
  esac
  if [ "$QUESTIONS" -le 0 ]; then
    echo "  Hata: questions tablosu boş." >&2
    exit 1
  fi

  case "$USERS" in
    ''|*[!0-9]*)
      echo "  Hata: users sayısı okunamadı: '$USERS'" >&2
      exit 1
      ;;
  esac
  if [ "$USERS" -le 0 ]; then
    echo "  Hata: users tablosu boş." >&2
    exit 1
  fi

  LOGIN_FUNCTIONS="$(psql -d "$TEMP_DB" -v ON_ERROR_STOP=1 -tAc \
    "SELECT (to_regprocedure('api.login(text,text)') IS NOT NULL AND to_regprocedure('public.login(text,text)') IS NOT NULL);" | tr -d ' \r\n')"
  if [ "$LOGIN_FUNCTIONS" != "t" ]; then
    echo "  Hata: login fonksiyonları (api.login / public.login) eksik." >&2
    exit 1
  fi

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Geri yükleme testi başarılı."
}

set +e
( set -e; perform_restore_test ) > "$LOG_FILE" 2>&1
STATUS=$?
set -e
cat "$LOG_FILE"

END_TIME="$(date +%s)"
DURATION=$((END_TIME - START_TIME))
OUTPUT_TAIL="$(tail -n 40 "$LOG_FILE" 2>/dev/null || true)"

# Drop the temporary database before sending the notification.
drop_temp_db
TEMP_DB=""

if [ "$STATUS" -ne 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Hata: Geri yükleme testi başarısız (çıkış kodu $STATUS)." >&2
  backup_send_email \
    "[MMPI Restore Test] FAILED - ${DUMP_NAME} @ ${HOST_NAME}" \
    "$(printf '%s\n' \
      "Otomatik geri yükleme testi BAŞARISIZ oldu." \
      "Sunucu: $HOST_NAME" \
      "Yedek dosyası: $DUMP_NAME" \
      "Zaman (UTC): $(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
      "Çıkış kodu: $STATUS" \
      "Süre: ${DURATION}s" \
      "" \
      "Son çıktı:" \
      "$OUTPUT_TAIL" \
      "" \
      "Kontrol: docker compose logs db_backup")" || true
  exit "$STATUS"
fi

if backup_notify_success_enabled; then
  backup_send_email \
    "[MMPI Restore Test] OK - ${DUMP_NAME} @ ${HOST_NAME}" \
    "$(printf '%s\n' \
      "Otomatik geri yükleme testi başarılı." \
      "Sunucu: $HOST_NAME" \
      "Yedek dosyası: $DUMP_NAME" \
      "Veritabanı: $PGDATABASE" \
      "Süre: ${DURATION}s" \
      "Zaman (UTC): $(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
      "" \
      "Çıktı:" \
      "$OUTPUT_TAIL")" || true
fi

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Geri yükleme testi tamamlandı (geçici DB silindi)."
exit 0

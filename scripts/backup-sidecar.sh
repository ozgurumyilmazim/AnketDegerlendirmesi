#!/bin/sh
set -eu

CRON_SCHEDULE="${BACKUP_CRON:-0 3 * * *}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
RUN_ON_STARTUP="${BACKUP_ON_STARTUP:-false}"
RESTORE_TEST_CRON="${BACKUP_RESTORE_TEST_CRON:-0 4 * * 0}"
JOB_SCRIPT="/usr/local/bin/run-backup.sh"

cat > "$JOB_SCRIPT" <<'EOF'
#!/bin/sh
set -eu
umask 077

export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
. /usr/local/bin/backup-notify.sh

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

TIMESTAMP="$(date '+%Y%m%d_%H%M%S')"
DUMP_FILE="${PGDATABASE}_${TIMESTAMP}.dump"
GLOBALS_FILE="globals_${TIMESTAMP}.sql"
TMP_DUMP="$BACKUP_DIR/.${DUMP_FILE}.tmp"
TMP_GLOBALS="$BACKUP_DIR/.${GLOBALS_FILE}.tmp"
TMP_SHA="$BACKUP_DIR/.${DUMP_FILE}.sha256.tmp"
TMP_SUCCESS="$BACKUP_DIR/.last_success.tmp"
TMP_FAILURE="$BACKUP_DIR/.last_failure.tmp"
LOG_FILE="/tmp/backup_job_${TIMESTAMP}_$$.log"
HOST_NAME="$(hostname 2>/dev/null || echo unknown)"
START_TIME="$(date +%s)"

cleanup() {
  rm -f "$TMP_DUMP" "$TMP_GLOBALS" "$TMP_SHA" "$TMP_SUCCESS" "$TMP_FAILURE" "$LOG_FILE"
}
trap cleanup EXIT

perform_backup() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Yedekleme başlatılıyor: $PGDATABASE -> $BACKUP_DIR/$DUMP_FILE"

  pg_dump -Fc -f "$TMP_DUMP" "$PGDATABASE"
  pg_dumpall --globals-only -f "$TMP_GLOBALS"

  if [ ! -s "$TMP_DUMP" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Hata: Yedek dosyası boş oluştu." >&2
    exit 1
  fi

  if [ ! -s "$TMP_GLOBALS" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Hata: Globals dosyası boş oluştu." >&2
    exit 1
  fi

  chmod 0600 "$TMP_DUMP" "$TMP_GLOBALS"
  mv "$TMP_DUMP" "$BACKUP_DIR/$DUMP_FILE"
  mv "$TMP_GLOBALS" "$BACKUP_DIR/$GLOBALS_FILE"

  ( cd "$BACKUP_DIR" && sha256sum "$DUMP_FILE" > ".${DUMP_FILE}.sha256.tmp" )
  mv "$TMP_SHA" "$BACKUP_DIR/$DUMP_FILE.sha256"
  chmod 0600 "$BACKUP_DIR/$DUMP_FILE.sha256"

  case "$RETENTION_DAYS" in
    ''|*[!0-9]*) ;;
    *)
      if [ "$RETENTION_DAYS" -gt 0 ]; then
        if ! find "$BACKUP_DIR" -maxdepth 1 -type f \
          \( -name '*.dump' -o -name '*.backup' -o -name '*.sql' -o -name '*.sql.gz' -o -name '*.sha256' \) \
          -mtime +"$RETENTION_DAYS" -delete; then
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] Uyarı: eski yedekler temizlenemedi." >&2
        fi
      fi
      ;;
  esac

  # Remove stale temp files left behind by a previously killed process.
  find "$BACKUP_DIR" -maxdepth 1 -type f -name '.*.tmp' -mtime +1 -delete 2>/dev/null || true

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Yedekleme tamamlandı: $BACKUP_DIR/$DUMP_FILE, $BACKUP_DIR/$GLOBALS_FILE"
}

set +e
( set -e; perform_backup ) > "$LOG_FILE" 2>&1
STATUS=$?
set -e
cat "$LOG_FILE"

END_TIME="$(date +%s)"
DURATION=$((END_TIME - START_TIME))

if [ "$STATUS" -ne 0 ]; then
  TAIL_OUTPUT="$(tail -n 30 "$LOG_FILE" 2>/dev/null || true)"
  {
    printf 'timestamp=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    printf 'host=%s\n' "$HOST_NAME"
    printf 'database=%s\n' "$PGDATABASE"
    printf 'exit_code=%s\n' "$STATUS"
    printf '\n%s\n' "$TAIL_OUTPUT"
  } > "$TMP_FAILURE" 2>/dev/null || true
  chmod 0600 "$TMP_FAILURE" 2>/dev/null || true
  mv "$TMP_FAILURE" "$BACKUP_DIR/.last_failure" 2>/dev/null || true

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Hata: Yedekleme başarısız (çıkış kodu $STATUS)." >&2

  backup_heartbeat fail || true

  FAIL_BODY="$(printf '%s\n' \
    "Günlük veritabanı yedeği BAŞARISIZ oldu." \
    "Sunucu: $HOST_NAME" \
    "Veritabanı: $PGDATABASE" \
    "Zaman (UTC): $(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
    "Çıkış kodu: $STATUS" \
    "Süre: ${DURATION}s" \
    "" \
    "Son çıktı:" \
    "$TAIL_OUTPUT" \
    "" \
    "Kontrol: docker compose logs db_backup")"
  backup_send_email "[MMPI Backup] FAILED - ${PGDATABASE} @ ${HOST_NAME}" "$FAIL_BODY" || true

  exit "$STATUS"
fi

DUMP_PATH="$BACKUP_DIR/$DUMP_FILE"
DUMP_SIZE="$(wc -c < "$DUMP_PATH" | tr -d ' ')"
SHA256="$(awk '{print $1}' "$BACKUP_DIR/$DUMP_FILE.sha256" 2>/dev/null || true)"

printf '{\n' > "$TMP_SUCCESS"
printf '  "timestamp": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >> "$TMP_SUCCESS"
printf '  "host": "%s",\n' "$HOST_NAME" >> "$TMP_SUCCESS"
printf '  "database": "%s",\n' "$PGDATABASE" >> "$TMP_SUCCESS"
printf '  "file": "%s",\n' "$DUMP_FILE" >> "$TMP_SUCCESS"
printf '  "globalsFile": "%s",\n' "$GLOBALS_FILE" >> "$TMP_SUCCESS"
printf '  "sizeBytes": %s,\n' "$DUMP_SIZE" >> "$TMP_SUCCESS"
printf '  "sha256": "%s",\n' "$SHA256" >> "$TMP_SUCCESS"
printf '  "durationSeconds": %s\n' "$DURATION" >> "$TMP_SUCCESS"
printf '}\n' >> "$TMP_SUCCESS"
chmod 0600 "$TMP_SUCCESS"
mv "$TMP_SUCCESS" "$BACKUP_DIR/.last_success"
rm -f "$BACKUP_DIR/.last_failure"

backup_heartbeat ok || true

if backup_notify_success_enabled; then
  OK_BODY="$(printf '%s\n' \
    "Günlük veritabanı yedeği tamamlandı." \
    "Sunucu: $HOST_NAME" \
    "Veritabanı: $PGDATABASE" \
    "Yedek dosyası: $DUMP_FILE ($DUMP_SIZE bayt)" \
    "Globals dosyası: $GLOBALS_FILE" \
    "SHA-256: $SHA256" \
    "Süre: ${DURATION}s" \
    "Zaman (UTC): $(date -u '+%Y-%m-%dT%H:%M:%SZ')")"
  backup_send_email "[MMPI Backup] OK - ${PGDATABASE} @ ${HOST_NAME}" "$OK_BODY" || true
fi

exit 0
EOF

chmod 0700 "$JOB_SCRIPT"

if [ "$RUN_ON_STARTUP" = "true" ]; then
  if ! "$JOB_SCRIPT"; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Uyarı: başlangıç yedeği başarısız oldu; zamanlayıcı yine başlatılıyor." >&2
  fi
fi

{
  printf '%s %s\n' "$CRON_SCHEDULE" "$JOB_SCRIPT"
  case "$RESTORE_TEST_CRON" in
    ""|off|OFF|disabled|DISABLED|none|NONE) ;;
    *)
      printf '%s /bin/sh /usr/local/bin/restore-test.sh\n' "$RESTORE_TEST_CRON"
      ;;
  esac
} > /etc/crontabs/root

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Zamanlayıcı hazır (yedek cron: '$CRON_SCHEDULE', saklama: ${RETENTION_DAYS} gün, restore test cron: '${RESTORE_TEST_CRON}', TZ: ${TZ:-UTC})."
if [ -z "${BACKUP_ALERT_EMAILS:-}" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bilgi: BACKUP_ALERT_EMAILS boş; e-posta uyarıları kapalı."
fi
if [ -z "${BACKUP_HEARTBEAT_URL:-}" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bilgi: BACKUP_HEARTBEAT_URL boş; heartbeat kapalı."
fi

exec crond -f -l 2

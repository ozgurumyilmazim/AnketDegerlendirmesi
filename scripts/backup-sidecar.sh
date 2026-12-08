#!/bin/sh
set -eu

CRON_SCHEDULE="${BACKUP_CRON:-0 3 * * *}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
RUN_ON_STARTUP="${BACKUP_ON_STARTUP:-false}"
JOB_SCRIPT="/usr/local/bin/run-backup.sh"

cat > "$JOB_SCRIPT" <<'EOF'
#!/bin/sh
set -eu

export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

TIMESTAMP="$(date '+%Y%m%d_%H%M%S')"
DUMP_FILE="${PGDATABASE}_${TIMESTAMP}.dump"
GLOBALS_FILE="globals_${TIMESTAMP}.sql"
TMP_DUMP="/backups/.${DUMP_FILE}.tmp"
TMP_GLOBALS="/backups/.${GLOBALS_FILE}.tmp"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Yedekleme başlatılıyor: $PGDATABASE -> /backups/$DUMP_FILE"

pg_dump -Fc -f "$TMP_DUMP" "$PGDATABASE"
pg_dumpall --globals-only -f "$TMP_GLOBALS"

if [ ! -s "$TMP_DUMP" ]; then
  rm -f "$TMP_DUMP" "$TMP_GLOBALS"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Hata: Yedek dosyası boş oluştu." >&2
  exit 1
fi

chmod 0644 "$TMP_DUMP" "$TMP_GLOBALS"
mv "$TMP_DUMP" "/backups/$DUMP_FILE"
mv "$TMP_GLOBALS" "/backups/$GLOBALS_FILE"

case "$RETENTION_DAYS" in
  ''|*[!0-9]*) ;;
  *)
    if [ "$RETENTION_DAYS" -gt 0 ]; then
      find /backups -maxdepth 1 -type f \( -name '*.dump' -o -name '*.backup' -o -name '*.sql' -o -name '*.sql.gz' \) -mtime +"$RETENTION_DAYS" -delete
    fi
    ;;
esac

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Yedekleme tamamlandı: /backups/$DUMP_FILE, /backups/$GLOBALS_FILE"
EOF

chmod +x "$JOB_SCRIPT"

if [ "$RUN_ON_STARTUP" = "true" ]; then
  "$JOB_SCRIPT"
fi

printf '%s %s\n' "$CRON_SCHEDULE" "$JOB_SCRIPT" > /etc/crontabs/root
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Zamanlayıcı hazır (cron: '$CRON_SCHEDULE', saklama: ${RETENTION_DAYS} gün, TZ: ${TZ:-UTC})."

exec crond -f -l 2

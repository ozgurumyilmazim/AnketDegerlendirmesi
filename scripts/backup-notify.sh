#!/bin/sh
# Shared alerting / heartbeat helpers for backup and restore-test jobs.
# This file is sourced by scripts/backup-sidecar.sh (generated job) and
# scripts/restore-test.sh. It must stay POSIX sh compatible (Alpine /bin/sh).

backup_log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

backup_notify_success_enabled() {
  case "${BACKUP_NOTIFY_SUCCESS:-true}" in
    0|false|FALSE|no|NO|off|OFF|hayir|hayır) return 1 ;;
    *) return 0 ;;
  esac
}

# Send an alert email using the same SMTP settings as mail_service.
# Failures are logged and ignored so notifications never break the backup job.
backup_send_email() {
  subject="$1"
  body="$2"

  recipients="${BACKUP_ALERT_EMAILS:-}"
  smtp_host="${SMTP_HOST:-}"
  smtp_user="${SMTP_USER:-}"
  smtp_password="${SMTP_PASSWORD:-${SMTP_KEY:-${SMTP_PASS:-}}}"
  smtp_port="${SMTP_PORT:-587}"
  smtp_from="${SMTP_FROM:-$smtp_user}"
  smtp_secure="${SMTP_SECURE:-false}"

  if [ -z "$recipients" ]; then
    backup_log "E-posta alıcısı tanımlı değil (BACKUP_ALERT_EMAILS boş); uyarı atlandı."
    return 0
  fi

  if [ -z "$smtp_host" ] || [ -z "$smtp_user" ] || [ -z "$smtp_password" ]; then
    backup_log "Uyarı: SMTP yapılandırması eksik; e-posta gönderilemedi." >&2
    return 0
  fi

  msg_file="$(mktemp /tmp/backup-notify.XXXXXX 2>/dev/null || true)"
  if [ -z "$msg_file" ]; then
    backup_log "Uyarı: e-posta mesaj dosyası oluşturulamadı." >&2
    return 0
  fi

  {
    printf 'From: %s\r\n' "$smtp_from"
    printf 'To: %s\r\n' "$recipients"
    printf 'Subject: %s\r\n' "$subject"
    printf 'MIME-Version: 1.0\r\n'
    printf 'Content-Type: text/plain; charset=UTF-8\r\n'
    printf 'Content-Transfer-Encoding: 8bit\r\n\r\n'
    printf '%s\n' "$body"
  } > "$msg_file"

  use_smtps=0
  case "$smtp_secure" in
    true|TRUE|1|yes|YES) use_smtps=1 ;;
  esac
  if [ "$smtp_port" = "465" ]; then
    use_smtps=1
  fi

  printf '%s\n' "$recipients" | tr ',;' '\n\n' | while IFS= read -r addr; do
    addr="$(printf '%s' "$addr" | tr -d '[:space:]')"
    if [ -z "$addr" ]; then
      continue
    fi

    if [ "$use_smtps" -eq 1 ]; then
      if curl -fsS --max-time 30 --retry 2 --retry-delay 2 \
        --url "smtps://${smtp_host}:${smtp_port}" \
        --mail-from "$smtp_from" \
        --mail-rcpt "$addr" \
        --user "${smtp_user}:${smtp_password}" \
        --upload-file "$msg_file" >/dev/null 2>&1; then
        backup_log "Uyarı e-postası gönderildi: $addr"
      else
        backup_log "Uyarı: e-posta gönderilemedi: $addr" >&2
      fi
    else
      if curl -fsS --max-time 30 --retry 2 --retry-delay 2 --ssl-reqd \
        --url "smtp://${smtp_host}:${smtp_port}" \
        --mail-from "$smtp_from" \
        --mail-rcpt "$addr" \
        --user "${smtp_user}:${smtp_password}" \
        --upload-file "$msg_file" >/dev/null 2>&1; then
        backup_log "Uyarı e-postası gönderildi: $addr"
      else
        backup_log "Uyarı: e-posta gönderilemedi: $addr" >&2
      fi
    fi
  done

  rm -f "$msg_file"
  return 0
}

# Ping a dead-man's-switch / heartbeat URL (Healthchecks.io, Uptime Kuma, etc.).
# "ok" pings BACKUP_HEARTBEAT_URL; "fail" pings <url>/fail.
backup_heartbeat() {
  hb_url="${BACKUP_HEARTBEAT_URL:-}"
  if [ -z "$hb_url" ]; then
    return 0
  fi

  status="${1:-ok}"
  case "$status" in
    fail)
      hb_url="${hb_url%/}/fail"
      ;;
  esac

  if curl -fsS --max-time 15 --retry 2 --retry-delay 2 "$hb_url" >/dev/null 2>&1; then
    backup_log "Heartbeat gönderildi ($status)."
  else
    backup_log "Uyarı: heartbeat gönderilemedi ($status): $hb_url" >&2
  fi
  return 0
}

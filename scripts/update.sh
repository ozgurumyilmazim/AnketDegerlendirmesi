#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

BRANCH="${1:-main}"
LOCK_FILE="/tmp/anket_git_update.lock"
LOG_FILE="$PROJECT_ROOT/logs/auto-update.log"

mkdir -p "$(dirname "$LOG_FILE")"

# Aynı anda iki güncelleme çalışmasını engelle
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  exit 0
fi

# Uzak dalı güncelle
git fetch origin "$BRANCH" --quiet

LOCAL_HASH="$(git rev-parse HEAD)"
REMOTE_HASH="$(git rev-parse "origin/$BRANCH")"

# Yeni commit yoksa çık
if [[ "$LOCAL_HASH" == "$REMOTE_HASH" ]]; then
  exit 0
fi

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Yeni güncelleme bulundu: $LOCAL_HASH -> $REMOTE_HASH" >> "$LOG_FILE"

# Müşterinin yerel değişiklikleri varsa çakışma yerine loglayıp dur
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] UYARI: Yerelde kaydedilmemiş değişiklik var, otomatik pull atlandı." >> "$LOG_FILE"
  exit 1
fi

git pull --ff-only origin "$BRANCH" >> "$LOG_FILE" 2>&1
docker compose up -d --build >> "$LOG_FILE" 2>&1

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Güncelleme tamamlandı." >> "$LOG_FILE"
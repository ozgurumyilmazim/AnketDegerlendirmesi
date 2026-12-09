#!/usr/bin/env bash
# Offsite copy of the project's local backups and uploads to S3.
#
# The database dump itself is produced by the db_backup sidecar into
# ./backups (see scripts/backup-sidecar.sh). This script only mirrors that
# directory and ./uploads to S3, so the data survives losing the EC2 host or
# its EBS volume.
#
# Prereqs:
#   - /opt/mmpi/.env contains BACKUP_BUCKET
#   - awscli is installed
#   - the instance role can s3:PutObject/DeleteObject/ListBucket on the bucket
#
# Install:
#   chmod +x scripts/backup-s3.sh
#   crontab -e
#   30 3 * * * /opt/mmpi/scripts/backup-s3.sh >> /var/log/mmpi-s3-sync.log 2>&1

set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$APP_DIR"

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${BACKUP_BUCKET:?BACKUP_BUCKET .env içinde tanımlı değil}"

export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-eu-central-1}"

STAMP="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

# Guard: never mirror an (almost) empty backups directory over the offsite copy.
shopt -s nullglob
dumps=(./backups/*.dump)
if (( ${#dumps[@]} == 0 )); then
  echo "[$STAMP] Hata: ./backups içinde .dump yok; S3 kopyası korunuyor." >&2
  exit 1
fi

echo "[$STAMP] backups/ -> s3://$BACKUP_BUCKET/backups"
aws s3 sync ./backups "s3://$BACKUP_BUCKET/backups" --delete

# No --delete for uploads: an accidentally empty mount must not wipe S3.
echo "[$STAMP] uploads/ -> s3://$BACKUP_BUCKET/uploads"
aws s3 sync ./uploads "s3://$BACKUP_BUCKET/uploads"

echo "[$STAMP] tamamlandı"

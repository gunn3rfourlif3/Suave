#!/usr/bin/env bash
# Nightly backup of Suave's database and media. Adapted from PMS0.3's
# deploy/backup.sh. Cron, as the deploy user:
#   15 1 * * *  /opt/suave/deploy/backup.sh >> /var/log/suave-backup.log 2>&1
#
# Writes custom-format pg_dump files (pg_restore can pick tables out of
# them) and a tar of the media volume. Guest ID numbers and care notes are
# encrypted inside the database, but names, emails and bookings are not, so
# a backup is personal information under POPIA: files are created readable by
# this user only, and set BACKUP_GPG_RECIPIENT to encrypt them before they
# are written (do that before copying them off the box).
#
# Prove they restore with deploy/restore-test.sh, monthly.
set -euo pipefail
umask 077

DIR="$(cd "$(dirname "$0")" && pwd)"
COMPOSE="docker compose -f $DIR/compose.prod.yml --env-file $DIR/.env.prod"
OUT="${BACKUP_DIR:-$DIR/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"

encrypt() {
  if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
    gpg --batch --yes --trust-model always --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output - ; 
  else
    cat
  fi
}
SUFFIX=""; [ -n "${BACKUP_GPG_RECIPIENT:-}" ] && SUFFIX=".gpg"

# Written to a temporary name and moved into place only when complete, so a
# failed run never leaves a truncated file that looks like a good backup.
DB_FILE="$OUT/suave-$STAMP.dump$SUFFIX"
$COMPOSE exec -T postgres pg_dump -U suave -d suave --format=custom --compress=6 | encrypt > "$DB_FILE.part"
[ -s "$DB_FILE.part" ] || { echo "FAIL: empty database dump"; rm -f "$DB_FILE.part"; exit 1; }
mv "$DB_FILE.part" "$DB_FILE"

MEDIA_FILE="$OUT/suave-media-$STAMP.tar.gz$SUFFIX"
$COMPOSE exec -T api tar -C /data/media -czf - . | encrypt > "$MEDIA_FILE.part"
mv "$MEDIA_FILE.part" "$MEDIA_FILE"

find "$OUT" -maxdepth 1 -name 'suave-*' -mtime "+$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup -> $DB_FILE ($(du -h "$DB_FILE" | cut -f1)), media -> $MEDIA_FILE"

# Off the box: a backup on the server it protects is lost with the server.
# Set BACKUP_OFFSITE to an rclone remote (e.g. b2:suave-backups) to copy there.
if [ -n "${BACKUP_OFFSITE:-}" ]; then
  rclone copy "$DB_FILE" "$BACKUP_OFFSITE/" && rclone copy "$MEDIA_FILE" "$BACKUP_OFFSITE/"
  echo "copied to $BACKUP_OFFSITE"
fi

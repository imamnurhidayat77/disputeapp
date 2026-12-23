#!/bin/sh
# Copies uploaded files and issued packs to R2 every hour (the "files-backup" service in docker-compose.yml).
# Files deleted forever in the app move to deleted/<date>/ in the bucket and are removed from there after KEEP_DAYS.
set -u
SRC="${SRC:-/data}"
DEST="R2:${R2_BUCKET}"
KEEP_DAYS="${KEEP_DAYS:-30}"

backup() {
  ok=1
  for dir in files packs; do
    # An empty folder here usually means a new or damaged disk, not that everything was deleted: never copy that to R2.
    if [ -z "$(find "$SRC/$dir" -type f 2>/dev/null | head -n 1)" ]; then
      echo "files-backup: no local $dir, copy in R2 left as it is"
      continue
    fi
    rclone sync "$SRC/$dir" "$DEST/$dir" --backup-dir "$DEST/deleted/$(date -u +%Y%m%d)/$dir" || ok=0
  done
  cutoff=$(date -u -d "@$(($(date +%s) - KEEP_DAYS * 86400))" +%Y%m%d)
  for day in $(rclone lsf --dirs-only "$DEST/deleted" 2>/dev/null | tr -d /); do
    case "$day" in *[!0-9]*) continue ;; esac
    [ "$day" -ge "$cutoff" ] || rclone purge "$DEST/deleted/$day" || ok=0
  done
  # File names are never logged by a normal run, only the outcome.
  [ "$ok" = 1 ] && echo "files-backup: done $(date -u +%FT%TZ)" || echo "files-backup: FAILED $(date -u +%FT%TZ), retrying in an hour" >&2
  [ "$ok" = 1 ] || return 1
  touch /tmp/files-backup.ok
  # The address is a secret of the monitor, so it is never logged.
  [ -z "${BACKUP_PING_URL:-}" ] || wget -q -T 20 -O /dev/null "$BACKUP_PING_URL" 2>/dev/null || echo "files-backup: the monitor could not be reached" >&2
}

if [ "${1:-}" = once ]; then backup; exit; fi
while :; do backup; sleep 3600; done

#!/bin/sh
# Snapshot the SQLite database. Run while the backend is stopped or idle.
set -eu

DB_PATH="${DB_PATH:-data/nyx.db}"
BACKUP_DIR="${BACKUP_DIR:-data/backups}"

if [ ! -f "$DB_PATH" ]; then
  echo "Database not found: $DB_PATH" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_DIR/nyx-$STAMP.db"
cp "$DB_PATH" "$DEST"
echo "Backup written: $DEST"

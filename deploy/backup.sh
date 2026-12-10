#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${BACKUP_DATABASE_URL:?Set BACKUP_DATABASE_URL for this environment}"
[[ $# -eq 1 ]] || { printf '%s\n' 'Usage: backup.sh OUTPUT.dump' >&2; exit 2; }
output=$1
[[ ! -e "$output" ]] || { printf '%s\n' 'Backup output already exists.' >&2; exit 1; }
archive=$(mktemp "${output}.part.XXXXXX")
trap 'rm -f -- "$archive"' EXIT
pg_dump --dbname "$BACKUP_DATABASE_URL" --format=custom --no-owner --no-privileges --file "$archive"
pg_restore --list "$archive" >/dev/null
ln -- "$archive" "$output"
if command -v sha256sum >/dev/null; then
  sha256sum "$output" >"$output.sha256"
else
  shasum -a 256 "$output" >"$output.sha256"
fi
printf 'Verified PostgreSQL archive: %s\n' "$output"

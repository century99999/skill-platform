#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL for a new staging restore database}"
[[ $# -eq 1 && -r $1 ]] || { printf '%s\n' 'Usage: restore.sh ARCHIVE.dump' >&2; exit 2; }
archive=$1
[[ -r "$archive.sha256" ]] || { printf '%s\n' 'Archive integrity file is missing.' >&2; exit 1; }
expected=$(awk 'NR==1 {print $1}' "$archive.sha256")
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum "$archive" | awk '{print $1}')
else
  actual=$(shasum -a 256 "$archive" | awk '{print $1}')
fi
[[ $expected =~ ^[a-fA-F0-9]{64}$ && $expected == "$actual" ]] || { printf '%s\n' 'Archive checksum mismatch.' >&2; exit 1; }

current=$(psql --dbname "$RESTORE_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c 'select current_database()')
[[ $current =~ ^(staging|local)_restore_[a-z0-9_]+$ ]] || {
  printf '%s\n' 'Restore target must be an isolated staging_restore_* or local_restore_* database.' >&2
  exit 1
}
exists=$(psql --dbname "$RESTORE_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "select exists (select from pg_tables where schemaname='public' and tablename <> 'spatial_ref_sys')")
[[ $exists == f ]] || { printf '%s\n' 'Restore target already has application tables.' >&2; exit 1; }
pg_restore --dbname "$RESTORE_DATABASE_URL" --exit-on-error --single-transaction --no-owner --no-privileges "$archive"
psql --dbname "$RESTORE_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "select PostGIS_Version(), (select count(*) from public.orders) as orders, (select count(*) from public.wallet_ledger) as wallet_entries;"

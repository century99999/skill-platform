#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
  printf '%s\n' 'Usage: release.sh ENV_FILE STATE_DIR deploy API_IMAGE ADMIN_IMAGE' \
    '       release.sh ENV_FILE STATE_DIR rollback' >&2
  exit 2
}

[[ $# -ge 3 ]] || usage
config=$1
state=$2
action=$3
shift 3
[[ -r "$config" ]] || { printf '%s\n' 'Deployment environment file is unavailable.' >&2; exit 1; }
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
mkdir -p -- "$state"
lock="$state/.release-lock"
mkdir -- "$lock" || { printf '%s\n' 'Another deployment is active on this node.' >&2; exit 1; }
temp=$(mktemp "$state/.release.XXXXXX")
trap 'rm -f -- "$temp"; rmdir -- "$lock"' EXIT

stack() {
  local release=$1
  shift
  docker compose --env-file "$config" --env-file "$release" -f "$here/docker-compose.prod.yml" "$@"
}

validate_image() {
  [[ $1 =~ ^[a-z0-9._/-]+(:[A-Za-z0-9._-]+|@sha256:[a-f0-9]{64})$ ]]
}

activate() {
  local release=$1
  stack "$release" up -d --wait --wait-timeout "${DEPLOY_HEALTH_TIMEOUT:-120}"
}

current="$state/current.env"
previous="$state/previous.env"

case "$action" in
  deploy)
    [[ $# -eq 2 ]] && validate_image "$1" && validate_image "$2" || usage
    printf 'API_IMAGE=%s\nADMIN_IMAGE=%s\n' "$1" "$2" >"$temp"
    stack "$temp" config --quiet
    if [[ -s "$current" ]] && cmp -s "$temp" "$current"; then
      activate "$current"
      exit
    fi
    if [[ ${DEPLOY_PULL_IMAGES:-yes} == yes ]]; then
      stack "$temp" pull
    fi
    # The migration process takes a database advisory lock and applies only pending files.
    stack "$temp" run --rm --no-deps api node dist/migration/scripts/migrate.js
    if ! activate "$temp"; then
      printf '%s\n' 'Health checks failed. Restoring the active image set.' >&2
      if [[ -s "$current" ]]; then
        activate "$current" || printf '%s\n' 'Previous image set failed health checks.' >&2
      fi
      exit 1
    fi
    if [[ -s "$current" ]]; then cp -- "$current" "$previous"; fi
    mv -- "$temp" "$current"
    ;;
  rollback)
    [[ $# -eq 0 ]] || usage
    if [[ ! -s "$previous" ]]; then
      printf '%s\n' 'No previous image set has passed health checks on this node.' >&2
      exit 1
    fi
    cp -- "$previous" "$temp"
    if ! activate "$temp"; then
      if [[ -s "$current" ]]; then activate "$current" || true; fi
      exit 1
    fi
    if [[ -s "$current" ]]; then cp -- "$current" "$previous"; fi
    mv -- "$temp" "$current"
    ;;
  *) usage ;;
esac

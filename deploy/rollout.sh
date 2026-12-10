#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 3 ]] || { printf '%s\n' 'Usage: rollout.sh ENV API_IMAGE ADMIN_IMAGE' >&2; exit 2; }
environment=$1
api_image=$2
admin_image=$3
: "${DEPLOY_HOSTS:?Set application nodes as newline-separated hostnames}"
: "${DEPLOY_SSH_USER:?Set deployment SSH account}"
: "${DEPLOY_SSH_KEY_FILE:?Set deployment SSH private key path}"
: "${DEPLOY_KNOWN_HOSTS_FILE:?Set approved SSH host keys path}"

[[ $environment == staging || $environment == production ]] || exit 2
[[ $DEPLOY_SSH_USER =~ ^[a-zA-Z_][a-zA-Z0-9_-]{0,31}$ ]] || exit 2
for image in "$api_image" "$admin_image"; do
  [[ $image =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$ ]] || exit 2
done

targets=()
while IFS= read -r target; do
  [[ -n $target ]] || continue
  [[ $target =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$ ]] || exit 2
  targets+=("$target")
done <<<"$DEPLOY_HOSTS"
(( ${#targets[@]} >= 2 )) || { printf '%s\n' 'Set at least two application nodes.' >&2; exit 2; }

ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$DEPLOY_KNOWN_HOSTS_FILE" -o IdentitiesOnly=yes -i "$DEPLOY_SSH_KEY_FILE")
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root="/srv/skill-platform/$environment"
bundle=$(mktemp)
trap 'rm -f -- "$bundle"' EXIT
tar -C "$here" -cf "$bundle" docker-compose.prod.yml nginx release.sh backup.sh restore.sh

completed=()
for target in "${targets[@]}"; do
  host="$DEPLOY_SSH_USER@$target"
  printf 'Rolling out %s on %s\n' "$environment" "$target"
  put="mkdir -p '$root/deploy' '$root/state' && tar -xf - -C '$root/deploy'"
  change="bash '$root/deploy/release.sh' '$root/config.env' '$root/state' deploy '$api_image' '$admin_image'"
  if ssh "${ssh_options[@]}" "$host" "$put" <"$bundle" && ssh "${ssh_options[@]}" "$host" "$change"; then
    completed+=("$host")
  else
    printf '%s\n' 'Rolling back previously updated nodes.' >&2
    if (( ${#completed[@]} )); then
      for changed in "${completed[@]}"; do
        ssh "${ssh_options[@]}" "$changed" "bash '$root/deploy/release.sh' '$root/config.env' '$root/state' rollback" ||
          printf 'Rollback needs attention on %s\n' "$changed" >&2
      done
    fi
    exit 1
  fi
done

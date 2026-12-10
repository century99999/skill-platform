#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${SSH_PRIVATE_KEY:?Configure the deployment private key}"
: "${SSH_KNOWN_HOSTS:?Configure approved deployment host keys}"
[[ ${REVISION:-} =~ ^[0-9a-f]{40}$ ]] || exit 2
ssh_dir=$(mktemp -d)
trap 'rm -f -- "$ssh_dir/key" "$ssh_dir/known_hosts"; rmdir -- "$ssh_dir"' EXIT
export DEPLOY_SSH_KEY_FILE="$ssh_dir/key"
export DEPLOY_KNOWN_HOSTS_FILE="$ssh_dir/known_hosts"
printf '%s\n' "$SSH_PRIVATE_KEY" >"$DEPLOY_SSH_KEY_FILE"
printf '%s\n' "$SSH_KNOWN_HOSTS" >"$DEPLOY_KNOWN_HOSTS_FILE"
printf '%s' "$TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
base="ghcr.io/${GITHUB_REPOSITORY,,}"
resolve() {
  local name=$1 report digest
  report=$(docker buildx imagetools inspect "$name:$REVISION")
  digest=$(awk '$1 == "Digest:" {print $2; exit}' <<<"$report")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s@%s' "$name" "$digest"
}
api=$(resolve "$base-api")
admin=$(resolve "$base-admin")
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
bash "$here/rollout.sh" "$1" "$api" "$admin"

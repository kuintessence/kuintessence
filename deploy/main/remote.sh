#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ "${GITHUB_REF:-}" == refs/heads/main ]] || fail "Main operations require the main branch."
case "${GITHUB_EVENT_NAME:-}" in
  push) ;;
  workflow_dispatch)
    [[ "${KQ_ACCEPTANCE_REVISION:-}" =~ ^[a-f0-9]{40}$ ]] || fail "Acceptance retry requires a full deployed revision." ;;
  *) fail "Main operations require a main push or explicit acceptance retry." ;;
esac
[[ "${MAIN_SSH_HOST:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.:-]*$ ]] || fail "Invalid MAIN_SSH_HOST."
[[ "${MAIN_SSH_USER:-}" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]] || fail "Invalid MAIN_SSH_USER."
[[ "${MAIN_SSH_PORT:-}" =~ ^[0-9]{1,5}$ ]] || fail "Invalid MAIN_SSH_PORT."
(( 10#$MAIN_SSH_PORT >= 1 && 10#$MAIN_SSH_PORT <= 65535 )) || fail "Invalid MAIN_SSH_PORT."
[[ -n "${MAIN_SSH_KEY:-}" ]] || fail "Missing MAIN_SSH_KEY."
[[ -n "${RUNNER_TEMP:-}" ]] || fail "This command requires an Actions runner."
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]] || fail "Invalid GITHUB_SHA."
[[ "${GITHUB_REPOSITORY:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "Invalid GITHUB_REPOSITORY."

transport="${MAIN_IMAGE_TRANSPORT:-relay}"
[[ "$transport" == relay || "$transport" == archive ]] || fail "Invalid MAIN_IMAGE_TRANSPORT."

state="$(mktemp -d "$RUNNER_TEMP/kq-main-deploy.XXXXXX")"
relay_container=""
cleanup() {
  code=$?
  if [[ -S "$state/control" ]]; then
    "${ssh_control[@]}" -S "$state/control" -O exit "$MAIN_SSH_HOST" >/dev/null 2>&1 ||
      printf '%s\n' "Could not close the image relay SSH tunnel." >&2
  fi
  if [[ -n "$relay_container" ]]; then
    docker rm -fv "$relay_container" >/dev/null || printf '%s\n' "Could not remove the temporary image relay." >&2
  fi
  rm -rf -- "$state"
  return "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' "$MAIN_SSH_KEY" > "$state/id"
chmod 600 "$state/id"
unset MAIN_SSH_KEY

ssh_command=(ssh -T -i "$state/id" -p "$MAIN_SSH_PORT" -l "$MAIN_SSH_USER"
  -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=15
  -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$state/known_hosts"
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 "$MAIN_SSH_HOST")

if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]; then
  "${ssh_command[@]}" "cd /opt/deploy && /opt/deploy/run.sh acceptance --expected-revision '$KQ_ACCEPTANCE_REVISION'" < /dev/null
  exit 0
fi

source_dir="$(cd "$(dirname "$0")" && pwd)"
[[ -f "$source_dir/compose.yml" && ! -L "$source_dir/compose.yml" ]] || fail "Missing main compose.yml."
files=(compose.yml)
if [[ -e "$source_dir/env.example" ]]; then
  [[ -f "$source_dir/env.example" && ! -L "$source_dir/env.example" ]] || fail "Invalid env.example."
  files+=(env.example)
fi

require_current_main() {
  local current
  current=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)
  [[ "$current" == "$GITHUB_SHA" ]] || fail "main has advanced. Refusing to deploy this revision."
}

# Only connection and transfer errors before activation are safe to retry.
retries=0
retry_transfer() {
  local code=$1
  cat "$state/transfer.err" >&2
  if (( retries >= 2 )) || ! grep -Eqi 'connection (reset|closed|refused|timed out)|broken pipe|i/o timeout|unexpected EOF|relay stalled|client_loop: send disconnect' "$state/transfer.err"; then
    exit "$code"
  fi
  retries=$((retries + 1))
  printf 'Transient connection failure. Retry %s of 2.\n' "$retries"
  sleep $((retries * 3))
  require_current_main
}

open_tunnel() {
  while true; do
    if "${ssh_control[@]}" -M -S "$state/control" -o ExitOnForwardFailure=yes -fNT "$MAIN_SSH_HOST" 2>"$state/transfer.err"; then
      break
    else
      retry_transfer "$?"
    fi
  done
}

send_stage() {
  local phase=$1
  tar -C "$source_dir" -cf - "${files[@]}" -C "$state" "${transfer_files[@]}" delivery.sha256 |
    "${ssh_command[@]}" "phase=$phase
$receive_script"
}

require_current_main
receive_script=$(cat "$source_dir/receive.sh")
owner="${GITHUB_REPOSITORY%%/*}"
images=()
for component in server registry web db-migrate; do
  images+=("ghcr.io/${owner,,}/kuintessence-$component:main")
done
printf '%s\n' "$GITHUB_SHA" > "$state/revision"
printf '%s\n' "$transport" > "$state/transport"
transfer_files=(images.identities revision transport)
checksum_files=(images.identities revision transport)

if [[ "$transport" == relay ]]; then
  ssh_control=("${ssh_command[@]:0:${#ssh_command[@]}-1}")
  ssh_command=("${ssh_control[@]}" -S "$state/control" "$MAIN_SSH_HOST")
  open_tunnel
  printf 'SSH connected in %ss. Preparing the image relay.\n' "$SECONDS"
  relay_container=$(docker run --detach --publish 127.0.0.1::5000 registry:2.8.3)
  local_port=$(docker port "$relay_container" 5000/tcp)
  local_port="${local_port##*:}"
  [[ "$local_port" =~ ^[0-9]{1,5}$ ]] || fail "Invalid local registry port."
  ready=false
  for _attempt in {1..20}; do
    if curl --fail --silent --max-time 2 "http://127.0.0.1:$local_port/v2/" > /dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  [[ "$ready" == true ]] || fail "Temporary image relay did not become ready."
  for image in "${images[@]}"; do
    bash "$source_dir/copy-image.sh" "$image" "$local_port" "$state"
  done
  expanded_bytes=$(awk '{total += $1} END {printf "%.0f", total}' "$state/expanded")
  archive_kib=$(docker exec "$relay_container" du -sk /var/lib/registry | awk '{print $1}')
  [[ "$archive_kib" =~ ^[1-9][0-9]*$ && "$expanded_bytes" =~ ^[1-9][0-9]*$ ]] || fail "Invalid relay size."
  archive_bytes=$((archive_kib * 1024))
  transfer_files+=(relay.port relay.images)
  checksum_files+=(relay.port relay.images)
else
  for image in "${images[@]}"; do
    docker pull --platform linux/amd64 "$image"
    identity="$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.source"}}' "$image")"
    [[ "$identity" == "linux/amd64 $GITHUB_SHA ${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY" ]] ||
      fail "Published image does not match this build: $image"
    layers="$(docker image inspect --format '{{json .RootFS.Layers}}' "$image")"
    printf '%s %s %s\n' "$image" "$identity" "$layers" >> "$state/images.identities"
  done
  docker save "${images[@]}" | gzip -1 > "$state/images.tar.gz"
  (cd "$state" && sha256sum images.tar.gz > images.sha256)
  archive_bytes=$(wc -c < "$state/images.tar.gz")
  expanded_bytes=$(gzip -dc "$state/images.tar.gz" | wc -c)
  transfer_files+=(images.tar.gz images.sha256)
  checksum_files+=(images.sha256)
fi

printf 'Images ready in %ss. Checking target space.\n' "$SECONDS"
space_check="cd /opt/deploy && /opt/deploy/run.sh prepare-space --expected-revision '$GITHUB_SHA' --archive-bytes '$archive_bytes' --expanded-bytes '$expanded_bytes'"
if [[ "$transport" == archive ]]; then
  "${ssh_command[@]}" "$space_check" < /dev/null
  (cd "$state" && sha256sum "${checksum_files[@]}" > delivery.sha256)
else
  while true; do
    if remote_port=$("${ssh_control[@]}" -S "$state/control" -O forward -R "127.0.0.1:0:127.0.0.1:$local_port" "$MAIN_SSH_HOST" 2>"$state/transfer.err"); then
      if [[ ! "$remote_port" =~ ^[0-9]{1,5}$ ]] || (( 10#$remote_port < 1 || 10#$remote_port > 65535 )); then
        fail "Invalid remote registry port."
      fi
      printf '%s\n' "$remote_port" > "$state/relay.port"
      while read -r image digest; do
        printf '%s 127.0.0.1:%s/%s\n' "$image" "$remote_port" "$digest"
      done < "$state/digests" > "$state/relay.images"
      (cd "$state" && sha256sum "${checksum_files[@]}" > delivery.sha256)
      if "${ssh_command[@]}" "$space_check" < /dev/null 2>"$state/transfer.err" &&
         send_stage fetch 2>>"$state/transfer.err"; then
        cat "$state/transfer.err" >&2
        break
      else
        retry_transfer "$?"
      fi
    else
      retry_transfer "$?"
    fi
    "${ssh_control[@]}" -S "$state/control" -O exit "$MAIN_SSH_HOST" >/dev/null 2>&1 || true
    rm -f "$state/control"
    open_tunnel
  done
fi

require_current_main
printf 'Starting activation after %ss of preparation and transfer.\n' "$SECONDS"
send_stage activate
printf 'Deployment completed in %ss.\n' "$SECONDS"

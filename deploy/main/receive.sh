# Sent to the site's SSH shell with phase set to "fetch" or "activate".
set -eu
case "${phase:-}" in
  fetch|activate) ;;
  *) echo "Invalid deployment phase." >&2; exit 1 ;;
esac
umask 077
cd /opt/deploy
test -x /opt/deploy/run.sh
stage=$(mktemp -d /opt/deploy/.main-deploy.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
tar -xf - -C "$stage"
(cd "$stage" && sha256sum --check delivery.sha256)
transport=$(cat "$stage/transport")
revision=$(cat "$stage/revision")

verify_image() {
  actual=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.source"}} {{json .RootFS.Layers}}' "$1")
  if [ "$actual" != "$2" ]; then
    printf 'Image content does not match this build: %s\n' "$1" >&2
    exit 1
  fi
}

# Non-interactive Docker output can stay silent while a large layer downloads.
# Count changes in the relay's loopback sockets, never inactivity in the log.
watch_pull() {
  previous=""
  idle=0
  while kill -0 "$1" 2>/dev/null; do
    sleep 15 >/dev/null 2>&1
    kill -0 "$1" 2>/dev/null || return 0
    counters=$(ss -Htin "sport = :$relay_port" | awk '
      { for (i = 1; i <= NF; i++) if ($i ~ /^bytes_acked:/) print $i }')
    if [ -z "$counters" ]; then
      # Socket counters are optional. The Actions deadline still applies.
      idle=0
    elif [ "$counters" != "$previous" ]; then
      previous=$counters
      idle=0
      printf 'Relay is transferring %s (%ss elapsed)\n' "$2" "$(($(date +%s) - started))"
    else
      idle=$((idle + 15))
      if [ "$idle" -ge 300 ]; then
        echo "Relay stalled for 300s" >&2
        touch "$stage/stalled"
        kill -TERM "$1" 2>/dev/null || true
        return 0
      fi
    fi
  done
}

if [ "$transport" = relay ]; then
  relay_port=$(cat "$stage/relay.port")
  listeners=$(ss -H -ltn "sport = :$relay_port")
  [ -n "$listeners" ] || exit 1
  printf "%s\n" "$listeners" | awk '{print $4}' | while read -r address; do
    case "$address" in
      "127.0.0.1:$relay_port"|"[::1]:$relay_port") ;;
      *) echo "Image relay must listen only on loopback." >&2; exit 1 ;;
    esac
  done
  while read -r image relay_image; do
    if [ "$phase" = fetch ]; then
      started=$(date +%s)
      printf 'Pulling %s\n' "$image"
      docker pull --platform linux/amd64 "$relay_image" </dev/null &
      pull_pid=$!
      watch_pull "$pull_pid" "$image" </dev/null &
      watcher=$!
      result=0
      wait "$pull_pid" || result=$?
      kill "$watcher" 2>/dev/null || true
      wait "$watcher" 2>/dev/null || true
      if [ -e "$stage/stalled" ]; then exit 75; fi
      if [ "$result" -ne 0 ]; then exit "$result"; fi
      printf 'Pulled %s in %ss\n' "$image" "$(($(date +%s) - started))"
    fi
    identity=$(grep -F "$image " "$stage/images.identities")
    verify_image "$relay_image" "${identity#* }"
  done < "$stage/relay.images"
  if [ "$phase" = fetch ]; then exit 0; fi
fi

# Nothing below this boundary is retried automatically.
[ "$phase" = activate ]
test -f "$stage/compose.yml"
if [ "$transport" = relay ]; then
  while read -r image relay_image; do
    docker tag "$relay_image" "$image"
    docker image rm "$relay_image" > /dev/null
  done < "$stage/relay.images"
elif [ "$transport" = archive ]; then
  (cd "$stage" && sha256sum --check images.sha256)
  docker load -i "$stage/images.tar.gz"
else
  exit 1
fi
while read -r image expected_identity; do
  verify_image "$image" "$expected_identity"
done < "$stage/images.identities"
mv -f "$stage/compose.yml" /opt/deploy/compose.yml
if [ -f "$stage/env.example" ]; then
  mv -f "$stage/env.example" /opt/deploy/env.example
fi
printf 'Starting site deployment for %s\n' "$revision"
/opt/deploy/run.sh deploy --expected-revision "$revision"

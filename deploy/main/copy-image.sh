#!/usr/bin/env bash
# Copy compressed blobs without a Docker pull, unpack, and push on the runner.
set -euo pipefail

image=$1
port=$2
state=$3
repository=${image#ghcr.io/}
repository=${repository%:main}
revision_tag="$repository:sha-$GITHUB_SHA"
registry="127.0.0.1:$port"
source="docker://ghcr.io/$revision_tag"
local_url="http://$registry/v2/$repository"

# Select the platform manifest, not the provenance entries in the OCI index.
skopeo inspect --raw "$source" > "$state/index.json"
if jq -e '.manifests' "$state/index.json" >/dev/null; then
  digest=$(jq -er '
    [.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")]
    | select(length == 1) | .[0].digest' "$state/index.json")
else
  digest="sha256:$(sha256sum "$state/index.json" | cut -d' ' -f1)"
fi
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
skopeo copy --retry-times 2 --preserve-digests --dest-tls-verify=false \
  "docker://ghcr.io/$repository@$digest" "docker://$registry/$revision_tag"

fetch_metadata() {
  local path=$1 expected=$2 file=$3
  [[ "$expected" =~ ^sha256:[a-f0-9]{64}$ ]]
  curl --fail --silent --show-error --max-time 30 \
    -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "$local_url/$path/$expected" -o "$file"
  [[ "$(sha256sum "$file" | cut -d' ' -f1)" == "${expected#sha256:}" ]]
}
manifest="$state/manifest.json"
fetch_metadata manifests "$digest" "$manifest"
fetch_metadata blobs "$(jq -er '.config.digest' "$manifest")" "$state/config.json"
expected_source="${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY"
layers=$(jq -ce --arg sha "$GITHUB_SHA" --arg source "$expected_source" '
  select(.os == "linux" and .architecture == "amd64" and
    .config.Labels["org.opencontainers.image.revision"] == $sha and
    .config.Labels["org.opencontainers.image.source"] == $source)
  | .rootfs.diff_ids | select(length > 0 and all(.[]; test("^sha256:[a-f0-9]{64}$")))' \
  "$state/config.json")

# Keep the site's conservative expanded-size budget. Count shared layers once per
# image, but inflate each distinct blob only once. Never infer sizes from a ratio.
jq -er '.layers[] | [.digest, .mediaType, .size] | @tsv' "$manifest" > "$state/layers"
expanded=0
while read -r blob media_type size; do
  [[ "$blob" =~ ^sha256:[a-f0-9]{64}$ && "$size" =~ ^[0-9]+$ ]]
  size_file="$state/$blob.size"
  if [[ ! -f "$size_file" ]]; then
    case "$media_type" in
      *+gzip|*.gzip)
        curl -fsS --max-time 120 "$local_url/blobs/$blob" | gzip -dc | wc -c > "$size_file" ;;
      *+zstd)
        curl -fsS --max-time 120 "$local_url/blobs/$blob" | zstd -dc | wc -c > "$size_file" ;;
      *.tar) echo "$size" > "$size_file" ;;
      *) echo "Unsupported image layer type: $media_type" >&2; exit 1 ;;
    esac
  fi
  expanded=$((expanded + $(cat "$size_file")))
done < "$state/layers"
[[ "$expanded" -gt 0 ]]
printf '%s linux/amd64 %s %s %s\n' "$image" "$GITHUB_SHA" "$expected_source" "$layers" >> "$state/images.identities"
printf '%s %s@%s\n' "$image" "$repository" "$digest" >> "$state/digests"
printf '%s\n' "$expanded" >> "$state/expanded"
printf 'Prepared %s in %ss, compressed=%s expanded=%s bytes\n' "$image" "$SECONDS" \
  "$(jq '[.layers[].size] | add' "$manifest")" "$expanded"

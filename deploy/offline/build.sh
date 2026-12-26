#!/usr/bin/env bash
# Builds the offline image and writes it to a file you can carry to a machine
# with no internet. Run it where there is internet and Docker.
#
#   deploy/offline/build.sh [path to vantro-flow-frontend]
set -euo pipefail
backend="$(cd "$(dirname "$0")/../.." && pwd)"
frontend="$(cd "${1:-$backend/../vantro-flow-frontend}" && pwd)"
out="${OUT_DIR:-$backend/dist-offline}"
sha="$(git -C "$backend" rev-parse --short=12 HEAD)-$(git -C "$frontend" rev-parse --short=12 HEAD)"
version="$(node -p "require('$backend/lib/release').RELEASE")"

# Built from the two commits, not from the folders: no local .env, no
# node_modules and no half-finished edit can end up in what a customer runs.
src="$(mktemp -d)"
trap 'rm -rf "$src"' EXIT
for repo in backend frontend; do
  [ -z "$(git -C "${!repo}" status --porcelain)" ] || echo "Note: uncommitted changes in ${!repo} are not included." >&2
  mkdir "$src/$repo"
  git -C "${!repo}" archive HEAD | tar -x -C "$src/$repo"
done
image="halvor-offline:$version"

# Behind a proxy that re-signs TLS, point NODE_EXTRA_CA_CERTS at its certificate.
extra=()
[ -n "${NODE_EXTRA_CA_CERTS:-}" ] && extra+=(--secret "id=ca,src=$NODE_EXTRA_CA_CERTS")
[ -n "${HTTPS_PROXY:-}" ] && extra+=(--network host --allow network.host --build-arg HTTPS_PROXY)

docker buildx build "${extra[@]}" --load -f "$src/backend/deploy/offline/Dockerfile" \
  --build-context "frontend=$src/frontend" --build-arg "GIT_SHA=$sha" \
  -t "$image" -t halvor-offline:latest "$src/backend"

mkdir -p "$out"
docker save "$image" halvor-offline:latest | gzip > "$out/halvor-offline-$version.tar.gz"
cp "$backend/deploy/offline/compose.yml" "$backend/deploy/offline/README.md" "$out/"
mkdir -p "$out/tls"
(cd "$out" && sha256sum "halvor-offline-$version.tar.gz" compose.yml README.md > SHA256SUMS)
echo "Built $image ($sha)"
ls -lh "$out"

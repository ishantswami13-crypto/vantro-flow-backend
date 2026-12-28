#!/bin/bash
# Turns a bare Debian WSL machine into the offline Halvor. install.ps1 runs it
# there as root. It does what ../Dockerfile does, for a PC without Docker: when
# that file changes, change this one too.
#
#   bash build.sh <folder with the downloaded parts>
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
parts="$1"
cd /

# The rest of the official Postgres image, layer by layer. The first layer is
# this machine. WSL looks after hosts, resolv.conf and run/shm itself. A file
# named .wh.x in a layer means: x is gone from here on. An update skips this.
if [ ! -x /usr/lib/postgresql/17/bin/postgres ]; then
echo "Unpacking the database"
for layer in "$parts"/layer-*.tar.gz; do
  tar -xzf "$layer" -C / --numeric-owner --exclude='.wh.*' --exclude='*/.wh.*' --exclude=etc/hosts --exclude=etc/resolv.conf --exclude=run/shm
  while IFS= read -r gone; do
    dir="$(dirname "$gone")"; name="$(basename "$gone")"
    [ "$name" = .wh..wh..opq ] || rm -rf "/$dir/${name#.wh.}"
  done < <(tar -tzf "$layer" | grep -E '(^|/)\.wh\.' || true)
done
fi

work=/var/tmp/halvor-build
rm -rf "$work"; mkdir -p "$work/node" "$work/api" "$work/web" "$work/app/backend" "$work/app/bin"
tar -xzf "$parts/node.tar.gz" -C "$work/node" --strip-components=1
tar -xzf "$parts/backend.tar.gz" -C "$work/api" --strip-components=1
tar -xzf "$parts/frontend.tar.gz" -C "$work/web" --strip-components=1
export PATH="$work/node/bin:$PATH" npm_config_cache="$work/npm" npm_config_update_notifier=false

echo "Building the API"
cd "$work/api"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
mkdir keep
npm sbom --omit dev --sbom-format cyclonedx > keep/parts.json
cp -r node_modules package.json package-lock.json server.js supabase-schema.sql supabase-phase2c32-schema.sql supabase-error-events-rollout.sql migrations lib keep/
mkdir keep/scripts && cp scripts/migrate.js scripts/two-step-off.js keep/scripts/
cd keep
rm -r lib/routes/outreach.js lib/email lib/connectors/gmailInbox.js
find lib/domain/outbound -type f ! -name credentials.js ! -name store.js ! -name normalize.js -delete
find lib -name '*.test.*' -delete
cp -r ../deploy/offline/stubs/lib .
cp -r . "$work/app/backend/"

echo "Building the app. This is the slow part."
cd "$work/web"
export NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_HALVOR_OFFLINE=true NEXT_PUBLIC_API_URL=/backend
npm ci --no-audit --no-fund
npm run build
rm -rf public/film public/rbi-model-risk-check.html
cp -r public .next/standalone/public
cp -r .next/static .next/standalone/.next/static
npm sbom --omit dev --sbom-format cyclonedx > .next/standalone/parts.json
cp -r .next/standalone "$work/app/frontend"

# On a PC, Halvor answers that PC only.
sed "s/server.listen(8080, /server.listen(8080, '127.0.0.1', /" "$work/api/deploy/offline/bin/halvor.js" > "$work/app/bin/halvor.js"
grep -q "8080, '127.0.0.1'" "$work/app/bin/halvor.js"
chmod 755 "$work/app/bin/halvor.js" && chown -R root:root "$work/app"
# Everything is built, so the old copy can go. The data is in /data and stays.
rm -rf /app && mv "$work/app" /app
install -m 755 "$work/node/bin/node" /usr/local/bin/node
ln -sf /app/bin/halvor.js /usr/local/bin/halvor
install -m 755 "$work/api/deploy/offline/windows/halvor-up" /usr/local/bin/halvor-up
install -m 644 "$work/api/deploy/offline/windows/wsl.conf" /etc/wsl.conf
install -d -o postgres -g postgres -m 700 /data /run/halvor
which gosu flock setsid initdb >/dev/null 2>&1 || PATH="$PATH:/usr/lib/postgresql/17/bin" which gosu flock setsid initdb
cd / && rm -rf "$work"
echo "Halvor is built."

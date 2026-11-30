#!/usr/bin/env bash
set -euo pipefail

npm ci --include=dev --prefix client
npm run build --prefix client
npm ci --omit=dev --prefix server

archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl --fail --location --retry 3 --silent --show-error \
    https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip --output "$archive"
mkdir -p server/data/gtfs
for name in calendar calendar_dates routes shapes stop_times stops transfers trips; do
    unzip -p "$archive" "$name.txt" > "server/data/gtfs/$name.txt"
    test -s "server/data/gtfs/$name.txt"
done
node server/scripts/buildRouteShapes.js

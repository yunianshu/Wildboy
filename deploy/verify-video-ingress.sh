#!/bin/sh
# Spring rejects this anonymous request with 401 after the proxy has accepted the body size.
set -eu

body=$(mktemp)
trap 'rm -f "$body"' EXIT
dd if=/dev/zero of="$body" bs=1048576 count=7 2>/dev/null
for base in "$@"; do
  code=$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' \
    -H 'Content-Type: application/octet-stream' --data-binary "@$body" "$base/api/v1/admin/media/video")
  [ "$code" = 401 ] || { echo "ERROR: $base video ingress returned $code (expected 401)" >&2; exit 1; }
  echo "Video ingress $base: OK"
done

#!/bin/sh
# Update the public HTTPS listener used by a full release.
set -eu
cd "$(dirname "$0")/.."

gateway=wildboy-api-https
if ! docker inspect "$gateway" >/dev/null 2>&1; then
  gateway=$(docker compose -p wildboy-https -f deploy/compose.https.yml ps -q api-https)
fi
[ -n "$gateway" ] || { echo "ERROR: public HTTPS gateway not found" >&2; exit 1; }

mounts=$(docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$gateway")
stage_file=$(printf '%s\n' "$mounts" | awk '$1 ~ /\/nginx-stage\.conf$/ && $2 ~ /\/etc\/nginx\/conf\.d\// {print $1}')
if [ -z "$stage_file" ]; then
  # Recreate Compose-managed file binds so the container sees the new inodes from git.
  project=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$gateway")
  [ "$project" = wildboy-https ] || { echo "ERROR: unknown HTTPS gateway configuration" >&2; exit 1; }
  WILDBOY_API_TLS_DIR=$(printf '%s\n' "$mounts" | awk '$2 == "/etc/nginx/tls/api.wildboy.com.cn" {print $1}')
  WILDBOY_ADMIN_TLS_DIR=$(printf '%s\n' "$mounts" | awk '$2 == "/etc/nginx/tls/www.wildboy.com.cn" {print $1}')
  [ -n "$WILDBOY_API_TLS_DIR" ] && [ -n "$WILDBOY_ADMIN_TLS_DIR" ] || {
    echo "ERROR: both HTTPS certificate mounts are required for public release" >&2; exit 1;
  }
  export WILDBOY_API_TLS_DIR WILDBOY_ADMIN_TLS_DIR
  set -- docker compose -p wildboy-https -f deploy/compose.https.yml -f deploy/compose.admin-https.yml
  "$@" run --rm --no-deps api-https nginx -t
  "$@" up -d --no-deps --force-recreate api-https
  exit
fi

[ -f "$stage_file" ] || { echo "ERROR: expected a mounted stage configuration file" >&2; exit 1; }
exec 9>"$(dirname "$stage_file")/.nginx-reload.lock"
flock -n 9 || { echo "ERROR: another HTTPS reload is running" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -f "$work/current.conf" "$work/next.conf" "$work/next-tls.conf"; rmdir "$work"' EXIT
cp "$stage_file" "$work/current.conf"

render_host() {
  host=$1
  template=$2
  # Keep the certificate paths from the active vhost, including older staged layouts.
  awk -v host="$host" '
    $1 == "server" && $2 == "{" { match_host=0; cert=""; key="" }
    $1 == "server_name" {
      for (i=2;i<=NF;i++) {
        name=$i; sub(/;$/, "", name)
        if (name == host) match_host=1
      }
    }
    $1 == "ssl_certificate" { cert=$0 }
    $1 == "ssl_certificate_key" { key=$0 }
    match_host && cert && key { print cert; print key; exit }
  ' "$work/current.conf" | awk '
    NR==1 { cert=$0 } NR==2 { key=$0 }
    END { if (NR!=2) exit 1; print cert; print key }
  ' > "$work/next-tls.conf"
  awk '
    NR==FNR { tls[NR]=$0; next }
    $1=="ssl_certificate" {print tls[1]; next}
    $1=="ssl_certificate_key" {print tls[2]; next}
    {print}
  ' "$work/next-tls.conf" "$template"
}

render_host api.wildboy.com.cn deploy/nginx-api-https.conf > "$work/next.conf"
render_host www.wildboy.com.cn deploy/nginx-admin-https.conf >> "$work/next.conf"

# Validate a candidate using the live container and its mounted certificates.
{ printf 'events {}\nhttp {\n'; cat "$work/next.conf"; printf '\n}\n'; } |
  docker exec -i "$gateway" sh -c '
    set -eu
    candidate=$(mktemp)
    trap "rm -f -- \"$candidate\"" EXIT
    cat > "$candidate"
    nginx -t -c "$candidate"
  '

# The existing bind references the file inode. Write in place and restore it on failure.
if cat "$work/next.conf" > "$stage_file" &&
   docker exec "$gateway" nginx -t && docker exec "$gateway" nginx -s reload; then
  echo "Public HTTPS gateway: OK"
else
  cat "$work/current.conf" > "$stage_file"
  docker exec "$gateway" nginx -t && docker exec "$gateway" nginx -s reload
  echo "ERROR: HTTPS reload failed, previous configuration restored" >&2
  exit 1
fi

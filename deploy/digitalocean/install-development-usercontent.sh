#!/usr/bin/env bash
# Install or update the App Studio content host site on a DEVELOPMENT web node (run as root on the node).
#   install-development-usercontent.sh <path to nginx-development-usercontent.conf>
#   install-development-usercontent.sh --remove
# Record: deploy/digitalocean/development-usercontent-host-20261124.md
#
# The site file is named to sort AFTER the main site (firstmeasure-development). nginx takes the first server of a
# port as its default, and the load balancer's health check (GET /v1/health/ready by address, no matching name) is
# answered by the default server: on 2026-11-25 this site, installed under a name that sorted first, answered that
# check with 404 and the load balancer took the node out for about 90 seconds. So after every reload this script
# asks for the health check the way the load balancer does and puts everything back if the answer is not 200.
set -euo pipefail

NAME=firstmeasure-development-usercontent
AVAILABLE=/etc/nginx/sites-available/$NAME
ENABLED=/etc/nginx/sites-enabled/$NAME
MAIN=/etc/nginx/sites-enabled/firstmeasure-development

healthy() {
  local try code
  for try in 1 2 3 4 5; do
    sleep 1
    code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1/v1/health/ready || true)
    [ "$code" = 200 ] || { echo "health check by address answered $code" >&2; return 1; }
  done
}

if [ "${1:-}" = "--remove" ]; then
  rm -f "$ENABLED"
  nginx -t
  systemctl reload nginx
  healthy
  echo "removed $ENABLED (the file stays in sites-available)"
  exit 0
fi

SOURCE=${1:?usage: install-development-usercontent.sh <conf file> | --remove}
[ -e "$MAIN" ] || { echo "$MAIN is not there: this is not a development web node" >&2; exit 1; }
[[ "$NAME" > "$(basename "$MAIN")" ]] || { echo "$NAME must sort after $(basename "$MAIN")" >&2; exit 1; }
healthy || { echo "the node is not healthy before any change; nothing done" >&2; exit 1; }

previous=""
if [ -e "$AVAILABLE" ]; then previous=$(mktemp); cp -p "$AVAILABLE" "$previous"; fi
restore() {
  if [ -n "$previous" ]; then cp -p "$previous" "$AVAILABLE"; else rm -f "$ENABLED" "$AVAILABLE"; fi
  nginx -t && systemctl reload nginx
  echo "put back as it was" >&2
}

install -m 644 "$SOURCE" "$AVAILABLE"
ln -sfn "$AVAILABLE" "$ENABLED"
if ! nginx -t; then restore; exit 1; fi
systemctl reload nginx
if ! healthy; then restore; exit 1; fi
[ -z "$previous" ] || rm -f "$previous"

code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H 'Host: 1m8usercontent.com' http://127.0.0.1/frame/v1/shell.html || true)
other=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H 'Host: 1m8usercontent.com' http://127.0.0.1/v1/health/ready || true)
echo "installed $AVAILABLE ($(sha256sum "$AVAILABLE" | cut -c1-16)); shell answers $code, anything else answers $other"
[ "$code" = 200 ] && [ "$other" = 404 ]

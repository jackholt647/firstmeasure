#!/usr/bin/env bash
# Installs the demo builder on one DEVELOPMENT web node (public/v1/development/demo-history/builder.ts). Run as root:
#   install-demo-builder.sh            install or update, then (re)start the builder
#   install-demo-builder.sh remove     stop and remove it (web processes fork demo histories themselves again)
#
# Why: a release restarts firstmeasure-development-web.service, and systemd stops every process in its cgroup with
# it, including the demo history workers it forked, so on a busy day a master demo company never finished. The
# builder is its own unit with KillMode=process: its workers live in its cgroup, a release never touches it, and
# restarting the builder itself leaves running workers alone. Environment files and variables are the web unit's, so
# a worker reaches the same databases and stores. Idempotent; refuses on a host whose web unit is not development.
set -euo pipefail
WEB=firstmeasure-development-web.service
UNIT=firstmeasure-development-demo-builder.service
PATH_UNIT=/etc/systemd/system/$UNIT

if [ "${1:-}" = remove ]; then
  systemctl disable --now "$UNIT" 2>/dev/null || true
  rm -f "$PATH_UNIT"
  systemctl daemon-reload
  echo "removed $UNIT"
  exit 0
fi

systemctl cat "$WEB" >/dev/null 2>&1 || { echo "$WEB not found: not a development web node" >&2; exit 1; }
pid=$(systemctl show "$WEB" -p MainPID --value)
[ "$pid" != 0 ] && tr '\0' '\n' < "/proc/$pid/environ" | grep -qx 'FIRSTMEASURE_DATA_ENVIRONMENT=development' \
  || { echo "$WEB is not a running development process" >&2; exit 1; }

{
  echo "# Written by tools/dev-push/host/install-demo-builder.sh; run it again after the web unit's environment changes."
  echo "[Unit]"
  echo "Description=FirstMeasure development demo builder (demo histories outside the web service)"
  echo "After=network-online.target firstmeasure-instance-identity.service"
  echo "Wants=network-online.target"
  echo
  echo "[Service]"
  echo "Type=simple"
  echo "User=firstmeasure"
  echo "Group=firstmeasure"
  echo "WorkingDirectory=/opt/firstmeasure/current/public/v1"
  # The web unit's environment, in its order (later files win, as there).
  systemctl show "$WEB" -p EnvironmentFiles --value | tr ' ' '\n' | grep '^/' | sed 's/^/EnvironmentFile=-/'
  systemctl show "$WEB" -p Environment --value | tr ' ' '\n' | grep '=' | sed 's/^/Environment=/'
  echo "Environment=DEMO_BUILDER_RELEASE_LINK=/opt/firstmeasure/current"
  echo "ExecStart=/usr/bin/node --experimental-sqlite dist/development/demo-history/builder.js"
  echo "Restart=always"
  echo "RestartSec=5"
  echo "KillMode=process"
  echo "NoNewPrivileges=true"
  echo "PrivateTmp=true"
  echo "ProtectSystem=strict"
  echo "ProtectHome=true"
  echo "ReadWritePaths=/var/cache/firstmeasure-development"
  echo "LimitNOFILE=131072"
  echo
  echo "[Install]"
  echo "WantedBy=multi-user.target"
} > "$PATH_UNIT.next"
mv "$PATH_UNIT.next" "$PATH_UNIT"
systemctl daemon-reload
systemctl enable "$UNIT" >/dev/null 2>&1
systemctl restart "$UNIT"
sleep 3
systemctl is-active --quiet "$UNIT" && echo "$UNIT running" || { journalctl -u "$UNIT" -n 30 --no-pager; exit 1; }

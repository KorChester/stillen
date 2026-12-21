#!/bin/bash
# Familien-Server auf den Live-Server bringen und neu starten. Die Daten (server/daten) bleiben unberührt.
# Aufruf: STILLEN_SSH="ssh -i <Schlüssel> root@<Server>" werkzeuge/server-einspielen.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${STILLEN_SSH:?Bitte STILLEN_SSH setzen (siehe Kopf dieser Datei)}"
TZ=Europe/Berlin node werkzeuge/test-abgleich.mjs
COPYFILE_DISABLE=1 tar --no-xattrs -cf - docs/logic.js server/server.mjs server/Dockerfile server/compose.yaml | $STILLEN_SSH '
  set -e
  mkdir -p /opt/stillen && cd /opt/stillen && tar -xf - --no-same-owner
  [ -d server/daten ] || install -d -o 10401 -g 10401 -m 700 server/daten
  cd server && docker compose up -d --build --quiet-pull 2>&1 | tail -3
  for i in $(seq 1 30); do [ "$(docker inspect -f "{{.State.Health.Status}}" stillen-abgleich)" = healthy ] && break; sleep 1; done
  docker ps --filter name=stillen-abgleich --format "{{.Names}}: {{.Status}}"'
curl -fsS --retry 10 --retry-delay 2 --retry-all-errors --max-time 15 https://stillen.physiques-unlimited.de/gesund; echo

#!/bin/bash
# Stillen: testen, Versionsnummer setzen, hochladen, warten bis online.
# Aufruf: ./aktualisieren.sh "Was geändert wurde"
set -euo pipefail
cd "$(dirname "$0")"

TZ=Europe/Berlin node werkzeuge/test-logik.mjs
node werkzeuge/version.mjs docs
VERSION=$(sed -n "s/^var VERSION = '\(.*\)';/\1/p" docs/sw.js)

git add -A
if git diff --cached --quiet; then
  echo "Nichts Neues zum Hochladen."
  exit 0
fi
git commit -q -m "${1:-Stillen $VERSION}"
git push -q origin main

echo "Warte, bis GitHub Version $VERSION ausliefert ..."
for _ in $(seq 1 45); do
  LIVE=$(curl -fsS "https://korchester.github.io/stillen/sw.js?t=$(date +%s)" 2>/dev/null | sed -n "s/^var VERSION = '\(.*\)';/\1/p" || true)
  if [ "$LIVE" = "$VERSION" ]; then
    echo "Online: Version $VERSION"
    exit 0
  fi
  sleep 10
done
echo "Achtung: Nach 7 Minuten ist Version $VERSION noch nicht online." >&2
exit 1

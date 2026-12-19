#!/bin/bash
# Stillen: prüfen, Fassung stempeln, hochladen, warten bis online, Lieferung nachprüfen.
# Aufruf: ./aktualisieren.sh "Was geändert wurde"
set -euo pipefail
cd "$(dirname "$0")"
URL="https://korchester.github.io/stillen"

echo "1/5 Rechen-Tests und Offline-Helfer"
TZ=Europe/Berlin node werkzeuge/test-logik.mjs
node werkzeuge/test-sw.mjs
echo "2/5 Fassung stempeln"
node werkzeuge/version.mjs docs
VERSION=$(sed -n "s/^var VERSION = '\(.*\)';/\1/p" docs/sw.js)
echo "3/5 Browser-Tests (dauert etwa 9 Minuten)"
node werkzeuge/test-e2e.mjs

git add -A
if git diff --cached --quiet; then
  echo "Nichts Neues zum Hochladen."
else
  git commit -q -m "${1:-Stillen $VERSION}"
fi
echo "4/5 Hochladen"
git push -q origin main

echo "5/5 Warten, bis GitHub Fassung $VERSION ausliefert ..."
for _ in $(seq 1 60); do
  LIVE=$(curl -fsS "$URL/sw.js?t=$(date +%s)" 2>/dev/null | sed -n "s/^var VERSION = '\(.*\)';/\1/p" || true)
  if [ "$LIVE" = "$VERSION" ]; then
    # Jede ausgelieferte Datei muss genau zu den Prüfsummen passen, sonst übernimmt das iPhone die Fassung nicht.
    if node werkzeuge/lieferung-pruefen.mjs "$URL" docs; then
      echo "Online und vollständig: Fassung $VERSION"
      exit 0
    fi
  fi
  sleep 10
done
echo "Achtung: Nach 10 Minuten ist Fassung $VERSION noch nicht vollständig online." >&2
exit 1

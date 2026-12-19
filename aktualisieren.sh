#!/bin/bash
# Stillen: prüfen, Fassung stempeln, hochladen, warten bis online, Lieferung nachprüfen.
# Aufruf: ./aktualisieren.sh "Was geändert wurde"
set -euo pipefail
cd "$(dirname "$0")"
# Zwei Adressen bekommen dieselben Dateien: GitHub Pages (die App auf dem iPhone) und Vercel (zweite Adresse).
# Hochgeladen wird nur zu GitHub; Vercel holt sich jede neue Fassung von dort selbst.
URLS=("https://korchester.github.io/stillen" "https://stillen-mu.vercel.app")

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

echo "5/5 Warten, bis beide Adressen Fassung $VERSION ausliefern ..."
for URL in "${URLS[@]}"; do
  FERTIG=0
  for _ in $(seq 1 60); do
    LIVE=$(curl -fsS "$URL/sw.js?t=$(date +%s)" 2>/dev/null | sed -n "s/^var VERSION = '\(.*\)';/\1/p" || true)
    # Jede ausgelieferte Datei muss genau zu den Prüfsummen passen, sonst übernimmt das iPhone die Fassung nicht.
    if [ "$LIVE" = "$VERSION" ] && node werkzeuge/lieferung-pruefen.mjs "$URL" docs >/dev/null 2>&1; then
      FERTIG=1
      break
    fi
    sleep 10
  done
  if [ "$FERTIG" != 1 ]; then
    echo "Achtung: Nach 10 Minuten liefert $URL die Fassung $VERSION noch nicht vollständig aus." >&2
    exit 1
  fi
  echo "Online und vollständig: $URL"
  # Zum Schluss wie am Handy: laden, etwas speichern, ohne Netz neu starten.
  node werkzeuge/online-pruefen.mjs "$URL/" docs
done
echo "Fertig: Fassung $VERSION ist auf beiden Adressen online."

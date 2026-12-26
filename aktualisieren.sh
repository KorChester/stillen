#!/bin/bash
# Baby-Tagebuch: prüfen, Fassung stempeln, hochladen, warten bis online, Lieferung nachprüfen.
# Aufruf: ./aktualisieren.sh "Was geändert wurde"
set -euo pipefail
cd "$(dirname "$0")"
# Zwei Adressen bekommen dieselben Dateien: GitHub Pages und Vercel (diese ist auf dem iPhone installiert).
# Hochgeladen wird nur zu GitHub; Vercel holt sich jede neue Fassung von dort selbst.
URLS=("https://korchester.github.io/stillen" "https://stillen-mu.vercel.app")

echo "1/5 Rechen-Tests, Offline-Helfer und Abgleich (alle drei gleichzeitig)"
PIDS=()
TZ=Europe/Berlin node werkzeuge/test-logik.mjs & PIDS+=($!)
node werkzeuge/test-sw.mjs & PIDS+=($!)
TZ=Europe/Berlin node werkzeuge/test-abgleich.mjs & PIDS+=($!)
SCHLECHT=0
for PID in "${PIDS[@]}"; do wait "$PID" || SCHLECHT=1; done
if [ "$SCHLECHT" != 0 ]; then echo "Tests fehlgeschlagen, nichts hochgeladen." >&2; exit 1; fi
echo "2/5 Fassung stempeln"
node werkzeuge/version.mjs docs
VERSION=$(sed -n "s/^var VERSION = '\(.*\)';/\1/p" docs/sw.js)
echo "3/5 Browser-Tests (zwanzig Teile gleichzeitig, dauert etwa eine Minute)"
PIDS=()
for TEIL in $(seq 1 20); do node werkzeuge/test-e2e.mjs "--teil=$TEIL/20" & PIDS+=($!); done
SCHLECHT=0
for PID in "${PIDS[@]}"; do wait "$PID" || SCHLECHT=1; done
if [ "$SCHLECHT" != 0 ]; then echo "Browser-Tests fehlgeschlagen, nichts hochgeladen." >&2; exit 1; fi

# Die App verweist auf den Familien-Server – der muss laufen und dieselben Arten von Einträgen kennen
SOLL=$(node -p "require('./docs/logic.js').SCHEMA")
IST=$(curl -fsS --max-time 15 https://stillen.physiques-unlimited.de/gesund | sed -n 's/.*"stand":\([0-9]*\).*/\1/p' || true)
if [ "$IST" != "$SOLL" ]; then
  echo "Der Familien-Server antwortet nicht oder ist nicht auf demselben Stand (Server: ${IST:-keine Antwort}, App: $SOLL). Nichts hochgeladen." >&2
  exit 1
fi

git add -A
if git diff --cached --quiet; then
  echo "Nichts Neues zum Hochladen."
else
  git commit -q -m "${1:-Baby-Tagebuch $VERSION}"
fi
echo "4/5 Hochladen"
git push -q origin main

echo "5/5 Warten, bis beide Adressen Fassung $VERSION ausliefern (beide gleichzeitig) ..."
pruefe_adresse() {
  local URL="$1" PORT="$2" LIVE FERTIG=0
  for _ in $(seq 1 120); do
    LIVE=$(curl -fsS "$URL/sw.js?t=$(date +%s)" 2>/dev/null | sed -n "s/^var VERSION = '\(.*\)';/\1/p" || true)
    # Jede ausgelieferte Datei muss genau zu den Prüfsummen passen, sonst übernimmt das iPhone die Fassung nicht.
    if [ "$LIVE" = "$VERSION" ] && node werkzeuge/lieferung-pruefen.mjs "$URL" docs >/dev/null 2>&1; then
      FERTIG=1
      break
    fi
    sleep 5
  done
  if [ "$FERTIG" != 1 ]; then
    echo "Achtung: Nach 10 Minuten liefert $URL die Fassung $VERSION noch nicht vollständig aus." >&2
    return 1
  fi
  echo "Online und vollständig: $URL"
  # Zum Schluss wie am Handy: laden, etwas speichern, ohne Netz neu starten.
  ONLINE_CDP_PORT="$PORT" node werkzeuge/online-pruefen.mjs "$URL/" docs
}
PIDS=()
PORT=9588
for URL in "${URLS[@]}"; do pruefe_adresse "$URL" "$PORT" & PIDS+=($!); PORT=$((PORT + 1)); done
SCHLECHT=0
for PID in "${PIDS[@]}"; do wait "$PID" || SCHLECHT=1; done
if [ "$SCHLECHT" != 0 ]; then echo "Mindestens eine Adresse ist nicht in Ordnung." >&2; exit 1; fi
echo "Fertig: Fassung $VERSION ist auf beiden Adressen online."

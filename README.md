# Stillen

Einfache iPhone-App zum Notieren: Stillzeiten (Start und Ende, Seite, Abstände), Pre-Milch (Milliliter) und Windeln (nass, Stuhl, beides).

Adresse: https://korchester.github.io/stillen/

Zweite Adresse über Vercel: https://stillen-mu.vercel.app/ (gleiche App, gleiche Fassung). Diese ist auf dem iPhone installiert, dort liegen die Einträge.

Wichtig: Jede Adresse hat ihren eigenen Speicher. Einträge der einen Adresse sind auf der anderen nicht zu sehen. Wer umziehen möchte: „Sicherung erstellen“ und auf der anderen Adresse „Sicherung einlesen“.

## Auf das iPhone holen

1. Adresse in Safari öffnen.
2. Auf „Teilen“ tippen (auf neueren iPhones im Menü unten links), dann „Zum Home-Bildschirm“ (eventuell erst „Mehr anzeigen“).
3. „Als Web-App öffnen“ eingeschaltet lassen und „Hinzufügen“ tippen.
4. Ab jetzt nur noch über das neue Symbol öffnen.

## Bedienung

- **Stillen starten / Fertig**: Die Uhr läuft weiter, auch wenn das Handy gesperrt oder die App zu ist. Seite (Links/Rechts) ist freiwillig.
- **Wickeln**: antippen, dann „Nass“, „Stuhl“ oder „Beides“. Das wird sofort mit der aktuellen Uhrzeit gespeichert. Für eine frühere Windel vorher Datum oder Uhrzeit ändern.
- **Pre**: Pre-Milch mit Menge eintragen. Die Zahl antippen und eintippen oder mit −10/+10 ändern, dann „Speichern“. Vorgeschlagen wird die Menge vom letzten Mal.
- **Nachtragen**: vergessene Stillzeit eintragen.
- **Ändern oder löschen**: Eintrag oder Windel antippen. Löschen braucht zwei Tipps. Nach jeder Aktion gibt es kurz „Rückgängig“.
- **Einstellungen** (oben rechts): „Nächstes Stillen anzeigen“ und die Sicherung.

## Wo liegen die Daten?

Nur auf dem iPhone, im Speicher der Web-App. Nichts geht an einen Server.

- Das Symbol nicht vom Home-Bildschirm löschen: Dann löscht iOS auch die Einträge.
- Sicherung: Einstellungen → „Sicherung erstellen“ legt eine Datei ab, zum Beispiel in „Dateien“ (iCloud Drive).
- „Sicherung einlesen“ holt fehlende Einträge zurück und löscht nichts.

## Aufbau

- `docs/` – die App selbst (GitHub Pages zeigt diesen Ordner)
  - `logic.js` rechnet und speichert, `app.js` ist die Oberfläche, `sw.js` sorgt für Offline-Betrieb und Updates
- `werkzeuge/` – Tests und Helfer
  - `test-logik.mjs` – Rechen- und Speicher-Tests
  - `test-sw.mjs` – Offline-Helfer: mehrere Fassungen, Wechsel mitten im Laden, gelöschte Speicher
  - `test-e2e.mjs` – spielt die App in einem unsichtbaren Chrome durch (echte Tipps, verstellbare Uhr, Update, Offline)
  - `version.mjs` – stempelt die Fassung in alle Dateien und die Prüfsummen in `sw.js`
  - `lieferung-pruefen.mjs` – prüft, ob online genau diese Dateien ausgeliefert werden
  - `online-pruefen.mjs` – probiert eine Adresse im echten Browser aus: laden, speichern, ohne Netz neu starten
  - `server.mjs` – kleiner Testserver, `symbole.mjs` – zeichnet die App-Symbole
- `aktualisieren.sh` – alles in einem: testen, stempeln, zu GitHub hochladen, beide Adressen online nachprüfen
- `vercel.json`, `.vercelignore` – Vercel zeigt nur den Ordner `docs/` und holt sich jede neue Fassung selbst von GitHub

## Ändern

Dateien in `docs/` bearbeiten, dann:

    ./aktualisieren.sh "Was geändert wurde"

Wichtig: Nach jeder Änderung muss `version.mjs` laufen (macht das Skript). Die App startet nur, wenn Seite, Aussehen und Programm dieselbe Fassung tragen.

Eine neue Fassung lädt das iPhone im Hintergrund, prüft sie vollständig und zeigt sie beim nächsten Öffnen. Die Einträge bleiben dabei erhalten.

Die Adresse der App und der Speichername (`stillen.daten.v1`) dürfen sich nie ändern, sonst wäre der Speicher leer. Deshalb bleiben beide Adressen bestehen, vor allem die bei Vercel.

## Selbst testen

    TZ=Europe/Berlin node werkzeuge/test-logik.mjs
    node werkzeuge/test-sw.mjs
    node werkzeuge/test-e2e.mjs
    node werkzeuge/version.mjs docs && node werkzeuge/server.mjs docs 3031 /stillen/

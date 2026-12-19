# Stillen

Einfache iPhone-App zum Notieren der Stillzeiten: Start und Ende, Seite, Abstände.

Adresse: https://korchester.github.io/stillen/

## Auf das iPhone holen

1. Adresse in Safari öffnen.
2. Auf „Teilen“ tippen (auf neueren iPhones im Menü unten links), dann „Zum Home-Bildschirm“ (eventuell erst „Mehr anzeigen“).
3. „Als Web-App öffnen“ eingeschaltet lassen und „Hinzufügen“ tippen.
4. Ab jetzt nur noch über das neue Symbol öffnen.

## Wo liegen die Daten?

Nur auf dem iPhone, im Speicher der Web-App. Nichts geht an einen Server.

- Das Symbol nicht vom Home-Bildschirm löschen: Dann löscht iOS auch die Einträge.
- Sicherung: Einstellungen → „Sicherung erstellen“ legt eine Datei ab, zum Beispiel in „Dateien“ (iCloud Drive).
- „Sicherung einlesen“ holt fehlende Einträge zurück und löscht nichts.

## Aufbau

- `docs/` – die App selbst (GitHub Pages zeigt diesen Ordner)
- `werkzeuge/` – Tests, Symbole, Testserver, Versionsnummer
- `aktualisieren.sh` – testet, setzt die Versionsnummer, lädt hoch und wartet, bis die neue Fassung online ist

Eine neue Fassung holt sich das iPhone beim übernächsten Öffnen der App. Die Einträge bleiben dabei erhalten.

## Selbst testen

    TZ=Europe/Berlin node werkzeuge/test-logik.mjs
    node werkzeuge/server.mjs docs 3021 /stillen/

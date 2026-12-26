# Baby-Tagebuch (früher „Stillen“)

Einfache iPhone-App zum Notieren: Pre-Milch (Milliliter, Abstände) und Windeln (nass, Stuhl, beides).

Bis 1.3 gab es auch eine Stilluhr. Seit 2.0 ist sie weg, die Einträge von damals bleiben: Sie werden weiter gespeichert, abgeglichen und gesichert (`entries` und `running` in `logic.js`, `S` und `U` beim Abgleich) und stehen in den Einstellungen ganz unten zum Nachlesen. Am Server und am Speicherformat hat sich dabei nichts geändert, Handys mit 1.3 und 2.0 können gemeinsam eintragen.

Adresse: https://korchester.github.io/stillen/

Zweite Adresse über Vercel: https://stillen-mu.vercel.app/ (gleiche App, gleiche Fassung). Diese ist auf dem iPhone installiert, dort liegen die Einträge.

Wichtig: Jede Adresse hat ihren eigenen Speicher. Einträge der einen Adresse sind auf der anderen nicht zu sehen. Wer umziehen möchte: „Sicherung erstellen“ und auf der anderen Adresse „Sicherung einlesen“.

## Auf das iPhone holen

1. Adresse in Safari öffnen.
2. Auf „Teilen“ tippen (auf neueren iPhones im Menü unten links), dann „Zum Home-Bildschirm“ (eventuell erst „Mehr anzeigen“).
3. „Als Web-App öffnen“ eingeschaltet lassen und „Hinzufügen“ tippen.
4. Ab jetzt nur noch über das neue Symbol öffnen.

## Bedienung

- **Pre-Milch**: Menge eintragen. Die Zahl antippen und eintippen oder mit −10/+10 ändern, dann „Speichern“. Vorgeschlagen wird die Menge vom letzten Mal.
- **Wickeln**: antippen, dann „Nass“, „Stuhl“ oder „Beides“. Das wird sofort mit der aktuellen Uhrzeit gespeichert.
- **Etwas vergessen?** Einfach eintragen und vorher Datum oder Uhrzeit ändern.
- **Ändern oder löschen**: Eintrag oder Windel antippen. Löschen braucht zwei Tipps. Nach jeder Aktion gibt es kurz „Rückgängig“.
- **Einstellungen** (oben rechts): „Nächste Pre-Milch anzeigen“, gemeinsames Tagebuch und Sicherung.
- **Auswertung** (Balken oben rechts): heute, Tag für Tag, Zahlen pro Tag.

## Gemeinsames Tagebuch

Mehrere Handys können dasselbe Tagebuch führen. Jedes Handy speichert weiter zuerst bei sich (geht auch ohne Netz) und gleicht dann mit dem Familien-Server ab.

- Einstellungen → „Mit Familien-Code verbinden“: Code eingeben und Namen wählen. Vorhandene Einträge wandern auf Wunsch mit.
- „Jemanden dazuholen“ zeigt einen QR-Code zum Mitmachen, „Auswertung zeigen“ einen zum reinen Ansehen.
- Oben neben „Tagebuch“ steht, wer gerade einträgt. Antippen und einen anderen Namen wählen, auch auf demselben Handy.
- Ohne Familien-Code bleibt alles wie bisher nur auf dem Handy.
- Mit einem anderen Tagebuch verbunden? Der bisherige Stand bleibt als Kopie auf dem Handy, auch was noch nicht abgeglichen war. Wer sich wieder mit dem ersten verbindet, bekommt alles zurück.

Wenn zwei zugleich etwas tun, ohne voneinander zu wissen (zum Beispiel ohne Netz), gilt im Zweifel: lieber ein Eintrag zu viel als einer zu wenig. Die Regeln stehen in `server.mjs` und sind in `test-abgleich.mjs` festgehalten:

- Denselben Eintrag geändert: die spätere Änderung gilt.
- Bei der Stilluhr (nur noch in 1.3) beide „Fertig“ getippt: ein Eintrag, das erste „Fertig“ gilt. Hatte den Eintrag vorher schon jemand gelöscht oder die Uhr verworfen, gibt es trotzdem einen.
- Gelöscht wird nur, was man gesehen hat: Hat ein anderer den Eintrag inzwischen geändert, bleibt er stehen.
- Gelöscht und gleich „Rückgängig“ ändert nichts an dem, was ein anderer inzwischen geändert hat.

## Wo liegen die Daten?

Auf dem iPhone, im Speicher der Web-App. Nur mit Familien-Code zusätzlich auf dem Familien-Server.

- Das Symbol nicht vom Home-Bildschirm löschen: Dann löscht iOS auch die Einträge.
- Sicherung: Einstellungen → „Sicherung erstellen“ legt eine Datei ab, zum Beispiel in „Dateien“ (iCloud Drive).
- „Sicherung einlesen“ holt fehlende Einträge zurück und löscht nichts.

## Aufbau

- `docs/` – die App selbst (GitHub Pages zeigt diesen Ordner)
  - `logic.js` rechnet und speichert, `app.js` ist die Oberfläche, `sw.js` sorgt für Offline-Betrieb und Updates
  - `abgleich.js` gleicht mit dem Familien-Server ab, `qr.js` zeichnet QR-Codes, `auswertung.*` ist die Auswertungsseite
  - `mitmachen.html` entsteht automatisch aus `index.html` (Ziel der Einladung), nie von Hand ändern
  - `anleitung.js` erkennt Handy und Browser und zeichnet die passende Anleitung mit Bildern (iPhone: Safari je iOS-Fassung, Chrome, andere; iPad; Android: Chrome, Samsung, andere). Ändert ein Hersteller seine Knöpfe, nur hier anpassen.
- `server/` – Familien-Server (Node mit eingebautem SQLite, keine fremden Pakete)
  - `server.mjs` – Dienst und Befehle: `familie "Name"`, `familien`, `namen <Nr> "Mama, Papa, Oma"`, `codes-neu <Nr>`, `zurueckholen <Datei>`
  - `Dockerfile`, `compose.yaml` – so läuft er auf dem Server. Der Ordner `daten` muss dem Dienst gehören (Befehl steht in `compose.yaml`).
  - Kommt in `logic.js` eine neue Art von Einträgen dazu (`SCHEMA`), zuerst den Server neu bauen, dann die App hochladen. `aktualisieren.sh` prüft das.
  - `daten/schluessel` (entsteht beim ersten Start, nie im Repo): ohne ihn gelten die Codes nicht mehr. Dann `codes-neu` ausführen und neu einladen; die Einträge bleiben erhalten.
- `werkzeuge/` – Tests und Helfer
  - `test-logik.mjs` – Rechen- und Speicher-Tests
  - `test-sw.mjs` – Offline-Helfer: mehrere Fassungen, Wechsel mitten im Laden, gelöschte Speicher
  - `test-abgleich.mjs` – gemeinsames Tagebuch: mehrere simulierte Handys, schlechtes Netz, falsche Uhren
  - `test-e2e.mjs` – spielt die App in einem unsichtbaren Chrome durch (echte Tipps, verstellbare Uhr, Update, Offline)
  - `version.mjs` – stempelt die Fassung in alle Dateien und die Prüfsummen in `sw.js`
  - `lieferung-pruefen.mjs` – prüft, ob online genau diese Dateien ausgeliefert werden
  - `online-pruefen.mjs` – probiert eine Adresse im echten Browser aus: laden, speichern, ohne Netz neu starten
  - `einladung.mjs` – baut ein Blatt mit den beiden QR-Codes einer Familie (landet in `vorschau/`, nie im Repo)
  - `server.mjs` – kleiner Testserver, `symbole.mjs` – zeichnet die App-Symbole
- `aktualisieren.sh` – alles in einem: testen, stempeln, zu GitHub hochladen, beide Adressen online nachprüfen
- `vercel.json`, `.vercelignore` – Vercel zeigt nur den Ordner `docs/` und holt sich jede neue Fassung selbst von GitHub

## Ändern

Dateien in `docs/` bearbeiten, dann:

    ./aktualisieren.sh "Was geändert wurde"

Wichtig: Nach jeder Änderung muss `version.mjs` laufen (macht das Skript). Die App startet nur, wenn Seite, Aussehen und Programm dieselbe Fassung tragen.

Regeln für Tests:

- Eine Prüfung, die nicht laufen kann (Programm fehlt, alte Fassung nicht gefunden), ist fehlgeschlagen, nie „übersprungen“. Bis 1.3.2 war der QR-Code in der App kaputt, obwohl der Test „bestanden“ meldete: Er hatte kein Lesegerät und prüfte deshalb nichts.
- Die Tests laufen in Chrome. Was nur das iPhone macht (Weichzeichner hinter der Uhr, Autokorrektur, Farbe hinter der Uhr bei hell/dunkel, Teilen-Fenster), vor größeren Änderungen zusätzlich im iPhone-Simulator ansehen.
- Nach jeder Änderung am Aussehen die Bildschirme selbst ansehen, auch gerollt, quer, dunkel und mit großer Schrift. Vor 1.3.6 verdeckte die Kopfzeile zwei Beschriftungen, obwohl alle Prüfungen bestanden waren.
- Jedes Fenster mit Textfeld im iPhone-Simulator auch mit offener Tastatur ansehen, hochkant und quer: Über ihr liegt eine Leiste, und was darunter liegt, reagiert nicht. Bis 1.3.6 traf das „Verbinden“ nach dem Eintippen des Familien-Codes, bis 1.3.7 quer das „Speichern“ bei Pre-Milch.
- Die installierte App im iPhone-Simulator auch drehen: quer und zurück, einmal hochkant und einmal schon quer gestartet. iOS verschiebt die Seite dabei um die Höhe der Statusleiste (`keepTop` in `docs/abgleich.js` rückt sie zurück). In Safari und in Chrome passiert das nicht.
- Große Schrift: Chrome auf Android vergrößert damit die ganze Seite (aus 360 px Breite werden 277 bei 130 % und 240 bei 150 %), „Seitenzoom“ am iPhone genauso. Diese Größen stehen als `GROSS` in `test-e2e.mjs`.
- `test-e2e.mjs "Namensteil"` spielt einzelne Tests, `--teil=3/20` einen von 20 Teilen (`aktualisieren.sh` startet alle 20 zugleich, gut eine Minute).

Eine neue Fassung lädt das iPhone im Hintergrund, prüft sie vollständig und zeigt sie beim nächsten Öffnen. Die Einträge bleiben dabei erhalten.

Die Adresse der App und der Speichername (`stillen.daten.v1`) dürfen sich nie ändern, sonst wäre der Speicher leer. Deshalb heißen beide Adressen weiter „stillen“ und bleiben bestehen, vor allem die bei Vercel. Der Name unter einem schon vorhandenen Symbol bleibt ebenfalls „Stillen“: iOS merkt ihn sich beim Hinzufügen, und das Symbol neu anzulegen würde die Einträge löschen.

## Selbst testen

    TZ=Europe/Berlin node werkzeuge/test-logik.mjs
    node werkzeuge/test-sw.mjs
    TZ=Europe/Berlin node werkzeuge/test-abgleich.mjs
    node werkzeuge/test-e2e.mjs
    node werkzeuge/version.mjs docs && node werkzeuge/server.mjs docs 3031 /stillen/

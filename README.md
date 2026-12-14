# Rechnungskonverter – lokal für unseren Verein

Wandelt normale PDF-Rechnungen, eingescannte Rechnungen und Fotos (JPG/PNG) **komplett lokal** in
**ZUGFeRD 2.x / Factur-X (Profil EN 16931)** und optional in **XRechnung 3.0** um – mit Kontrolle durch
einen Menschen vor jeder Konvertierung.

* Keine Cloud, keine externen APIs, keine KI-Dienste, keine Telemetrie.
* Die Anwendung läuft nur unter **http://127.0.0.1:8501** (nur dieser Rechner).
* Der Originalbeleg bleibt immer unverändert (schreibgeschützt in `uploads/`).
* Internet wird **nur einmal bei der Installation** benötigt (Download der Python-Pakete).

---

## 1. Installation (Windows 10/11, einmalig)

### Schritt 1 – Python installieren
1. https://www.python.org/downloads/windows/ öffnen und **Python 3.12** (64-bit) herunterladen.
2. Beim Installieren unbedingt **„Add python.exe to PATH“** anhaken.

### Schritt 2 – Tesseract OCR installieren (für gescannte Rechnungen)
1. Installationsprogramm von der Universitätsbibliothek Mannheim laden:
   https://github.com/UB-Mannheim/tesseract/wiki → `tesseract-ocr-w64-setup-….exe`
2. Bei **„Choose Components“ → „Additional language data“** den Eintrag **German** anhaken.
3. Standard-Installationsordner beibehalten (`C:\Program Files\Tesseract-OCR`). Die Anwendung findet
   Tesseract dort automatisch. Bei einem anderen Ordner den Pfad unter *Einstellungen* eintragen.

Ohne Tesseract funktionieren digitale PDFs trotzdem; nur Scans und Fotos können dann nicht gelesen werden.

### Schritt 3 – Anwendung installieren
1. Den Ordner `Rechnungskonverter` an einen festen Ort kopieren, z. B. `C:\Rechnungskonverter`
   (nicht in einen OneDrive-/Cloud-Ordner, damit keine Rechnungen synchronisiert werden).
2. Doppelklick auf **`install.bat`**. Das Skript legt eine eigene Python-Umgebung an, installiert alle
   Pakete und prüft am Ende automatisch alle Abhängigkeiten (Tesseract, Sprachpaket, Regelwerke,
   Validierungs-Selbsttest).

### Optional – veraPDF für die vollständige PDF/A-Prüfung
Die Anwendung prüft die PDF/A-3-Struktur selbst. Wer zusätzlich die offizielle Referenzprüfung möchte:
Java installieren, dann veraPDF von https://verapdf.org/software/ installieren (Standardordner
`C:\Program Files\veraPDF`). Die Anwendung erkennt veraPDF automatisch und nutzt es bei jeder Konvertierung.

---

## 2. Erste Inbetriebnahme
1. Doppelklick auf **`start.bat`**. Nach wenigen Sekunden öffnet sich der Browser mit der Anwendung.
   Das schwarze Fenster offen lassen – Schließen beendet die Anwendung.
2. **Einstellungen & Systemprüfung** öffnen und die **Vereinsdaten** eintragen (Name, Anschrift, ggf.
   Steuernummer und eigene IBAN). Diese werden als Rechnungsempfänger vorgeschlagen und helfen, den
   Lieferanten vom Verein zu unterscheiden.
3. Unten auf der Seite zeigt die Systemprüfung, ob Tesseract und das deutsche Sprachpaket gefunden wurden.
4. Zum Ausprobieren die Dateien aus dem Ordner `testrechnungen/` hochladen (alle Firmen sind erfunden).

---

## 3. Bedienung

| Schritt | Seite | Was passiert |
|---|---|---|
| 1 | **Rechnung hochladen** | PDF/JPG/PNG per Drag & Drop, einzeln oder mehrere. Doppelte Dateien werden sofort gemeldet. |
| 2 | **Rechnungen auslesen** | Zuerst PDF-Text; falls keiner vorhanden ist, automatisch Tesseract-OCR. Rohtext einsehbar, OCR erzwingbar. |
| 3 | **Rechnungen prüfen** | Links das Original, rechts alle Felder zum Bearbeiten. Symbole: ✅ erkannt · ⚠️ unsicher · ❌ nicht erkannt · 🧮 berechnet · 📋 aus Vereinsdaten · ✏️ manuell. Darunter das Prüfergebnis. Erst nach dem Haken „Ich habe alle Angaben … verglichen“ und **Speichern** ist die Rechnung freigegeben. |
| 4 | **ZUGFeRD erstellen** | Pflichtfelder werden geprüft. Fehlt etwas, stoppt die Konvertierung mit einer Liste. Sonst entsteht ein PDF/A-3, das gegen XML-Schema, EN-16931-Regeln und PDF/A-Struktur geprüft wird. |
| 5 | **XRechnung erstellen** | Optional, mit zusätzlichen XRechnung-Pflichtangaben und KoSIT-Regeln. |
| 6 | **Export herunterladen** | Excel, CSV (Semikolon, Excel-tauglich), JSON sowie die einzelnen ZUGFeRD-/XRechnung-Dateien. |
| 7 | **Rechnungsarchiv** | Übersicht, Dublettenhinweise, einzelne Rechnung oder **alle Daten löschen**. |

### Häufige Meldungen
* **„USt-IdNr. oder Steuernummer fehlt“** – EN 16931 verlangt bei Umsatzsteuer eine Steuerkennung des
  Lieferanten. Bitte vom Beleg abschreiben.
* **„Ohne USt-IdNr. … Kreditor-Nr.“** (Regel BR-CO-26) – Hat der Lieferant nur eine Steuernummer
  (z. B. Kleinunternehmer), verlangt die Norm eine Kennung des Lieferanten. Tragt dafür die
  Lieferanten-/Kreditorennummer ein, unter der ihr den Lieferanten führt (z. B. aus easyVerein).
* **„Keine Rechnungspositionen“** – Wurden keine Einzelpositionen sicher erkannt, gibt es den Knopf
  **„Sammelposition je Steuersatz übernehmen“** (je Steuersatz eine Position „Leistung gemäß
  Originalrechnung“). Alternativ Positionen in der Tabelle selbst eintragen.
* **Kleinunternehmer (§ 19 UStG)** – wird automatisch erkannt (Kategorie E, Befreiungsgrund gesetzt).

### Was steckt in der ZUGFeRD-Datei?
* Jede Originalseite als Bild, oben ein grünes Band **„Technisch konvertierte Lieferantenrechnung – kein
  Originaldokument des Rechnungsstellers“**.
* `factur-x.xml` (EN 16931) mit einer Notiz, wann, von wem und aus welcher Datei (inkl. SHA-256) konvertiert wurde.
* Der **unveränderte Originalbeleg** als weiterer Anhang.
* Es wird **keine Signatur** und keine Identität des Lieferanten vorgetäuscht.

---

## 4. Datenschutz und Speicherorte
Alles liegt im Anwendungsordner:

```
Rechnungskonverter/
  uploads/     Originalbelege (unverändert, schreibgeschützt)
  processed/   erzeugte ZUGFeRD-PDFs und XML-Dateien je Rechnung
  exports/     Excel-/CSV-/JSON-Exporte
  database/    SQLite-Datenbank (rechnungen.sqlite)
  logs/        Protokoll (rechnungskonverter.log)
  config/      Vereinsdaten (verein.json)
```

* Netzwerk: Streamlit ist in `.streamlit/config.toml` und `start.bat` auf `127.0.0.1` festgelegt,
  Nutzungsstatistiken sind abgeschaltet. Andere Rechner im Netz können nicht zugreifen.
* **Alles löschen**: *Rechnungsarchiv → Alle gespeicherten Rechnungen löschen* (Bestätigung mit „LÖSCHEN“).
* Datensicherung: einfach den ganzen Ordner sichern (z. B. auf einen verschlüsselten USB-Stick).

## 5. Wichtige Hinweise (bitte lesen)
* **Rechtlicher Status:** Eine nachträglich vom Empfänger konvertierte Datei ist **keine E-Rechnung im
  Sinne von § 14 UStG** des Lieferanten, sondern eine strukturierte Arbeitskopie. Maßgeblich für
  Vorsteuerabzug und Aufbewahrung (GoBD, in der Regel 8 bzw. 10 Jahre) bleibt der Originalbeleg.
  Im Zweifel mit Steuerberatung abstimmen.
* **easyVerein:** Bitte zuerst mit einer Testdatei ausprobieren, ob easyVerein die Daten aus der
  konvertierten ZUGFeRD-Datei übernimmt. Technische Gültigkeit garantiert nicht, dass easyVerein sie annimmt.
* **Erkennung:** Die Auslesung ist regelbasiert (keine KI). Kopfdaten und Summen werden bei sauberen
  Rechnungen gut erkannt, Einzelpositionen nur, wenn sie rechnerisch exakt zur Nettosumme passen.
  Deshalb ist die Prüfung durch einen Menschen Pflicht.

## 6. Web-Version im Browser (GitHub Pages)

**Link:** https://heisol.github.io/dhc-rechnungskonverter/

Die Web-Version läuft **vollständig im Browser** des Nutzers: Auslesen, Texterkennung (Tesseract),
Prüfung nach den offiziellen Regelwerken (EN 16931, XRechnung) und Erzeugung der ZUGFeRD-Datei.
Es gibt keinen Server, der Rechnungen sieht. GitHub liefert nur die Programmdateien aus; Rechnungen
werden weder hochgeladen noch gespeichert. Nach dem Schließen des Tabs sind sie weg.

* Bedienung: Rechnung auf die Seite ziehen → Rechnungssteller, Rechnungsempfänger und übrige Angaben prüfen →
  Haken setzen → **Neues Dokument erzeugen** → herunterladen.
* Ergebnis: ein **neues, auslesbares PDF** (echter Text, PDF/A-3) mit allen Rechnungsdaten, danach die Originalseiten
  als Abbild; eingebettet sind die E-Rechnung (ZUGFeRD/EN 16931) und der unveränderte Originalbeleg.
* Keine Vereinsdaten nötig: Rechnungssteller und -empfänger werden direkt aus dem Beleg erkannt.
* Auch E-Rechnungen werden eingelesen – exakt, ohne Texterkennung: ZUGFeRD/Factur-X-PDFs (eingebettetes XML)
  sowie XRechnung-/E-Rechnungs-XML in CII- und UBL-Syntax (auch Gutschriften).
* Die Testdateien `testrechnungen/11_*.xml` und `12_*.xml` stammen aus den Testdaten der KoSIT (Apache 2.0).
* Beim ersten Scan lädt die Seite einmalig die Texterkennung (ca. 5 MB) – von GitHub, nicht von Dritten.
* Ein Passwort ist nicht nötig: Wer den Link öffnet, verarbeitet nur seine eigenen Dateien auf seinem Gerät.

**Technik:** Quellcode in `web/` (Vite, pdf.js, pdf-lib, tesseract.js, SaxonJS, xmllint-wasm).
Bei jedem Push auf `main` baut GitHub Actions die Seite, führt die Tests aus (`web/test/run.mjs`) und
veröffentlicht sie (`.github/workflows/pages.yml`). Lokal: `cd web && npm install && npm run dev`.

## 7. Für Technikinteressierte
* `python tests/make_test_invoices.py` – erzeugt die Testrechnungen neu.
* `python tests/test_pipeline.py` – End-to-End-Test aller Testfälle (Auslesen, Prüfen, ZUGFeRD,
  XRechnung, Validierung) in einem temporären Ordner.
* `python tools/check_system.py` – Systemprüfung wie bei der Installation.
* Entscheidungen und Abweichungen vom ursprünglichen Auftrag: siehe `ENTSCHEIDUNGEN.md`.

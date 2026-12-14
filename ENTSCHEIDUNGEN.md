# Technische Entscheidungen und Prüfbericht zum Auftrag

Stand: 14.12.2026

## A. Kritische Prüfung des ursprünglichen Prompts

| # | Punkt im Auftrag | Problem | Umsetzung |
|---|---|---|---|
| 1 | Liste der zu erkennenden Felder | Für EN 16931 fehlen Pflichtangaben: Steuerkennung des Lieferanten (USt-IdNr./Steuernummer), Ländercode, Währung; für XRechnung zusätzlich Käuferreferenz, Telefon, E-Mail, Zahlungsart. | Felder ergänzt, inkl. Lieferanten-/Kreditorennummer (BT-29) für Lieferanten ohne USt-IdNr. (Regel BR-CO-26). |
| 2 | „Rechnungsempfänger vorhanden“ | Kleinbetragsrechnungen (≤ 250 €) haben oft keinen Empfänger, EN 16931 verlangt ihn aber. | Vereinsdaten aus den Einstellungen werden als Empfänger vorgeschlagen (📋) und müssen bestätigt werden. |
| 3 | Steuersätze 19 %/7 % | Kleinunternehmer (§ 19 UStG), steuerfreie Leistungen und § 13b fehlen. | Steuerkategorien S, Z, E, AE, O mit Befreiungsgrund; § 19 wird automatisch erkannt. |
| 4 | „Rechnungspositionen erkennen“ + „niemals erfinden“ | Ohne KI sind Positionen nicht zuverlässig lesbar. | Positionen werden nur übernommen, wenn Menge × Preis = Betrag und die Summe exakt zur Nettosumme passt. Sonst optional eine **ausdrücklich zu bestätigende** Sammelposition je Steuersatz. |
| 5 | „PDF/A-3 erzeugen“ aus beliebigen Lieferanten-PDFs | Lieferanten-PDFs erfüllen PDF/A meist nicht (Schriften, Transparenz). Eine saubere Konvertierung bräuchte Ghostscript (Zusatzinstallation, AGPL). | Neues PDF/A-3b: Seiten als Bild + Kennzeichnungsband, sRGB-OutputIntent, XMP mit Factur-X-Schema, XML-Anhang (Alternative), Original als Anhang (Supplement). Nachteil: Seiten sind im PDF nicht durchsuchbar; die Daten stehen vollständig im XML. |
| 6 | „Geschäftsregeln validieren“ | Offizielle Schematron-Regeln brauchen XSLT 2.0, das lxml nicht kann; die factur-x-Bibliothek nutzt dafür einen externen Saxon-Server (= Netzwerk!). | Saxon-HE lokal über `saxonche` (pip, ohne Java). Factur-X-EN16931-Regeln (FNFE-MPE, BSD) und XRechnung-Regeln (KoSIT, Apache 2.0) liegen in `resources/`. |
| 7 | „Erzeugte PDF technisch prüfen“ | Vollständige PDF/A-Validierung gibt es nur mit veraPDF (Java). | Eigene Strukturprüfung (XMP-Kennung, OutputIntent, Anhänge, AFRelationship, Schriften, Transparenz, Verschlüsselung, Datei-ID) + Rücklesen des eingebetteten XML; veraPDF wird automatisch genutzt, wenn installiert. |
| 8 | XRechnung | Für Eingangsrechnungen fachlich unüblich; Pflichtangaben (Leitweg-ID/Käuferreferenz, Kontakt des Lieferanten) fehlen auf Papierrechnungen fast immer. | Optional; blockiert mit klarer Liste der fehlenden Angaben. Originalbeleg wird auf Wunsch eingebettet. |
| 9 | Keine Telemetrie | Streamlit sendet standardmäßig Nutzungsstatistiken. | `gatherUsageStats = false`, Bindung an `127.0.0.1`, `headless`-Modus ohne E-Mail-Abfrage. |
| 10 | „Möglichkeit zur vollständigen Löschung“ | Kollidiert mit GoBD-Aufbewahrungspflicht, wenn die App als Archiv verstanden wird. | Die App ist ausdrücklich **kein** revisionssicheres Archiv; Löschen betrifft nur ihre Arbeitskopien. Hinweis in Oberfläche und README. |
| 11 | Hinweis „Claude lokal integrieren“ | Claude lässt sich nicht lokal/offline betreiben. | Für eine spätere KI-gestützte Erkennung kämen nur offene, lokal laufende Modelle (z. B. über Ollama) in Frage. |
| 12 | Rechtliche Einordnung | Eine vom Empfänger erzeugte Datei ist keine E-Rechnung i. S. d. § 14 UStG. | Kennzeichnung im XML (Notiz BT-22) und sichtbar im PDF; Original bleibt maßgeblich. |

## B. Bibliotheken
* **PyMuPDF** – Rendern der Seiten (Vorschau, OCR, PDF/A-Bildseiten), eingebettete E-Rechnungen erkennen.
* **pdfplumber** – Textextraktion digitaler PDFs.
* **Tesseract + pytesseract** – OCR; vorher automatische Schräglagenkorrektur, Zeilenaufbau über Spalten hinweg.
* **lxml** – CII-XML erzeugen, XSD-Prüfung.
* **saxonche (Saxon-HE 12)** – XSLT-2.0-Schematronprüfung, lokal.
* **factur-x** (Akretion, BSD) – XMP-Metadaten und Einbettung nach Factur-X/ZUGFeRD-Vorgaben.
* **pikepdf** – OutputIntent/ICC-Profil, Strukturprüfung.
* **python-stdnum** – IBAN-Prüfziffer (inkl. OCR-Korrektur O→0, I→1 nur bei gültiger Prüfziffer).
* **SQLite** – lokale Datenbank, **openpyxl** – Excel-Export.

`tools/compile_schematron.py` übersetzt die XRechnung-Schematron-Quellen nach XSLT 2.0 (nur für Updates
der Regelwerke nötig; die übersetzte Datei liegt bei).

## C. Testergebnis (tests/test_pipeline.py)

| Testfall | Auslesen | Ergebnis |
|---|---|---|
| Normale PDF-Rechnung, 19 % | PDF-Text | ZUGFeRD + XRechnung valide |
| Eingescannte PDF (schief, verrauscht), 19 % | OCR | ZUGFeRD + XRechnung valide |
| Foto (PNG), 19 % | OCR | ZUGFeRD + XRechnung valide |
| Rechnung mit 7 % | PDF-Text | ZUGFeRD + XRechnung valide |
| Mehrere Steuersätze (7 % + 19 %) | PDF-Text | Positionen den Sätzen eindeutig zugeordnet, valide |
| Unvollständige Rechnung (ohne Nr., ohne Steuerkennung) | PDF-Text | Konvertierung korrekt gestoppt, fehlende Angaben gelistet |
| Rechnung ohne lesbaren Text | OCR → kein Text | korrekt gestoppt, alle Pflichtfelder als fehlend markiert |
| Kleinunternehmer § 19 UStG | PDF-Text | stoppt zunächst (BR-CO-26), nach Eintrag der Kreditor-Nr. valide |

Validiert wurde jeweils: XML-Schema Factur-X/ZUGFeRD-Profil EN16931, Schematron EN 16931/Factur-X,
XRechnung-Schematron 3.0 (KoSIT), PDF/A-3-Struktur und Rücklesen des eingebetteten XML.
Eine Prüfung mit veraPDF bzw. dem KoSIT-Validator war in der Entwicklungsumgebung nicht möglich
(kein Zugriff) und sollte einmalig auf dem Vereinsrechner nachgeholt werden.

## D. Offene Punkte
1. Praxistest in easyVerein mit einer erzeugten Datei.
2. Optional veraPDF installieren und eine Datei vollständig prüfen.
3. Erst danach: Stapelverarbeitung vieler Rechnungen (Grundlage ist vorhanden: Mehrfach-Upload und „Alle auslesen“).

## E. Web-Version (Dezember 2026)
* Wunsch: per Link nutzbar, ohne Datenbank. Statt eines Servers (z. B. Render) läuft die Web-Version
  komplett im Browser auf GitHub Pages – so verlassen Rechnungen das Gerät nie (kein AVV nötig).
* Die Kernlogik wurde nach JavaScript portiert (`web/src`); Ergebnisse sind auf allen Testrechnungen
  identisch mit der Python-Version.
* Regelprüfung im Browser: offizielle Schematron-Regelwerke, mit `xslt3` (npm) nach SEF kompiliert und mit
  dem npm-Paket `saxon-js` ausgeführt (für den Browser gebündelt). XSD-Prüfung mit `xmllint-wasm`.
* Alle Laufzeitdateien (Texterkennung, Regeln, Worker) werden von der eigenen Seite geladen;
  im Test gab es keine einzige Anfrage an fremde Server.
* Browser-Test (Chromium): digitale Rechnung mit zwei Steuersätzen und gescannte Rechnung (OCR im Browser)
  → ZUGFeRD erzeugt; unabhängige Prüfung der heruntergeladenen Dateien mit der Python-Validierung:
  XML-Schema, EN-16931-Regeln und PDF/A-3-Struktur bestanden.

## F. Überarbeitung Web-Version (14.12.2026)
* Keine Vereinsdaten mehr nötig: Rechnungssteller/Versender und Rechnungsempfänger werden direkt aus dem Beleg
  erkannt (Absenderzeile, Briefkopf, beschrifteter Empfänger, Fußzeile). Getestet mit 7 Layouts.
* Ergebnis ist ein **neues, auslesbares PDF/A-3**: Rechnungsdaten als echter Text (eingebettete Schrift DejaVu),
  danach die Originalseiten als Abbild; eingebettet sind ZUGFeRD-XML (EN 16931) und der unveränderte Originalbeleg.
* Oberfläche reduziert: Steller, Empfänger, Rechnung, Positionen, Zahlung; Selteneres unter „Weitere Angaben“
  (öffnet sich automatisch, wenn dort etwas fehlt); XRechnung/Excel/CSV/JSON unter „Weitere Formate“.
* Drag & Drop funktioniert auf der ganzen Seite.
* Die lokale Windows-Version (Python) nutzt weiterhin die Vereinsdaten und erzeugt noch Bildseiten.

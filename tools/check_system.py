"""Prüft, ob alle benötigten Komponenten vorhanden sind (wird von install.bat aufgerufen)."""
import importlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

OK, WARN, ERR = "[OK]     ", "[HINWEIS]", "[FEHLER] "
problems = 0

for mod, name in [("streamlit", "Streamlit"), ("fitz", "PyMuPDF"), ("pdfplumber", "pdfplumber"),
                  ("pytesseract", "pytesseract"), ("lxml", "lxml"), ("pikepdf", "pikepdf"),
                  ("facturx", "factur-x"), ("saxonche", "Saxon-HE"), ("openpyxl", "openpyxl"), ("stdnum", "python-stdnum")]:
    try:
        importlib.import_module(mod)
        print(OK, name)
    except Exception as exc:
        problems += 1
        print(ERR, name, "fehlt:", exc)

from rk.config import RESOURCES  # noqa: E402

for f in ["facturx-en16931/Factur-X_EN16931.xsd", "facturx-en16931/FACTUR-X_EN16931.xslt",
          "xrechnung/XRechnung-CII-validation.xsl"]:
    if (RESOURCES / f).exists():
        print(OK, "Regelwerk", f)
    else:
        problems += 1
        print(ERR, "Regelwerk fehlt:", f)

try:
    from rk.extract import configure_tesseract, tesseract_languages
    from rk.config import load_config

    p = configure_tesseract(load_config().get("tesseract_pfad", ""))
    if p:
        langs = tesseract_languages()
        print(OK, "Tesseract OCR:", p)
        if "deu" in langs:
            print(OK, "Deutsches Sprachpaket fuer Tesseract")
        else:
            print(WARN, "Deutsches Sprachpaket (deu) fehlt. Tesseract neu installieren und 'German' auswaehlen.")
    else:
        print(WARN, "Tesseract OCR nicht gefunden. Gescannte Rechnungen koennen erst nach der Installation gelesen werden.")
        print("          Download: https://github.com/UB-Mannheim/tesseract/wiki (bei der Installation 'German' auswaehlen)")
except Exception as exc:
    print(WARN, "Tesseract-Pruefung nicht moeglich:", exc)

try:
    from rk.validate import validate_cii

    sample = (Path(__file__).resolve().parent / "selftest_invoice.xml").read_bytes()
    res = validate_cii(sample)
    if all(r.ok for r in res):
        print(OK, "Lokale E-Rechnungs-Validierung funktioniert")
    else:
        problems += 1
        print(ERR, "Selbsttest der Validierung fehlgeschlagen:", [f.text for r in res for f in r.errors][:3])
except Exception as exc:
    problems += 1
    print(ERR, "Selbsttest der Validierung nicht moeglich:", exc)

print()
print("Alles bereit." if problems == 0 else f"{problems} Problem(e) gefunden - siehe oben.")
sys.exit(1 if problems else 0)

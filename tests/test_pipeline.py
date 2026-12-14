"""End-to-End-Test: alle Testrechnungen auslesen, prüfen, konvertieren und validieren.

Aufruf (im Projektordner):  python tests/test_pipeline.py
Läuft in einem temporären Datenordner, die echten Vereinsdaten bleiben unberührt.
"""
from __future__ import annotations

import os
import sys
import tempfile
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
os.environ["RK_DATA_DIR"] = tempfile.mkdtemp(prefix="rk_test_")
sys.path.insert(0, str(ROOT))

from rk import checks, storage  # noqa: E402
from rk.parse import build_summary_lines  # noqa: E402
from rk.pipeline import convert_xrechnung, convert_zugferd, read_invoice  # noqa: E402

CFG = {"verein_name": "Musterverein Sport e. V.", "verein_strasse": "Vereinsweg 1", "verein_plz": "50667",
       "verein_ort": "Köln", "ocr_sprache": "deu+eng", "ocr_mindest_konfidenz": 70}

# Erwartung je Testfall: (ZUGFeRD möglich?, erwartete Bruttosumme, erwartete Steuersätze)
EXPECT = {
    "01_normal_19prozent.pdf": (True, "985.32", {"19"}),
    "02_gescannt_19prozent.pdf": (True, "285.60", {"19"}),
    "02b_foto_rechnung.png": (True, "285.60", {"19"}),
    "03_ermaessigt_7prozent.pdf": (True, "636.65", {"7"}),
    "04_mehrere_steuersaetze.pdf": (True, "1601.20", {"19", "7"}),
    "05_unvollstaendig.pdf": (False, "533.72", {"19"}),
    "06_ohne_lesbaren_text.pdf": (False, "", set()),
    "07_kleinunternehmer.pdf": (True, "200.00", {"0"}),
}


def main() -> int:
    failures = 0
    rows = []
    for name, (should_convert, gross, rates) in EXPECT.items():
        data = (ROOT / "testrechnungen" / name).read_bytes()
        rec = storage.store_upload(name, data)
        rec.update(storage.get(rec["id"]))
        inv, info = read_invoice(data, CFG)
        got_rates = {b["rate"] for b in inv["tax_breakdown"]}
        ok_read = inv["gross_total"] == gross and got_rates == rates
        if name.startswith("07"):
            inv["seller_id"] = "K-1001"  # simuliert: Nutzer trägt die Kreditorennummer ein (BR-CO-26)
        if not inv["lines"] and inv["tax_breakdown"]:
            inv["lines"] = build_summary_lines(inv)  # entspricht der Bestätigung durch den Nutzer
        res = convert_zugferd(rec, inv, data)
        ok_conv = res.ok == should_convert
        blocked = [i.text for i in checks.blocking(res.issues)]
        val = "; ".join(f"{v.name}: {'OK' if v.ok else 'FEHLER'}{' (übersprungen)' if v.skipped else ''}"
                        for v in res.validations)
        xr_note = ""
        if res.ok:
            inv_x = dict(inv, buyer_reference="TEST-REF-1", seller_phone=inv["seller_phone"] or "0000",
                         seller_email=inv["seller_email"] or "test@example.org",
                         payment_means=inv["payment_means"] or "ZZZ")
            xr = convert_xrechnung(rec, inv_x, data)
            xr_note = "XRechnung OK" if xr.ok else "XRechnung FEHLER: " + "; ".join(
                f.rule + " " + f.text[:80] for v in xr.validations for f in v.errors)
            if not xr.ok:
                failures += 1
        status = "OK " if ok_read and ok_conv else "FEHLER"
        if status != "OK ":
            failures += 1
        rows.append(f"[{status}] {name:32s} Methode={info['method']:8s} Brutto={inv['gross_total'] or '-':>8s} "
                    f"Sätze={sorted(got_rates)} ZUGFeRD={'erzeugt' if res.ok else 'gestoppt'}")
        if blocked:
            rows.append("         gestoppt wegen: " + " | ".join(blocked[:4]))
        if val:
            rows.append("         Validierung: " + val)
        for v in res.validations:
            for f in v.errors[:5]:
                rows.append(f"           - {f.rule}: {f.text[:160]}")
        if xr_note:
            rows.append("         " + xr_note)
    print("\n".join(rows))
    print(f"\nErgebnis: {'ALLE TESTS BESTANDEN' if failures == 0 else f'{failures} Fehler'}")
    print("Ausgaben in:", os.environ["RK_DATA_DIR"])
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

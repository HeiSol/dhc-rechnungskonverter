"""Erzeugt fiktive Testrechnungen in testrechnungen/ (alle Firmen und Daten sind erfunden)."""
from __future__ import annotations

import io
import random
import sys
from pathlib import Path

from PIL import Image, ImageFilter
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent.parent / "testrechnungen"
OUT.mkdir(exist_ok=True)

VEREIN = ["Musterverein Sport e. V.", "Vereinsweg 1", "50667 Köln"]


def de(v: float) -> str:
    s = f"{v:,.2f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


def invoice_pdf(path, seller, nr, datum, leistung, faellig, positions, rates_text=None, footer=None,
                kleinunternehmer=False, include_number=True, include_taxid=True):
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setFont("Helvetica-Bold", 16)
    c.drawString(20 * mm, h - 25 * mm, seller["name"])
    c.setFont("Helvetica", 9)
    c.drawString(20 * mm, h - 31 * mm, f"{seller['street']} · {seller['zip']} {seller['city']}")
    c.setFont("Helvetica", 7)
    c.drawString(20 * mm, h - 48 * mm, f"{seller['name']} · {seller['street']} · {seller['zip']} {seller['city']}")
    c.setFont("Helvetica", 10)
    for i, l in enumerate(VEREIN):
        c.drawString(20 * mm, h - (55 + i * 5) * mm, l)
    y = h - 95 * mm
    c.setFont("Helvetica-Bold", 14)
    c.drawString(20 * mm, y, "Rechnung")
    c.setFont("Helvetica", 10)
    info = []
    if include_number:
        info.append(("Rechnungsnummer:", nr))
    info += [("Rechnungsdatum:", datum)]
    if leistung:
        info.append(("Leistungsdatum:", leistung))
    for i, (a, b) in enumerate(info):
        c.drawString(120 * mm, h - (55 + i * 5) * mm, a)
        c.drawString(160 * mm, h - (55 + i * 5) * mm, b)
    y -= 12 * mm
    c.setFont("Helvetica-Bold", 9)
    c.drawString(20 * mm, y, "Pos.")
    c.drawString(32 * mm, y, "Bezeichnung")
    c.drawString(110 * mm, y, "Menge")
    c.drawString(130 * mm, y, "Einzelpreis")
    c.drawString(165 * mm, y, "Gesamt")
    c.setFont("Helvetica", 9)
    nets: dict[float, float] = {}
    for i, (desc, qty, unit, price, rate) in enumerate(positions, 1):
        y -= 6 * mm
        tot = round(qty * price, 2)
        nets[rate] = nets.get(rate, 0) + tot
        c.drawString(20 * mm, y, str(i))
        c.drawString(32 * mm, y, desc)
        q = f"{qty:g}".replace(".", ",")
        c.drawString(110 * mm, y, f"{q} {unit}")
        c.drawRightString(152 * mm, y, de(price) + " €")
        c.drawRightString(185 * mm, y, de(tot) + " €")
    y -= 10 * mm
    net = round(sum(nets.values()), 2)
    c.drawString(120 * mm, y, "Nettobetrag")
    c.drawRightString(185 * mm, y, de(net) + " €")
    tax_total = 0.0
    if not kleinunternehmer:
        for rate, base in sorted(nets.items(), reverse=True):
            y -= 5 * mm
            tax = round(base * rate / 100, 2)
            tax_total += tax
            c.drawString(120 * mm, y, f"zzgl. {rate:g} % USt auf {de(base)} €")
            c.drawRightString(185 * mm, y, de(tax) + " €")
    y -= 6 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(120 * mm, y, "Rechnungsbetrag")
    c.drawRightString(185 * mm, y, de(net + tax_total) + " €")
    c.setFont("Helvetica", 9)
    y -= 15 * mm
    if kleinunternehmer:
        c.drawString(20 * mm, y, "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.")
        y -= 5 * mm
    if faellig:
        c.drawString(20 * mm, y, f"Zahlbar ohne Abzug bis zum {faellig}.")
    c.setFont("Helvetica", 7.5)
    fl = footer or []
    base = [f"{seller['name']} | Tel. {seller['phone']} | {seller['email']}",
            f"Bank: Musterbank | IBAN: {seller['iban']} | BIC: {seller['bic']}"]
    if include_taxid:
        base.append(f"USt-IdNr.: {seller['vat']} | Steuernummer: {seller['taxno']}")
    for i, l in enumerate(base + fl):
        c.drawString(20 * mm, 25 * mm - i * 4 * mm, l)
    c.showPage()
    c.save()


SELLER_A = {"name": "Sporthandel Beispiel GmbH", "street": "Hauptstraße 12", "zip": "10115", "city": "Berlin",
            "phone": "030 1234567", "email": "rechnung@sporthandel-beispiel.de", "iban": "DE89 3704 0044 0532 0130 00",
            "bic": "COBADEFFXXX", "vat": "DE123456789", "taxno": "27/123/45678"}
SELLER_B = {"name": "Druckerei Musterdruck KG", "street": "Am Markt 3", "zip": "80331", "city": "München",
            "phone": "089 7654321", "email": "info@musterdruck.de", "iban": "DE02 1203 0000 0000 2020 51",
            "bic": "BYLADEM1001", "vat": "DE987654321", "taxno": "143/234/56789"}
SELLER_C = {"name": "Vereinsheim Catering GmbH", "street": "Lindenallee 7", "zip": "50667", "city": "Köln",
            "phone": "0221 555000", "email": "buchhaltung@catering-beispiel.de", "iban": "DE02 3004 0000 0123 4567 00",
            "bic": "COBADEFFXXX", "vat": "DE111222333", "taxno": "215/5678/1234"}
SELLER_D = {"name": "Trainerbüro Anna Beispiel", "street": "Gartenweg 5", "zip": "50999", "city": "Köln",
            "phone": "0170 1112223", "email": "anna@trainer-beispiel.de", "iban": "DE75 5121 0800 1245 1261 99",
            "bic": "SOGEDEFFXXX", "vat": "", "taxno": "217/123/45678"}


def rasterize(pdf_path: Path, out_pdf: Path, out_png: Path | None = None, blank=False):
    import fitz

    doc = fitz.open(pdf_path)
    pix = doc[0].get_pixmap(dpi=200)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples).convert("L")
    if blank:
        img = Image.new("L", img.size, 245)
        rnd = random.Random(1)
        for _ in range(6000):
            img.putpixel((rnd.randrange(img.width), rnd.randrange(img.height)), rnd.randrange(150, 230))
    else:
        img = img.rotate(0.6, expand=False, fillcolor=255).filter(ImageFilter.GaussianBlur(0.6))
        rnd = random.Random(2)
        for _ in range(4000):
            img.putpixel((rnd.randrange(img.width), rnd.randrange(img.height)), rnd.randrange(120, 220))
    if out_png:
        img.save(out_png)
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=70)
    out = fitz.open()
    page = out.new_page(width=595, height=842)
    page.insert_image(page.rect, stream=buf.getvalue())
    out.save(out_pdf)


def main():
    invoice_pdf(OUT / "01_normal_19prozent.pdf", SELLER_A, "RE-2026-0815", "03.11.2026", "28.10.2026", "17.11.2026", [
        ("Hockeyschläger Junior", 10, "Stk", 49.90, 19),
        ("Trainingsbälle (12er Pack)", 4, "Stk", 35.00, 19),
        ("Torwartschoner Größe M", 1, "Stk", 189.00, 19),
    ])
    invoice_pdf(OUT / "_vorlage_scan.pdf", SELLER_B, "2026-4711", "12.11.2026", "10.11.2026", "26.11.2026", [
        ("Flyer DIN A5, 4/4-farbig", 2000, "Stk", 0.08, 19),
        ("Plakate DIN A2", 25, "Stk", 3.20, 19),
    ])
    rasterize(OUT / "_vorlage_scan.pdf", OUT / "02_gescannt_19prozent.pdf", OUT / "02b_foto_rechnung.png")
    (OUT / "_vorlage_scan.pdf").unlink()
    invoice_pdf(OUT / "03_ermaessigt_7prozent.pdf", SELLER_B, "2026-4790", "20.11.2026", "18.11.2026", "04.12.2026", [
        ("Vereinszeitschrift Druck (Heft 4/2026)", 300, "Stk", 1.15, 7),
        ("Vereinschronik gebunden", 20, "Stk", 12.50, 7),
    ])
    invoice_pdf(OUT / "04_mehrere_steuersaetze.pdf", SELLER_C, "C-26-1103", "05.12.2026", "29.11.2026", "19.12.2026", [
        ("Buffet Jahresabschluss (Speisen)", 45, "Pers", 18.50, 7),
        ("Getränkepauschale", 45, "Pers", 9.00, 19),
        ("Servicepersonal", 6, "Std", 32.00, 19),
    ])
    invoice_pdf(OUT / "05_unvollstaendig.pdf", SELLER_A, "", "08.12.2026", "", "", [
        ("Vereinstrikots bedruckt", 15, "Stk", 29.90, 19),
    ], include_number=False, include_taxid=False)
    invoice_pdf(OUT / "_vorlage_leer.pdf", SELLER_A, "X", "01.01.2026", "", "", [("x", 1, "Stk", 1.0, 19)])
    rasterize(OUT / "_vorlage_leer.pdf", OUT / "06_ohne_lesbaren_text.pdf", blank=True)
    (OUT / "_vorlage_leer.pdf").unlink()
    invoice_pdf(OUT / "07_kleinunternehmer.pdf", SELLER_D, "AB-2026-12", "01.12.2026", "30.11.2026", "15.12.2026", [
        ("Trainerstunden Jugend U12", 8, "Std", 25.00, 0),
    ], kleinunternehmer=True)
    print("Testrechnungen erzeugt in", OUT)


def invoice_variant(path, variant):
    """Abweichende Layouts: Firmenkopf rechts ohne Absenderzeile bzw. beschrifteter Empfänger + Absender nur in Fußzeile."""
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setFont("Helvetica", 10)
    if variant == "kopf":
        for i, l in enumerate(["Elektro Funke OHG", "Industriestr. 44", "44137 Dortmund", "Tel. 0231 998877", "USt-IdNr. DE224466880"]):
            c.drawRightString(190 * mm, h - (20 + i * 5) * mm, l)
        for i, l in enumerate(["Hockeyclub Beispielstadt e. V.", "z. Hd. Kassenwart", "Sportplatzweg 3", "44225 Dortmund"]):
            c.drawString(20 * mm, h - (55 + i * 5) * mm, l)
        nr, datum, pos = "EF-77812", "02.12.2026", [("Flutlicht Wartung", 3, "Std", 68.00), ("Leuchtmittel LED 400W", 4, "Stk", 129.50)]
    else:
        c.drawString(20 * mm, h - 45 * mm, "Rechnungsempfänger:")
        for i, l in enumerate(["Hockeyclub Beispielstadt e. V.", "Sportplatzweg 3", "44225 Dortmund"]):
            c.drawString(20 * mm, h - (51 + i * 5) * mm, l)
        nr, datum, pos = "2026/1187", "09.12.2026", [("Platzpflege November", 1, "pauschal", 450.00)]
    c.setFont("Helvetica-Bold", 14)
    c.drawString(20 * mm, h - 90 * mm, "Rechnung")
    c.setFont("Helvetica", 10)
    c.drawString(120 * mm, h - 90 * mm, f"Rechnungsnummer: {nr}")
    c.drawString(120 * mm, h - 95 * mm, f"Rechnungsdatum: {datum}")
    y = h - 110 * mm
    net = 0
    for i, (d, q, u, p) in enumerate(pos, 1):
        t = round(q * p, 2); net += t
        c.drawString(20 * mm, y, f"{i}  {d}"); c.drawString(110 * mm, y, f"{q:g} {u}")
        c.drawRightString(152 * mm, y, de(p) + " €"); c.drawRightString(185 * mm, y, de(t) + " €"); y -= 6 * mm
    tax = round(net * 0.19, 2)
    for lab, val in (("Nettobetrag", net), ("zzgl. 19 % MwSt.", tax), ("Gesamtbetrag", net + tax)):
        y -= 5 * mm; c.drawString(120 * mm, y, lab); c.drawRightString(185 * mm, y, de(val) + " €")
    c.setFont("Helvetica", 7.5)
    if variant == "kopf":
        c.drawString(20 * mm, 20 * mm, "Bankverbindung: IBAN DE89 3704 0044 0532 0130 00 · Zahlbar innerhalb 14 Tagen ohne Abzug")
    else:
        c.drawString(20 * mm, 24 * mm, "Grünpflege Sommer GmbH · Wiesenweg 12 · 44309 Dortmund · Geschäftsführer: K. Sommer")
        c.drawString(20 * mm, 20 * mm, "USt-IdNr. DE335577991 · IBAN DE02 1203 0000 0000 2020 51")
    c.showPage(); c.save()


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--varianten":
    invoice_variant(OUT / "08_firmenkopf_ohne_absenderzeile.pdf", "kopf")
    invoice_variant(OUT / "09_empfaenger_beschriftet.pdf", "fuss")
    print("Varianten erzeugt")


if __name__ == "__main__" and len(sys.argv) == 1:
    main()
    invoice_variant(OUT / "08_firmenkopf_ohne_absenderzeile.pdf", "kopf")
    invoice_variant(OUT / "09_empfaenger_beschriftet.pdf", "fuss")

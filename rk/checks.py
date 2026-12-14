"""Plausibilitäts- und Pflichtfeldprüfungen vor der Konvertierung."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from stdnum import iban as std_iban

from .model import D, FIELDS, num_str, ST_CALC, ST_DEFAULT, ST_MISSING, ST_UNSURE, q2

TOL = Decimal("0.02")


@dataclass
class Issue:
    level: str  # "fehler" (blockiert) | "warnung" | "info"
    text: str
    field: str = ""


def _label(f):
    return FIELDS.get(f, (f, ""))[0]


def plausibility(inv: dict) -> list[Issue]:
    out: list[Issue] = []
    net, tax, gross = D(inv.get("net_total")), D(inv.get("tax_total")), D(inv.get("gross_total"))
    if net is not None and tax is not None and gross is not None:
        if abs(net + tax - gross) > TOL:
            out.append(Issue("fehler", f"Netto ({net}) + Umsatzsteuer ({tax}) = {net + tax}, ausgewiesen sind aber {gross} brutto.", "gross_total"))
    br = inv.get("tax_breakdown") or []
    rates = sorted({num_str(b.get("rate") or 0) for b in br})
    if len(rates) > 1:
        out.append(Issue("info", f"Mehrere Steuersätze erkannt: {', '.join(r + ' %' for r in rates)}."))
    if br and tax is not None:
        s = sum((D(b.get("amount")) or Decimal(0) for b in br), Decimal(0))
        if abs(s - tax) > TOL:
            out.append(Issue("fehler", f"Summe der Steuerbeträge je Satz ({s}) passt nicht zum Umsatzsteuerbetrag ({tax}).", "tax_total"))
    if br and net is not None:
        s = sum((D(b.get("basis")) or Decimal(0) for b in br), Decimal(0))
        if abs(s - net) > TOL:
            out.append(Issue("fehler", f"Summe der Bemessungsgrundlagen ({s}) passt nicht zum Nettobetrag ({net}).", "net_total"))
    for b in br:
        basis, amount, rate = D(b.get("basis")), D(b.get("amount")), D(b.get("rate") or 0)
        if basis is not None and amount is not None and (b.get("category") or "S") == "S":
            exp = q2(basis * rate / 100)
            if abs(exp - amount) > Decimal("0.01"):
                out.append(Issue("fehler", f"{rate} % von {basis} sind {exp}, ausgewiesen sind {amount}.", "tax_breakdown"))
    lines = inv.get("lines") or []
    if lines and net is not None:
        s = sum((D(l.get("net_amount")) or Decimal(0) for l in lines), Decimal(0))
        if abs(s - net) > Decimal("0.005"):
            out.append(Issue("fehler", f"Summe der Positionen ({s}) entspricht nicht dem Nettobetrag ({net}).", "lines"))
    for i, l in enumerate(lines, 1):
        qty, price, tot = D(l.get("quantity")), D(l.get("unit_price")), D(l.get("net_amount"))
        if None not in (qty, price, tot) and abs(q2(qty * price) - tot) > Decimal("0.01"):
            out.append(Issue("fehler", f"Position {i}: Menge × Preis ({q2(qty * price)}) ≠ Betrag ({tot}).", "lines"))
    # Daten
    try:
        idate = date.fromisoformat(inv["invoice_date"]) if inv.get("invoice_date") else None
    except ValueError:
        idate = None
        out.append(Issue("fehler", "Rechnungsdatum hat kein gültiges Format (JJJJ-MM-TT).", "invoice_date"))
    if idate and idate > date.today() + timedelta(days=1):
        out.append(Issue("warnung", "Rechnungsdatum liegt in der Zukunft.", "invoice_date"))
    if idate and inv.get("due_date"):
        try:
            if date.fromisoformat(inv["due_date"]) < idate:
                out.append(Issue("warnung", "Fälligkeitsdatum liegt vor dem Rechnungsdatum.", "due_date"))
        except ValueError:
            out.append(Issue("fehler", "Fälligkeitsdatum hat kein gültiges Format.", "due_date"))
    if inv.get("iban") and not std_iban.is_valid(inv["iban"].replace(" ", "")):
        out.append(Issue("fehler", "IBAN ist ungültig (Prüfziffer).", "iban"))
    # Status-Hinweise
    st = inv.get("status", {})
    for f, s in st.items():
        if f not in FIELDS or not inv.get(f):
            continue
        if s == ST_UNSURE:
            out.append(Issue("warnung", f"{_label(f)}: unsicher erkannt – bitte prüfen.", f))
        elif s == ST_CALC:
            out.append(Issue("info", f"{_label(f)}: rechnerisch ermittelt – bitte prüfen.", f))
        elif s == ST_DEFAULT:
            out.append(Issue("info", f"{_label(f)}: aus den Vereinsdaten vorbelegt – bitte prüfen.", f))
    return out


def required_zugferd(inv: dict) -> list[Issue]:
    """Pflichtangaben EN 16931 (Profil ZUGFeRD EN16931/Comfort)."""
    out = []
    for f in ("invoice_number", "invoice_date", "seller_name", "seller_country", "buyer_name", "currency"):
        if not (inv.get(f) or "").strip():
            out.append(Issue("fehler", f"Pflichtangabe fehlt: {_label(f)} ({FIELDS[f][1]}).", f))
    if inv.get("seller_country") and len(inv["seller_country"]) != 2:
        out.append(Issue("fehler", "Land des Rechnungsstellers als zweistelligen ISO-Code angeben (z. B. DE).", "seller_country"))
    if not inv.get("lines"):
        out.append(Issue("fehler", "Keine Rechnungspositionen vorhanden. Bitte Positionen erfassen oder die Sammelposition je Steuersatz bestätigen.", "lines"))
    for i, l in enumerate(inv.get("lines") or [], 1):
        for k, lab in (("description", "Beschreibung"), ("quantity", "Menge"), ("unit_price", "Einzelpreis"), ("net_amount", "Nettobetrag")):
            if D(l.get(k)) is None and k != "description" or (k == "description" and not (l.get(k) or "").strip()):
                out.append(Issue("fehler", f"Position {i}: {lab} fehlt.", "lines"))
        if (l.get("tax_category") or "S") == "S" and D(l.get("tax_rate")) in (None, Decimal(0)):
            out.append(Issue("fehler", f"Position {i}: Steuersatz fehlt.", "lines"))
    for f in ("net_total", "tax_total", "gross_total"):
        if D(inv.get(f)) is None:
            out.append(Issue("fehler", f"Pflichtangabe fehlt: {_label(f)}.", f))
    cats = {(l.get("tax_category") or "S") for l in inv.get("lines") or []}
    if "S" in cats or "Z" in cats or "E" in cats or "AE" in cats:
        if not (inv.get("seller_vat_id") or inv.get("seller_tax_number")):
            out.append(Issue("fehler", "USt-IdNr. oder Steuernummer des Rechnungsstellers fehlt (EN 16931 BR-S-02).", "seller_vat_id"))
    if not (inv.get("seller_vat_id") or inv.get("seller_id")):
        out.append(Issue("fehler", "Ohne USt-IdNr. des Rechnungsstellers verlangt EN 16931 (BR-CO-26) eine Kennung des Lieferanten: "
                                   "Bitte die Lieferanten-/Kreditorennummer eintragen, unter der der Verein diesen Lieferanten führt.", "seller_id"))
    if "AE" in cats and not inv.get("seller_vat_id"):
        out.append(Issue("fehler", "Bei § 13b UStG ist die USt-IdNr. des Rechnungsstellers erforderlich.", "seller_vat_id"))
    for b in inv.get("tax_breakdown") or []:
        if b.get("category") in ("E", "AE") and not (b.get("exemption_reason") or "").strip():
            out.append(Issue("fehler", "Für steuerbefreite Umsätze ist ein Befreiungsgrund anzugeben.", "tax_breakdown"))
    if inv.get("payment_means") == "58" and not inv.get("iban"):
        out.append(Issue("fehler", "Zahlungsart Überweisung gewählt, aber keine IBAN angegeben.", "iban"))
    return out


def required_xrechnung(inv: dict) -> list[Issue]:
    out = required_zugferd(inv)
    need = {
        "buyer_reference": "Käuferreferenz/Leitweg-ID (BR-DE-15)",
        "seller_city": "Ort des Rechnungsstellers (BR-DE-3)",
        "seller_zip": "PLZ des Rechnungsstellers (BR-DE-4)",
        "seller_phone": "Telefon des Rechnungsstellers (BR-DE-6)",
        "seller_email": "E-Mail des Rechnungsstellers (BR-DE-7)",
        "buyer_city": "Ort des Empfängers (BR-DE-8)",
        "buyer_zip": "PLZ des Empfängers (BR-DE-9)",
        "payment_means": "Zahlungsart (BR-DE-1)",
    }
    for f, txt in need.items():
        if not (inv.get(f) or "").strip():
            out.append(Issue("fehler", f"XRechnung-Pflichtangabe fehlt: {txt}.", f))
    if inv.get("payment_means") == "59":
        out.append(Issue("fehler", "SEPA-Lastschrift erfordert in der XRechnung Mandatsreferenz und Gläubiger-ID; bitte andere Zahlungsart wählen oder nur ZUGFeRD erzeugen.", "payment_means"))
    return out


def blocking(issues: list[Issue]) -> list[Issue]:
    return [i for i in issues if i.level == "fehler"]

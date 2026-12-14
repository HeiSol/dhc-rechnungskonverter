"""Datenmodell einer Rechnung (als einfaches Dict, gut für Streamlit/JSON)."""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

# Feldname -> (Bezeichnung, EN-16931-Begriff)
FIELDS = {
    "seller_name": ("Rechnungssteller", "BT-27"),
    "seller_id": ("Lieferantennummer im Verein (Kreditor-Nr.)", "BT-29"),
    "seller_street": ("Straße/Hausnr. Rechnungssteller", "BT-35"),
    "seller_zip": ("PLZ Rechnungssteller", "BT-38"),
    "seller_city": ("Ort Rechnungssteller", "BT-37"),
    "seller_country": ("Land Rechnungssteller (ISO, z. B. DE)", "BT-40"),
    "seller_vat_id": ("USt-IdNr. Rechnungssteller", "BT-31"),
    "seller_tax_number": ("Steuernummer Rechnungssteller", "BT-32"),
    "seller_contact": ("Ansprechpartner Rechnungssteller", "BT-41"),
    "seller_phone": ("Telefon Rechnungssteller", "BT-42"),
    "seller_email": ("E-Mail Rechnungssteller", "BT-43"),
    "buyer_name": ("Rechnungsempfänger", "BT-44"),
    "buyer_street": ("Straße/Hausnr. Empfänger", "BT-50"),
    "buyer_zip": ("PLZ Empfänger", "BT-53"),
    "buyer_city": ("Ort Empfänger", "BT-52"),
    "buyer_country": ("Land Empfänger", "BT-55"),
    "buyer_reference": ("Käuferreferenz / Leitweg-ID", "BT-10"),
    "invoice_number": ("Rechnungsnummer", "BT-1"),
    "invoice_date": ("Rechnungsdatum", "BT-2"),
    "delivery_date": ("Leistungsdatum", "BT-72"),
    "due_date": ("Fälligkeitsdatum", "BT-9"),
    "document_type": ("Belegart", "BT-3"),
    "currency": ("Währung", "BT-5"),
    "net_total": ("Nettobetrag", "BT-109"),
    "tax_total": ("Umsatzsteuerbetrag", "BT-110"),
    "gross_total": ("Bruttobetrag", "BT-112"),
    "paid_amount": ("Bereits gezahlt", "BT-113"),
    "iban": ("IBAN", "BT-84"),
    "bic": ("BIC", "BT-86"),
    "payment_means": ("Zahlungsart", "BT-81"),
    "payment_terms": ("Zahlungsbedingungen", "BT-20"),
}

DOCUMENT_TYPES = {"380": "Rechnung", "381": "Gutschrift", "384": "Rechnungskorrektur"}
PAYMENT_MEANS = {
    "58": "SEPA-Überweisung",
    "59": "SEPA-Lastschrift",
    "10": "Barzahlung",
    "54": "Kreditkarte",
    "ZZZ": "Sonstige (z. B. PayPal)",
}
TAX_CATEGORIES = {
    "S": "Umsatzsteuerpflichtig (Normal-/ermäßigter Satz)",
    "Z": "Nullsatz (0 %)",
    "E": "Steuerbefreit / Kleinunternehmer § 19 UStG",
    "AE": "Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)",
    "O": "Nicht steuerbar",
}

# Status je Feld
ST_FOUND = "erkannt"
ST_UNSURE = "unsicher"
ST_MISSING = "nicht erkannt"
ST_CALC = "berechnet"
ST_DEFAULT = "Vorgabe"
ST_MANUAL = "manuell"


def D(value) -> Decimal | None:
    """Wandelt deutsche/englische Zahlschreibweisen in Decimal um."""
    if value is None:
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)):
        return Decimal(str(value))
    s = str(value).strip().replace("€", "").replace("EUR", "").replace(" ", "").replace(" ", "")
    if not s:
        return None
    neg = s.startswith("-") or s.endswith("-")
    s = s.strip("-+")
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    elif s.count(".") > 1:
        s = s.replace(".", "")
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return -d if neg else d


def q2(d: Decimal | None) -> Decimal | None:
    return None if d is None else d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def num_str(d) -> str:
    """Decimal ohne Exponentenschreibweise und ohne überflüssige Nullen (10 -> '10', 2.50 -> '2.5')."""
    d = D(d)
    if d is None:
        return ""
    s = format(d.normalize(), "f")
    return s


def fmt(d) -> str:
    """Decimal -> '1234.56' (Speicherformat)."""
    d = D(d)
    return "" if d is None else str(q2(d))


def fmt_de(d) -> str:
    d = D(d)
    if d is None:
        return ""
    s = f"{q2(d):,.2f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


def empty_invoice() -> dict:
    inv = {k: "" for k in FIELDS}
    inv.update(
        {
            "seller_country": "",
            "buyer_country": "DE",
            "currency": "EUR",
            "document_type": "380",
            "payment_means": "",
            "lines": [],
            "tax_breakdown": [],
            "status": {},  # feld -> ST_*
            "lines_are_summary": False,
            "notes": [],
        }
    )
    return inv

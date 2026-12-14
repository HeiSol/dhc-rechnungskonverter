"""Regelbasierte Erkennung von Rechnungsangaben aus Text (deutsche Rechnungen).

Grundsatz: Es wird nichts erfunden. Nicht gefundene Angaben bleiben leer und
werden als "nicht erkannt" markiert. Rechnerisch abgeleitete Werte werden als
"berechnet" markiert, Vorgaben aus den Vereinsdaten als "Vorgabe".
"""
from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal

from stdnum import iban as std_iban

from .model import (
    num_str, D, ST_CALC, ST_DEFAULT, ST_FOUND, ST_MISSING, ST_UNSURE, empty_invoice, fmt, q2,
)

AMOUNT = r"-?\d{1,3}(?:[.\s]\d{3})*,\d{2}-?|-?\d+,\d{2}-?|-?\d{1,3}(?:,\d{3})*\.\d{2}"
AMOUNT_RE = re.compile(rf"(?<![\d,.])({AMOUNT})(?![\d])")
MONTHS = {
    "januar": 1, "jan": 1, "februar": 2, "feb": 2, "märz": 3, "maerz": 3, "mär": 3, "mrz": 3, "april": 4, "apr": 4,
    "mai": 5, "juni": 6, "jun": 6, "juli": 7, "jul": 7, "august": 8, "aug": 8, "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "okt": 10, "november": 11, "nov": 11, "dezember": 12, "dez": 12,
}
DATE_RE = re.compile(
    r"(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)"
    r"|(\d{4})-(\d{2})-(\d{2})"
    r"|(\d{1,2})\.?\s+(Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jan|Feb|Mär|Mrz|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Nov|Dez)\.?\s+(\d{4})",
    re.IGNORECASE,
)
COMPANY_RE = re.compile(
    r"\b(GmbH|AG|e\.\s?K\.|KG|OHG|UG|GbR|e\.\s?V\.|mbH|Inc\.|Ltd\.?|SE|eG|Partnerschaft|& Co\.?)\b"
)
ZIP_CITY_RE = re.compile(r"(?:(?:D|DE)[-\s])?\b(\d{5})\s+([A-ZÄÖÜ][\wÄÖÜäöüß.\- ]{1,40}?)\s*$")
STREET_RE = re.compile(
    r"^([A-ZÄÖÜ][\wÄÖÜäöüß.\- ]{2,50}?(?:str\.?|straße|strasse|weg|allee|platz|ring|gasse|damm|ufer|chaussee|markt|steig|pfad|hof|berg|feld|park)\s*\d+\s?[a-zA-Z]?(?:\s?[-/]\s?\d+[a-zA-Z]?)?)\s*$",
    re.IGNORECASE,
)
STREET_ANY_RE = re.compile(r"^([A-ZÄÖÜ][\wÄÖÜäöüß.\- ]{2,50}?\s\d{1,4}\s?[a-zA-Z]?)$")
VAT_RE = re.compile(r"\b(DE\s?\d{3}\s?\d{3}\s?\d{3}|ATU\d{8}|[A-Z]{2}[0-9A-Z]{8,12})\b")
TAXNO_RE = re.compile(r"(?:St(?:euer)?\.?\s?-?\s?Nr\.?|Steuernummer)\s*[:.]?\s*(\d{2,3}\s?/\s?\d{3,4}\s?/\s?\d{4,5}|\d{10,13})", re.I)
EMAIL_RE = re.compile(r"[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+")
PHONE_RE = re.compile(r"(?:Tel(?:efon)?\.?|Fon|Phone|T)\s*[:.]?\s*(\+?[\d][\d /()\-]{5,20}\d)", re.I)
IBAN_RE = re.compile(r"\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?)\b")
BIC_RE = re.compile(r"(?:BIC|SWIFT)\s*[:.]?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b")


def parse_date(s: str) -> str:
    m = DATE_RE.search(s or "")
    if not m:
        return ""
    try:
        if m.group(1):
            d, mth, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if y < 100:
                y += 2000
        elif m.group(4):
            y, mth, d = int(m.group(4)), int(m.group(5)), int(m.group(6))
        else:
            d, y = int(m.group(7)), int(m.group(9))
            mth = MONTHS[m.group(8).lower().rstrip(".")]
        return date(y, mth, d).isoformat()
    except (ValueError, KeyError):
        return ""


def _amounts(line: str) -> list[Decimal]:
    out = []
    for m in AMOUNT_RE.finditer(line):
        v = D(m.group(1).replace(" ", ""))
        if v is not None:
            out.append(v)
    return out


def _lines(text: str) -> list[str]:
    return [re.sub(r"[ \t]+", " ", l).strip() for l in text.splitlines()]


# Zweispaltige Layouts: "Musterverein e. V.   Rechnungsnummer: 123" -> zwei Zeilen
COLUMN_LABEL_RE = re.compile(
    r"\s(?=(?:Rechnungs-?\s?(?:nummer|nr\.?|datum)|Rechnung Nr|Beleg-?(?:nummer|nr|datum)|Kunden-?(?:nummer|nr\.?)|"
    r"Leistungs-?\s?(?:datum|zeitraum)|Lieferdatum|Lieferschein|Auftrags-?(?:nummer|nr\.?)|Bestell-?(?:nummer|nr\.?)|"
    r"Datum|Seite|Ihr Zeichen|Unser Zeichen|Bearbeiter|Fälligkeit)\b)",
    re.I,
)


def _split_columns(lines: list[str]) -> list[str]:
    out = []
    for line in lines:
        m = COLUMN_LABEL_RE.search(line)
        if m and m.start() > 3 and not re.match(r"^(zahlbar|bitte|wir|vielen|gemäß|zzgl|inkl)", line, re.I):
            left, right = line[:m.start()].strip(), line[m.start():].strip()
            # nur trennen, wenn links kein Label steht (sonst "Rechnungsdatum: x Leistungsdatum: y" -> beide)
            out.extend([left, right])
        else:
            out.append(line)
    return out


def _find_label_value(lines, labels: str, value_re=None, lookahead=2):
    """Sucht 'Label: Wert' in derselben oder den folgenden Zeilen."""
    lab = re.compile(labels, re.I)
    for i, line in enumerate(lines):
        m = lab.search(line)
        if not m:
            continue
        rest = line[m.end():]
        cands = [rest] + lines[i + 1:i + 1 + lookahead]
        for c in cands:
            if value_re is None:
                v = c.strip(" :.#-")
                if v:
                    return v
            else:
                vm = value_re.search(c)
                if vm:
                    return vm.group(0)
    return ""


# ------------------------------------------------------------------ Kopfdaten

INVNO_LABEL = (
    r"(?:Rechnungs?[\s-]?(?:nummer|nr\.?|no\.?)|Rechnung\s+(?:Nr\.?|Nummer)|Beleg[\s-]?(?:nummer|nr\.?)|"
    r"Invoice\s+(?:No\.?|Number|#)|Rg\.?[\s-]?Nr\.?|Gutschrift(?:s)?[\s-]?(?:nummer|nr\.?))\s*[:#.]?"
)
INVNO_VALUE = re.compile(r"^\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-/_.]{1,30}[A-Z0-9]|[0-9]{1,})", re.I)


def find_invoice_number(lines):
    lab = re.compile(INVNO_LABEL, re.I)
    for i, line in enumerate(lines):
        m = lab.search(line)
        if not m:
            continue
        for cand in [line[m.end():]] + lines[i + 1:i + 2]:
            vm = INVNO_VALUE.search(cand)
            if vm:
                v = vm.group(1).rstrip(".")
                if re.search(r"\d", v) and not DATE_RE.fullmatch(v) and v.lower() not in ("datum", "date"):
                    return v
    return ""


def find_dates(lines):
    res = {}
    res["invoice_date"] = parse_date(_find_label_value(
        lines, r"(?:Rechnungs-?\s?datum|Rechnungsdatum|Belegdatum|Invoice date|Datum der Rechnung|Ausstellungsdatum)", DATE_RE))
    if not res["invoice_date"]:
        res["invoice_date"] = parse_date(_find_label_value(lines, r"(?<![a-zäöü])Datum\b", DATE_RE, lookahead=1))
    res["delivery_date"] = parse_date(_find_label_value(
        lines, r"(?:Leistungs-?\s?datum|Lieferdatum|Liefertag|Leistungszeitraum|Leistungserbringung|Lieferzeitraum|Leistung erbracht am|Leistungsdatum entspricht)", DATE_RE))
    res["due_date"] = parse_date(_find_label_value(
        lines, r"(?:fällig\s*(?:am|bis|zum)?|Fälligkeit(?:sdatum)?|zahlbar[^\d\n]{0,30}?(?:bis|am|zum)|Zahlungsziel|due date|spätestens\s*(?:bis|am)?)", DATE_RE, lookahead=1))
    return res


def find_payment_terms(lines):
    pat = re.compile(r"(zahlbar|Zahlungsziel|Zahlungsbedingung|innerhalb von \d+ Tagen|Skonto|sofort fällig|ohne Abzug|bitte überweisen|wird .*abgebucht|Lastschrift|bar bezahlt|Betrag erhalten|per PayPal|Kreditkarte)", re.I)
    out = []
    for line in lines:
        if pat.search(line) and line not in out:
            out.append(line)
        if len(out) >= 3:
            break
    return " ".join(out)


def find_payment_means(text, iban):
    t = text.lower()
    if re.search(r"(lastschrift|wird .{0,40}abgebucht|bankeinzug|sepa-mandat|mandatsreferenz)", t):
        return "59"
    if re.search(r"(bar bezahlt|barzahlung|bar erhalten|betrag (dankend )?erhalten|gegeben bar)", t):
        return "10"
    if re.search(r"(kreditkarte|visa|mastercard|amex)", t):
        return "54"
    if "paypal" in t:
        return "ZZZ"
    if iban:
        return "58"
    return ""


OCR_DIGIT_FIX = str.maketrans({"O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "S": "5", "B": "8", "Z": "2", "G": "6"})


def find_ibans(text, ocr=False):
    """IBANs mit gültiger Prüfziffer. Bei OCR werden typische Verwechslungen (O/0, I/1 …) in
    rein numerischen Teilen deutscher IBANs korrigiert – nur wenn die Prüfziffer dann stimmt."""
    found = []
    up = text.upper()
    if ocr:
        for m in re.finditer(r"\bD[E3]\s?[0-9OQDILSBZG]{2}(?:\s?[0-9OQDILSBZG]{4}){4}\s?[0-9OQDILSBZG]{2}\b", up):
            raw = re.sub(r"\s", "", m.group(0))
            fixed = "DE" + raw[2:].translate(OCR_DIGIT_FIX)
            if std_iban.is_valid(fixed) and fixed not in found:
                found.append(fixed)
    for m in IBAN_RE.finditer(up):
        cand = re.sub(r"\s", "", m.group(1))
        # bis zur gültigen Länge kürzen (Regex kann Folgezeichen mitnehmen)
        for ln in range(min(len(cand), 34), 14, -1):
            c = cand[:ln]
            if std_iban.is_valid(c):
                if c not in found:
                    found.append(c)
                break
    return found


def find_vat_ids(text):
    out = []
    for m in VAT_RE.finditer(text):
        v = m.group(1).replace(" ", "")
        if re.fullmatch(r"DE\d{9}|ATU\d{8}", v) and v not in out:
            out.append(v)
    return out


# ------------------------------------------------------------ Steuer/Beträge

TAX_LINE_RE = re.compile(r"(?:MwSt|Mwst|USt|Ust|Umsatzsteuer|Mehrwertsteuer|VAT|MWST)\.?", re.I)
RATE_RE = re.compile(r"(\d{1,2}(?:[,.]\d{1,2})?)\s?%")


def find_tax_lines(lines):
    """Liefert Liste (satz, steuerbetrag, bemessungsgrundlage|None)."""
    out = []
    for line in lines:
        if not TAX_LINE_RE.search(line):
            continue
        if re.search(r"(USt-?Id|Ust\.?-?Id|Identifikationsnummer|St\.-?Nr|inkl\. ges\.|enthält keine|befreit|§ ?19)", line, re.I):
            continue
        rm = RATE_RE.search(line)
        amts = _amounts(line[rm.end():] if rm else line)
        if not rm or not amts:
            continue
        rate = D(rm.group(1))
        if rate is None or rate > 30:
            continue
        tax = amts[-1]
        basis = None
        if len(amts) >= 2:
            # Typisch: "19 % MwSt auf 100,00 = 19,00" oder "Netto 100,00 | 19 % | 19,00"
            b = amts[-2]
            if q2(b * rate / 100) == q2(tax) or abs(b * rate / 100 - tax) <= Decimal("0.02"):
                basis = b
        out.append((rate, tax, basis))
    # Dubletten (z. B. Wiederholung in Fußzeile) entfernen
    uniq = []
    for t in out:
        if not any(t[0] == u[0] and t[1] == u[1] for u in uniq):
            uniq.append(t)
    return uniq


def _labeled_amount(lines, label_re, prefer_last=True):
    lab = re.compile(label_re, re.I)
    hits = []
    for i, line in enumerate(lines):
        if lab.search(line):
            a = _amounts(line[lab.search(line).end():])
            if not a and i + 1 < len(lines):
                a = _amounts(lines[i + 1])
                if len(a) != 1:
                    a = []
            if a:
                hits.append(a[-1])
    if not hits:
        return None
    return hits[-1] if prefer_last else hits[0]


def find_totals(lines):
    net = _labeled_amount(lines, r"(?:Netto[\s-]?(?:betrag|summe|gesamt)?|Summe netto|Gesamt netto|Zwischensumme(?: netto)?|Rechnungsbetrag netto|Warenwert netto|Total net|Nettowert)(?![a-zäöü])")
    gross = _labeled_amount(lines, r"(?:Brutto[\s-]?(?:betrag|summe)?|Gesamtbetrag(?: brutto)?|Rechnungsbetrag(?: brutto)?|Endbetrag|Gesamtsumme|Summe brutto|zu zahlen(?:der Betrag)?|Zahlbetrag|Total|Gesamt(?: brutto| EUR| €)?(?=\s|:|$)|Betrag)(?![a-zäöü])")
    paid = _labeled_amount(lines, r"(?:bereits (?:bezahlt|gezahlt)|Anzahlung erhalten|abzüglich Anzahlung)")
    return net, gross, paid


# ------------------------------------------------------------------ Positionen

UNIT_WORDS = r"(?:Stk\.?|St\.?|Stück|Std\.?|Stunden?|h|x|pauschal|Psch\.?|pausch\.?|kg|g|m|m²|qm|lfm|l|Liter|Paket|Pck\.?|Pal\.?|Tag(?:e)?|Monat(?:e)?|Nacht|Nächte|Person(?:en)?|Pers\.?|Einheit(?:en)?|Satz)"
UNIT_CODES = {
    "std": "HUR", "stunde": "HUR", "stunden": "HUR", "h": "HUR", "kg": "KGM", "g": "GRM", "m": "MTR", "m²": "MTK",
    "qm": "MTK", "l": "LTR", "liter": "LTR", "tag": "DAY", "tage": "DAY", "monat": "MON", "monate": "MON",
    "pauschal": "LS", "psch": "LS", "pausch": "LS",
}
POS_RE = re.compile(
    rf"^(?:(?:Pos\.?\s*)?\d{{1,3}}[.)]?\s+)?(?P<desc>.+?)\s+(?P<qty>\d+(?:[.,]\d{{1,3}})?)\s*(?P<unit>{UNIT_WORDS})?\s+"
    rf"(?:(?:à|a|je|x)\s+)?(?P<price>{AMOUNT})\s*(?:€|EUR)?\s+(?:(?P<rate>\d{{1,2}})\s?%\s+)?(?P<total>{AMOUNT})\s*(?:€|EUR)?(?:\s+[A-Z])?$",
    re.I,
)
POS_RE_QTY_FIRST = re.compile(
    rf"^(?:(?:Pos\.?\s*)?\d{{1,3}}[.)]?\s+)?(?P<qty>\d+(?:[.,]\d{{1,3}})?)\s*(?P<unit>{UNIT_WORDS})?\s+(?P<desc>.+?)\s+"
    rf"(?P<price>{AMOUNT})\s*(?:€|EUR)?\s+(?:(?P<rate>\d{{1,2}})\s?%\s+)?(?P<total>{AMOUNT})\s*(?:€|EUR)?(?:\s+[A-Z])?$",
    re.I,
)


def _unit_code(u: str | None) -> str:
    if not u:
        return "C62"
    return UNIT_CODES.get(u.lower().rstrip("."), "C62")


def find_positions(lines):
    out = []
    skip = re.compile(r"(summe|netto|brutto|mwst|ust|umsatzsteuer|gesamt|zwischen|iban|bic|rabatt|skonto|übertrag)", re.I)
    for line in lines:
        if skip.search(line):
            continue
        for rx in (POS_RE, POS_RE_QTY_FIRST):
            m = rx.match(line)
            if not m:
                continue
            qty, price, total = D(m.group("qty")), D(m.group("price")), D(m.group("total"))
            if None in (qty, price, total) or qty == 0:
                continue
            if abs(q2(qty * price) - total) > Decimal("0.01"):
                continue
            desc = m.group("desc").strip(" -–:")
            if len(desc) < 2 or not re.search(r"[A-Za-zÄÖÜäöü]", desc):
                continue
            out.append({
                "description": desc,
                "quantity": num_str(qty),
                "unit": _unit_code(m.group("unit")),
                "unit_price": fmt(price),
                "net_amount": fmt(total),
                "tax_rate": m.group("rate") or "",
                "tax_category": "",
            })
            break
    return out


# ------------------------------------------------------------------ Parteien

def _address_blocks(lines):
    """Findet (index, strasse, plz, ort, zeile_davor) – zusammenhängende Adressblöcke."""
    blocks = []
    for i, line in enumerate(lines):
        zm = ZIP_CITY_RE.search(line)
        if not zm or len(line) > 60:
            continue
        street = ""
        name_idx = None
        if i >= 1 and (STREET_RE.match(lines[i - 1]) or STREET_ANY_RE.match(lines[i - 1])):
            street = lines[i - 1]
            name_idx = i - 2
        else:
            name_idx = i - 1
        name = lines[name_idx] if name_idx is not None and name_idx >= 0 else ""
        blocks.append({"idx": i, "street": street, "zip": zm.group(1), "city": zm.group(2).strip(), "name": name,
                       "name_idx": name_idx})
    return blocks


SENDER_LINE_RE = re.compile(r"^(?P<name>[^·|•,]{3,60}?)\s*[·|•,–-]\s*(?P<street>[^·|•,]{3,50}?\d+\s?[a-zA-Z]?)\.?\s*[·|•,–-]\s*(?P<zip>\d{5})\s+(?P<city>[A-ZÄÖÜ][\wÄÖÜäöüß.\- ]{1,40})$")


def find_parties(lines, cfg):
    seller, buyer = {}, {}
    verein = (cfg.get("verein_name") or "").strip().lower()
    verein_zip = (cfg.get("verein_plz") or "").strip()

    # 1) Absenderzeile über dem Anschriftenfeld: "Firma · Straße 1 · 12345 Ort"
    for line in lines[:25]:
        m = SENDER_LINE_RE.match(line)
        if m and (not verein or verein not in m.group("name").lower()):
            seller = {"seller_name": m.group("name").strip(), "seller_street": m.group("street").strip(),
                      "seller_zip": m.group("zip"), "seller_city": m.group("city").strip()}
            break

    blocks = _address_blocks(lines)
    # 2) Empfänger: Block mit Vereinsname oder Vereins-PLZ
    def _is_verein_block(b, by_name):
        ctx = " ".join(lines[max(0, b["idx"] - 4):b["idx"] + 1]).lower()
        if by_name:
            return bool(verein) and verein[:12] in ctx and not SENDER_LINE_RE.match(lines[b["idx"]])
        return bool(verein_zip) and b["zip"] == verein_zip and not SENDER_LINE_RE.match(lines[b["idx"]])

    ordered = [b for b in blocks if _is_verein_block(b, True)] + [b for b in blocks if _is_verein_block(b, False)]
    for b in ordered:
        if True:
            nm = next((lines[j] for j in range(max(0, b["idx"] - 4), b["idx"])
                       if verein and verein[:12] in lines[j].lower()), b["name"])
            buyer = {"buyer_name": nm, "buyer_street": b["street"], "buyer_zip": b["zip"], "buyer_city": b["city"]}
            b["used"] = True
            break
    # Falls kein Verein konfiguriert: erster Block nach einer Absenderzeile oder 'An'/'Herrn/Frau'
    if not buyer:
        for b in blocks[:4]:
            if seller and b["zip"] == seller.get("seller_zip"):
                continue
            if b["idx"] < 30 and b["name"] and not COMPANY_RE.search(b["name"]) or (b["idx"] < 30 and seller):
                buyer = {"buyer_name": b["name"], "buyer_street": b["street"], "buyer_zip": b["zip"],
                         "buyer_city": b["city"]}
                b["used"] = True
                buyer["_unsure"] = True
                break

    # 3) Verkäufer ohne Absenderzeile: Firmenblock (oben oder Fußzeile)
    if not seller:
        for b in blocks:
            if b.get("used") or (buyer and b["zip"] == buyer.get("buyer_zip")):
                continue
            nm = b["name"]
            for j in range(max(0, b["idx"] - 4), b["idx"]):
                if COMPANY_RE.search(lines[j]):
                    nm = lines[j]
                    break
            if nm:
                seller = {"seller_name": nm, "seller_street": b["street"], "seller_zip": b["zip"],
                          "seller_city": b["city"], "_unsure": True}
                break
    if not seller:
        for line in lines[:8]:
            if COMPANY_RE.search(line) and len(line) < 70:
                seller = {"seller_name": line, "_unsure": True}
                break
    return seller, buyer


# ------------------------------------------------------------------ Hauptfunktion

def parse_invoice(text: str, cfg: dict, ocr_unsure_words: list[str] | None = None, is_ocr: bool = False) -> dict:
    inv = empty_invoice()
    st = inv["status"]
    lines = _split_columns(_lines(text))
    nonempty = [l for l in lines if l]

    def setv(key, value, status=ST_FOUND):
        if value not in (None, ""):
            inv[key] = value
            st[key] = status

    # Parteien
    seller, buyer = find_parties(nonempty, cfg)
    s_unsure = seller.pop("_unsure", False)
    if seller.get("seller_name"):
        seller["seller_name"] = re.sub(r"[\s|·•,–-]+$", "", seller["seller_name"])
    b_unsure = buyer.pop("_unsure", False)
    for k, v in seller.items():
        setv(k, v, ST_UNSURE if s_unsure else ST_FOUND)
    for k, v in buyer.items():
        setv(k, v, ST_UNSURE if b_unsure else ST_FOUND)
    if inv["seller_zip"]:
        setv("seller_country", "DE", ST_UNSURE)

    # Vereinsdaten als Vorgabe für den Empfänger (muss bestätigt werden)
    if not inv["buyer_name"] and cfg.get("verein_name"):
        setv("buyer_name", cfg["verein_name"], ST_DEFAULT)
    for src, dst in (("verein_strasse", "buyer_street"), ("verein_plz", "buyer_zip"), ("verein_ort", "buyer_city")):
        if not inv[dst] and cfg.get(src):
            setv(dst, cfg[src], ST_DEFAULT)
    if cfg.get("standard_kaeuferreferenz"):
        setv("buyer_reference", cfg["standard_kaeuferreferenz"], ST_DEFAULT)

    # Steuer-IDs (eigene Vereins-IDs ausschließen)
    own = {(cfg.get("verein_ust_id") or "").replace(" ", "")}
    vats = [v for v in find_vat_ids(text) if v not in own]
    if vats:
        setv("seller_vat_id", vats[0])
    tn = TAXNO_RE.search(text)
    if tn and tn.group(1).replace(" ", "") != (cfg.get("verein_steuernummer") or "").replace(" ", ""):
        setv("seller_tax_number", tn.group(1).replace(" ", ""))

    # Kontakt
    emails = [e for e in EMAIL_RE.findall(text) if not (cfg.get("verein_email") and e == cfg.get("verein_email"))]
    if emails:
        setv("seller_email", emails[0], ST_UNSURE)
    ph = PHONE_RE.search(text)
    if ph:
        setv("seller_phone", ph.group(1).strip(), ST_UNSURE)

    # Nummer / Daten
    setv("invoice_number", find_invoice_number(nonempty))
    for k, v in find_dates(nonempty).items():
        setv(k, v)
    if re.search(r"\bGutschrift\b", text) and not re.search(r"\bRechnung\b", text):
        setv("document_type", "381", ST_UNSURE)

    # Zahlung
    own_iban = (cfg.get("verein_iban") or "").replace(" ", "").upper()
    ibans = [i for i in find_ibans(text, ocr=is_ocr) if i != own_iban]
    if ibans:
        setv("iban", ibans[0], ST_UNSURE if is_ocr else ST_FOUND)
        if len(ibans) > 1:
            inv["notes"].append(f"Mehrere IBANs gefunden ({', '.join(ibans)}). Bitte die richtige auswählen.")
            st["iban"] = ST_UNSURE
    bic = BIC_RE.search(text)
    if bic:
        setv("bic", bic.group(1))
    setv("payment_terms", find_payment_terms(nonempty), ST_UNSURE)
    pm = find_payment_means(text, inv["iban"])
    setv("payment_means", pm, ST_UNSURE)

    # Steuern & Summen
    category = "S"
    exemption = ""
    if re.search(r"(§\s?19\s?(Abs\.?\s?1\s?)?UStG|Kleinunternehmer)", text, re.I):
        category, exemption = "E", "Kleinunternehmer gemäß § 19 UStG"
    elif re.search(r"(Steuerschuldnerschaft des Leistungsempfängers|§\s?13b\s?UStG|reverse charge)", text, re.I):
        category, exemption = "AE", "Steuerschuldnerschaft des Leistungsempfängers"
    elif re.search(r"(umsatzsteuerfrei|steuerfrei(?:e)? (?:Leistung|Umsatz)|gemäß §\s?4 Nr\.?\s?\d+)", text, re.I):
        m = re.search(r"(?:gemäß|nach|gem\.)\s*§\s?4\s?Nr\.?\s?\d+\s?[a-z]?\)?\s?UStG", text, re.I)
        category, exemption = "E", ("Steuerbefreit " + m.group(0)) if m else "Steuerbefreite Leistung"

    net, gross, paid = find_totals(nonempty)
    taxes = find_tax_lines(nonempty) if category == "S" else []
    if paid:
        setv("paid_amount", fmt(paid), ST_UNSURE)

    breakdown = []
    if category != "S":
        if net is None and gross is not None:
            net = gross
            st_net = ST_CALC
        else:
            st_net = ST_FOUND
        if net is not None:
            breakdown.append({"category": category, "rate": "0", "basis": fmt(net), "amount": "0.00",
                              "exemption_reason": exemption})
            setv("net_total", fmt(net), st_net)
            setv("tax_total", "0.00", ST_CALC)
            setv("gross_total", fmt(gross if gross is not None else net), ST_FOUND if gross is not None else ST_CALC)
    else:
        for rate, tax, basis in taxes:
            if basis is None and len(taxes) == 1 and net is not None:
                basis = net
            if basis is None and rate > 0:
                basis = q2(tax * 100 / rate)  # Rückrechnung, als berechnet markiert
                inv["notes"].append(f"Bemessungsgrundlage für {rate} % aus dem Steuerbetrag zurückgerechnet – bitte prüfen.")
            breakdown.append({"category": "S" if rate > 0 else "Z", "rate": num_str(rate),
                              "basis": fmt(basis), "amount": fmt(tax), "exemption_reason": ""})
        tax_sum = sum((D(b["amount"]) for b in breakdown), Decimal("0")) if breakdown else None
        if net is not None:
            setv("net_total", fmt(net))
        if gross is not None:
            setv("gross_total", fmt(gross))
        if tax_sum is not None:
            setv("tax_total", fmt(tax_sum))
        # Ableitungen (nur rechnerisch, klar markiert)
        if net is None and gross is not None and tax_sum is not None:
            setv("net_total", fmt(gross - tax_sum), ST_CALC)
        if gross is None and net is not None and tax_sum is not None:
            setv("gross_total", fmt(net + tax_sum), ST_CALC)
        if not breakdown and net is not None and gross is not None and gross != net:
            # Steuersatz aus Netto/Brutto ableiten, nur bei Standard-Sätzen
            for r in (Decimal("19"), Decimal("7")):
                if abs(q2(net * r / 100) - (gross - net)) <= Decimal("0.01"):
                    breakdown.append({"category": "S", "rate": str(r), "basis": fmt(net), "amount": fmt(gross - net),
                                      "exemption_reason": ""})
                    setv("tax_total", fmt(gross - net), ST_CALC)
                    inv["notes"].append(f"Steuersatz {r} % aus Netto/Brutto abgeleitet – bitte prüfen.")
                    break
        if len(breakdown) == 1 and not D(breakdown[0]["basis"]) and inv["net_total"]:
            breakdown[0]["basis"] = inv["net_total"]
    inv["tax_breakdown"] = breakdown
    st["tax_breakdown"] = ST_FOUND if breakdown else ST_MISSING

    # Positionen: nur übernehmen, wenn sie rechnerisch zur Nettosumme passen
    positions = find_positions(nonempty)
    if positions:
        if len(breakdown) == 1:
            for p in positions:
                p["tax_rate"] = p["tax_rate"] or breakdown[0]["rate"]
                p["tax_category"] = breakdown[0]["category"]
        else:
            for p in positions:
                p["tax_category"] = "S" if p["tax_rate"] not in ("", "0") else ""
        if len(breakdown) > 1 and not all(p["tax_rate"] for p in positions):
            _assign_rates(positions, breakdown)
        pos_sum = sum(D(p["net_amount"]) for p in positions)
        net_d = D(inv["net_total"])
        if net_d is not None and abs(pos_sum - net_d) <= Decimal("0.01") and all(p["tax_rate"] for p in positions):
            inv["lines"] = positions
            st["lines"] = ST_FOUND
        else:
            inv["detected_positions"] = positions  # zur Ansicht, nicht automatisch übernommen
            inv["notes"].append(
                f"{len(positions)} mögliche Position(en) erkannt, deren Summe ({fmt(pos_sum)}) nicht zum Nettobetrag passt "
                "(z. B. Bruttopreise, Rabatte, Versand). Sie wurden nicht automatisch übernommen.")
    if not inv["lines"]:
        st["lines"] = ST_MISSING

    # Fehlende Pflichtangaben markieren
    for key in ("seller_name", "invoice_number", "invoice_date", "buyer_name", "net_total", "tax_total", "gross_total"):
        if not inv.get(key):
            st[key] = ST_MISSING

    # Unsichere OCR-Wörter in Feldern markieren
    if ocr_unsure_words:
        unsure = set(ocr_unsure_words)
        for key, val in list(inv.items()):
            if isinstance(val, str) and val and any(w in val for w in unsure if len(w) > 2):
                if st.get(key) == ST_FOUND:
                    st[key] = ST_UNSURE
    return inv


def _assign_rates(positions, breakdown):
    """Ordnet Positionen eindeutig den Steuersätzen zu, wenn genau eine Aufteilung zu den
    ausgewiesenen Bemessungsgrundlagen passt (sonst bleibt der Steuersatz leer)."""
    from itertools import product

    n = len(positions)
    if n > 12 or len(breakdown) > 3:
        return
    rates = [b["rate"] for b in breakdown]
    bases = [D(b["basis"]) for b in breakdown]
    amounts = [D(p["net_amount"]) for p in positions]
    solutions = []
    for combo in product(range(len(rates)), repeat=n):
        sums = [Decimal("0")] * len(rates)
        for i, r in enumerate(combo):
            sums[r] += amounts[i]
        if all(bases[k] is not None and abs(sums[k] - bases[k]) <= Decimal("0.01") for k in range(len(rates))):
            solutions.append(combo)
            if len(solutions) > 1:
                return
    if len(solutions) == 1:
        for i, r in enumerate(solutions[0]):
            positions[i]["tax_rate"] = rates[r]
            positions[i]["tax_category"] = breakdown[r]["category"]


def build_summary_lines(inv: dict) -> list[dict]:
    """Sammelposition je Steuersatz – nur nach ausdrücklicher Bestätigung verwenden."""
    lines = []
    for b in inv.get("tax_breakdown", []):
        basis = D(b.get("basis"))
        if basis is None:
            continue
        rate = b.get("rate") or "0"
        lines.append({
            "description": f"Leistung gemäß Originalrechnung {inv.get('invoice_number') or ''} ({rate} % USt)".replace("  ", " "),
            "quantity": "1", "unit": "C62", "unit_price": fmt(basis), "net_amount": fmt(basis),
            "tax_rate": rate, "tax_category": b.get("category") or "S",
        })
    return lines


def today_iso() -> str:
    return datetime.now().date().isoformat()

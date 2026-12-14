"""Rechnungskonverter – Web-Version ohne Datenbank.

Rechnungen werden nur während der Sitzung im Arbeitsspeicher verarbeitet. Es wird nichts dauerhaft
gespeichert: Nach dem Herunterladen (oder spätestens beim Schließen der Sitzung) sind die Daten weg.

Umgebungsvariablen (beim Hosting setzen):
  APP_PASSWORD          Zugangspasswort (dringend empfohlen, wenn der Link geteilt wird)
  VEREIN_NAME, VEREIN_STRASSE, VEREIN_PLZ, VEREIN_ORT, VEREIN_STEUERNUMMER, VEREIN_UST_ID, VEREIN_IBAN
                        Vorbelegung der Vereinsdaten (Rechnungsempfänger)
  HOSTING_HINWEIS       Text, der oben angezeigt wird (z. B. "Server: Frankfurt (EU)")
"""
from __future__ import annotations

import hashlib
import hmac
import os
import tempfile
import warnings
from datetime import date

warnings.filterwarnings("ignore", category=FutureWarning)
# Die Web-Version legt keine Daten im Anwendungsordner ab
os.environ.setdefault("RK_DATA_DIR", tempfile.mkdtemp(prefix="rk_web_"))

import pandas as pd  # noqa: E402
import streamlit as st  # noqa: E402

from rk import checks  # noqa: E402
from rk.convert import base_name, make_meta, make_xrechnung, make_zugferd, read_invoice  # noqa: E402
from rk.export import to_csv, to_json, to_xlsx  # noqa: E402
from rk.extract import configure_tesseract, render_pages  # noqa: E402
from rk.model import (  # noqa: E402
    D, DOCUMENT_TYPES, FIELDS, PAYMENT_MEANS, ST_CALC, ST_DEFAULT, ST_FOUND, ST_MANUAL, ST_MISSING, ST_UNSURE,
    TAX_CATEGORIES, fmt, fmt_de, num_str,
)
from rk.parse import build_summary_lines  # noqa: E402

st.set_page_config(page_title="Rechnungskonverter", page_icon="🧾", layout="wide")
st.markdown("""
<style>
h1, h2, h3, h4 { color: #0D2B5E !important; }
.stButton > button, .stDownloadButton > button, .stFormSubmitButton > button {
    font-size: 1.05rem; padding: 0.6rem 1.2rem; border-radius: 8px; min-height: 3rem; }
.stButton > button[kind="primary"], .stDownloadButton > button[kind="primary"],
.stFormSubmitButton > button[kind="primary"] { background-color: #2E7D32; border-color: #2E7D32; }
</style>""", unsafe_allow_html=True)

configure_tesseract(os.environ.get("TESSERACT_PFAD", ""))

ICON = {ST_FOUND: "✅", ST_UNSURE: "⚠️", ST_MISSING: "❌", ST_CALC: "🧮", ST_DEFAULT: "📋", ST_MANUAL: "✏️"}
SHORT = {
    "seller_name": "Name", "seller_id": "Kreditor-Nr. im Verein", "seller_street": "Straße, Nr.", "seller_zip": "PLZ",
    "seller_city": "Ort", "seller_country": "Land", "seller_vat_id": "USt-IdNr.", "seller_tax_number": "Steuernummer",
    "seller_contact": "Ansprechpartner", "seller_phone": "Telefon", "seller_email": "E-Mail",
    "buyer_name": "Name", "buyer_street": "Straße, Nr.", "buyer_zip": "PLZ", "buyer_city": "Ort", "buyer_country": "Land",
    "buyer_reference": "Käuferreferenz / Leitweg-ID",
}


# ------------------------------------------------------------------ Zugangsschutz
def password_ok() -> bool:
    pw = os.environ.get("APP_PASSWORD", "")
    if not pw or st.session_state.get("auth"):
        return True
    st.title("🧾 Rechnungskonverter")
    with st.form("login"):
        entered = st.text_input("Passwort", type="password")
        if st.form_submit_button("Anmelden", type="primary"):
            if hmac.compare_digest(entered.encode(), pw.encode()):
                st.session_state.auth = True
                st.rerun()
            st.error("Passwort falsch.")
    return False


if not password_ok():
    st.stop()

if "docs" not in st.session_state:
    st.session_state.docs = {}  # sha -> {name, data, inv, info, confirmed, previews, results}
if "cfg" not in st.session_state:
    st.session_state.cfg = {
        "verein_name": os.environ.get("VEREIN_NAME", ""), "verein_strasse": os.environ.get("VEREIN_STRASSE", ""),
        "verein_plz": os.environ.get("VEREIN_PLZ", ""), "verein_ort": os.environ.get("VEREIN_ORT", ""),
        "verein_steuernummer": os.environ.get("VEREIN_STEUERNUMMER", ""),
        "verein_ust_id": os.environ.get("VEREIN_UST_ID", ""), "verein_iban": os.environ.get("VEREIN_IBAN", ""),
        "standard_kaeuferreferenz": "", "ocr_sprache": "deu+eng", "ocr_mindest_konfidenz": 70,
    }
docs: dict = st.session_state.docs
cfg: dict = st.session_state.cfg

# ------------------------------------------------------------------ Seitenleiste
with st.sidebar:
    st.markdown("## 🧾 Rechnungskonverter")
    st.caption("Temporäre Umwandlung – es wird nichts gespeichert.")
    with st.expander("Vereinsdaten (Rechnungsempfänger)", expanded=not cfg["verein_name"]):
        cfg["verein_name"] = st.text_input("Vereinsname", cfg["verein_name"])
        cfg["verein_strasse"] = st.text_input("Straße, Nr.", cfg["verein_strasse"])
        c1, c2 = st.columns([1, 2])
        cfg["verein_plz"] = c1.text_input("PLZ", cfg["verein_plz"])
        cfg["verein_ort"] = c2.text_input("Ort", cfg["verein_ort"])
        cfg["verein_iban"] = st.text_input("Eigene IBAN (wird ignoriert)", cfg["verein_iban"])
        cfg["standard_kaeuferreferenz"] = st.text_input("Käuferreferenz (nur XRechnung)", cfg["standard_kaeuferreferenz"])
    st.divider()
    if docs:
        st.write(f"{len(docs)} Rechnung(en) in dieser Sitzung")
    if st.button("🗑️ Alle Daten dieser Sitzung löschen", width="stretch"):
        st.session_state.docs = {}
        st.session_state.pop("current", None)
        st.rerun()
    if os.environ.get("APP_PASSWORD") and st.button("Abmelden", width="stretch"):
        st.session_state.clear()
        st.rerun()

st.title("🧾 Rechnungskonverter")
st.write("PDF-Rechnungen, Scans und Fotos auslesen, prüfen und als **ZUGFeRD** (PDF/A-3) oder **XRechnung** herunterladen.")
st.info("🔒 Die Dateien werden nur für diese Sitzung im Arbeitsspeicher verarbeitet und **nicht gespeichert**. "
        "Bitte die Ergebnisse herunterladen – beim Schließen des Tabs sind sie weg."
        + (f" {os.environ['HOSTING_HINWEIS']}" if os.environ.get("HOSTING_HINWEIS") else ""))

# ------------------------------------------------------------------ 1. Hochladen
st.header("1. Rechnungen hochladen")
files = st.file_uploader("PDF, JPG oder PNG hierher ziehen", type=["pdf", "jpg", "jpeg", "png"], accept_multiple_files=True)
for f in files or []:
    data = f.getvalue()
    sha = hashlib.sha256(data).hexdigest()
    if sha in docs:
        continue
    with st.spinner(f"Lese {f.name} aus …"):
        inv, info = read_invoice(data, cfg)
        try:
            previews = render_pages(data, dpi=100)
        except Exception:
            previews = []
    docs[sha] = {"name": f.name, "data": data, "inv": inv, "info": info, "confirmed": False,
                 "previews": previews, "results": {}, "ver": 0}
    st.session_state.current = sha

if not docs:
    st.stop()

# ------------------------------------------------------------------ Auswahl
def label(sha):
    d = docs[sha]
    inv = d["inv"]
    parts = [d["name"], inv.get("seller_name") or "", inv.get("invoice_number") or ""]
    if inv.get("gross_total"):
        parts.append(fmt_de(inv["gross_total"]) + " €")
    return ("✅ " if d["confirmed"] else "⏳ ") + " · ".join(p for p in parts if p)


keys = list(docs)
cur = st.session_state.get("current")
sha = st.selectbox("Rechnung", keys, index=keys.index(cur) if cur in keys else 0, format_func=label)
st.session_state.current = sha
doc = docs[sha]
inv = doc["inv"]

# Dubletten innerhalb der Sitzung
for other, od in docs.items():
    if other != sha and inv.get("invoice_number") and od["inv"].get("invoice_number") == inv.get("invoice_number") \
            and (od["inv"].get("seller_name") or "")[:10] == (inv.get("seller_name") or "")[:10]:
        st.error(f"Mögliche doppelte Rechnung: {od['name']} hat dieselbe Rechnungsnummer beim selben Lieferanten.")

# ------------------------------------------------------------------ 2. Prüfen
st.header("2. Prüfen und bestätigen")
left, right = st.columns([4, 6], gap="large")
with left:
    st.markdown("#### Originalrechnung")
    for i, img in enumerate(doc["previews"], 1):
        st.image(img, caption=f"Seite {i}", width="stretch")
    if not doc["previews"]:
        st.warning("Keine Vorschau möglich.")

with right:
    info = doc["info"]
    st.caption(f"Ausgelesen per {'PDF-Text' if info['method'] == 'pdf-text' else 'Texterkennung (OCR)' if info['method'] == 'ocr' else '– kein Text gefunden –'}"
               + (f" · OCR-Sicherheit {info['ocr_confidence']:.0f} %" if info.get("ocr_confidence") else ""))
    for w in info.get("warnings", []):
        st.warning(w)
    for n in inv.get("notes", []):
        st.info(n)
    st.caption("✅ erkannt · ⚠️ unsicher · ❌ nicht erkannt · 🧮 berechnet · 📋 aus Vereinsdaten · ✏️ manuell")

    ver = f"{sha[:8]}_{doc['ver']}"

    def field(key, col, kind="text", options=None):
        status = inv["status"].get(key, ST_MISSING if not inv.get(key) else ST_FOUND)
        lab = f"{ICON.get(status, '')} {SHORT.get(key, FIELDS[key][0])}"
        k = f"{ver}_{key}"
        hlp = f"{FIELDS[key][0]} – EN 16931 {FIELDS[key][1]}"
        with col:
            if kind == "date":
                try:
                    val = date.fromisoformat(inv[key]) if inv.get(key) else None
                except ValueError:
                    val = None
                v = st.date_input(lab, value=val, format="DD.MM.YYYY", key=k, help=hlp)
                return v.isoformat() if v else ""
            if kind == "select":
                opts = list(options)
                cur_v = inv.get(key) or ""
                if cur_v not in opts:
                    opts = [""] + opts
                return st.selectbox(lab, opts, index=opts.index(cur_v) if cur_v in opts else 0,
                                    format_func=lambda x: options.get(x, "– bitte wählen –"), key=k, help=hlp)
            if kind == "amount":
                v = st.text_input(lab, value=fmt_de(inv.get(key)) if inv.get(key) else "", key=k, help=hlp)
                return fmt(v) if D(v) is not None else ""
            return st.text_input(lab, value=inv.get(key) or "", key=k, help=hlp).strip()

    new = dict(inv)
    with st.form(f"form_{ver}"):
        st.markdown("**Rechnungssteller (Lieferant)**")
        c1, c2 = st.columns([2, 1])
        new["seller_name"] = field("seller_name", c1)
        new["seller_id"] = field("seller_id", c2)
        c1, c2, c3, c4 = st.columns([3, 1.5, 2, 1.1])
        new["seller_street"] = field("seller_street", c1)
        new["seller_zip"] = field("seller_zip", c2)
        new["seller_city"] = field("seller_city", c3)
        new["seller_country"] = field("seller_country", c4).upper()
        c1, c2 = st.columns(2)
        new["seller_vat_id"] = field("seller_vat_id", c1)
        new["seller_tax_number"] = field("seller_tax_number", c2)
        c1, c2, c3 = st.columns(3)
        new["seller_contact"] = field("seller_contact", c1)
        new["seller_phone"] = field("seller_phone", c2)
        new["seller_email"] = field("seller_email", c3)

        st.markdown("**Rechnungsempfänger**")
        c1, c2 = st.columns([2, 1])
        new["buyer_name"] = field("buyer_name", c1)
        new["buyer_reference"] = field("buyer_reference", c2)
        c1, c2, c3, c4 = st.columns([3, 1.5, 2, 1.1])
        new["buyer_street"] = field("buyer_street", c1)
        new["buyer_zip"] = field("buyer_zip", c2)
        new["buyer_city"] = field("buyer_city", c3)
        new["buyer_country"] = field("buyer_country", c4).upper()

        st.markdown("**Rechnungsangaben**")
        c1, c2, c3 = st.columns(3)
        new["invoice_number"] = field("invoice_number", c1)
        new["document_type"] = field("document_type", c2, "select", DOCUMENT_TYPES)
        new["currency"] = field("currency", c3).upper()
        new["invoice_date"] = field("invoice_date", c1, "date")
        new["delivery_date"] = field("delivery_date", c2, "date")
        new["due_date"] = field("due_date", c3, "date")

        st.markdown("**Beträge**")
        c1, c2, c3, c4 = st.columns(4)
        new["net_total"] = field("net_total", c1, "amount")
        new["tax_total"] = field("tax_total", c2, "amount")
        new["gross_total"] = field("gross_total", c3, "amount")
        new["paid_amount"] = field("paid_amount", c4, "amount")

        st.markdown(f"**Umsatzsteuer je Satz** {ICON.get(inv['status'].get('tax_breakdown', ST_MISSING))}")
        tb_ed = st.data_editor(
            pd.DataFrame(inv.get("tax_breakdown") or [], columns=["category", "rate", "basis", "amount", "exemption_reason"]),
            num_rows="dynamic", width="stretch", key=f"tb_{ver}",
            column_config={
                "category": st.column_config.SelectboxColumn("Kategorie", options=list(TAX_CATEGORIES), required=True,
                                                             help="; ".join(f"{k} = {v}" for k, v in TAX_CATEGORIES.items())),
                "rate": st.column_config.TextColumn("Satz %"), "basis": st.column_config.TextColumn("Netto-Basis"),
                "amount": st.column_config.TextColumn("Steuerbetrag"),
                "exemption_reason": st.column_config.TextColumn("Befreiungsgrund (E/AE)"),
            })
        st.markdown(f"**Rechnungspositionen** {ICON.get(inv['status'].get('lines', ST_MISSING))}"
                    + (" · *Sammelposition*" if inv.get("lines_are_summary") else ""))
        ln_ed = st.data_editor(
            pd.DataFrame(inv.get("lines") or [], columns=["description", "quantity", "unit", "unit_price", "net_amount", "tax_rate", "tax_category"]),
            num_rows="dynamic", width="stretch", key=f"ln_{ver}",
            column_config={
                "description": st.column_config.TextColumn("Beschreibung", width="large"),
                "quantity": st.column_config.TextColumn("Menge"),
                "unit": st.column_config.SelectboxColumn("Einheit", options=["C62", "HUR", "DAY", "MON", "KGM", "LTR", "MTR", "MTK", "LS"],
                                                         help="C62 = Stück, HUR = Stunde, DAY = Tag, MON = Monat, LS = pauschal"),
                "unit_price": st.column_config.TextColumn("Einzelpreis netto"),
                "net_amount": st.column_config.TextColumn("Betrag netto"),
                "tax_rate": st.column_config.TextColumn("USt %"),
                "tax_category": st.column_config.SelectboxColumn("Kategorie", options=list(TAX_CATEGORIES)),
            })

        st.markdown("**Zahlung**")
        c1, c2, c3 = st.columns([3, 2, 2])
        new["iban"] = field("iban", c1).replace(" ", "").upper()
        new["bic"] = field("bic", c2).upper()
        new["payment_means"] = field("payment_means", c3, "select", PAYMENT_MEANS)
        new["payment_terms"] = field("payment_terms", st.container())
        confirm = st.checkbox("Ich habe alle Angaben mit der Originalrechnung verglichen und bestätige sie.",
                              value=doc["confirmed"])
        saved = st.form_submit_button("💾 Übernehmen", type="primary", width="stretch")

    def rows(df, num_cols):
        out = []
        for r in df.fillna("").to_dict("records"):
            if not any(str(v).strip() for v in r.values()):
                continue
            for c in num_cols:
                if D(r.get(c)) is not None:
                    r[c] = num_str(r[c]) if c in ("rate", "tax_rate", "quantity") else fmt(r[c])
            out.append({k: "" if v is None else str(v) for k, v in r.items()})
        return out

    if saved:
        new["tax_breakdown"] = rows(tb_ed, ["rate", "basis", "amount"])
        new["lines"] = rows(ln_ed, ["quantity", "unit_price", "net_amount", "tax_rate"])
        for l in new["lines"]:
            l["unit"] = l.get("unit") or "C62"
            l["tax_category"] = l.get("tax_category") or "S"
        for k in FIELDS:
            if (new.get(k) or "") != (inv.get(k) or ""):
                new["status"][k] = ST_MANUAL if new.get(k) else ST_MISSING
        if new["lines"] != (inv.get("lines") or []):
            new["status"]["lines"] = ST_MANUAL if new["lines"] else ST_MISSING
            new["lines_are_summary"] = False
        if new["tax_breakdown"] != (inv.get("tax_breakdown") or []):
            new["status"]["tax_breakdown"] = ST_MANUAL
        doc["inv"], doc["confirmed"], doc["results"] = new, bool(confirm), {}
        doc["ver"] += 1
        st.rerun()

    c1, c2 = st.columns(2)
    if inv.get("tax_breakdown") and not inv.get("lines"):
        if c1.button("➕ Sammelposition je Steuersatz übernehmen", width="stretch",
                     help="Je Steuersatz eine Position 'Leistung gemäß Originalrechnung'. Bitte danach bestätigen."):
            inv["lines"], inv["lines_are_summary"] = build_summary_lines(inv), True
            inv["status"]["lines"] = ST_CALC
            doc["confirmed"], doc["results"] = False, {}
            doc["ver"] += 1
            st.rerun()
    if inv.get("detected_positions") and not inv.get("lines"):
        if c2.button("➕ Erkannte Positionen übernehmen", width="stretch"):
            inv["lines"] = inv.pop("detected_positions")
            inv["status"]["lines"] = ST_UNSURE
            doc["confirmed"], doc["results"] = False, {}
            doc["ver"] += 1
            st.rerun()

    issues = checks.plausibility(inv) + checks.required_zugferd(inv)
    order = {"fehler": 0, "warnung": 1, "info": 2}
    errs = [i for i in issues if i.level == "fehler"]
    if not errs:
        st.success("Keine blockierenden Fehler gefunden.")
    for i in sorted(issues, key=lambda x: order[x.level]):
        if i.level != "info":
            (st.error if i.level == "fehler" else st.warning)(i.text)
    infos = [i for i in issues if i.level == "info"]
    if infos:
        with st.expander(f"Hinweise ({len(infos)})"):
            for i in infos:
                st.write("ℹ️ " + i.text)

# ------------------------------------------------------------------ 3. Erzeugen
st.header("3. Umwandeln und herunterladen")
if not doc["confirmed"]:
    st.warning("Bitte die Rechnung zuerst prüfen, den Haken setzen und **Übernehmen** klicken.")
else:
    meta = make_meta(doc["name"], doc["data"])

    def show(res):
        for i in res.issues:
            if i.level == "fehler":
                st.error(i.text)
        for v in res.validations:
            (st.success if v.ok else st.error)(f"{v.name}: {'bestanden' if v.ok else 'nicht bestanden'}")
            if v.findings and not v.ok:
                with st.expander(f"Details: {v.name}", expanded=True):
                    for f in v.findings:
                        st.write(f"{'❌' if f.level == 'fehler' else '⚠️'} **{f.rule}** – {f.text}")

    c1, c2 = st.columns(2)
    with c1:
        st.subheader("ZUGFeRD (PDF/A-3, EN 16931)")
        if st.button("ZUGFeRD erzeugen", type="primary", width="stretch"):
            with st.spinner("Erzeuge und prüfe …"):
                doc["results"]["zugferd"] = make_zugferd(inv, doc["data"], meta)
        res = doc["results"].get("zugferd")
        if res:
            show(res)
            if res.ok:
                st.download_button("⬇️ ZUGFeRD-PDF herunterladen", res.pdf, file_name=f"{base_name(inv)}_ZUGFeRD.pdf",
                                   mime="application/pdf", type="primary", width="stretch")
    with c2:
        st.subheader("XRechnung (optional)")
        attach = st.checkbox("Originalbeleg einbetten", value=True)
        if st.button("XRechnung erzeugen", width="stretch"):
            with st.spinner("Erzeuge und prüfe …"):
                doc["results"]["xrechnung"] = make_xrechnung(inv, doc["data"], meta, attach)
        res = doc["results"].get("xrechnung")
        if res:
            show(res)
            if res.ok:
                st.download_button("⬇️ XRechnung-XML herunterladen", res.xml, file_name=f"{base_name(inv)}_XRechnung.xml",
                                   mime="application/xml", type="primary", width="stretch")

st.divider()
st.subheader("Daten aller Rechnungen dieser Sitzung")
confirmed = [d["inv"] for d in docs.values() if d["confirmed"]]
if confirmed:
    c1, c2, c3 = st.columns(3)
    c1.download_button("⬇️ Excel", to_xlsx(confirmed), file_name="Rechnungen.xlsx", width="stretch",
                       mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    c2.download_button("⬇️ CSV", to_csv(confirmed), file_name="Rechnungen.csv", mime="text/csv", width="stretch")
    c3.download_button("⬇️ JSON", to_json(confirmed), file_name="Rechnungen.json", mime="application/json", width="stretch")
else:
    st.caption("Erscheint, sobald mindestens eine Rechnung bestätigt ist.")
st.caption("Technisch konvertierte Lieferantenrechnungen sind Arbeitskopien und ersetzen nicht den Originalbeleg.")

"""Rechnungskonverter – lokale Weboberfläche (Streamlit).

Start: start.bat  (oder: python -m streamlit run app.py)
Die Anwendung ist nur unter http://127.0.0.1:8501 erreichbar und sendet keine Daten ins Internet.
"""
from __future__ import annotations

import warnings
from datetime import date, datetime
from pathlib import Path

warnings.filterwarnings("ignore", category=FutureWarning)

import pandas as pd  # noqa: E402
import streamlit as st  # noqa: E402

from rk import checks, storage  # noqa: E402
from rk.config import EXPORTS, load_config, save_config  # noqa: E402
from rk.export import to_csv, to_json, to_xlsx  # noqa: E402
from rk.extract import configure_tesseract, render_pages, tesseract_languages  # noqa: E402
from rk.model import (  # noqa: E402
    D, DOCUMENT_TYPES, FIELDS, PAYMENT_MEANS, ST_CALC, ST_DEFAULT, ST_FOUND, ST_MANUAL, ST_MISSING, ST_UNSURE,
    TAX_CATEGORIES, fmt, fmt_de, num_str,
)
from rk.parse import build_summary_lines  # noqa: E402
from rk.pipeline import convert_xrechnung, convert_zugferd, read_invoice  # noqa: E402
from rk.validate import find_verapdf  # noqa: E402

st.set_page_config(page_title="Rechnungskonverter", page_icon="🧾", layout="wide")

CSS = """
<style>
h1, h2, h3, h4 { color: #0D2B5E !important; }
.stButton > button, .stDownloadButton > button, .stFormSubmitButton > button {
    font-size: 1.05rem; padding: 0.6rem 1.2rem; border-radius: 8px; min-height: 3rem;
}
.stButton > button[kind="primary"], .stFormSubmitButton > button[kind="primary"] {
    background-color: #2E7D32; border-color: #2E7D32;
}
.tile { border: 1px solid #DDE7DF; border-left: 6px solid #2E7D32; border-radius: 10px;
        padding: 0.8rem 1rem; background: #FAFDFB; margin-bottom: 0.4rem; }
.tile b { color: #0D2B5E; font-size: 1.1rem; }
.badge { display:inline-block; padding: 0 6px; border-radius: 6px; font-size: 0.78rem; margin-left: 4px; }
</style>
"""
st.markdown(CSS, unsafe_allow_html=True)

STATUS_BADGE = {
    ST_FOUND: "✅ erkannt", ST_UNSURE: "⚠️ unsicher – bitte prüfen", ST_MISSING: "❌ nicht erkannt",
    ST_CALC: "🧮 berechnet", ST_DEFAULT: "📋 aus Vereinsdaten", ST_MANUAL: "✏️ manuell",
}
STATUS_ICON = {ST_FOUND: "✅", ST_UNSURE: "⚠️", ST_MISSING: "❌", ST_CALC: "🧮", ST_DEFAULT: "📋", ST_MANUAL: "✏️"}
SHORT = {
    "seller_name": "Name", "seller_id": "Kreditor-Nr. im Verein", "seller_street": "Straße, Nr.", "seller_zip": "PLZ",
    "seller_city": "Ort", "seller_country": "Land", "seller_vat_id": "USt-IdNr.", "seller_tax_number": "Steuernummer",
    "seller_contact": "Ansprechpartner", "seller_phone": "Telefon", "seller_email": "E-Mail",
    "buyer_name": "Name", "buyer_street": "Straße, Nr.", "buyer_zip": "PLZ", "buyer_city": "Ort", "buyer_country": "Land",
    "buyer_reference": "Käuferreferenz / Leitweg-ID",
}
PAGES = [
    ("start", "🏠 Startseite"),
    ("upload", "📤 Rechnung hochladen"),
    ("read", "🔍 Rechnungen auslesen"),
    ("review", "✅ Rechnungen prüfen"),
    ("zugferd", "📄 ZUGFeRD erstellen"),
    ("xrechnung", "🧩 XRechnung erstellen"),
    ("export", "⬇️ Export herunterladen"),
    ("archive", "🗂️ Rechnungsarchiv"),
    ("settings", "⚙️ Einstellungen & Systemprüfung"),
]

cfg = load_config()
configure_tesseract(cfg.get("tesseract_pfad", ""))
if "page" not in st.session_state:
    st.session_state.page = "start"


def go(page: str, rid: int | None = None):
    st.session_state.page = page
    if rid is not None:
        st.session_state.selected = rid


# ------------------------------------------------------------------ Navigation
with st.sidebar:
    st.markdown("## 🧾 Rechnungskonverter")
    st.caption("Lokal · ohne Cloud · ohne Datenübertragung")
    for key, label in PAGES:
        st.button(label, key=f"nav_{key}", width="stretch",
                  type="primary" if st.session_state.page == key else "secondary", on_click=go, args=(key,))
    st.divider()
    if not cfg.get("verein_name"):
        st.warning("Bitte zuerst unter **Einstellungen** die Vereinsdaten eintragen.")


def invoice_label(r: dict) -> str:
    parts = [f"#{r['id']}", r.get("seller_name") or r.get("original_name") or "", r.get("invoice_number") or ""]
    if r.get("gross_total"):
        parts.append(fmt_de(r["gross_total"]) + " €")
    return " · ".join(p for p in parts if p) + f"  [{r.get('status') or ''}]"


def pick_invoice(filter_fn=None, key="pick") -> dict | None:
    rows = [r for r in storage.list_all() if (filter_fn(r) if filter_fn else True)]
    if not rows:
        return None
    ids = [r["id"] for r in rows]
    sel = st.session_state.get("selected")
    idx = ids.index(sel) if sel in ids else 0
    choice = st.selectbox("Rechnung auswählen", rows, index=idx, format_func=invoice_label, key=key)
    st.session_state.selected = choice["id"]
    return storage.get(choice["id"])


def original_bytes(rec: dict) -> bytes:
    return Path(rec["stored_path"]).read_bytes()


@st.cache_data(show_spinner=False, max_entries=20)
def preview_images(path: str, sha: str):
    return render_pages(Path(path).read_bytes(), dpi=110)


def show_preview(rec: dict):
    st.markdown("#### Originalrechnung")
    st.caption(f"{rec['original_name']} · unverändert gespeichert")
    try:
        for i, img in enumerate(preview_images(rec["stored_path"], rec["sha256"]), 1):
            st.image(img, caption=f"Seite {i}", width="stretch")
    except Exception as exc:
        st.error(f"Vorschau nicht möglich: {exc}")


def do_read(rid: int, force_ocr: bool = False):
    rec = storage.get(rid)
    data = original_bytes(rec)
    if force_ocr:
        from rk.extract import extract_text
        from rk.parse import parse_invoice
        ex = extract_text(data, cfg.get("ocr_sprache", "deu+eng"), int(cfg.get("ocr_mindest_konfidenz", 70)), force_ocr=True)
        inv = parse_invoice(ex.text, cfg, ex.low_conf_words, is_ocr=True)
        info = {"method": ex.method, "pages": ex.pages, "ocr_confidence": ex.ocr_confidence,
                "warnings": ex.warnings, "embedded_einvoice": ex.embedded_einvoice, "text": ex.text}
    else:
        inv, info = read_invoice(data, cfg)
    storage.update(rid, data_json=inv, extract_json=info, status="ausgelesen", confirmed_at=None,
                   seller_name=inv.get("seller_name"), invoice_number=inv.get("invoice_number"),
                   invoice_date=inv.get("invoice_date"), gross_total=inv.get("gross_total"))
    return inv, info


# ------------------------------------------------------------------ Seiten

def page_start():
    st.title("Rechnungskonverter für unseren Verein")
    st.write("Papier- und PDF-Rechnungen lokal auslesen, prüfen und in **ZUGFeRD** bzw. **XRechnung** umwandeln – "
             "vollständig auf diesem Rechner, ohne Internet.")
    rows = storage.list_all()
    c1, c2, c3, c4 = st.columns(4)
    c1.metric("Rechnungen gesamt", len(rows))
    c2.metric("Zu prüfen", sum(1 for r in rows if r["status"] in ("hochgeladen", "ausgelesen")))
    c3.metric("Geprüft", sum(1 for r in rows if r["confirmed_at"]))
    c4.metric("ZUGFeRD erstellt", sum(1 for r in rows if r["zugferd_path"]))
    st.divider()
    tiles = [
        ("upload", "📤 Rechnung hochladen", "PDF, JPG oder PNG – einzeln oder mehrere per Drag & Drop."),
        ("read", "🔍 Rechnungen auslesen", "Text aus PDF oder per Texterkennung (OCR) gewinnen."),
        ("review", "✅ Rechnungen prüfen", "Original links, erkannte Daten rechts – korrigieren und bestätigen."),
        ("zugferd", "📄 ZUGFeRD erstellen", "PDF/A-3 mit eingebettetem XML (Profil EN 16931) erzeugen und prüfen."),
        ("xrechnung", "🧩 XRechnung erstellen", "Optional: reine XML-Rechnung nach XRechnung 3.0."),
        ("export", "⬇️ Export herunterladen", "ZUGFeRD, XRechnung, Excel, CSV und JSON."),
        ("archive", "🗂️ Rechnungsarchiv", "Alle bearbeiteten Rechnungen, Dubletten, Löschen."),
    ]
    cols = st.columns(2)
    for i, (key, title, text) in enumerate(tiles):
        with cols[i % 2]:
            st.markdown(f"<div class='tile'><b>{title}</b><br>{text}</div>", unsafe_allow_html=True)
            st.button("Öffnen", key=f"tile_{key}", on_click=go, args=(key,), width="stretch")
    st.info("Hinweis: Die erzeugten Dateien sind **technisch konvertierte Lieferantenrechnungen** für die interne "
            "Weiterverarbeitung (z. B. easyVerein). Sie ersetzen nicht den Originalbeleg; dieser bleibt unverändert "
            "und muss weiterhin aufbewahrt werden.")


def page_upload():
    st.title("📤 Rechnung hochladen")
    files = st.file_uploader("Dateien hierher ziehen oder auswählen (PDF, JPG, PNG)", type=["pdf", "jpg", "jpeg", "png"],
                             accept_multiple_files=True)
    auto = st.checkbox("Direkt nach dem Hochladen auslesen", value=True)
    if files and st.button("Hochladen", type="primary"):
        last = None
        for f in files:
            data = f.getvalue()
            with st.spinner(f"Verarbeite {f.name} …"):
                res = storage.store_upload(f.name, data)
                last = res["id"]
                if res["duplicate_of"]:
                    st.warning(f"**{f.name}**: Diese Datei wurde bereits hochgeladen (#{res['duplicate_of']['id']}, "
                               f"{res['duplicate_of']['original_name']}). Mögliche doppelte Rechnung!")
                if auto:
                    inv, info = do_read(res["id"])
                    msg = f"**{f.name}** → #{res['id']} ausgelesen ({'PDF-Text' if info['method'] == 'pdf-text' else 'OCR' if info['method'] == 'ocr' else 'kein Text'})"
                    st.success(msg)
                    for w in info["warnings"]:
                        st.warning(w)
                else:
                    st.success(f"**{f.name}** → #{res['id']} gespeichert")
        if last:
            st.button("Weiter zur Prüfung →", type="primary", on_click=go, args=("review", last))


def page_read():
    st.title("🔍 Rechnungen auslesen")
    rows = storage.list_all()
    todo = [r for r in rows if r["status"] == "hochgeladen"]
    if todo:
        st.write(f"{len(todo)} Rechnung(en) wurden hochgeladen, aber noch nicht ausgelesen.")
        if st.button("Alle jetzt auslesen", type="primary"):
            bar = st.progress(0.0)
            for i, r in enumerate(todo, 1):
                do_read(r["id"])
                bar.progress(i / len(todo))
            st.success("Fertig.")
            st.rerun()
    else:
        st.success("Alle hochgeladenen Rechnungen sind ausgelesen.")
    st.divider()
    st.subheader("Einzelne Rechnung erneut auslesen")
    rec = pick_invoice(key="read_pick")
    if not rec:
        st.info("Noch keine Rechnungen vorhanden.")
        return
    force = st.checkbox("Texterkennung (OCR) erzwingen – z. B. wenn der PDF-Text unbrauchbar ist")
    st.caption("Achtung: Erneutes Auslesen überschreibt bereits geprüfte Angaben dieser Rechnung.")
    if st.button("Erneut auslesen"):
        with st.spinner("Lese aus …"):
            do_read(rec["id"], force_ocr=force)
        st.success("Ausgelesen.")
        rec = storage.get(rec["id"])
    if rec.get("extract"):
        ex = rec["extract"]
        st.write(f"Methode: **{ex['method']}** · Seiten: {ex['pages']}"
                 + (f" · OCR-Sicherheit: {ex['ocr_confidence']:.0f} %" if ex.get("ocr_confidence") else ""))
        for w in ex.get("warnings", []):
            st.warning(w)
        with st.expander("Erkannter Rohtext"):
            st.text(ex.get("text") or "(kein Text)")
        st.button("Weiter zur Prüfung →", type="primary", on_click=go, args=("review", rec["id"]))


def _field(inv, key, col, kind="text", options=None):
    status = inv["status"].get(key, ST_MISSING if not inv.get(key) else ST_FOUND)
    label = f"{STATUS_ICON.get(status, '')} {SHORT.get(key, FIELDS[key][0])}"
    badge = label
    wkey = f"f_{st.session_state.selected}_{st.session_state.get('ver', '')}_{key}"
    help_ = f"{FIELDS[key][0]} – EN 16931 {FIELDS[key][1]} – Status: {STATUS_BADGE.get(status, '')}"
    with col:
        if kind == "date":
            val = None
            if inv.get(key):
                try:
                    val = date.fromisoformat(inv[key])
                except ValueError:
                    val = None
            v = st.date_input(badge, value=val, format="DD.MM.YYYY", key=wkey, help=help_)
            return v.isoformat() if v else ""
        if kind == "select":
            keys = list(options)
            cur = inv.get(key) or ""
            if cur not in keys:
                keys = [""] + keys
            return st.selectbox(badge, keys, index=keys.index(cur) if cur in keys else 0,
                                format_func=lambda k: options.get(k, "– bitte wählen –"), key=wkey, help=help_)
        if kind == "amount":
            v = st.text_input(badge, value=fmt_de(inv.get(key)) if inv.get(key) else "", key=wkey, help=help_)
            return fmt(v) if D(v) is not None else ""
        return st.text_input(badge, value=inv.get(key) or "", key=wkey, help=help_).strip()


def page_review():
    st.title("✅ Rechnungen prüfen")
    rec = pick_invoice(lambda r: r["status"] != "hochgeladen", key="review_pick")
    if not rec:
        st.info("Noch keine ausgelesene Rechnung vorhanden. Bitte zuerst hochladen.")
        return
    inv = rec["data"]
    ex = rec.get("extract") or {}
    import hashlib
    st.session_state.ver = hashlib.md5((rec.get("data_json") or "").encode("utf-8")).hexdigest()[:8]
    left, right = st.columns([4, 6], gap="large")
    with left:
        show_preview(rec)
    with right:
        st.markdown("#### Erkannte Rechnungsdaten")
        if rec.get("confirmed_at"):
            st.success(f"Geprüft und bestätigt am {rec['confirmed_at'][:16].replace('T', ' ')}.")
        for w in ex.get("warnings", []):
            st.warning(w)
        for n in inv.get("notes", []):
            st.info(n)
        dups = storage.find_duplicates(rec["id"], rec["sha256"], inv.get("seller_name", ""), inv.get("invoice_number", ""))
        for d in dups:
            st.error(f"Mögliche doppelte Rechnung: #{d['id']} ({d['original_name']}) – {d['grund']}.")

        st.caption("Legende: ✅ erkannt · ⚠️ unsicher – bitte prüfen · ❌ nicht erkannt · 🧮 berechnet · "
                   "📋 aus Vereinsdaten · ✏️ manuell geändert")
        new = dict(inv)
        with st.form(f"form_{rec['id']}"):
            st.markdown("**Rechnungssteller (Lieferant)**")
            c1, c2 = st.columns([2, 1])
            new["seller_name"] = _field(inv, "seller_name", c1)
            new["seller_id"] = _field(inv, "seller_id", c2)
            c1, c2, c3, c4 = st.columns([3, 1.5, 2, 1.1])
            new["seller_street"] = _field(inv, "seller_street", c1)
            new["seller_zip"] = _field(inv, "seller_zip", c2)
            new["seller_city"] = _field(inv, "seller_city", c3)
            new["seller_country"] = _field(inv, "seller_country", c4).upper()
            c1, c2 = st.columns(2)
            new["seller_vat_id"] = _field(inv, "seller_vat_id", c1)
            new["seller_tax_number"] = _field(inv, "seller_tax_number", c2)
            c1, c2, c3 = st.columns(3)
            new["seller_contact"] = _field(inv, "seller_contact", c1)
            new["seller_phone"] = _field(inv, "seller_phone", c2)
            new["seller_email"] = _field(inv, "seller_email", c3)

            st.markdown("**Rechnungsempfänger**")
            c1, c2 = st.columns([2, 1])
            new["buyer_name"] = _field(inv, "buyer_name", c1)
            new["buyer_reference"] = _field(inv, "buyer_reference", c2)
            c1, c2, c3, c4 = st.columns([3, 1.5, 2, 1.1])
            new["buyer_street"] = _field(inv, "buyer_street", c1)
            new["buyer_zip"] = _field(inv, "buyer_zip", c2)
            new["buyer_city"] = _field(inv, "buyer_city", c3)
            new["buyer_country"] = _field(inv, "buyer_country", c4).upper()

            st.markdown("**Rechnungsangaben**")
            c1, c2, c3 = st.columns(3)
            new["invoice_number"] = _field(inv, "invoice_number", c1)
            new["document_type"] = _field(inv, "document_type", c2, "select", DOCUMENT_TYPES)
            new["currency"] = _field(inv, "currency", c3).upper()
            new["invoice_date"] = _field(inv, "invoice_date", c1, "date")
            new["delivery_date"] = _field(inv, "delivery_date", c2, "date")
            new["due_date"] = _field(inv, "due_date", c3, "date")

            st.markdown("**Beträge**")
            c1, c2, c3, c4 = st.columns(4)
            new["net_total"] = _field(inv, "net_total", c1, "amount")
            new["tax_total"] = _field(inv, "tax_total", c2, "amount")
            new["gross_total"] = _field(inv, "gross_total", c3, "amount")
            new["paid_amount"] = _field(inv, "paid_amount", c4, "amount")

            st.markdown(f"**Umsatzsteuer je Satz** {STATUS_ICON.get(inv['status'].get('tax_breakdown', ST_MISSING))}")
            tb = pd.DataFrame(inv.get("tax_breakdown") or [], columns=["category", "rate", "basis", "amount", "exemption_reason"])
            tb_ed = st.data_editor(
                tb, num_rows="dynamic", width="stretch", key=f"tb_{rec['id']}_{st.session_state.ver}",
                column_config={
                    "category": st.column_config.SelectboxColumn("Kategorie", options=list(TAX_CATEGORIES), required=True,
                                                                 help="; ".join(f"{k} = {v}" for k, v in TAX_CATEGORIES.items())),
                    "rate": st.column_config.TextColumn("Satz %"),
                    "basis": st.column_config.TextColumn("Netto-Basis"),
                    "amount": st.column_config.TextColumn("Steuerbetrag"),
                    "exemption_reason": st.column_config.TextColumn("Befreiungsgrund (bei E/AE)"),
                })

            st.markdown(f"**Rechnungspositionen** {STATUS_ICON.get(inv['status'].get('lines', ST_MISSING))}"
                        + (" · *Sammelposition – bitte bestätigen*" if inv.get("lines_are_summary") else ""))
            ln = pd.DataFrame(inv.get("lines") or [], columns=["description", "quantity", "unit", "unit_price", "net_amount", "tax_rate", "tax_category"])
            ln_ed = st.data_editor(
                ln, num_rows="dynamic", width="stretch", key=f"ln_{rec['id']}_{st.session_state.ver}",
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
            new["iban"] = _field(inv, "iban", c1).replace(" ", "").upper()
            new["bic"] = _field(inv, "bic", c2).upper()
            new["payment_means"] = _field(inv, "payment_means", c3, "select", PAYMENT_MEANS)
            new["payment_terms"] = _field(inv, "payment_terms", st.container())

            st.divider()
            confirm = st.checkbox("Ich habe alle Angaben mit der Originalrechnung verglichen und bestätige sie.",
                                  value=bool(rec.get("confirmed_at")))
            saved = st.form_submit_button("💾 Speichern", type="primary", width="stretch")

        def clean_rows(df, money_cols):
            rows = []
            for r in df.fillna("").to_dict("records"):
                if not any(str(v).strip() for v in r.values()):
                    continue
                for c in money_cols:
                    if c in r and D(r[c]) is not None:
                        r[c] = fmt(r[c]) if c not in ("rate", "tax_rate", "quantity") else num_str(r[c])
                rows.append({k: ("" if v is None else str(v)) for k, v in r.items()})
            return rows

        if saved:
            new["tax_breakdown"] = clean_rows(tb_ed, ["rate", "basis", "amount"])
            new["lines"] = clean_rows(ln_ed, ["quantity", "unit_price", "net_amount", "tax_rate"])
            for l in new["lines"]:
                l["unit"] = l.get("unit") or "C62"
                l["tax_category"] = l.get("tax_category") or "S"
            changed = False
            for k in FIELDS:
                if (new.get(k) or "") != (inv.get(k) or ""):
                    new["status"][k] = ST_MANUAL if new.get(k) else ST_MISSING
                    changed = True
            if new["lines"] != (inv.get("lines") or []):
                new["status"]["lines"] = ST_MANUAL if new["lines"] else ST_MISSING
                new["lines_are_summary"] = False
                changed = True
            if new["tax_breakdown"] != (inv.get("tax_breakdown") or []):
                new["status"]["tax_breakdown"] = ST_MANUAL
                changed = True
            confirmed_at = datetime.now().isoformat(timespec="seconds") if confirm else None
            if changed:
                storage.log.info("Rechnung #%s: Angaben manuell geändert", rec["id"])
            storage.update(rec["id"], data_json=new, confirmed_at=confirmed_at,
                           status="geprüft" if confirm else "ausgelesen",
                           seller_name=new.get("seller_name"), invoice_number=new.get("invoice_number"),
                           invoice_date=new.get("invoice_date"), gross_total=new.get("gross_total"))
            storage.log.info("Rechnung #%s gespeichert (bestätigt=%s)", rec["id"], bool(confirm))
            st.success("Gespeichert." + (" Die Rechnung ist bestätigt." if confirm else " Noch nicht bestätigt."))
            st.rerun()

        # Hilfen außerhalb des Formulars
        c1, c2 = st.columns(2)
        if inv.get("tax_breakdown") and not inv.get("lines"):
            if c1.button("➕ Sammelposition je Steuersatz übernehmen", width="stretch",
                         help="Erzeugt pro Steuersatz eine Position 'Leistung gemäß Originalrechnung'. Nur verwenden, wenn die Einzelpositionen nicht benötigt werden."):
                inv["lines"] = build_summary_lines(inv)
                inv["lines_are_summary"] = True
                inv["status"]["lines"] = ST_CALC
                storage.update(rec["id"], data_json=inv, confirmed_at=None, status="ausgelesen")
                st.rerun()
        if inv.get("detected_positions") and not inv.get("lines"):
            if c2.button("➕ Erkannte Positionen übernehmen (bitte prüfen)", width="stretch"):
                inv["lines"] = inv.pop("detected_positions")
                inv["status"]["lines"] = ST_UNSURE
                storage.update(rec["id"], data_json=inv, confirmed_at=None, status="ausgelesen")
                st.rerun()

        st.markdown("#### Prüfergebnis")
        issues = checks.plausibility(inv) + checks.required_zugferd(inv)
        errs = [i for i in issues if i.level == "fehler"]
        if not errs:
            st.success("Keine blockierenden Fehler für ZUGFeRD gefunden.")
        order = {"fehler": 0, "warnung": 1, "info": 2}
        for i in sorted(issues, key=lambda x: order[x.level]):
            if i.level == "info":
                continue
            {"fehler": st.error, "warnung": st.warning}[i.level](i.text)
        infos = [i for i in issues if i.level == "info"]
        if infos:
            with st.expander(f"Hinweise ({len(infos)})"):
                for i in infos:
                    st.write("ℹ️ " + i.text)
        if rec.get("confirmed_at") and not errs:
            st.button("Weiter: ZUGFeRD erstellen →", type="primary", on_click=go, args=("zugferd", rec["id"]))


def _show_conversion(res, kind):
    for i in res.issues:
        if i.level == "fehler":
            st.error(i.text)
    for v in res.validations:
        if v.skipped:
            st.info(f"{v.name}: {v.note}")
            continue
        if v.ok:
            st.success(f"{v.name}: bestanden" + (f" ({len(v.warnings)} Hinweis(e))" if v.warnings else ""))
        else:
            st.error(f"{v.name}: nicht bestanden")
        with st.expander(f"Details: {v.name}", expanded=not v.ok):
            if not v.findings:
                st.write("Keine Beanstandungen.")
            for f in v.findings:
                st.write(f"{'❌' if f.level == 'fehler' else '⚠️'} **{f.rule}** – {f.text}")


def page_zugferd():
    st.title("📄 ZUGFeRD erstellen")
    st.caption("Profil EN 16931 (ZUGFeRD 2.x „Comfort“ / Factur-X). Ausgabe: PDF/A-3b mit eingebetteter factur-x.xml "
               "und dem unveränderten Originalbeleg als Anhang.")
    rec = pick_invoice(lambda r: bool(r["confirmed_at"]), key="zf_pick")
    if not rec:
        st.info("Es gibt noch keine geprüfte und bestätigte Rechnung. Bitte zuerst unter **Rechnungen prüfen** bestätigen.")
        return
    inv = rec["data"]
    if inv.get("lines_are_summary"):
        st.info("Diese Rechnung verwendet eine Sammelposition je Steuersatz statt Einzelpositionen.")
    if st.button("ZUGFeRD-Datei erzeugen und prüfen", type="primary"):
        with st.spinner("Erzeuge und validiere …"):
            res = convert_zugferd(rec, inv, original_bytes(rec))
        st.session_state[f"zf_{rec['id']}"] = res.ok
        if not res.validations and res.issues:
            st.error("Die Konvertierung wurde gestoppt, weil Pflichtangaben fehlen oder Beträge nicht stimmen:")
        _show_conversion(res, "zugferd")
        if res.ok:
            st.success("Die ZUGFeRD-Datei ist technisch gültig.")
    rec = storage.get(rec["id"])
    if rec.get("zugferd_path") and Path(rec["zugferd_path"]).exists():
        p = Path(rec["zugferd_path"])
        st.download_button(f"⬇️ {p.name} herunterladen", p.read_bytes(), file_name=p.name, mime="application/pdf",
                           type="primary")
        if not find_verapdf():
            st.caption("Tipp: Für eine vollständige PDF/A-Prüfung kann optional veraPDF installiert werden (siehe README).")


def page_xrechnung():
    st.title("🧩 XRechnung erstellen (optional)")
    st.caption("XRechnung 3.0, CII-Syntax. Für Eingangsrechnungen fachlich meist nicht nötig. XRechnung verlangt u. a. "
               "Käuferreferenz/Leitweg-ID sowie Telefon und E-Mail des Lieferanten.")
    rec = pick_invoice(lambda r: bool(r["confirmed_at"]), key="xr_pick")
    if not rec:
        st.info("Es gibt noch keine geprüfte und bestätigte Rechnung.")
        return
    attach = st.checkbox("Originalbeleg in die XRechnung einbetten (empfohlen)", value=True)
    if st.button("XRechnung erzeugen und prüfen", type="primary"):
        with st.spinner("Erzeuge und validiere …"):
            res = convert_xrechnung(rec, rec["data"], original_bytes(rec), attach_original=attach)
        if not res.validations and res.issues:
            st.error("Die XRechnung wurde nicht erzeugt, weil Pflichtangaben fehlen. Bitte unter **Rechnungen prüfen** ergänzen:")
        _show_conversion(res, "xrechnung")
    rec = storage.get(rec["id"])
    if rec.get("xrechnung_path") and Path(rec["xrechnung_path"]).exists():
        p = Path(rec["xrechnung_path"])
        st.download_button(f"⬇️ {p.name} herunterladen", p.read_bytes(), file_name=p.name, mime="application/xml",
                           type="primary")


def page_export():
    st.title("⬇️ Export herunterladen")
    rows = [r for r in storage.list_all() if r["status"] != "hochgeladen"]
    if not rows:
        st.info("Noch keine Rechnungsdaten vorhanden.")
        return
    only_confirmed = st.checkbox("Nur geprüfte Rechnungen", value=True)
    if only_confirmed:
        rows = [r for r in rows if r["confirmed_at"]]
    chosen = st.multiselect("Rechnungen", rows, default=rows, format_func=invoice_label)
    invs = [dict(storage.get(r["id"])["data"], archiv_id=r["id"]) for r in chosen]
    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    if invs:
        c1, c2, c3 = st.columns(3)
        for col, (label, data, fname, mime) in zip((c1, c2, c3), (
            ("Excel (.xlsx)", to_xlsx(invs), f"Rechnungen_{stamp}.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            ("CSV (;)", to_csv(invs), f"Rechnungen_{stamp}.csv", "text/csv"),
            ("JSON", to_json(invs), f"Rechnungen_{stamp}.json", "application/json"),
        )):
            if col.download_button(f"⬇️ {label}", data, file_name=fname, mime=mime, width="stretch"):
                (EXPORTS / fname).write_bytes(data)
    st.divider()
    st.subheader("Einzeldateien")
    for r in chosen:
        files = [Path(p) for p in (r["zugferd_path"], r["xrechnung_path"]) if p and Path(p).exists()]
        if not files:
            continue
        st.write(invoice_label(r))
        cols = st.columns(len(files))
        for c, p in zip(cols, files):
            c.download_button(f"⬇️ {p.name}", p.read_bytes(), file_name=p.name, key=f"dl_{r['id']}_{p.name}",
                              width="stretch")


def page_archive():
    st.title("🗂️ Rechnungsarchiv")
    st.caption("Arbeitskopien dieser Anwendung. Der Originalbeleg muss zusätzlich gemäß den Aufbewahrungsfristen archiviert werden.")
    rows = storage.list_all()
    if rows:
        df = pd.DataFrame([{
            "Nr.": r["id"], "Datei": r["original_name"], "Lieferant": r["seller_name"], "Rechnungs-Nr.": r["invoice_number"],
            "Datum": r["invoice_date"], "Brutto": fmt_de(r["gross_total"]) if r["gross_total"] else "",
            "Status": r["status"], "Geprüft": "ja" if r["confirmed_at"] else "nein",
            "ZUGFeRD": "ja" if r["zugferd_path"] else "", "XRechnung": "ja" if r["xrechnung_path"] else "",
        } for r in rows])
        st.dataframe(df, width="stretch", hide_index=True)
        # Dubletten-Übersicht
        seen, dup_msgs = {}, []
        for r in rows:
            key = ((r["invoice_number"] or "").strip().lower(), (r["seller_name"] or "").strip().lower()[:10])
            if key[0] and key in seen:
                dup_msgs.append(f"#{r['id']} und #{seen[key]}: gleiche Rechnungsnummer „{r['invoice_number']}“ beim gleichen Lieferanten")
            seen.setdefault(key, r["id"])
            if sum(1 for x in rows if x["sha256"] == r["sha256"]) > 1 and r["id"] == max(x["id"] for x in rows if x["sha256"] == r["sha256"]):
                dup_msgs.append(f"#{r['id']}: identische Datei mehrfach hochgeladen")
        for m in dup_msgs:
            st.warning("Mögliche Dublette: " + m)
        c1, c2 = st.columns(2)
        with c1:
            rec = pick_invoice(key="arch_pick")
            b1, b2 = st.columns(2)
            b1.button("Öffnen / prüfen", on_click=go, args=("review", rec["id"]), width="stretch")
            if b2.button("🗑️ Diese Rechnung löschen", width="stretch"):
                storage.delete(rec["id"])
                st.session_state.pop("selected", None)
                st.rerun()
    else:
        st.info("Das Archiv ist leer.")
    st.divider()
    st.subheader("Alle gespeicherten Rechnungen löschen")
    st.write("Löscht **alle** hochgeladenen Dateien, erzeugten Dateien, Exporte und die Datenbank dieser Anwendung "
             "unwiderruflich. Die Vereinsdaten unter Einstellungen bleiben erhalten.")
    txt = st.text_input("Zur Bestätigung LÖSCHEN eingeben")
    if st.button("Alles löschen", disabled=txt.strip() != "LÖSCHEN"):
        storage.delete_everything()
        st.session_state.pop("selected", None)
        st.success("Alle Rechnungsdaten wurden gelöscht.")


def page_settings():
    st.title("⚙️ Einstellungen & Systemprüfung")
    with st.form("cfg"):
        st.subheader("Vereinsdaten (Rechnungsempfänger)")
        st.caption("Werden als Vorschlag für den Rechnungsempfänger verwendet und helfen, Lieferant und Verein zu unterscheiden.")
        c1, c2 = st.columns(2)
        new = dict(cfg)
        new["verein_name"] = c1.text_input("Name des Vereins", cfg.get("verein_name", ""))
        new["verein_strasse"] = c2.text_input("Straße und Hausnummer", cfg.get("verein_strasse", ""))
        c3, c4, c5 = st.columns([1, 2, 1])
        new["verein_plz"] = c3.text_input("PLZ", cfg.get("verein_plz", ""))
        new["verein_ort"] = c4.text_input("Ort", cfg.get("verein_ort", ""))
        new["verein_land"] = c5.text_input("Land", cfg.get("verein_land", "DE"))
        c6, c7, c8 = st.columns(3)
        new["verein_ust_id"] = c6.text_input("USt-IdNr. des Vereins (falls vorhanden)", cfg.get("verein_ust_id", ""))
        new["verein_steuernummer"] = c7.text_input("Steuernummer des Vereins", cfg.get("verein_steuernummer", ""))
        new["verein_iban"] = c8.text_input("Eigene IBAN (wird beim Auslesen ignoriert)", cfg.get("verein_iban", ""))
        new["standard_kaeuferreferenz"] = st.text_input("Standard-Käuferreferenz (nur für XRechnung nötig)", cfg.get("standard_kaeuferreferenz", ""))
        st.subheader("Texterkennung")
        new["tesseract_pfad"] = st.text_input("Pfad zu tesseract.exe (leer = automatisch suchen)", cfg.get("tesseract_pfad", ""))
        new["ocr_mindest_konfidenz"] = st.slider("Ab welcher Erkennungssicherheit gilt ein Wort als sicher? (%)", 40, 95,
                                                 int(cfg.get("ocr_mindest_konfidenz", 70)))
        if st.form_submit_button("Speichern", type="primary"):
            save_config(new)
            st.success("Gespeichert.")
            st.rerun()

    st.subheader("Systemprüfung")
    tpath = configure_tesseract(cfg.get("tesseract_pfad", ""))
    langs = tesseract_languages() if tpath else []
    checks_ = [
        ("Tesseract OCR", bool(tpath), tpath or "nicht gefunden – gescannte Rechnungen können nicht gelesen werden"),
        ("Deutsches Sprachpaket (deu)", "deu" in langs, ", ".join(langs) or "–"),
    ]
    try:
        import saxonche  # noqa: F401
        checks_.append(("Saxon-HE (Regelprüfung)", True, "vorhanden"))
    except Exception:
        checks_.append(("Saxon-HE (Regelprüfung)", False, "fehlt – install.bat erneut ausführen"))
    checks_.append(("veraPDF (optionale PDF/A-Vollprüfung)", bool(find_verapdf()), find_verapdf() or "nicht installiert (optional)"))
    for name, ok, detail in checks_:
        (st.success if ok else st.warning)(f"{name}: {detail}")
    st.caption("Netzwerk: Die Anwendung lauscht nur auf 127.0.0.1 (dieser Rechner) und sendet keine Nutzungsstatistiken.")


{
    "start": page_start, "upload": page_upload, "read": page_read, "review": page_review, "zugferd": page_zugferd,
    "xrechnung": page_xrechnung, "export": page_export, "archive": page_archive, "settings": page_settings,
}[st.session_state.page]()

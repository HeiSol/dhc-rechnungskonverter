"""Konvertierung ohne Datenbank und ohne Dateisystem (für die Web-Version und intern genutzt).

Alle Funktionen arbeiten nur mit Bytes im Arbeitsspeicher.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import datetime

from . import checks
from .cii import build_cii
from .extract import extract_text, is_pdf
from .parse import parse_invoice
from .validate import Finding, ValidationResult, check_pdfa3_structure, validate_cii


@dataclass
class Result:
    ok: bool
    issues: list = field(default_factory=list)
    validations: list[ValidationResult] = field(default_factory=list)
    xml: bytes | None = None
    pdf: bytes | None = None


def make_meta(original_name: str, original: bytes) -> dict:
    return {"original_name": original_name or "Originalbeleg", "sha256": hashlib.sha256(original).hexdigest(),
            "created": datetime.now().strftime("%d.%m.%Y %H:%M")}


def safe_name(name: str) -> str:
    import re
    from pathlib import Path

    stem, ext = Path(name).stem, Path(name).suffix.lower()
    stem = re.sub(r"[^A-Za-z0-9ÄÖÜäöüß._ -]", "_", stem).strip(" .")[:80] or "beleg"
    return stem + ext


def base_name(inv: dict) -> str:
    seller = safe_name((inv.get("seller_name") or "Lieferant")[:30]).replace(" ", "_")
    num = safe_name(inv.get("invoice_number") or "ohneNr").replace(" ", "_")
    return f"{inv.get('invoice_date', '')}_{seller}_{num}".strip("_")


def make_zugferd(inv: dict, original: bytes, meta: dict) -> Result:
    issues = checks.required_zugferd(inv) + checks.plausibility(inv)
    if checks.blocking(issues):
        return Result(False, issues)
    xml = build_cii(inv, meta, xrechnung=False)
    vals = validate_cii(xml, xrechnung=False)
    if not all(v.ok for v in vals):
        return Result(False, issues, vals, xml=xml)
    from .pdfa import build_zugferd_pdf
    import facturx

    pdf = build_zugferd_pdf(original, safe_name(meta["original_name"]), xml, inv, meta)
    vals.append(check_pdfa3_structure(pdf))
    _fn, xml_back = facturx.get_xml_from_pdf(pdf, check_xsd=False)
    if xml_back != xml:
        vals.append(ValidationResult("Rücklesen des eingebetteten XML", False,
                                     [Finding("FX-READBACK", "fehler", "Das im PDF eingebettete XML weicht vom erzeugten XML ab.")]))
    return Result(all(v.ok for v in vals), issues, vals, xml, pdf)


def make_xrechnung(inv: dict, original: bytes, meta: dict, attach_original: bool = True) -> Result:
    issues = checks.required_xrechnung(inv) + checks.plausibility(inv)
    if checks.blocking(issues):
        return Result(False, issues)
    mime = "application/pdf" if is_pdf(original) else ("image/png" if original[:4] == b"\x89PNG" else "image/jpeg")
    xml = build_cii(inv, meta, xrechnung=True, attach_original=original if attach_original else None,
                    original_name=safe_name(meta["original_name"]), original_mime=mime)
    vals = validate_cii(xml, xrechnung=True)
    for v in vals:  # Factur-X-Profilkennung (BT-24) gilt nicht für XRechnung
        v.findings = [f for f in v.findings if f.rule != "FX-SCH-A-000556"]
        v.ok = not any(f.level == "fehler" for f in v.findings)
    return Result(all(v.ok for v in vals), issues, vals, xml=xml)


def read_invoice(data: bytes, cfg: dict) -> tuple[dict, dict]:
    ex = extract_text(data, cfg.get("ocr_sprache", "deu+eng"), int(cfg.get("ocr_mindest_konfidenz", 70)))
    inv = parse_invoice(ex.text, cfg, ex.low_conf_words if ex.method == "ocr" else None, is_ocr=ex.method == "ocr")
    info = {
        "method": ex.method, "pages": ex.pages, "ocr_confidence": ex.ocr_confidence,
        "warnings": ex.warnings, "embedded_einvoice": ex.embedded_einvoice, "text": ex.text,
    }
    if ex.method == "ocr":
        inv["notes"].insert(0, "Text wurde per OCR erkannt – Ziffern (0/O, 1/l, 5/S, 8/B) besonders prüfen.")
    if ex.embedded_einvoice:
        inv["notes"].insert(0, f"Die Datei enthält bereits eine E-Rechnung ({ex.embedded_einvoice}). Eine Konvertierung ist nicht nötig – bitte das Original verwenden.")
    return inv, info

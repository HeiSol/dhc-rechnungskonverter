"""Ablauf: Auslesen -> Prüfen -> Konvertieren -> Validieren."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from . import checks, storage
from .cii import build_cii
from .extract import extract_text, is_pdf
from .convert import read_invoice  # noqa: F401  (für app.py)
from .parse import parse_invoice  # noqa: F401
from .validate import Finding, ValidationResult, check_pdfa3_structure, check_verapdf, validate_cii


@dataclass
class ConversionResult:
    ok: bool
    issues: list = field(default_factory=list)
    validations: list[ValidationResult] = field(default_factory=list)
    xml: bytes | None = None
    pdf: bytes | None = None
    pdf_path: Path | None = None
    xml_path: Path | None = None


def _meta(rec: dict) -> dict:
    return {"original_name": rec.get("original_name") or "Originalbeleg", "sha256": rec.get("sha256", ""),
            "created": datetime.now().strftime("%d.%m.%Y %H:%M")}


def _base_name(inv: dict) -> str:
    seller = storage.safe_name((inv.get("seller_name") or "Lieferant")[:30]).replace(" ", "_")
    num = storage.safe_name(inv.get("invoice_number") or "ohneNr").replace(" ", "_")
    return f"{inv.get('invoice_date', '')}_{seller}_{num}".strip("_")


def convert_zugferd(rec: dict, inv: dict, original: bytes) -> ConversionResult:
    issues = checks.required_zugferd(inv) + checks.plausibility(inv)
    if checks.blocking(issues):
        return ConversionResult(False, issues)
    meta = _meta(rec)
    xml = build_cii(inv, meta, xrechnung=False)
    vals = validate_cii(xml, xrechnung=False)
    if not all(v.ok for v in vals):
        return ConversionResult(False, issues, vals, xml=xml)
    from .pdfa import build_zugferd_pdf

    pdf = build_zugferd_pdf(original, storage.safe_name(meta["original_name"]), xml, inv, meta)
    out = storage.output_dir(rec["id"])
    base = _base_name(inv)
    pdf_path = out / f"{base}_ZUGFeRD.pdf"
    pdf_path.write_bytes(pdf)
    (out / f"{base}_factur-x.xml").write_bytes(xml)
    vals.append(check_pdfa3_structure(pdf))
    vals.append(check_verapdf(pdf_path))
    # eingebettetes XML aus dem fertigen PDF erneut auslesen und prüfen
    import facturx

    _fn, xml_back = facturx.get_xml_from_pdf(pdf, check_xsd=False)
    if xml_back != xml:
        vals.append(ValidationResult("Rücklesen des eingebetteten XML", False,
                                     [Finding("FX-READBACK", "fehler", "Das im PDF eingebettete XML weicht vom erzeugten XML ab.")]))
    ok = all(v.ok for v in vals)
    if ok:
        storage.update(rec["id"], zugferd_path=str(pdf_path), status="ZUGFeRD erstellt")
    else:  # ungültige Dateien nicht zum Download anbieten
        pdf_path.unlink(missing_ok=True)
        pdf_path = None
        storage.update(rec["id"], zugferd_path=None, status="ZUGFeRD fehlerhaft")
    storage.log.info("ZUGFeRD #%s erzeugt: %s (valide=%s)", rec["id"], pdf_path.name, ok)
    return ConversionResult(ok, issues, vals, xml, pdf, pdf_path)


def convert_xrechnung(rec: dict, inv: dict, original: bytes, attach_original: bool = True) -> ConversionResult:
    issues = checks.required_xrechnung(inv) + checks.plausibility(inv)
    if checks.blocking(issues):
        return ConversionResult(False, issues)
    meta = _meta(rec)
    mime = "application/pdf" if is_pdf(original) else ("image/png" if original[:4] == b"\x89PNG" else "image/jpeg")
    xml = build_cii(inv, meta, xrechnung=True,
                    attach_original=original if attach_original else None,
                    original_name=storage.safe_name(meta["original_name"]), original_mime=mime)
    vals = validate_cii(xml, xrechnung=True)
    # Die Factur-X-Regel zur Profilkennung (BT-24) gilt nicht für XRechnung
    for v in vals:
        v.findings = [f for f in v.findings if not (f.rule == "FX-SCH-A-000556")]
        v.ok = not any(f.level == "fehler" for f in v.findings)
    ok = all(v.ok for v in vals)
    out = storage.output_dir(rec["id"])
    path = out / f"{_base_name(inv)}_XRechnung.xml"
    if ok:
        path.write_bytes(xml)
        storage.update(rec["id"], xrechnung_path=str(path))
        storage.log.info("XRechnung #%s erzeugt: %s", rec["id"], path.name)
    return ConversionResult(ok, issues, vals, xml=xml, xml_path=path if ok else None)

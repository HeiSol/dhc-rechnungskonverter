"""Lokale Validierung von CII-XML (ZUGFeRD/Factur-X EN 16931 und XRechnung).

Alles läuft offline:
* XML-Schema (XSD) mit lxml
* EN-16931-/Factur-X-Geschäftsregeln (Schematron, kompiliert als XSLT 2.0) mit Saxon-HE (saxonche)
* XRechnung-Regeln (KoSIT, kompiliert als XSLT 2.0) mit Saxon-HE
* PDF/A-3-Strukturprüfung (eigene Prüfung) und optional veraPDF, falls lokal installiert
"""
from __future__ import annotations

import io
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from lxml import etree

from .config import RESOURCES

FX_DIR = RESOURCES / "facturx-en16931"
XR_DIR = RESOURCES / "xrechnung"


@dataclass
class Finding:
    rule: str
    level: str  # "fehler" | "warnung"
    text: str
    location: str = ""


@dataclass
class ValidationResult:
    name: str
    ok: bool
    findings: list[Finding] = field(default_factory=list)
    skipped: bool = False
    note: str = ""

    @property
    def errors(self):
        return [f for f in self.findings if f.level == "fehler"]

    @property
    def warnings(self):
        return [f for f in self.findings if f.level == "warnung"]


_xsd_cache: dict[str, etree.XMLSchema] = {}


def check_xsd(xml_bytes: bytes) -> ValidationResult:
    key = "fx"
    if key not in _xsd_cache:
        _xsd_cache[key] = etree.XMLSchema(etree.parse(str(FX_DIR / "Factur-X_EN16931.xsd")))
    schema = _xsd_cache[key]
    doc = etree.fromstring(xml_bytes)
    ok = schema.validate(doc)
    findings = [
        Finding("XSD", "fehler", f"Zeile {e.line}: {e.message}") for e in schema.error_log
    ]
    return ValidationResult("XML-Schema (Factur-X EN 16931)", ok, findings)


_saxon = {}


def _run_xslt(xsl_path: Path, xml_bytes: bytes) -> bytes:
    from saxonche import PySaxonProcessor

    if "proc" not in _saxon:
        _saxon["proc"] = PySaxonProcessor(license=False)
    proc = _saxon["proc"]
    key = str(xsl_path)
    if key not in _saxon:
        xslt = proc.new_xslt30_processor()
        xslt.set_cwd(str(xsl_path.parent))
        _saxon[key] = xslt.compile_stylesheet(stylesheet_file=str(xsl_path))
    executable = _saxon[key]
    node = proc.parse_xml(xml_text=xml_bytes.decode("utf-8"))
    out = executable.transform_to_string(xdm_node=node)
    return out.encode("utf-8")


def _svrl_findings(svrl: bytes) -> list[Finding]:
    """Liest SVRL (Factur-X-XSLT) oder unser vereinfachtes Ergebnisformat."""
    root = etree.fromstring(svrl)
    ns = {"svrl": "http://purl.oclc.org/dsdl/svrl"}
    findings = []
    for fa in root.xpath("//svrl:failed-assert|//svrl:successful-report", namespaces=ns):
        flag = (fa.get("flag") or "fatal").lower()
        text = " ".join("".join(fa.xpath("svrl:text//text()", namespaces=ns)).split())
        findings.append(
            Finding(fa.get("id") or "", "warnung" if flag in ("warning", "information") else "fehler",
                    text, fa.get("location") or "")
        )
    for fa in root.iter("failed"):
        flag = (fa.get("flag") or "fatal").lower()
        text = " ".join("".join(fa.itertext()).split())
        findings.append(
            Finding(fa.get("id") or "", "warnung" if flag in ("warning", "information") else "fehler",
                    text, fa.get("location") or "")
        )
    return findings


def check_en16931_rules(xml_bytes: bytes) -> ValidationResult:
    try:
        svrl = _run_xslt(FX_DIR / "FACTUR-X_EN16931.xslt", xml_bytes)
    except Exception as exc:  # pragma: no cover
        return ValidationResult("Geschäftsregeln EN 16931", False,
                                [Finding("SAXON", "fehler", f"Regelprüfung nicht ausführbar: {exc}")])
    findings = _svrl_findings(svrl)
    return ValidationResult("Geschäftsregeln EN 16931 / Factur-X", not any(f.level == "fehler" for f in findings), findings)


def check_xrechnung_rules(xml_bytes: bytes) -> ValidationResult:
    try:
        out = _run_xslt(XR_DIR / "XRechnung-CII-validation.xsl", xml_bytes)
    except Exception as exc:  # pragma: no cover
        return ValidationResult("XRechnung-Regeln (KoSIT)", False,
                                [Finding("SAXON", "fehler", f"Regelprüfung nicht ausführbar: {exc}")])
    findings = _svrl_findings(out)
    return ValidationResult("XRechnung-Regeln (KoSIT)", not any(f.level == "fehler" for f in findings), findings)


def validate_cii(xml_bytes: bytes, xrechnung: bool = False) -> list[ValidationResult]:
    results = [check_xsd(xml_bytes)]
    results.append(check_en16931_rules(xml_bytes))
    if xrechnung:
        results.append(check_xrechnung_rules(xml_bytes))
    return results


# ---------------------------------------------------------------- PDF/A-3

def check_pdfa3_structure(pdf_bytes: bytes) -> ValidationResult:
    """Prüft die wesentlichen strukturellen Anforderungen an ZUGFeRD-PDF/A-3.

    Ersetzt keine vollständige PDF/A-Validierung (dafür veraPDF), deckt aber die
    typischen Fehler ab: fehlende XMP-Kennung, OutputIntent, Anhang, AF-Beziehung,
    nicht eingebettete Schriften, Verschlüsselung, JavaScript, Transparenz.
    """
    import pikepdf

    f: list[Finding] = []

    def err(rule, text):
        f.append(Finding(rule, "fehler", text))

    try:
        pdf = pikepdf.open(io.BytesIO(pdf_bytes))
    except Exception as exc:
        return ValidationResult("PDF/A-3-Struktur", False, [Finding("PDF", "fehler", f"PDF nicht lesbar: {exc}")])

    if pdf.is_encrypted:
        err("PDFA-ENC", "PDF ist verschlüsselt.")
    root = pdf.Root
    if "/Metadata" not in root:
        err("PDFA-XMP", "Keine XMP-Metadaten vorhanden.")
    else:
        xmp = bytes(root.Metadata.read_bytes())
        try:
            x = etree.fromstring(xmp)
            nsa = {"pdfaid": "http://www.aiim.org/pdfa/ns/id/", "fx": "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"}
            part = x.xpath("string(//@pdfaid:part|//pdfaid:part)", namespaces=nsa)
            conf = x.xpath("string(//@pdfaid:conformance|//pdfaid:conformance)", namespaces=nsa)
            if part != "3":
                err("PDFA-PART", f"XMP pdfaid:part ist '{part}', erwartet 3.")
            if conf not in ("B", "U", "A"):
                err("PDFA-CONF", f"XMP pdfaid:conformance ist '{conf}', erwartet B/U/A.")
            docname = x.xpath("string(//fx:DocumentFileName|//@fx:DocumentFileName)", namespaces=nsa)
            if docname != "factur-x.xml":
                err("FX-XMP", "Factur-X-XMP-Erweiterung (DocumentFileName=factur-x.xml) fehlt.")
        except Exception as exc:
            err("PDFA-XMP", f"XMP nicht lesbar: {exc}")
    oi = root.get("/OutputIntents")
    if not oi or len(oi) == 0:
        err("PDFA-OI", "Kein OutputIntent (Farbprofil) vorhanden.")
    else:
        if "/DestOutputProfile" not in oi[0]:
            err("PDFA-OI", "OutputIntent ohne eingebettetes ICC-Profil.")
    af = root.get("/AF")
    names = root.get("/Names")
    emb = None
    if names is not None and "/EmbeddedFiles" in names:
        arr = names.EmbeddedFiles.get("/Names")
        if arr is not None:
            for i in range(0, len(arr), 2):
                if str(arr[i]) == "factur-x.xml":
                    emb = arr[i + 1]
    if emb is None:
        err("FX-ATT", "Eingebettete Datei 'factur-x.xml' fehlt.")
    else:
        if str(emb.get("/AFRelationship", "")) not in ("/Alternative", "/Data", "/Source"):
            err("FX-AFREL", "AFRelationship der XML-Datei fehlt oder ist ungültig.")
        ef = emb.get("/EF")
        if ef is None or "/F" not in ef:
            err("FX-ATT", "Eingebettete Datei ohne Datenstrom.")
        else:
            st = ef.F
            if str(st.get("/Subtype", "")) not in ("/text#2Fxml", "/text/xml", "/application#2Fxml", "/application/xml"):
                err("FX-MIME", f"MIME-Typ der XML ist {st.get('/Subtype')}, erwartet text/xml.")
    if af is None or len(af) == 0:
        err("PDFA-AF", "Katalog-Eintrag /AF fehlt.")
    if "/JavaScript" in (names or {}) or "/OpenAction" in root and "/JS" in str(root.get("/OpenAction")):
        err("PDFA-JS", "JavaScript ist in PDF/A nicht erlaubt.")
    if "/ID" not in pdf.trailer:
        err("PDFA-ID", "Datei-ID im Trailer fehlt.")
    for pno, page in enumerate(pdf.pages, start=1):
        if "/Group" in page.obj and str(page.obj.Group.get("/S")) == "/Transparency":
            err("PDFA-TR", f"Seite {pno}: Transparenzgruppe (für PDF/A-3b ohne Weiteres nicht zulässig).")
        res = page.obj.get("/Resources")
        if res is not None and "/Font" in res:
            for _n, font in res.Font.items():
                fd = font.get("/FontDescriptor")
                if fd is None and "/DescendantFonts" in font:
                    fd = font.DescendantFonts[0].get("/FontDescriptor")
                if fd is None or not any(k in fd for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                    err("PDFA-FONT", f"Seite {pno}: Schrift {font.get('/BaseFont')} ist nicht eingebettet.")
    return ValidationResult("PDF/A-3-Struktur (ZUGFeRD)", not f, f)


def find_verapdf() -> str | None:
    for name in ("verapdf", "verapdf.bat"):
        p = shutil.which(name)
        if p:
            return p
    for cand in (Path("C:/Program Files/veraPDF/verapdf.bat"), Path.home() / "verapdf" / "verapdf.bat"):
        if cand.exists():
            return str(cand)
    return None


def check_verapdf(pdf_path: Path) -> ValidationResult:
    exe = find_verapdf()
    if not exe:
        return ValidationResult("veraPDF (vollständige PDF/A-Prüfung)", True, skipped=True,
                                note="veraPDF ist nicht installiert – optionale Zusatzprüfung übersprungen (siehe README).")
    try:
        cp = subprocess.run([exe, "--flavour", "3b", "--format", "text", str(pdf_path)],
                            capture_output=True, text=True, timeout=180)
        out = cp.stdout + cp.stderr
        ok = "PASS" in out and "FAIL" not in out
        return ValidationResult("veraPDF (vollständige PDF/A-Prüfung)", ok,
                                [] if ok else [Finding("veraPDF", "fehler", out.strip()[:2000])])
    except Exception as exc:
        return ValidationResult("veraPDF (vollständige PDF/A-Prüfung)", False,
                                [Finding("veraPDF", "fehler", str(exc))])

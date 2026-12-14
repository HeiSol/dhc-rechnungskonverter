"""Erzeugt ein ZUGFeRD-/Factur-X-PDF (PDF/A-3b) mit eingebettetem XML.

Entscheidung (siehe ENTSCHEIDUNGEN.md): Lieferanten-PDFs erfüllen fast nie PDF/A
(nicht eingebettete Schriften, Transparenz, Formulare …). Statt die Original-PDF
"nur mit XML zu ergänzen" (unzulässig), wird ein neues PDF/A-3b aufgebaut:

* jede Originalseite als Bild (keine Schriften, keine Transparenz)
* oben ein sichtbares Band "Technisch konvertierte Lieferantenrechnung"
* eingebettetes sRGB-Farbprofil (OutputIntent)
* XMP-Metadaten mit PDF/A-3-Kennung und Factur-X-Erweiterungsschema
* factur-x.xml als Anhang (AFRelationship = Alternative)
* der unveränderte Originalbeleg als weiterer Anhang (AFRelationship = Supplement)
"""
from __future__ import annotations

import io
from datetime import datetime

import fitz
import pikepdf
from PIL import Image, ImageCms, ImageDraw, ImageFont

from .extract import is_pdf, render_pages

DPI = 150


def _font(size: int):
    for name in ("DejaVuSans.ttf", "arial.ttf", "Arial.ttf", "segoeui.ttf", "LiberationSans-Regular.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _wrap(draw, text, font, max_w):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if draw.textlength(t, font=font) <= max_w:
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def _band(width_px: int, text_lines: list[str]) -> Image.Image:
    margin = int(DPI * 0.25)
    title_f, body_f = _font(int(DPI * 0.13)), _font(int(DPI * 0.095))
    probe = ImageDraw.Draw(Image.new("RGB", (10, 10)))
    rows = [(l, title_f, (13, 43, 94)) for l in _wrap(probe, text_lines[0], title_f, width_px - 2 * margin)]
    for t in text_lines[1:]:
        rows += [(l, body_f, (40, 40, 40)) for l in _wrap(probe, t, body_f, width_px - 2 * margin)]
    line_h = [int(f.size * 1.3) for _l, f, _c in rows]
    h = sum(line_h) + int(DPI * 0.12)
    img = Image.new("RGB", (width_px, h), (232, 245, 236))
    d = ImageDraw.Draw(img)
    d.rectangle([0, h - 4, width_px, h], fill=(46, 125, 50))
    y = int(DPI * 0.05)
    for (t, f, c), lh in zip(rows, line_h):
        d.text((margin, y), t, fill=c, font=f)
        y += lh
    return img


def _srgb_icc() -> bytes:
    return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


def build_visual_pdf(original: bytes, band_lines: list[str]) -> bytes:
    pages = render_pages(original, dpi=DPI)
    out = fitz.open()
    for img in pages:
        band = _band(img.width, band_lines)
        combined = Image.new("RGB", (img.width, img.height + band.height), "white")
        combined.paste(band, (0, 0))
        combined.paste(img, (0, band.height))
        buf = io.BytesIO()
        combined.save(buf, format="JPEG", quality=85, optimize=False)
        w_pt = combined.width / DPI * 72
        h_pt = combined.height / DPI * 72
        page = out.new_page(width=w_pt, height=h_pt)
        page.insert_image(page.rect, stream=buf.getvalue())
    data = out.tobytes(garbage=3, deflate=True)
    out.close()

    # OutputIntent + Bereinigung mit pikepdf
    pdf = pikepdf.open(io.BytesIO(data))
    icc = pdf.make_stream(_srgb_icc())
    icc["/N"] = 3
    oi = pikepdf.Dictionary(
        Type=pikepdf.Name.OutputIntent,
        S=pikepdf.Name.GTS_PDFA1,
        OutputConditionIdentifier=pikepdf.String("sRGB IEC61966-2.1"),
        Info=pikepdf.String("sRGB IEC61966-2.1"),
        RegistryName=pikepdf.String("http://www.color.org"),
        DestOutputProfile=icc,
    )
    pdf.Root.OutputIntents = pikepdf.Array([oi])
    for page in pdf.pages:
        if "/Group" in page.obj:
            del page.obj["/Group"]
    buf = io.BytesIO()
    pdf.save(buf, static_id=False, deterministic_id=False)
    return buf.getvalue()


def build_zugferd_pdf(original: bytes, original_name: str, xml_bytes: bytes, inv: dict, meta: dict) -> bytes:
    import facturx

    when = meta.get("created") or datetime.now().strftime("%d.%m.%Y %H:%M")
    band = [
        "TECHNISCH KONVERTIERTE LIEFERANTENRECHNUNG – kein Originaldokument des Rechnungsstellers",
        f"Erstellt am {when} durch den Empfänger ({inv.get('buyer_name') or '-'}) aus '{original_name}'. "
        "Maßgeblich ist der unveränderte Originalbeleg (als Anhang enthalten).",
    ]
    visual = build_visual_pdf(original, band)
    mime = "application/pdf" if is_pdf(original) else ("image/png" if original[:4] == b"\x89PNG" else "image/jpeg")
    attachments = {
        "Originalbeleg_" + original_name: {
            "filedata": original,
            "description": "Unveränderter Originalbeleg des Rechnungsstellers",
            "afrelationship": "supplement",
            "mimetype": mime,
        }
    }
    metadata = {
        "author": inv.get("seller_name") or "",
        "keywords": "Factur-X, ZUGFeRD, technisch konvertierte Lieferantenrechnung",
        "title": f"Konvertierte Lieferantenrechnung {inv.get('invoice_number', '')} von {inv.get('seller_name', '')}",
        "subject": "Technisch konvertierte Lieferantenrechnung (kein Original des Rechnungsstellers)",
    }
    return facturx.generate_from_binary(
        visual, xml_bytes, flavor="factur-x", level="en16931", check_xsd=True,
        pdf_metadata=metadata, lang="de-DE", attachments=attachments, afrelationship="alternative",
    )

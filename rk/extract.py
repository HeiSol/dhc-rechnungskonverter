"""Text aus PDF- und Bilddateien gewinnen – zuerst PDF-Text, sonst lokale Tesseract-OCR."""
from __future__ import annotations

import io
import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path

import fitz  # PyMuPDF
import pdfplumber
from PIL import Image

MIN_CHARS_PER_PAGE = 40


@dataclass
class ExtractResult:
    text: str
    method: str  # "pdf-text" | "ocr" | "keine"
    pages: int
    ocr_confidence: float | None = None  # Mittelwert 0–100
    low_conf_words: list[str] = field(default_factory=list)
    embedded_einvoice: str | None = None  # Name einer bereits eingebetteten E-Rechnungs-XML
    warnings: list[str] = field(default_factory=list)


def configure_tesseract(path_hint: str = "") -> str | None:
    """Sucht tesseract.exe (Windows-Standardpfade) und setzt den Pfad für pytesseract."""
    import pytesseract

    candidates = [path_hint] if path_hint else []
    candidates += [
        shutil.which("tesseract") or "",
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Tesseract-OCR\tesseract.exe"),
    ]
    for c in candidates:
        if c and Path(c).exists():
            pytesseract.pytesseract.tesseract_cmd = c
            return c
    return None


def tesseract_languages() -> list[str]:
    import pytesseract

    try:
        return pytesseract.get_languages(config="")
    except Exception:
        return []


def is_pdf(data: bytes) -> bool:
    return data[:5] == b"%PDF-"


def render_pages(data: bytes, dpi: int = 150) -> list[Image.Image]:
    """Seiten als Bilder (für Vorschau, OCR und PDF/A-Erzeugung)."""
    if is_pdf(data):
        doc = fitz.open(stream=data, filetype="pdf")
        images = []
        for page in doc:
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            images.append(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
        return images
    img = Image.open(io.BytesIO(data))
    frames = []
    try:
        i = 0
        while True:
            img.seek(i)
            frames.append(img.convert("RGB"))
            i += 1
    except EOFError:
        pass
    return frames or [img.convert("RGB")]


def find_embedded_einvoice(data: bytes) -> str | None:
    if not is_pdf(data):
        return None
    try:
        doc = fitz.open(stream=data, filetype="pdf")
        for name in doc.embfile_names():
            if name.lower() in ("factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml", "zugferd_invoice.xml"):
                return name
    except Exception:
        pass
    return None


def _pdf_text(data: bytes) -> tuple[str, int]:
    parts = []
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        n = len(pdf.pages)
        for page in pdf.pages:
            parts.append(page.extract_text(x_tolerance=1.5, y_tolerance=3, layout=False) or "")
    return "\n\n".join(parts), n


def deskew(img: Image.Image, max_angle: float = 4.0) -> Image.Image:
    """Richtet leicht schief eingescannte Seiten gerade aus (Projektionsprofil-Verfahren)."""
    import numpy as np

    gray = img.convert("L")
    scale = 1000 / max(gray.size)
    small = gray.resize((max(1, int(gray.width * scale)), max(1, int(gray.height * scale))))
    arr = np.asarray(small)
    thresh = arr.mean() - 2 * arr.std() if arr.std() > 0 else 128
    binary = Image.fromarray(((arr < min(thresh, 160)) * 255).astype("uint8"))

    def score(angle):
        rot = np.asarray(binary.rotate(angle, resample=Image.BILINEAR, fillcolor=0), dtype=np.float32)
        prof = rot.sum(axis=1)
        return float(((prof[1:] - prof[:-1]) ** 2).sum())

    best, best_s = 0.0, score(0.0)
    for step in (0.5, 0.1):
        center = best
        a = center - 8 * step if step == 0.1 else -max_angle
        while a <= (center + 8 * step if step == 0.1 else max_angle) + 1e-9:
            s = score(a)
            if s > best_s:
                best, best_s = a, s
            a += step
    if abs(best) < 0.05:
        return img
    return img.rotate(best, resample=Image.BICUBIC, expand=True, fillcolor="white")


def _ocr_images(images: list[Image.Image], lang: str, min_conf: int) -> tuple[str, float | None, list[str]]:
    import pytesseract

    texts, confs, low = [], [], []
    for img in images:
        img = deskew(img)
        d = pytesseract.image_to_data(img, lang=lang, config="--psm 3", output_type=pytesseract.Output.DICT)
        words = []
        for i, word in enumerate(d["text"]):
            if not word.strip():
                continue
            conf = float(d["conf"][i])
            if conf >= 0:
                confs.append(conf)
                if conf < min_conf:
                    low.append(word)
            words.append((d["top"][i] + d["height"][i] / 2, d["left"][i], d["height"][i], word))
        # Wörter über Spalten hinweg nach ihrer Höhe zu Zeilen zusammenfassen (wie ein Leseraster),
        # damit z. B. "Rechnungsnummer:" und der Wert rechts daneben in einer Zeile landen.
        words.sort()
        rows: list[list] = []
        for w in words:
            if rows and abs(w[0] - rows[-1][0][0]) < max(6, 0.55 * w[2]):
                rows[-1].append(w)
            else:
                rows.append([w])
        lines_out = []
        for row in rows:
            row.sort(key=lambda x: x[1])
            parts, last_right = [], None
            for cy, left, h, word in row:
                if last_right is not None and left - last_right > 3 * h:
                    parts.append("   ")
                parts.append(word)
                last_right = left + len(word) * h * 0.5
            lines_out.append(" ".join(parts))
        texts.append("\n".join(lines_out))
    mean = sum(confs) / len(confs) if confs else None
    return "\n\n".join(texts), mean, low


def extract_text(data: bytes, ocr_lang: str = "deu+eng", min_conf: int = 70, force_ocr: bool = False) -> ExtractResult:
    warnings: list[str] = []
    embedded = find_embedded_einvoice(data)
    if is_pdf(data) and not force_ocr:
        try:
            text, n = _pdf_text(data)
        except Exception as exc:
            text, n = "", len(fitz.open(stream=data, filetype="pdf"))
            warnings.append(f"PDF-Text nicht auslesbar ({exc}); OCR wird verwendet.")
        meaningful = sum(ch.isalnum() for ch in text)
        if meaningful >= MIN_CHARS_PER_PAGE * max(n, 1):
            return ExtractResult(text, "pdf-text", n, embedded_einvoice=embedded, warnings=warnings)
        warnings.append("Kein brauchbarer PDF-Text gefunden – automatische Texterkennung (OCR) wird verwendet.")

    if not _tesseract_cmd_set() and configure_tesseract() is None:
        warnings.append("Tesseract OCR ist nicht installiert. Gescannte Rechnungen können nicht gelesen werden (siehe README).")
        return ExtractResult("", "keine", 0, embedded_einvoice=embedded, warnings=warnings)
    images = render_pages(data, dpi=300)
    langs = tesseract_languages()
    use_lang = "+".join(l for l in ocr_lang.split("+") if l in langs) or ("eng" if "eng" in langs else ocr_lang)
    if "deu" not in langs:
        warnings.append("Deutsches Sprachpaket für Tesseract fehlt – Umlaute und deutsche Begriffe werden schlechter erkannt.")
    try:
        text, conf, low = _ocr_images(images, use_lang, min_conf)
    except Exception as exc:
        warnings.append(f"OCR fehlgeschlagen: {exc}")
        return ExtractResult("", "keine", len(images), embedded_einvoice=embedded, warnings=warnings)
    if sum(ch.isalnum() for ch in text) < 20 or (conf is not None and conf < 45):
        warnings.append("Auch per OCR wurde kein lesbarer Text gefunden. Bitte alle Angaben manuell erfassen.")
        return ExtractResult(text, "keine", len(images), conf, low, embedded, warnings)
    if conf is not None and conf < min_conf:
        warnings.append(f"Die Texterkennung ist unsicher (durchschnittliche Sicherheit {conf:.0f} %). Bitte alle Felder besonders sorgfältig prüfen.")
    return ExtractResult(text, "ocr", len(images), conf, low, embedded, warnings)


def _tesseract_cmd_set() -> bool:
    import pytesseract

    cmd = pytesseract.pytesseract.tesseract_cmd
    return bool(cmd) and (Path(cmd).exists() or shutil.which(cmd) is not None)

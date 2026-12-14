// Text aus PDF oder Bild gewinnen – zuerst PDF-Text (pdf.js), sonst Tesseract-OCR. Alles lokal im Browser.
import * as pdfjs from 'pdfjs-dist';
import { pdfPageText, itemsToLines } from './textlayout.js';

import { asset } from './asset.js';
pdfjs.GlobalWorkerOptions.workerSrc = asset('lib/pdfjs/pdf.worker.min.mjs');
const MIN_CHARS_PER_PAGE = 40;

export const isPdf = (bytes) => bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
export const isImage = (bytes) => (bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes[0] === 0xff && bytes[1] === 0xd8);
export const mimeOf = (bytes) => (isPdf(bytes) ? 'application/pdf' : bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : 'text/xml');

/** Rendert alle Seiten als Canvas (dpi), für Vorschau, OCR und PDF/A. */
export async function renderPages(bytes, dpi = 150) {
  if (isPdf(bytes)) {
    const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
    const doc = await task.promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas: c }).promise;
      out.push(c);
    }
    await task.destroy();
    return out;
  }
  const bmp = await createImageBitmap(new Blob([bytes], { type: mimeOf(bytes) }));
  const scale = Math.min(1, 2600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return [c];
}

async function pdfText(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  const doc = await task.promise;
  const parts = [];
  let embedded = null;
  try {
    const att = await doc.getAttachments();
    if (att) {
      // pdf.js ≥ 6: Map ohne Inhalt, Inhalt über getAttachmentContent(id); ältere Versionen: Objekt mit content
      const entries = att instanceof Map ? [...att.entries()] : Object.entries(att);
      const nameOf = ([k, v]) => v.filename || k;
      const pick = entries.find((e) => /^(factur-x|zugferd-invoice|zugferd_invoice|xrechnung)\.xml$/i.test(nameOf(e))) || entries.find((e) => /\.xml$/i.test(nameOf(e)));
      if (pick) {
        let content = pick[1].content;
        if (!content && doc.getAttachmentContent) {
          const c = await doc.getAttachmentContent(pick[0]);
          content = c?.content || c;
        }
        if (content) embedded = { name: nameOf(pick), xml: new TextDecoder().decode(content) };
      }
    }
  } catch { /* keine Anhänge */ }
  for (let i = 1; i <= doc.numPages; i++) parts.push(await pdfPageText(await doc.getPage(i)));
  const n = doc.numPages;
  await task.destroy();
  return { text: parts.join('\n\n'), pages: n, embedded };
}

let workerPromise = null;
async function ocrWorker(onProgress) {
  if (!workerPromise) {
    const { createWorker } = await import('tesseract.js');
    workerPromise = createWorker('deu', 1, {
      workerPath: asset('lib/tesseract/worker.min.js'),
      corePath: asset('lib/tesseract/core'),
      langPath: asset('lib/tesseract/lang'),
      gzip: true,
      cacheMethod: 'none',
      logger: (m) => onProgress && m.status === 'recognizing text' && onProgress(m.progress),
    });
  }
  return workerPromise;
}

async function ocrCanvases(canvases, minConf, onProgress) {
  const worker = await ocrWorker(onProgress);
  const texts = [], confs = [], low = [];
  for (const c of canvases) {
    const { data } = await worker.recognize(c, { rotateAuto: true }, { blocks: true, text: true });
    const items = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) {
      if (!w.text || !w.text.trim()) continue;
      confs.push(w.confidence);
      if (w.confidence < minConf) low.push(w.text);
      const { x0, y0, x1, y1 } = w.bbox;
      items.push({ x: x0, y: (y0 + y1) / 2, h: y1 - y0, w: x1 - x0, str: w.text });
    }
    texts.push(itemsToLines(items));
  }
  const mean = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null;
  return { text: texts.join('\n\n'), conf: mean, low };
}

export async function extractText(bytes, { minConf = 70, forceOcr = false, onProgress } = {}) {
  const warnings = [];
  let embedded = null;
  let pages = 0;
  if (isPdf(bytes) && !forceOcr) {
    try {
      const r = await pdfText(bytes);
      embedded = r.embedded; pages = r.pages;
      if (embedded) return { text: r.text, method: 'e-rechnung', pages, warnings, embedded, lowConf: [] };
      const meaningful = (r.text.match(/[\p{L}\p{N}]/gu) || []).length;
      if (meaningful >= MIN_CHARS_PER_PAGE * Math.max(1, r.pages)) return { text: r.text, method: 'pdf-text', pages, warnings, embedded, lowConf: [] };
      warnings.push('Kein brauchbarer PDF-Text gefunden – automatische Texterkennung (OCR) wird verwendet.');
    } catch (e) {
      warnings.push('PDF-Text nicht auslesbar – OCR wird verwendet.');
    }
  }
  const canvases = await renderPages(bytes, 300);
  let r;
  try { r = await ocrCanvases(canvases, minConf, onProgress); } catch (e) {
    warnings.push('Texterkennung fehlgeschlagen: ' + e.message);
    return { text: '', method: 'keine', pages: canvases.length, warnings, embedded, lowConf: [] };
  }
  if ((r.text.match(/[\p{L}\p{N}]/gu) || []).length < 20 || (r.conf !== null && r.conf < 45)) {
    warnings.push('Auch per OCR wurde kein lesbarer Text gefunden. Bitte alle Angaben manuell erfassen.');
    return { text: r.text, method: 'keine', pages: canvases.length, ocrConfidence: r.conf, warnings, embedded, lowConf: r.low };
  }
  if (r.conf !== null && r.conf < minConf) warnings.push(`Die Texterkennung ist unsicher (durchschnittliche Sicherheit ${Math.round(r.conf)} %). Bitte alle Felder besonders sorgfältig prüfen.`);
  return { text: r.text, method: 'ocr', pages: canvases.length, ocrConfidence: r.conf, warnings, embedded, lowConf: r.low };
}

// Seitenbilder mit Kennzeichnungsband für das PDF/A
export async function stampedPages(bytes, bandLines, dpi = 150) {
  const canvases = await renderPages(bytes, dpi);
  const out = [];
  for (const src of canvases) {
    const margin = Math.round(dpi * 0.25);
    const titleSize = Math.round(dpi * 0.13), bodySize = Math.round(dpi * 0.095);
    const font = (s) => `${s}px "DejaVu Sans", Arial, Helvetica, sans-serif`;
    const probe = document.createElement('canvas').getContext('2d');
    const wrap = (t, size) => {
      probe.font = font(size);
      const words = t.split(/\s+/); const lines = []; let cur = '';
      for (const w of words) {
        const test = cur ? cur + ' ' + w : w;
        if (probe.measureText(test).width <= src.width - 2 * margin) cur = test; else { if (cur) lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
      return lines;
    };
    const rows = [...wrap(bandLines[0], titleSize).map((l) => [l, titleSize, '#0D2B5E']),
      ...bandLines.slice(1).flatMap((t) => wrap(t, bodySize).map((l) => [l, bodySize, '#282828']))];
    const bandH = rows.reduce((a, r) => a + Math.round(r[1] * 1.3), 0) + Math.round(dpi * 0.12);
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height + bandH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#E8F5EC'; ctx.fillRect(0, 0, c.width, bandH);
    ctx.fillStyle = '#2E7D32'; ctx.fillRect(0, bandH - 4, c.width, 4);
    let y = Math.round(dpi * 0.05);
    ctx.textBaseline = 'top';
    for (const [t, size, color] of rows) { ctx.font = font(size); ctx.fillStyle = color; ctx.fillText(t, margin, y); y += Math.round(size * 1.3); }
    ctx.drawImage(src, 0, bandH);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    out.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), widthPt: (c.width / dpi) * 72, heightPt: (c.height / dpi) * 72 });
  }
  return out;
}

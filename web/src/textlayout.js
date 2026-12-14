// Baut aus positionierten Textstücken (PDF-Text oder OCR-Wörter) Lesezeilen auf –
// über Spalten hinweg, damit "Rechnungsnummer:" und der Wert rechts daneben in einer Zeile landen.
// items: [{x, y (Mitte, von oben), h (Höhe), w (Breite), str}]
export function itemsToLines(items) {
  const words = items.filter((i) => i.str && i.str.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const w of words) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(w.y - last.y) < Math.max(2, 0.55 * Math.max(w.h, last.h))) {
      last.items.push(w);
    } else rows.push({ y: w.y, h: w.h, items: [w] });
  }
  return rows.map((row) => {
    row.items.sort((a, b) => a.x - b.x);
    let out = '';
    let lastRight = null;
    for (const it of row.items) {
      if (lastRight !== null) {
        const gap = it.x - lastRight;
        out += gap > 3 * it.h ? '   ' : gap > 0.15 * it.h ? ' ' : '';
      }
      out += it.str;
      lastRight = it.x + it.w;
    }
    return out.replace(/\s+$/, '');
  }).join('\n');
}

// Text einer PDF-Seite über pdf.js
export async function pdfPageText(page) {
  const vp = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items.filter((it) => 'str' in it).map((it) => {
    const [, , , d, e, f] = it.transform;
    const h = Math.abs(d) || it.height || 10;
    return { x: e, y: vp.height - f - h / 2, h, w: it.width, str: it.str };
  });
  return itemsToLines(items);
}

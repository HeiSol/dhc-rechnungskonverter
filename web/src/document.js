// Erzeugt die neuen, auslesbaren Rechnungsseiten (echter Text, eingebettete Schrift) aus den geprüften Daten.
import { rgb } from 'pdf-lib';
import { D, fmtDe, numStr, sum } from './dec.js';
import { DOCUMENT_TYPES, PAYMENT_MEANS, UNITS } from './model.js';
import { computeBreakdown } from './cii.js';

const A4 = [595.28, 841.89];
const M = 48; // Rand
const HEAD = rgb(0.165, 0.176, 0.196); // #2a2d32
const RED = rgb(0.753, 0.051, 0.055); // DHC-Rot #C00D0E
const GREY = rgb(0.38, 0.4, 0.45);
const LINE = rgb(0.82, 0.85, 0.88);
const BAND = rgb(0.969, 0.969, 0.973);

const deDate = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('.') : iso || '');
const money = (v, cur = 'EUR') => (v === '' || v === null || v === undefined ? '' : `${fmtDe(v)} ${cur === 'EUR' ? '€' : cur}`);

function wrap(text, font, size, width) {
  const out = [];
  for (const para of String(text || '').split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = cur ? `${cur} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) <= width) cur = test;
      else {
        if (cur) out.push(cur);
        // überlange Wörter hart umbrechen
        let w = word;
        while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
          let k = w.length - 1;
          while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
          out.push(w.slice(0, k)); w = w.slice(k);
        }
        cur = w;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Zeichnet das Rechnungsdokument in doc. fonts: { regular, bold } (eingebettete PDFFont)
 * Liefert die Anzahl erzeugter Seiten.
 */
export function drawInvoice(doc, inv, meta, fonts, { originalPages = 0 } = {}) {
  const { regular: R, bold: B } = fonts;
  const cur = inv.currency || 'EUR';
  const pages = [];
  let page, y;
  const W = A4[0] - 2 * M;

  const newPage = () => {
    page = doc.addPage(A4);
    pages.push(page);
    y = A4[1] - M;
    // Kennzeichnung oben
    page.drawRectangle({ x: 0, y: A4[1] - 4, width: A4[0], height: 4, color: RED });
    page.drawRectangle({ x: 0, y: A4[1] - 34, width: A4[0], height: 30, color: BAND });
    page.drawText('TECHNISCH KONVERTIERTE LIEFERANTENRECHNUNG – kein Originaldokument des Rechnungsstellers', { x: M, y: A4[1] - 23, size: 8.5, font: B, color: RED });
    y = A4[1] - 60;
  };
  const need = (h) => { if (y - h < M + 40) newPage(); };
  const text = (t, x, size = 9.5, font = R, color = undefined, opts = {}) => {
    const s = String(t ?? '');
    if (opts.right) x -= font.widthOfTextAtSize(s, size);
    page.drawText(s, { x, y, size, font, color });
  };
  const hline = (yy = y) => page.drawLine({ start: { x: M, y: yy }, end: { x: A4[0] - M, y: yy }, thickness: 0.6, color: LINE });

  newPage();
  // Titel
  text(DOCUMENT_TYPES[inv.document_type] || 'Rechnung', M, 20, B, HEAD);
  y -= 16;
  text(`Nr. ${inv.invoice_number}  ·  vom ${deDate(inv.invoice_date)}`, M, 11, R, GREY);
  y -= 26;

  // Parteien
  const party = (title, lines, x) => {
    let yy = y;
    page.drawText(title, { x, y: yy, size: 8, font: B, color: HEAD });
    page.drawRectangle({ x, y: yy - 3, width: B.widthOfTextAtSize(title, 8), height: 1.2, color: RED });
    yy -= 15;
    lines.filter(Boolean).forEach((l, i) => {
      for (const part of wrap(l, i === 0 ? B : R, i === 0 ? 10.5 : 9.5, W / 2 - 16)) {
        page.drawText(part, { x, y: yy, size: i === 0 ? 10.5 : 9.5, font: i === 0 ? B : R });
        yy -= 13;
      }
    });
    return yy;
  };
  const seller = [inv.seller_name, inv.seller_street, [inv.seller_zip, inv.seller_city].filter(Boolean).join(' '),
    inv.seller_country && inv.seller_country !== 'DE' ? inv.seller_country : '',
    inv.seller_vat_id ? `USt-IdNr.: ${inv.seller_vat_id}` : '', inv.seller_tax_number ? `Steuernummer: ${inv.seller_tax_number}` : '',
    inv.seller_phone ? `Tel.: ${inv.seller_phone}` : '', inv.seller_email ? `E-Mail: ${inv.seller_email}` : ''];
  const buyer = [inv.buyer_name, inv.buyer_street, [inv.buyer_zip, inv.buyer_city].filter(Boolean).join(' '),
    inv.buyer_country && inv.buyer_country !== 'DE' ? inv.buyer_country : '', inv.buyer_reference ? `Referenz: ${inv.buyer_reference}` : ''];
  const y1 = party('RECHNUNGSSTELLER', seller, M);
  const y2 = party('RECHNUNGSEMPFÄNGER', buyer, M + W / 2 + 8);
  y = Math.min(y1, y2) - 10;

  // Rechnungsangaben
  const facts = [['Rechnungsnummer', inv.invoice_number], ['Rechnungsdatum', deDate(inv.invoice_date)],
    ['Leistungsdatum', deDate(inv.delivery_date)], ['Fällig am', deDate(inv.due_date)]].filter(([, v]) => v);
  hline(); y -= 16;
  const colW = W / facts.length;
  facts.forEach(([k], i) => page.drawText(k, { x: M + i * colW, y, size: 8, font: B, color: GREY }));
  y -= 13;
  facts.forEach(([, v], i) => page.drawText(String(v), { x: M + i * colW, y, size: 10, font: R }));
  y -= 12; hline(); y -= 24;

  // Positionen
  const cols = [
    { t: 'Pos.', w: 28 }, { t: 'Beschreibung', w: W - 28 - 52 - 44 - 72 - 40 - 76 }, { t: 'Menge', w: 52, r: true },
    { t: 'Einheit', w: 44 }, { t: 'Einzelpreis', w: 72, r: true }, { t: 'USt', w: 40, r: true }, { t: 'Betrag netto', w: 76, r: true },
  ];
  const head = () => {
    let x = M;
    for (const c of cols) { text(c.t, c.r ? x + c.w - 2 : x, 8, B, GREY, { right: c.r }); x += c.w; }
    y -= 6; hline(); y -= 13;
  };
  need(60); head();
  inv.lines.forEach((l, i) => {
    const desc = wrap(l.description, R, 9.5, cols[1].w - 8);
    need(desc.length * 12 + 8);
    if (y > A4[1] - 80 && i > 0) head();
    const vals = [String(i + 1), null, numStr(l.quantity).replace('.', ','), UNITS[l.unit] || l.unit || '',
      money(l.unit_price, cur), ['E', 'AE', 'O'].includes(l.tax_category) ? l.tax_category : `${numStr(l.tax_rate || 0).replace('.', ',')} %`, money(l.net_amount, cur)];
    let x = M;
    cols.forEach((c, k) => {
      if (k === 1) desc.forEach((d, j) => page.drawText(d, { x, y: y - j * 12, size: 9.5, font: R }));
      else text(vals[k], c.r ? x + c.w - 2 : x, 9.5, R, undefined, { right: c.r });
      x += c.w;
    });
    y -= desc.length * 12 + 4;
  });
  hline(); y -= 18;

  // Summen
  const br = computeBreakdown(inv);
  const lineTotal = sum(inv.lines.map((l) => D(l.net_amount)));
  const taxTotal = sum(br.map((b) => b.amount));
  const paid = D(inv.paid_amount) || 0n;
  const rows = [['Summe netto', money(lineTotal, cur)]];
  for (const b of br) {
    const lab = b.category === 'S' || b.category === 'Z' ? `Umsatzsteuer ${numStr(b.rate).replace('.', ',')} % auf ${money(b.basis, cur)}`
      : `${b.exemption_reason || 'steuerfrei'} (${b.category})`;
    rows.push([lab, money(b.amount, cur)]);
  }
  rows.push(['Gesamtbetrag', money(lineTotal + taxTotal, cur), true]);
  if (paid) rows.push(['Bereits gezahlt', money(paid, cur)], ['Zahlbetrag', money(lineTotal + taxTotal - paid, cur), true]);
  need(rows.length * 15 + 10);
  for (const [k, v, bold] of rows) {
    const f = bold ? B : R;
    text(k, A4[0] - M - 250, 9.5, f);
    text(v, A4[0] - M - 2, 9.5, f, undefined, { right: true });
    y -= 15;
  }
  y -= 10;

  // Zahlung
  const pay = [
    ['Zahlungsart', PAYMENT_MEANS[inv.payment_means] || ''], ['IBAN', (inv.iban || '').replace(/(.{4})/g, '$1 ').trim()], ['BIC', inv.bic],
    ['Zahlungsbedingungen', inv.payment_terms],
  ].filter(([, v]) => v);
  if (pay.length) {
    need(pay.length * 14 + 24);
    text('ZAHLUNG', M, 8, B, HEAD); page.drawRectangle({ x: M, y: y - 3, width: B.widthOfTextAtSize('ZAHLUNG', 8), height: 1.2, color: RED }); y -= 15;
    for (const [k, v] of pay) {
      const parts = wrap(v, R, 9.5, W - 120);
      need(parts.length * 12 + 4);
      text(k, M, 9.5, B);
      parts.forEach((p, j) => page.drawText(p, { x: M + 120, y: y - j * 12, size: 9.5, font: R }));
      y -= parts.length * 12 + 3;
    }
  }

  // Fußzeile auf allen Seiten
  const total = pages.length + originalPages;
  const note = `Erstellt am ${meta.created} durch den Rechnungsempfänger aus dem Originalbeleg „${meta.originalName}“. `
    + `Kein vom Rechnungssteller ausgestelltes oder signiertes Dokument; maßgeblich ist der Originalbeleg`
    + (originalPages ? ` (ab Seite ${pages.length + 1} und als Anhang).` : ' (als Anhang enthalten).');
  pages.forEach((p, i) => {
    const parts = wrap(note, R, 7, W - 60);
    parts.forEach((t, j) => p.drawText(t, { x: M, y: 30 - j * 9 + (parts.length - 1) * 9, size: 7, font: R, color: GREY }));
    const pn = `Seite ${i + 1} von ${total}`;
    p.drawText(pn, { x: A4[0] - M - R.widthOfTextAtSize(pn, 7), y: 30 + (parts.length - 1) * 9, size: 7, font: R, color: GREY });
  });
  return pages.length;
}

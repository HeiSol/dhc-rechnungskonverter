import './style.css';
import { D, fmt, fmtDe, numStr } from './dec.js';
import { FIELDS, DOCUMENT_TYPES, PAYMENT_MEANS, TAX_CATEGORIES, UNITS, ST_UNSURE, ST_MISSING, ST_CALC, ST_MANUAL } from './model.js';
import { parseInvoice, buildSummaryLines } from './parse.js';
import { plausibility, requiredZugferd, requiredXrechnung, blocking } from './checks.js';
import { buildCii } from './cii.js';
import { asset } from './asset.js';
import { parseEInvoiceXml, looksLikeXml } from './einvoice.js';

// ------------------------------------------------------------------ Zustand (nur im Arbeitsspeicher, nichts wird gespeichert)
const state = { docs: [], current: null };
const $ = (sel, el = document) => el.querySelector(sel);
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const app = $('#app');
const cur = () => state.docs.find((d) => d.id === state.current);
const safe = (s) => String(s || '').replace(/[^A-Za-z0-9ÄÖÜäöüß._ -]/g, '_').trim().slice(0, 60) || 'beleg';
const baseName = (inv) => `${inv.invoice_date || ''}_${safe((inv.seller_name || 'Lieferant').slice(0, 30)).replace(/ /g, '_')}_${safe(inv.invoice_number || 'ohneNr').replace(/ /g, '_')}`.replace(/^_+/, '');
const allIssues = (inv) => [...requiredZugferd(inv), ...plausibility(inv)];

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function download(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ------------------------------------------------------------------ Drag & Drop auf der ganzen Seite
// Robust für alle Browser: Standardverhalten (Datei im Tab öffnen) immer unterbinden, Dateien sowohl aus
// dataTransfer.files als auch aus dataTransfer.items lesen und Rückmeldung geben, wenn nur ein Link ankommt.
const overlay = h('<div class="dropoverlay hidden"><div>Loslassen, um die Rechnung(en) hinzuzufügen</div></div>');
document.body.append(overlay);
let dragDepth = 0;
const isExternalDrag = (e) => {
  const types = [...(e.dataTransfer?.types || [])];
  return types.includes('Files') || types.includes('application/x-moz-file') || types.includes('text/uri-list') || types.length === 0;
};
const showOverlay = (on) => overlay.classList.toggle('hidden', !on);
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  if (t === 'dragenter' && isExternalDrag(e)) { dragDepth++; showOverlay(true); }
}, true));
document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) showOverlay(false); }, true);
document.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0; showOverlay(false);
  const dt = e.dataTransfer;
  let files = [...(dt?.files || [])];
  if (!files.length && dt?.items) files = [...dt.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  if (files.length) { handleFiles(files); return; }
  const link = dt?.getData('text/uri-list') || dt?.getData('text/plain') || '';
  notify(link
    ? 'Es wurde nur ein Link abgelegt, keine Datei. Bitte den Anhang zuerst speichern (z. B. in „Downloads“) und dann die gespeicherte Datei hierher ziehen – oder auf das Feld tippen und die Datei auswählen.'
    : 'Es kam keine Datei an. Bitte die Rechnung als Datei (PDF, JPG oder PNG) hierher ziehen oder auf das Feld tippen und auswählen.');
}, true);

function notify(text) {
  document.querySelector('#notice')?.remove();
  const n = h(`<div id="notice" class="msg warnung" role="alert">${esc(text)}</div>`);
  app.prepend(n);
  n.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => n.remove(), 12000);
}

// ------------------------------------------------------------------ Aufbau
function render() {
  app.innerHTML = '';
  app.append(uploadSection());
  if (!state.docs.length) return;
  if (state.docs.length > 1) app.append(docList());
  const d = cur();
  if (d) app.append(reviewSection(d));
}

function uploadSection() {
  const small = state.docs.length > 0;
  const el = h(`<section>
    <label class="drop ${small ? 'small' : ''}"><input type="file" id="file" accept=".pdf,.jpg,.jpeg,.png,.xml,application/pdf,image/png,image/jpeg,text/xml,application/xml" multiple hidden>
      <b>${small ? '＋ Weitere Rechnung hinzufügen' : 'Rechnung hierher ziehen oder tippen zum Auswählen'}</b>
      ${small ? '' : '<br><span class="muted">PDF, Scan, Foto oder E-Rechnung (ZUGFeRD/XRechnung) – auch mehrere auf einmal</span>'}</label>
    <div id="busy" class="hidden"><p id="busytext"></p><div class="progress"><div id="bar"></div></div></div>
  </section>`);
  const input = $('#file', el);
  input.addEventListener('change', () => handleFiles([...input.files]));
  return el;
}

async function handleFiles(files) {
  const all = files;
  files = files.filter((f) => /\.(pdf|jpe?g|png|xml)$/i.test(f.name) || /^(application\/pdf|image\/(png|jpeg)|(application|text)\/xml)$/.test(f.type));
  if (!files.length) { notify(`Dieser Dateityp wird nicht unterstützt (${all.map((f) => f.name).join(', ')}). Bitte PDF, JPG, PNG oder XML (E-Rechnung) verwenden.`); return; }
  const { extractText, renderPages } = await import('./extract.js');
  const busy = $('#busy'), text = $('#busytext'), bar = $('#bar');
  busy.classList.remove('hidden');
  let last = null;
  for (const [i, f] of files.entries()) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const sha = await sha256(bytes);
    const dup = state.docs.find((d) => d.sha === sha);
    if (dup) { last = dup.id; continue; }
    text.textContent = `Lese ${f.name} aus …${files.length > 1 ? ` (${i + 1}/${files.length})` : ''}`;
    bar.style.width = '5%';
    let info, inv, previews = [];
    try {
      if (looksLikeXml(bytes)) {
        // reine XML-E-Rechnung (XRechnung CII/UBL, ZUGFeRD-XML)
        const r = parseEInvoiceXml(new TextDecoder().decode(bytes));
        if (!r) throw new Error('Die XML-Datei ist keine unterstützte E-Rechnung (CII oder UBL).');
        inv = r.inv;
        info = { method: 'xml', warnings: [], source: `E-Rechnung (${r.syntax})` };
      } else {
        info = await extractText(bytes, { onProgress: (p) => { bar.style.width = `${Math.round(5 + p * 90)}%`; text.textContent = `Texterkennung ${f.name}: ${Math.round(p * 100)} %`; } });
        const r = info.embedded ? parseEInvoiceXml(info.embedded.xml) : null;
        if (r) {
          inv = r.inv;
          info.source = `eingebettete E-Rechnung (${info.embedded.name})`;
        } else {
          inv = parseInvoice(info.text, {}, info.method === 'ocr' ? info.lowConf : null, info.method === 'ocr');
          // Positionen nicht erkannt: Sammelposition je Steuersatz vorschlagen (gelb markiert, muss bestätigt werden)
          if (!inv.lines.length && inv.tax_breakdown.length) {
            inv.lines = buildSummaryLines(inv);
            inv.lines_are_summary = true;
            inv.status.lines = ST_CALC;
          }
        }
        previews = (await renderPages(bytes, 100)).map((c) => c.toDataURL('image/jpeg', 0.8));
      }
    } catch (e) {
      console.error(e);
      info = { method: 'keine', warnings: [e.message.startsWith('Die XML') ? e.message : 'Die Datei konnte nicht gelesen werden.'] };
      inv = parseInvoice('', {});
    }
    const doc = { id: crypto.randomUUID(), name: f.name, bytes, sha, inv, info, previews, confirmed: false, results: {} };
    state.docs.push(doc);
    last = doc.id;
  }
  busy.classList.add('hidden');
  if (last) state.current = last;
  if (new URLSearchParams(location.search).has('debug')) window.__rk = state; // nur für Tests
render();
  $('#review')?.scrollIntoView({ behavior: 'smooth' });
}

function docList() {
  const el = h('<div class="doclist"></div>');
  for (const d of state.docs) {
    const inv = d.inv;
    const b = h(`<button class="doc ${d.id === state.current ? 'active' : ''}">${d.results.zf?.ok ? '✅' : '•'} <b>${esc(inv.seller_name || d.name)}</b>
      <small>${esc(inv.invoice_number || d.name)}${inv.gross_total ? ' · ' + fmtDe(inv.gross_total) + ' €' : ''}</small></button>`);
    b.addEventListener('click', () => { state.current = d.id; render(); });
    el.append(b);
  }
  return el;
}

// ------------------------------------------------------------------ Felder
const LABEL = {
  seller_name: 'Name', seller_street: 'Straße, Nr.', seller_zip: 'PLZ', seller_city: 'Ort', seller_country: 'Land',
  seller_vat_id: 'USt-IdNr.', seller_tax_number: 'Steuernummer', seller_id: 'Lieferanten-Nr. (falls keine USt-IdNr.)',
  seller_phone: 'Telefon', seller_email: 'E-Mail', seller_contact: 'Ansprechpartner',
  buyer_name: 'Name', buyer_street: 'Straße, Nr.', buyer_zip: 'PLZ', buyer_city: 'Ort', buyer_country: 'Land', buyer_reference: 'Käuferreferenz / Leitweg-ID',
  invoice_number: 'Rechnungsnummer', invoice_date: 'Rechnungsdatum', delivery_date: 'Leistungsdatum', due_date: 'Fällig am',
  document_type: 'Belegart', currency: 'Währung', net_total: 'Netto', tax_total: 'Umsatzsteuer', gross_total: 'Brutto', paid_amount: 'Bereits gezahlt',
  iban: 'IBAN', bic: 'BIC', payment_means: 'Zahlungsart', payment_terms: 'Zahlungsbedingungen',
};

function field(d, key, cls, kind = 'text', options = null) {
  const inv = d.inv;
  const st = inv.status[key];
  const missing = !inv[key] && blocking(allIssues(inv)).some((i) => i.field === key);
  const lab = h(`<label class="${cls} ${missing ? 'st-missing' : st === ST_UNSURE || st === ST_CALC ? 'st-unsure' : ''}"><span>${esc(LABEL[key] || FIELDS[key][0])}</span></label>`);
  if (st === ST_UNSURE) lab.title = 'Unsicher erkannt – bitte mit dem Original vergleichen';
  if (st === ST_CALC) lab.title = 'Berechnet – bitte prüfen';
  let inp;
  if (kind === 'select') {
    inp = document.createElement('select');
    const opts = Object.entries(options);
    if (!(inv[key] in options)) opts.unshift(['', '– bitte wählen –']);
    for (const [v, t] of opts) inp.append(new Option(t, v, false, v === String(inv[key] || '')));
  } else {
    inp = document.createElement('input');
    if (kind === 'date') { inp.type = 'date'; inp.value = inv[key] || ''; }
    else if (kind === 'amount') { inp.inputMode = 'decimal'; inp.value = inv[key] ? fmtDe(inv[key]) : ''; }
    else inp.value = inv[key] || '';
  }
  inp.dataset.key = key;
  inp.addEventListener('change', () => {
    let v = inp.value.trim();
    if (kind === 'amount') { v = D(v) !== null ? fmt(v) : ''; inp.value = v ? fmtDe(v) : ''; }
    if (['seller_country', 'buyer_country', 'currency', 'bic'].includes(key)) v = v.toUpperCase();
    if (key === 'iban') v = v.replace(/\s/g, '').toUpperCase();
    if (v === (inv[key] || '')) return;
    inv[key] = v;
    inv.status[key] = v ? ST_MANUAL : ST_MISSING;
    lab.classList.remove('st-unsure');
    changed(d);
  });
  lab.append(inp);
  return lab;
}

function changed(d) {
  d.confirmed = false;
  d.results = {};
  const errs = blocking(allIssues(d.inv));
  document.querySelectorAll('#form label').forEach((l) => {
    const k = l.querySelector('[data-key]')?.dataset.key;
    if (k) l.classList.toggle('st-missing', !d.inv[k] && errs.some((e) => e.field === k));
  });
  updateActions(d);
}

function editTable(d, key, columns) {
  const inv = d.inv;
  const wrap = h('<div class="tablewrap"><table class="edit"><thead><tr></tr></thead><tbody></tbody></table></div>');
  const tr = $('thead tr', wrap);
  for (const c of columns) tr.append(h(`<th class="${c.money || c.num ? 'r' : ''}">${esc(c.label)}</th>`));
  tr.append(h('<th></th>'));
  const body = $('tbody', wrap);
  const rows = inv[key];
  const draw = () => {
    body.innerHTML = '';
    rows.forEach((row, ri) => {
      const r = document.createElement('tr');
      for (const c of columns) {
        const td = document.createElement('td');
        let inp;
        if (c.options) {
          inp = document.createElement('select');
          for (const [v, t] of Object.entries(c.options)) inp.append(new Option(t, v, false, v === String(row[c.key] || '')));
        } else {
          inp = document.createElement('input');
          inp.value = c.money ? (row[c.key] ? fmtDe(row[c.key]) : '') : (c.num ? String(row[c.key] || '').replace('.', ',') : row[c.key] || '');
          if (c.money || c.num) { inp.inputMode = 'decimal'; inp.classList.add('r'); }
          if (c.width) inp.style.minWidth = c.width;
        }
        inp.setAttribute('aria-label', c.label);
        inp.addEventListener('change', () => {
          let v = inp.value.trim();
          if (c.money) { v = D(v) !== null ? fmt(v) : ''; inp.value = v ? fmtDe(v) : ''; }
          if (c.num) v = D(v) !== null ? numStr(D(v)) : '';
          row[c.key] = v;
          inv.status[key] = ST_MANUAL;
          if (key === 'lines') inv.lines_are_summary = false;
          changed(d);
        });
        td.append(inp);
        r.append(td);
      }
      const del = h('<td><button class="link" title="Zeile löschen" aria-label="Zeile löschen">✕</button></td>');
      del.querySelector('button').addEventListener('click', () => { rows.splice(ri, 1); inv.status[key] = ST_MANUAL; draw(); changed(d); });
      r.append(del);
      body.append(r);
    });
  };
  draw();
  const add = h('<button class="small ghost">＋ Zeile</button>');
  add.addEventListener('click', () => { rows.push(Object.fromEntries(columns.map((c) => [c.key, c.default ?? '']))); draw(); changed(d); });
  wrap.append(add);
  return wrap;
}

// ------------------------------------------------------------------ Prüfansicht
function reviewSection(d) {
  const inv = d.inv, info = d.info;
  const el = h(`<section id="review">
    <div class="cols"><details class="preview" open><summary>Original</summary><div id="prev"></div></details><div id="form"></div></div></section>`);
  if (window.matchMedia('(max-width: 900px)').matches) $('.preview', el).open = false;
  const prev = $('#prev', el);
  if (d.previews.length) d.previews.forEach((src, i) => prev.append(h(`<img alt="Originalrechnung Seite ${i + 1}" src="${src}">`)));
  else prev.append(h(`<p class="muted">${info.method === 'xml' ? 'XML-E-Rechnung – keine Bildansicht. Die Daten stehen rechts.' : 'Keine Vorschau möglich.'}</p>`));

  const form = $('#form', el);
  for (const w of info.warnings || []) if (!/automatische Texterkennung/.test(w)) form.append(h(`<div class="msg warnung">${esc(w)}</div>`));
  if (info.source) form.append(h(`<div class="msg ok">Alle Angaben wurden exakt aus der ${esc(info.source)} übernommen.</div>`));
  if (inv.lines_are_summary) form.append(h('<div class="msg info">Einzelpositionen wurden nicht sicher erkannt. Vorgeschlagen ist eine Sammelposition je Steuersatz – bei Bedarf unten anpassen.</div>'));

  const grid = (items) => { const x = h('<div class="grid"></div>'); for (const [k, cls, kind, opt] of items) x.append(field(d, k, cls, kind, opt)); return x; };
  const card = (title, items) => { const c = h(`<div class="card"><h3>${title}</h3></div>`); c.append(grid(items)); return c; };

  const parties = h('<div class="parties"></div>');
  parties.append(
    card('Rechnungssteller', [['seller_name', 's12'], ['seller_street', 's12'], ['seller_zip', 's4'], ['seller_city', 's8']]),
    card('Rechnungsempfänger', [['buyer_name', 's12'], ['buyer_street', 's12'], ['buyer_zip', 's4'], ['buyer_city', 's8']]),
  );
  form.append(parties);
  form.append(card('Rechnung', [['invoice_number', 's4'], ['invoice_date', 's4', 'date'], ['delivery_date', 's4', 'date'],
    ['net_total', 's4', 'amount'], ['tax_total', 's4', 'amount'], ['gross_total', 's4', 'amount']]));

  const pos = h(`<div class="card"><h3>Positionen${inv.lines_are_summary ? ' <span class="muted">(Sammelposition)</span>' : ''}</h3></div>`);
  pos.append(editTable(d, 'lines', [
    { key: 'description', label: 'Beschreibung', width: '170px' },
    { key: 'quantity', label: 'Menge', num: true, width: '55px', default: '1' },
    { key: 'unit', label: 'Einheit', options: UNITS, default: 'C62' },
    { key: 'unit_price', label: 'Einzelpreis', money: true, width: '85px' },
    { key: 'net_amount', label: 'Netto', money: true, width: '85px' },
    { key: 'tax_rate', label: 'USt %', num: true, width: '50px' },
  ]));
  if (inv.tax_breakdown.length && !inv.lines.length) {
    const b = h('<button class="small">Positionen nicht erkannt – Sammelposition je Steuersatz übernehmen</button>');
    b.addEventListener('click', () => { inv.lines = buildSummaryLines(inv); inv.lines_are_summary = true; inv.status.lines = ST_CALC; d.confirmed = false; d.results = {}; render(); });
    pos.append(b);
  }
  if (inv.detected_positions && !inv.lines.length) {
    const b = h('<button class="small">Erkannte Positionen übernehmen (bitte prüfen)</button>');
    b.addEventListener('click', () => { inv.lines = inv.detected_positions; delete inv.detected_positions; inv.status.lines = ST_UNSURE; d.confirmed = false; d.results = {}; render(); });
    pos.append(b);
  }
  form.append(pos);
  form.append(card('Zahlung', [['iban', 's8'], ['due_date', 's4', 'date'], ['payment_terms', 's12']]));

  // Seltener benötigte Angaben eingeklappt; öffnet sich automatisch, wenn dort etwas fehlt
  const more = h('<details class="card more"><summary>Weitere Angaben</summary></details>');
  more.append(h('<h4>Rechnungssteller</h4>'), grid([['seller_vat_id', 's4'], ['seller_tax_number', 's4'], ['seller_id', 's4'], ['seller_phone', 's4'], ['seller_email', 's4'], ['seller_country', 's4']]));
  more.append(h('<h4>Rechnung</h4>'), grid([['document_type', 's4', 'select', DOCUMENT_TYPES], ['currency', 's4'], ['paid_amount', 's4', 'amount'],
    ['payment_means', 's4', 'select', PAYMENT_MEANS], ['bic', 's4'], ['buyer_reference', 's4']]));
  more.append(h('<h4>Umsatzsteuer je Satz</h4>'), editTable(d, 'tax_breakdown', [
    { key: 'category', label: 'Art', options: TAX_CATEGORIES, default: 'S' },
    { key: 'rate', label: 'Satz %', num: true, width: '55px' },
    { key: 'basis', label: 'Netto-Basis', money: true, width: '85px' },
    { key: 'amount', label: 'Steuer', money: true, width: '80px' },
    { key: 'exemption_reason', label: 'Befreiungsgrund', width: '130px' },
  ]));
  const inMore = ['seller_vat_id', 'seller_tax_number', 'seller_id', 'seller_country', 'currency', 'tax_breakdown', 'payment_means'];
  if (blocking(allIssues(inv)).some((i) => inMore.includes(i.field))) more.open = true;
  form.append(more);

  form.append(h('<div id="actions"></div>'));
  queueMicrotask(() => updateActions(d));
  return el;
}

// ------------------------------------------------------------------ Erzeugen
function meta(d) {
  return { originalName: safe(d.name), sha256: d.sha, created: new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) };
}

function updateActions(d) {
  const box = $('#actions');
  if (!box) return;
  box.innerHTML = '';
  const errs = blocking(allIssues(d.inv));
  if (errs.length) box.append(h(`<div class="msg fehler"><b>Bitte noch ergänzen oder korrigieren:</b><ul>${errs.map((e) => `<li>${esc(e.text)}</li>`).join('')}</ul></div>`));
  const unsure = Object.entries(d.inv.status).some(([k, s]) => FIELDS[k] && d.inv[k] && (s === ST_UNSURE || s === ST_CALC));
  const act = h(`<div class="actions">
    <label class="check"><input type="checkbox" id="confirmbox" ${d.confirmed ? 'checked' : ''}>
      <span>Ich habe die Angaben mit dem Original verglichen${unsure ? ' – besonders die gelb markierten Felder' : ''}.</span></label>
    <button class="primary big" id="make">Neues Dokument erzeugen</button>
    <div id="hint" class="hint"></div><div id="result"></div></div>`);
  $('#confirmbox', act).addEventListener('change', (e) => { d.confirmed = e.target.checked; d.results = {}; updateActions(d); });
  $('#make', act).addEventListener('click', async (e) => {
    const btn = e.target;
    const errNow = blocking(allIssues(d.inv));
    if (errNow.length) {
      const first = document.querySelector('#form label.st-missing input, #form label.st-missing select');
      (first || box.querySelector('.msg.fehler'))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      first?.focus({ preventScroll: true });
      box.querySelector('.msg.fehler')?.classList.add('flash');
      setTimeout(() => box.querySelector('.msg.fehler')?.classList.remove('flash'), 1200);
      return;
    }
    if (!d.confirmed) {
      const c = $('.check', act); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1200);
      $('#hint', act).textContent = 'Bitte zuerst den Haken setzen, dass die Angaben mit dem Original verglichen wurden.';
      return;
    }
    btn.disabled = true; btn.textContent = 'Wird erzeugt und geprüft …';
    try { d.results.zf = await makeZugferd(d); } catch (err) { console.error(err); d.results.zf = { ok: false, error: err.message }; }
    updateActions(d);
    if (state.docs.length > 1) $('.doclist')?.replaceWith(docList());
  });
  box.append(act);
  showResult($('#result', act), d);
}

function showResult(box, d) {
  const res = d.results.zf;
  if (!res) return;
  if (res.ok) {
    const ok = h(`<div class="done">
      <div class="msg ok"><b>Fertig:</b> neues, auslesbares PDF mit eingebetteter E-Rechnung (ZUGFeRD, EN 16931). Alle Prüfungen bestanden.</div>
      <button class="primary big" id="dl">⬇️ Dokument herunterladen</button></div>`);
    $('#dl', ok).addEventListener('click', () => download(res.pdf, `${baseName(d.inv)}_ZUGFeRD.pdf`, 'application/pdf'));
    box.append(ok);
  } else {
    const errs = (res.validations || []).flatMap((v) => v.findings.filter((f) => f.level === 'fehler'));
    box.append(h(`<div class="msg fehler"><b>Das Dokument konnte nicht erzeugt werden.</b>${res.error ? '<br>' + esc(res.error) : ''}
      ${errs.length ? `<ul>${errs.slice(0, 8).map((f) => `<li>${esc(f.rule)}: ${esc(f.text)}</li>`).join('')}</ul>` : ''}</div>`));
  }
  if (res.validations?.length) {
    box.append(h(`<details class="findings"><summary>Prüfdetails</summary><ul>${res.validations.map((v) => `<li>${v.ok ? '✅' : '❌'} ${esc(v.name)}</li>`).join('')}</ul></details>`));
  }
  if (res.ok) box.append(moreFormats(d));
}

function moreFormats(d) {
  const el = h(`<details class="findings"><summary>Weitere Formate</summary>
    <div class="row"><button class="small" data-x="xr">XRechnung (XML)</button><button class="small" data-x="xlsx">Excel</button>
    <button class="small" data-x="csv">CSV</button><button class="small" data-x="json">JSON</button></div><div id="xrres"></div></details>`);
  el.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', async () => {
    const kind = b.dataset.x;
    const invs = state.docs.filter((x) => x.results.zf?.ok).map((x) => x.inv);
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'xr') {
      const box = $('#xrres', el);
      box.textContent = 'Wird erzeugt …';
      const res = await makeXrechnung(d);
      box.innerHTML = '';
      if (res.ok) download(new TextEncoder().encode(res.xml), `${baseName(d.inv)}_XRechnung.xml`, 'application/xml');
      else {
        const errs = [...blocking(res.issues || []).map((i) => i.text), ...(res.validations || []).flatMap((v) => v.findings.filter((f) => f.level === 'fehler').map((f) => f.rule + ': ' + f.text))];
        box.append(h(`<div class="msg warnung">XRechnung nicht möglich:<ul>${errs.slice(0, 8).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>`));
      }
      return;
    }
    const x = await import('./export.js');
    if (kind === 'xlsx') download(x.toXlsx(invs), `Rechnungen_${stamp}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (kind === 'csv') download(x.toCsv(invs), `Rechnungen_${stamp}.csv`, 'text/csv');
    if (kind === 'json') download(x.toJson(invs), `Rechnungen_${stamp}.json`, 'application/json');
  }));
  return el;
}

async function makeZugferd(d) {
  const inv = d.inv;
  const issues = allIssues(inv);
  if (blocking(issues).length) return { ok: false, issues };
  const v = await import('./validate.js');
  const m = meta(d);
  const xml = buildCii(inv, m);
  const vals = [await v.checkXsd(xml), await v.checkEn16931(xml)];
  if (!vals.every((x) => x.ok)) return { ok: false, issues, validations: vals };
  const { renderPages, mimeOf, isPdf, isImage } = await import('./extract.js');
  const { buildZugferdPdf } = await import('./pdfa.js');
  const canvases = isPdf(d.bytes) || isImage(d.bytes) ? await renderPages(d.bytes, 150) : [];
  const originalImages = [];
  for (const c of canvases) {
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    originalImages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), widthPt: (c.width / 150) * 72, heightPt: (c.height / 150) * 72 });
  }
  const bin = async (p) => new Uint8Array(await (await fetch(asset(p))).arrayBuffer());
  const pdf = await buildZugferdPdf({
    inv, meta: m, xml, original: d.bytes, originalName: m.originalName, originalMime: mimeOf(d.bytes),
    icc: await bin('srgb.icc'), fonts: { regular: await bin('fonts/DejaVuSansCondensed.ttf'), bold: await bin('fonts/DejaVuSansCondensed-Bold.ttf') },
    originalImages,
    title: `Rechnung ${inv.invoice_number} von ${inv.seller_name} (technisch konvertiert)`,
    author: inv.seller_name, subject: 'Technisch konvertierte Lieferantenrechnung (kein Original des Rechnungsstellers)',
  });
  vals.push(await v.checkPdfa3(pdf, xml));
  return { ok: vals.every((x) => x.ok), issues, validations: vals, pdf, xml };
}

async function makeXrechnung(d) {
  const inv = d.inv;
  const issues = [...requiredXrechnung(inv), ...plausibility(inv)];
  if (blocking(issues).length) return { ok: false, issues };
  const v = await import('./validate.js');
  const { mimeOf } = await import('./extract.js');
  const xml = buildCii(inv, meta(d), { xrechnung: true, attachOriginal: d.bytes, originalName: safe(d.name), originalMime: mimeOf(d.bytes) });
  const vals = [await v.checkXsd(xml), await v.checkEn16931(xml), await v.checkXrechnung(xml)];
  for (const r of vals) {
    r.findings = r.findings.filter((f) => f.rule !== 'FX-SCH-A-000556');
    r.ok = !r.findings.some((f) => f.level === 'fehler');
  }
  return { ok: vals.every((x) => x.ok), issues, validations: vals, xml };
}

window.addEventListener('beforeunload', (e) => {
  if (state.docs.some((d) => d.results.zf?.ok)) { e.preventDefault(); e.returnValue = ''; }
});
if (new URLSearchParams(location.search).has('debug')) window.__rk = state; // nur für Tests
render();

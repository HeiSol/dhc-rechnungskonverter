import './style.css';
import { D, fmt, fmtDe, numStr } from './dec.js';
import {
  FIELDS, DOCUMENT_TYPES, PAYMENT_MEANS, TAX_CATEGORIES, UNITS,
  ST_FOUND, ST_UNSURE, ST_MISSING, ST_CALC, ST_DEFAULT, ST_MANUAL,
} from './model.js';
import { parseInvoice, buildSummaryLines } from './parse.js';
import { plausibility, requiredZugferd, requiredXrechnung, blocking } from './checks.js';
import { buildCii } from './cii.js';

import { asset } from './asset.js';
const ICON = { [ST_FOUND]: '✅', [ST_UNSURE]: '⚠️', [ST_MISSING]: '❌', [ST_CALC]: '🧮', [ST_DEFAULT]: '📋', [ST_MANUAL]: '✏️' };
const SHORT = {
  seller_name: 'Name', seller_id: 'Kreditor-Nr. im Verein', seller_street: 'Straße, Nr.', seller_zip: 'PLZ', seller_city: 'Ort',
  seller_country: 'Land', seller_vat_id: 'USt-IdNr.', seller_tax_number: 'Steuernummer', seller_contact: 'Ansprechpartner',
  seller_phone: 'Telefon', seller_email: 'E-Mail', buyer_name: 'Name', buyer_street: 'Straße, Nr.', buyer_zip: 'PLZ',
  buyer_city: 'Ort', buyer_country: 'Land', buyer_reference: 'Käuferreferenz / Leitweg-ID',
};
const AMOUNTS = ['net_total', 'tax_total', 'gross_total', 'paid_amount'];
const CFG_KEY = 'rk-vereinsdaten';

// ------------------------------------------------------------------ Zustand (nur im Arbeitsspeicher)
const state = { docs: [], current: null, cfg: loadCfg() };

function loadCfg() {
  try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; }
}
function saveCfg() {
  try {
    if (state.cfg.remember) localStorage.setItem(CFG_KEY, JSON.stringify(state.cfg));
    else localStorage.removeItem(CFG_KEY);
  } catch { /* privater Modus */ }
}

const $ = (sel, el = document) => el.querySelector(sel);
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const app = $('#app');
const cur = () => state.docs.find((d) => d.id === state.current);

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function download(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9ÄÖÜäöüß._ -]/g, '_').trim().slice(0, 60) || 'beleg';
const baseName = (inv) => `${inv.invoice_date || ''}_${safe((inv.seller_name || 'Lieferant').slice(0, 30)).replace(/ /g, '_')}_${safe(inv.invoice_number || 'ohneNr').replace(/ /g, '_')}`.replace(/^_+/, '');

// ------------------------------------------------------------------ Aufbau
function render() {
  app.innerHTML = '';
  app.append(settingsBox(), uploadSection());
  if (state.docs.length) {
    app.append(docList());
    const d = cur();
    if (d) app.append(reviewSection(d), outputSection(d));
    app.append(exportSection());
  }
}

function settingsBox() {
  const c = state.cfg;
  const el = h(`<details class="box" ${c.verein_name ? '' : 'open'}>
    <summary>Vereinsdaten (Rechnungsempfänger)${c.verein_name ? ': ' + esc(c.verein_name) : ' – bitte einmal eintragen'}</summary>
    <p class="muted">Werden als Rechnungsempfänger vorgeschlagen und helfen, Lieferant und Verein zu unterscheiden.</p>
    <div class="grid">
      <label class="s6"><span>Vereinsname</span><input data-c="verein_name"></label>
      <label class="s6"><span>Straße, Nr.</span><input data-c="verein_strasse"></label>
      <label class="s2"><span>PLZ</span><input data-c="verein_plz"></label>
      <label class="s4"><span>Ort</span><input data-c="verein_ort"></label>
      <label class="s3"><span>Eigene USt-IdNr.</span><input data-c="verein_ust_id"></label>
      <label class="s3"><span>Eigene IBAN (wird ignoriert)</span><input data-c="verein_iban"></label>
      <label class="s6"><span>Käuferreferenz (nur XRechnung)</span><input data-c="standard_kaeuferreferenz"></label>
      <label class="s6" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" data-c="remember" style="width:20px;min-height:0">
        <span>Vereinsdaten in diesem Browser merken (keine Rechnungsdaten)</span></label>
    </div></details>`);
  el.querySelectorAll('[data-c]').forEach((inp) => {
    const k = inp.dataset.c;
    if (inp.type === 'checkbox') inp.checked = c[k] !== false;
    else inp.value = c[k] || '';
    inp.addEventListener('change', () => {
      c[k] = inp.type === 'checkbox' ? inp.checked : inp.value.trim();
      if (c.remember === undefined) c.remember = true;
      saveCfg();
    });
  });
  if (c.remember === undefined) c.remember = true;
  return el;
}

function uploadSection() {
  const el = h(`<section>
    <h2><span class="num">1</span> Rechnungen hochladen</h2>
    <label class="drop" id="drop"><input type="file" id="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/*" multiple hidden>
      <b>PDF, JPG oder PNG hierher ziehen</b><br><span class="muted">oder tippen/klicken zum Auswählen – auch mehrere auf einmal</span></label>
    <div id="busy" class="hidden"><p id="busytext"></p><div class="progress"><div id="bar"></div></div></div>
  </section>`);
  const drop = $('#drop', el), input = $('#file', el);
  input.addEventListener('change', () => handleFiles([...input.files]));
  ['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (ev) => handleFiles([...ev.dataTransfer.files]));
  return el;
}

async function handleFiles(files) {
  const { extractText, renderPages } = await import('./extract.js');
  const busy = $('#busy'), text = $('#busytext'), bar = $('#bar');
  busy.classList.remove('hidden');
  let last = null;
  for (const [i, f] of files.entries()) {
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name) && !/^(application\/pdf|image\/(png|jpeg))$/.test(f.type)) continue;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const sha = await sha256(bytes);
    const dup = state.docs.find((d) => d.sha === sha);
    if (dup) { last = dup.id; continue; }
    text.textContent = `Lese ${f.name} aus … (${i + 1}/${files.length})`;
    bar.style.width = '5%';
    let info, inv, previews = [];
    try {
      info = await extractText(bytes, { onProgress: (p) => { bar.style.width = `${Math.round(5 + p * 90)}%`; text.textContent = `Texterkennung ${f.name}: ${Math.round(p * 100)} %`; } });
      inv = parseInvoice(info.text, state.cfg, info.method === 'ocr' ? info.lowConf : null, info.method === 'ocr');
      if (info.method === 'ocr') inv.notes.unshift('Text wurde per OCR erkannt – Ziffern (0/O, 1/l, 5/S, 8/B) besonders prüfen.');
      if (info.embedded) inv.notes.unshift(`Die Datei enthält bereits eine E-Rechnung (${info.embedded}). Eine Konvertierung ist nicht nötig – bitte das Original verwenden.`);
      previews = (await renderPages(bytes, 100)).map((c) => c.toDataURL('image/jpeg', 0.8));
    } catch (e) {
      console.error(e);
      info = { method: 'keine', warnings: ['Die Datei konnte nicht gelesen werden: ' + e.message] };
      inv = parseInvoice('', state.cfg);
    }
    const doc = { id: crypto.randomUUID(), name: f.name, bytes, sha, inv, info, previews, confirmed: false, results: {} };
    state.docs.push(doc);
    last = doc.id;
  }
  busy.classList.add('hidden');
  if (last) state.current = last;
  render();
  $('#review')?.scrollIntoView({ behavior: 'smooth' });
}

function docList() {
  const el = h('<div class="doclist"></div>');
  for (const d of state.docs) {
    const inv = d.inv;
    const b = h(`<button class="doc ${d.id === state.current ? 'active' : ''}">${d.confirmed ? '✅' : '⏳'} <b>${esc(inv.seller_name || d.name)}</b>
      <small>${esc(inv.invoice_number || 'ohne Nr.')} · ${inv.gross_total ? fmtDe(inv.gross_total) + ' €' : '–'} · ${esc(d.name)}</small></button>`);
    b.addEventListener('click', () => { state.current = d.id; render(); });
    el.append(b);
  }
  const clear = h('<button class="small">🗑️ Alle Rechnungen aus dieser Sitzung entfernen</button>');
  clear.addEventListener('click', () => { state.docs = []; state.current = null; render(); });
  el.append(clear);
  return el;
}

// ------------------------------------------------------------------ Prüfen
function field(d, key, cls, kind = 'text', options = null) {
  const inv = d.inv;
  const required = ['seller_name', 'seller_country', 'buyer_name', 'invoice_number', 'invoice_date', 'currency', 'net_total', 'tax_total', 'gross_total'].includes(key)
    || (key === 'seller_id' && !inv.seller_vat_id) || (key === 'seller_tax_number' && !inv.seller_vat_id);
  let st = inv.status[key] || (inv[key] ? ST_FOUND : ST_MISSING);
  if (!inv[key] && !required) st = '';
  const stCls = st === ST_MISSING ? 'st-missing' : st === ST_UNSURE ? 'st-unsure' : '';
  const title = `${FIELDS[key][0]} – EN 16931 ${FIELDS[key][1]}${st ? ' – ' + st : ''}${required ? ' – Pflichtangabe' : ''}`;
  const lab = h(`<label class="${cls} ${stCls}" title="${esc(title)}"><span>${ICON[st] || ''} ${esc(SHORT[key] || FIELDS[key][0])}</span></label>`);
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
    if (v !== (inv[key] || '')) {
      inv[key] = v;
      inv.status[key] = v ? ST_MANUAL : ST_MISSING;
      changed(d);
      lab.className = `${cls} ${v ? '' : 'st-missing'}`;
      lab.querySelector('span').textContent = `${ICON[inv.status[key]]} ${SHORT[key] || FIELDS[key][0]}`;
    }
  });
  lab.append(inp);
  return lab;
}

function changed(d) {
  d.confirmed = false;
  d.results = {};
  updateChecks(d);
  const box = $('#confirmbox');
  if (box) box.checked = false;
  $('#outputs')?.replaceWith(outputSection(d));
}

function editTable(d, key, columns) {
  const inv = d.inv;
  const wrap = h('<div class="tablewrap"><table class="edit"><thead><tr></tr></thead><tbody></tbody></table></div>');
  const tr = $('thead tr', wrap);
  for (const c of columns) tr.append(h(`<th>${esc(c.label)}</th>`));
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
          for (const [v, t] of Object.entries(c.options)) inp.append(new Option(`${v} – ${t}`, v, false, v === String(row[c.key] || '')));
        } else {
          inp = document.createElement('input');
          inp.value = c.money ? (row[c.key] ? fmtDe(row[c.key]) : '') : row[c.key] || '';
          if (c.money || c.num) inp.inputMode = 'decimal';
          if (c.width) inp.style.minWidth = c.width;
        }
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
      const del = h('<td><button class="link" title="Zeile löschen">✕</button></td>');
      del.querySelector('button').addEventListener('click', () => { rows.splice(ri, 1); inv.status[key] = ST_MANUAL; draw(); changed(d); });
      r.append(del);
      body.append(r);
    });
  };
  draw();
  const add = h('<button class="small">＋ Zeile</button>');
  add.addEventListener('click', () => {
    const blank = Object.fromEntries(columns.map((c) => [c.key, c.default ?? '']));
    rows.push(blank); draw(); changed(d);
  });
  wrap.append(add);
  return wrap;
}

function reviewSection(d) {
  const inv = d.inv, info = d.info;
  const el = h(`<section id="review"><h2><span class="num">2</span> Prüfen und bestätigen</h2>
    <div class="cols"><div class="preview" id="prev"></div><div id="form"></div></div></section>`);
  const prev = $('#prev', el);
  if (d.previews.length) d.previews.forEach((src, i) => prev.append(h(`<img alt="Seite ${i + 1}" src="${src}">`)));
  else prev.append(h('<p class="muted">Keine Vorschau möglich.</p>'));

  const form = $('#form', el);
  const method = { 'pdf-text': 'PDF-Text', ocr: 'Texterkennung (OCR)', keine: '– kein Text gefunden –' }[info.method] || info.method;
  form.append(h(`<p class="muted">Ausgelesen per ${method}${info.ocrConfidence ? ` · OCR-Sicherheit ${Math.round(info.ocrConfidence)} %` : ''} · ${esc(d.name)}</p>`));
  for (const w of info.warnings || []) form.append(h(`<div class="msg warnung">${esc(w)}</div>`));
  for (const n of inv.notes || []) form.append(h(`<div class="msg info">${esc(n)}</div>`));
  for (const o of state.docs) {
    if (o !== d && inv.invoice_number && o.inv.invoice_number === inv.invoice_number && (o.inv.seller_name || '').slice(0, 10) === (inv.seller_name || '').slice(0, 10)) {
      form.append(h(`<div class="msg fehler">Mögliche doppelte Rechnung: ${esc(o.name)} hat dieselbe Rechnungsnummer beim selben Lieferanten.</div>`));
    }
  }
  form.append(h('<p class="legend">✅ erkannt · ⚠️ unsicher – bitte prüfen · ❌ nicht erkannt · 🧮 berechnet · 📋 aus Vereinsdaten · ✏️ geändert</p>'));

  const grid = (title, items) => {
    form.append(h(`<h3>${title}</h3>`));
    const g = h('<div class="grid"></div>');
    for (const [k, cls, kind, opt] of items) g.append(field(d, k, cls, kind, opt));
    form.append(g);
  };
  grid('Rechnungssteller (Lieferant)', [['seller_name', 's8'], ['seller_id', 's4'], ['seller_street', 's6'], ['seller_zip', 's2'], ['seller_city', 's3'], ['seller_country', 's1 s2'],
    ['seller_vat_id', 's6'], ['seller_tax_number', 's6'], ['seller_contact', 's4'], ['seller_phone', 's4'], ['seller_email', 's4']]);
  grid('Rechnungsempfänger', [['buyer_name', 's8'], ['buyer_reference', 's4'], ['buyer_street', 's6'], ['buyer_zip', 's2'], ['buyer_city', 's3'], ['buyer_country', 's1 s2']]);
  grid('Rechnungsangaben', [['invoice_number', 's4'], ['document_type', 's4', 'select', DOCUMENT_TYPES], ['currency', 's4'],
    ['invoice_date', 's4', 'date'], ['delivery_date', 's4', 'date'], ['due_date', 's4', 'date']]);
  grid('Beträge', [['net_total', 's3', 'amount'], ['tax_total', 's3', 'amount'], ['gross_total', 's3', 'amount'], ['paid_amount', 's3', 'amount']]);

  form.append(h(`<h3>Umsatzsteuer je Satz ${ICON[inv.status.tax_breakdown || ST_MISSING]}</h3>`));
  form.append(editTable(d, 'tax_breakdown', [
    { key: 'category', label: 'Kategorie', options: TAX_CATEGORIES, default: 'S' },
    { key: 'rate', label: 'Satz %', num: true, width: '60px' },
    { key: 'basis', label: 'Netto-Basis', money: true, width: '90px' },
    { key: 'amount', label: 'Steuer', money: true, width: '80px' },
    { key: 'exemption_reason', label: 'Befreiungsgrund (E/AE)', width: '140px' },
  ]));
  form.append(h(`<h3>Rechnungspositionen ${ICON[inv.status.lines || ST_MISSING]}${inv.lines_are_summary ? ' <span class="muted">(Sammelposition)</span>' : ''}</h3>`));
  form.append(editTable(d, 'lines', [
    { key: 'description', label: 'Beschreibung', width: '180px' },
    { key: 'quantity', label: 'Menge', num: true, width: '60px', default: '1' },
    { key: 'unit', label: 'Einheit', options: UNITS, default: 'C62' },
    { key: 'unit_price', label: 'Einzelpreis netto', money: true, width: '90px' },
    { key: 'net_amount', label: 'Betrag netto', money: true, width: '90px' },
    { key: 'tax_rate', label: 'USt %', num: true, width: '55px' },
    { key: 'tax_category', label: 'Kat.', options: TAX_CATEGORIES, default: 'S' },
  ]));
  const helpers = h('<div class="row"></div>');
  if (inv.tax_breakdown.length && !inv.lines.length) {
    const b = h('<button>➕ Sammelposition je Steuersatz übernehmen</button>');
    b.title = "Je Steuersatz eine Position 'Leistung gemäß Originalrechnung'. Nur verwenden, wenn die Einzelpositionen nicht benötigt werden.";
    b.addEventListener('click', () => { inv.lines = buildSummaryLines(inv); inv.lines_are_summary = true; inv.status.lines = ST_CALC; d.confirmed = false; d.results = {}; render(); });
    helpers.append(b);
  }
  if (inv.detected_positions && !inv.lines.length) {
    const b = h('<button>➕ Erkannte Positionen übernehmen (bitte prüfen)</button>');
    b.addEventListener('click', () => { inv.lines = inv.detected_positions; delete inv.detected_positions; inv.status.lines = ST_UNSURE; d.confirmed = false; d.results = {}; render(); });
    helpers.append(b);
  }
  form.append(helpers);
  grid('Zahlung', [['iban', 's6'], ['bic', 's3'], ['payment_means', 's3', 'select', PAYMENT_MEANS], ['payment_terms', 's12']]);

  form.append(h('<h3>Prüfergebnis</h3>'));
  form.append(h('<div id="checks"></div>'));
  const conf = h(`<div class="confirm"><label><input type="checkbox" id="confirmbox" ${d.confirmed ? 'checked' : ''}>
    Ich habe alle Angaben mit der Originalrechnung verglichen und bestätige sie.</label></div>`);
  $('#confirmbox', conf).addEventListener('change', (e) => {
    d.confirmed = e.target.checked; d.results = {};
    $('#outputs')?.replaceWith(outputSection(d));
    $('.doclist')?.replaceWith(docList());
  });
  form.append(conf);
  queueMicrotask(() => updateChecks(d));
  return el;
}

function updateChecks(d) {
  const box = $('#checks');
  if (!box) return;
  const issues = [...plausibility(d.inv), ...requiredZugferd(d.inv)];
  const order = { fehler: 0, warnung: 1, info: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level]);
  box.innerHTML = '';
  if (!blocking(issues).length) box.append(h('<div class="msg ok">Keine blockierenden Fehler gefunden.</div>'));
  for (const i of issues.filter((x) => x.level !== 'info')) box.append(h(`<div class="msg ${i.level}">${esc(i.text)}</div>`));
  const infos = issues.filter((x) => x.level === 'info');
  if (infos.length) box.append(h(`<details class="findings"><summary>Hinweise (${infos.length})</summary><ul>${infos.map((i) => `<li>${esc(i.text)}</li>`).join('')}</ul></details>`));
}

// ------------------------------------------------------------------ Erzeugen
function meta(d) {
  return { originalName: safe(d.name), sha256: d.sha, created: new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) };
}

function showResult(container, res) {
  container.innerHTML = '';
  for (const i of res.issues || []) if (i.level === 'fehler') container.append(h(`<div class="msg fehler">${esc(i.text)}</div>`));
  for (const v of res.validations || []) {
    container.append(h(`<div class="msg ${v.ok ? 'ok' : 'fehler'}">${esc(v.name)}: ${v.ok ? 'bestanden' : 'nicht bestanden'}${v.ok && v.findings.length ? ` (${v.findings.length} Hinweis(e))` : ''}</div>`));
    if (v.findings.length) container.append(h(`<details class="findings" ${v.ok ? '' : 'open'}><summary>Details</summary><ul>${v.findings.map((f) => `<li>${f.level === 'fehler' ? '❌' : '⚠️'} <b>${esc(f.rule)}</b> – ${esc(f.text)}</li>`).join('')}</ul></details>`));
  }
  if (res.error) container.append(h(`<div class="msg fehler">${esc(res.error)}</div>`));
}

async function makeZugferd(d) {
  const inv = d.inv;
  const issues = [...requiredZugferd(inv), ...plausibility(inv)];
  if (blocking(issues).length) return { ok: false, issues };
  const v = await import('./validate.js');
  const m = meta(d);
  const xml = buildCii(inv, m);
  const vals = [await v.checkXsd(xml), await v.checkEn16931(xml)];
  if (!vals.every((x) => x.ok)) return { ok: false, issues, validations: vals };
  const { stampedPages, mimeOf } = await import('./extract.js');
  const { buildZugferdPdf } = await import('./pdfa.js');
  const pages = await stampedPages(d.bytes, [
    'TECHNISCH KONVERTIERTE LIEFERANTENRECHNUNG – kein Originaldokument des Rechnungsstellers',
    `Erstellt am ${m.created} durch den Empfänger (${inv.buyer_name || '-'}) aus '${m.originalName}'. Maßgeblich ist der unveränderte Originalbeleg (als Anhang enthalten).`,
  ]);
  const icc = new Uint8Array(await (await fetch(asset('srgb.icc'))).arrayBuffer());
  const pdf = await buildZugferdPdf(pages, {
    xml, original: d.bytes, originalName: m.originalName, originalMime: mimeOf(d.bytes), icc,
    title: `Konvertierte Lieferantenrechnung ${inv.invoice_number} von ${inv.seller_name}`,
    author: inv.seller_name, subject: 'Technisch konvertierte Lieferantenrechnung (kein Original des Rechnungsstellers)',
  });
  vals.push(await v.checkPdfa3(pdf, xml));
  return { ok: vals.every((x) => x.ok), issues, validations: vals, pdf, xml };
}

async function makeXrechnung(d, attach) {
  const inv = d.inv;
  const issues = [...requiredXrechnung(inv), ...plausibility(inv)];
  if (blocking(issues).length) return { ok: false, issues };
  const v = await import('./validate.js');
  const { mimeOf } = await import('./extract.js');
  const xml = buildCii(inv, meta(d), { xrechnung: true, attachOriginal: attach ? d.bytes : null, originalName: safe(d.name), originalMime: mimeOf(d.bytes) });
  const vals = [await v.checkXsd(xml), await v.checkEn16931(xml), await v.checkXrechnung(xml)];
  for (const r of vals) { // Factur-X-Profilkennung (BT-24) gilt nicht für XRechnung
    r.findings = r.findings.filter((f) => f.rule !== 'FX-SCH-A-000556');
    r.ok = !r.findings.some((f) => f.level === 'fehler');
  }
  return { ok: vals.every((x) => x.ok), issues, validations: vals, xml };
}

function outputSection(d) {
  const el = h(`<section id="outputs"><h2><span class="num">3</span> Umwandeln und herunterladen</h2></section>`);
  if (!d.confirmed) {
    el.append(h('<div class="msg warnung">Bitte die Rechnung zuerst prüfen und unten im Schritt 2 den Haken „Ich habe alle Angaben … verglichen“ setzen.</div>'));
    return el;
  }
  const grid = h(`<div class="outgrid">
    <div class="box"><h3>ZUGFeRD (PDF/A-3, Profil EN 16931)</h3><p class="muted">PDF mit eingebetteten Rechnungsdaten und dem Originalbeleg als Anhang.</p>
      <button class="primary" id="zf">ZUGFeRD erzeugen und prüfen</button><div id="zfres"></div></div>
    <div class="box"><h3>XRechnung (optional)</h3><p class="muted">Reine XML-Datei nach XRechnung 3.0. Benötigt Käuferreferenz sowie Telefon und E-Mail des Lieferanten.</p>
      <label class="row"><input type="checkbox" id="att" checked style="width:20px;min-height:0"> Originalbeleg einbetten</label>
      <button id="xr">XRechnung erzeugen und prüfen</button><div id="xrres"></div></div></div>`);
  const run = async (btn, resBox, fn, key, mk) => {
    btn.disabled = true; const old = btn.textContent; btn.textContent = 'Erzeuge und prüfe …';
    try { d.results[key] = await fn(); } catch (e) { console.error(e); d.results[key] = { ok: false, error: 'Fehler: ' + e.message }; }
    btn.disabled = false; btn.textContent = old;
    draw(resBox, key, mk);
  };
  const draw = (resBox, key, mk) => {
    const res = d.results[key];
    if (!res) return;
    showResult(resBox, res);
    if (res.ok) {
      const dl = h('<button class="primary">⬇️ Herunterladen</button>');
      dl.addEventListener('click', mk);
      resBox.append(h('<div class="msg ok"><b>Die Datei ist technisch gültig.</b></div>'), dl);
    }
  };
  const zfDl = () => download(d.results.zf.pdf, `${baseName(d.inv)}_ZUGFeRD.pdf`, 'application/pdf');
  const xrDl = () => download(new TextEncoder().encode(d.results.xr.xml), `${baseName(d.inv)}_XRechnung.xml`, 'application/xml');
  $('#zf', grid).addEventListener('click', (e) => run(e.target, $('#zfres', grid), () => makeZugferd(d), 'zf', zfDl));
  $('#xr', grid).addEventListener('click', (e) => run(e.target, $('#xrres', grid), () => makeXrechnung(d, $('#att', grid).checked), 'xr', xrDl));
  queueMicrotask(() => { draw($('#zfres', grid), 'zf', zfDl); draw($('#xrres', grid), 'xr', xrDl); });
  el.append(grid);
  return el;
}

function exportSection() {
  const el = h(`<section><h3>Daten aller bestätigten Rechnungen dieser Sitzung</h3><div class="row" id="exp"></div></section>`);
  const confirmed = state.docs.filter((d) => d.confirmed).map((d) => d.inv);
  const box = $('#exp', el);
  if (!confirmed.length) { box.append(h('<span class="muted">Erscheint, sobald mindestens eine Rechnung bestätigt ist.</span>')); return el; }
  const stamp = new Date().toISOString().slice(0, 10);
  for (const [label, kind] of [['⬇️ Excel', 'xlsx'], ['⬇️ CSV', 'csv'], ['⬇️ JSON', 'json']]) {
    const b = h(`<button>${label}</button>`);
    b.addEventListener('click', async () => {
      const x = await import('./export.js');
      if (kind === 'xlsx') download(x.toXlsx(confirmed), `Rechnungen_${stamp}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (kind === 'csv') download(x.toCsv(confirmed), `Rechnungen_${stamp}.csv`, 'text/csv');
      if (kind === 'json') download(x.toJson(confirmed), `Rechnungen_${stamp}.json`, 'application/json');
    });
    box.append(b);
  }
  return el;
}

window.addEventListener('beforeunload', (e) => {
  if (state.docs.some((d) => d.results.zf?.ok || d.results.xr?.ok)) { e.preventDefault(); e.returnValue = ''; }
});
render();

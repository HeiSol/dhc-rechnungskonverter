// Automatischer Test der Browser-Logik in Node: Auslesen (PDF-Text), Erkennung, Prüfungen,
// XML-Erzeugung und offizielle Validierung (XSD + EN 16931 + XRechnung) für alle digitalen Testrechnungen.
// Aufruf: npm test   (vorher einmal: npm run prepare-assets)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import SaxonJS from 'saxon-js';
import { validateXML } from 'xmllint-wasm';
import { pdfPageText } from '../src/textlayout.js';
import { parseInvoice, buildSummaryLines } from '../src/parse.js';
import { requiredZugferd, requiredXrechnung, plausibility, blocking } from '../src/checks.js';
import { buildCii } from '../src/cii.js';
import { buildZugferdPdf } from '../src/pdfa.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.dirname(here);
const T = path.join(web, '..', 'testrechnungen');
const rules = path.join(web, 'public', 'rules');
const cfg = { verein_name: 'Musterverein Sport e. V.', verein_strasse: 'Vereinsweg 1', verein_plz: '50667', verein_ort: 'Köln' };

const EXPECT = {
  '01_normal_19prozent.pdf': { ok: true, gross: '985.32', rates: ['19'] },
  '03_ermaessigt_7prozent.pdf': { ok: true, gross: '636.65', rates: ['7'] },
  '04_mehrere_steuersaetze.pdf': { ok: true, gross: '1601.20', rates: ['19', '7'] },
  '05_unvollstaendig.pdf': { ok: false, gross: '533.72', rates: ['19'] },
  '07_kleinunternehmer.pdf': { ok: true, gross: '200.00', rates: ['0'], sellerId: 'K-1001' },
};

const xsdFiles = fs.readdirSync(path.join(rules, 'xsd')).map((f) => ({ fileName: f, contents: fs.readFileSync(path.join(rules, 'xsd', f), 'utf8') }));
const main = xsdFiles.find((f) => f.fileName === 'Factur-X_EN16931.xsd');
async function xsd(xml) {
  const r = await validateXML({ xml: [{ fileName: 'r.xml', contents: xml }], schema: [main], preload: xsdFiles.filter((f) => f !== main) });
  return r.errors.map((e) => 'XSD ' + e.message);
}
const codedbUrl = 'file://' + path.join(rules, 'FACTUR-X_EN16931_codedb.xml');
const codedb = await SaxonJS.getResource({ location: codedbUrl, type: 'xml' });
async function schematron(xml, sef) {
  const r = await SaxonJS.transform({ stylesheetFileName: path.join(rules, sef), sourceText: xml, destination: 'serialized', documentPool: { [codedbUrl]: codedb } }, 'async');
  const out = [];
  for (const m of r.principalResult.matchAll(/<(?:svrl:failed-assert|failed)\b([^>]*)>/g)) {
    const id = /\bid="([^"]*)"/.exec(m[1])?.[1] || '?';
    const flag = /\bflag="([^"]*)"/.exec(m[1])?.[1] || 'fatal';
    if (!['warning', 'information'].includes(flag) && id !== 'FX-SCH-A-000556') out.push(id);
  }
  return out;
}

let failures = 0;
for (const [name, exp] of Object.entries(EXPECT)) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(T, name)));
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const parts = [];
  for (let i = 1; i <= doc.numPages; i++) parts.push(await pdfPageText(await doc.getPage(i)));
  const inv = parseInvoice(parts.join('\n\n'), cfg);
  if (exp.sellerId) inv.seller_id = exp.sellerId;
  if (!inv.lines.length && inv.tax_breakdown.length) inv.lines = buildSummaryLines(inv);
  const rates = inv.tax_breakdown.map((b) => b.rate);
  const readOk = inv.gross_total === exp.gross && JSON.stringify(rates) === JSON.stringify(exp.rates);
  const blocked = blocking([...requiredZugferd(inv), ...plausibility(inv)]);
  let valErrors = [];
  let pdfOk = true;
  if (!blocked.length) {
    const meta = { originalName: name, sha256: '0'.repeat(64), created: '01.01.2027 12:00' };
    const xml = buildCii(inv, meta);
    valErrors = [...(await xsd(xml)), ...(await schematron(xml, 'en16931.sef.json'))];
    const xinv = { ...inv, buyer_reference: 'TEST-1', seller_phone: inv.seller_phone || '0000', seller_email: inv.seller_email || 't@example.org', payment_means: inv.payment_means || 'ZZZ' };
    if (!blocking(requiredXrechnung(xinv)).length) {
      const xr = buildCii(xinv, meta, { xrechnung: true });
      valErrors.push(...(await xsd(xr)), ...(await schematron(xr, 'en16931.sef.json')), ...(await schematron(xr, 'xrechnung.sef.json')));
    }
    try {
      const pdf = await buildZugferdPdf([{ jpeg: fs.readFileSync(path.join(here, 'fixture-page.jpg')), widthPt: 595, heightPt: 842 }],
        { xml, original: bytes, originalName: name, originalMime: 'application/pdf', icc: fs.readFileSync(path.join(web, 'public', 'srgb.icc')), title: 'Test', author: inv.seller_name, subject: 'Test' });
      pdfOk = pdf.length > 1000 && Buffer.from(pdf).includes('factur-x.xml');
    } catch (e) { pdfOk = false; console.error(e); }
  }
  const convOk = (blocked.length === 0 && valErrors.length === 0) === exp.ok;
  const ok = readOk && convOk && pdfOk;
  if (!ok) failures++;
  console.log(`[${ok ? 'OK ' : 'FEHLER'}] ${name.padEnd(30)} Brutto=${inv.gross_total.padStart(8)} Sätze=${rates.join('/')} ` +
    `${blocked.length ? 'gestoppt: ' + blocked.map((b) => b.text.slice(0, 40)).join(' | ') : 'valide=' + (valErrors.length === 0)} ${valErrors.join(', ')}`);
}
console.log(failures ? `\n${failures} Fehler` : '\nALLE TESTS BESTANDEN');
process.exit(failures ? 1 : 0);

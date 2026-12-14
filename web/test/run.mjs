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
import { DOMParser } from '@xmldom/xmldom';
import { parseEInvoiceXml } from '../src/einvoice.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.dirname(here);
const T = path.join(web, '..', 'testrechnungen');
const rules = path.join(web, 'public', 'rules');
const cfg = {};

const EXPECT = {
  '01_normal_19prozent.pdf': { ok: true, gross: '985.32', rates: ['19'] },
  '03_ermaessigt_7prozent.pdf': { ok: true, gross: '636.65', rates: ['7'] },
  '04_mehrere_steuersaetze.pdf': { ok: true, gross: '1601.20', rates: ['19', '7'] },
  '05_unvollstaendig.pdf': { ok: false, gross: '533.72', rates: ['19'] },
  '07_kleinunternehmer.pdf': { ok: true, gross: '200.00', rates: ['0'], sellerId: 'K-1001' },
  '08_firmenkopf_ohne_absenderzeile.pdf': { ok: true, gross: '859.18', rates: ['19'], seller: 'Elektro Funke OHG', buyer: 'Hockeyclub Beispielstadt e. V.' },
  '09_empfaenger_beschriftet.pdf': { ok: true, gross: '535.50', rates: ['19'], seller: 'Grünpflege Sommer GmbH', buyer: 'Hockeyclub Beispielstadt e. V.' },
};
const DEFAULT_PARTIES = { buyer: 'Musterverein Sport e. V.' };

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
  const buyerOk = inv.buyer_name === (exp.buyer || DEFAULT_PARTIES.buyer);
  const sellerOk = !exp.seller || inv.seller_name === exp.seller;
  const readOk = inv.gross_total === exp.gross && JSON.stringify(rates) === JSON.stringify(exp.rates) && buyerOk && sellerOk;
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
      const pdf = await buildZugferdPdf({ inv, meta, xml, original: bytes, originalName: name, originalMime: 'application/pdf',
        icc: fs.readFileSync(path.join(web, 'public', 'srgb.icc')),
        fonts: { regular: fs.readFileSync(path.join(web, 'public/fonts/DejaVuSansCondensed.ttf')), bold: fs.readFileSync(path.join(web, 'public/fonts/DejaVuSansCondensed-Bold.ttf')) },
        originalImages: [{ jpeg: fs.readFileSync(path.join(here, 'fixture-page.jpg')), widthPt: 595, heightPt: 842 }], title: 'Test', author: inv.seller_name, subject: 'Test' });
      // Das neue Dokument muss echten, auslesbaren Text enthalten
      const back = await pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
      const t = await pdfPageText(await back.getPage(1));
      pdfOk = Buffer.from(pdf).includes('factur-x.xml') && t.includes(inv.invoice_number) && t.includes(inv.seller_name) && t.includes(inv.buyer_name);
    } catch (e) { pdfOk = false; console.error(e); }
  }
  const convOk = (blocked.length === 0 && valErrors.length === 0) === exp.ok;
  const ok = readOk && convOk && pdfOk;
  if (!ok) failures++;
  console.log(`[${ok ? 'OK ' : 'FEHLER'}] ${name.padEnd(38)} ${(inv.seller_name || '-').slice(0, 24).padEnd(24)} → ${(inv.buyer_name || '-').slice(0, 24).padEnd(24)} Brutto=${inv.gross_total.padStart(8)} Sätze=${rates.join('/')} ` +
    `${blocked.length ? 'gestoppt: ' + blocked.map((b) => b.text.slice(0, 40)).join(' | ') : 'valide=' + (valErrors.length === 0)} ${valErrors.join(', ')}`);
}
// E-Rechnungen einlesen (ZUGFeRD-PDF, XRechnung UBL/CII) und als neue ZUGFeRD-Daten wieder ausgeben
async function embeddedXml(file) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
  return new TextDecoder().decode(await doc.getAttachmentContent('factur-x.xml'));
}
for (const [name, getXml, expect] of [
  ['10_zugferd_eingang.pdf', () => embeddedXml(path.join(T, '10_zugferd_eingang.pdf')), { seller: 'Elektro Funke OHG', gross: '859.18' }],
  ['11_xrechnung_ubl.xml', async () => fs.readFileSync(path.join(T, '11_xrechnung_ubl.xml'), 'utf8'), { seller: '[Seller name]', gross: '12829.69' }],
  ['12_xrechnung_cii.xml', async () => fs.readFileSync(path.join(T, '12_xrechnung_cii.xml'), 'utf8'), { seller: '[Seller name]', gross: '336.90' }],
]) {
  const r = parseEInvoiceXml(await getXml(), DOMParser);
  const inv = r.inv;
  const blocked = blocking([...requiredZugferd(inv), ...plausibility(inv)]);
  const xml = blocked.length ? '' : buildCii(inv, { originalName: name, sha256: '0'.repeat(64), created: '01.01.2027 12:00' });
  const errs = xml ? [...(await xsd(xml)), ...(await schematron(xml, 'en16931.sef.json'))] : blocked.map((b) => b.text);
  const ok = inv.seller_name === expect.seller && inv.gross_total === expect.gross && !errs.length;
  if (!ok) failures++;
  console.log(`[${ok ? 'OK ' : 'FEHLER'}] ${name.padEnd(38)} ${r.syntax} ${inv.seller_name} → ${inv.buyer_name} Brutto=${inv.gross_total} ${errs.join(', ')}`);
}
console.log(failures ? `\n${failures} Fehler` : '\nALLE TESTS BESTANDEN');
process.exit(failures ? 1 : 0);

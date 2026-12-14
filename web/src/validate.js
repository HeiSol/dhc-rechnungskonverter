// Validierung komplett im Browser: XML-Schema (xmllint/WebAssembly), Geschäftsregeln EN 16931 und
// XRechnung (offizielle Schematron-Regeln, ausgeführt mit SaxonJS), PDF/A-3-Struktur (pdf-lib).
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFStream, PDFRawStream } from 'pdf-lib';

import { asset } from './asset.js';
const XSD_FILES = [
  'Factur-X_EN16931.xsd',
  'Factur-X_1.09_EN16931_urn_un_unece_uncefact_data_standard_QualifiedDataType_100.xsd',
  'Factur-X_1.09_EN16931_urn_un_unece_uncefact_data_standard_ReusableAggregateBusinessInformationEntity_100.xsd',
  'Factur-X_1.09_EN16931_urn_un_unece_uncefact_data_standard_UnqualifiedDataType_100.xsd',
];

const cache = {};
const text = async (p) => (cache[p] ??= fetch(asset(p)).then((r) => { if (!r.ok) throw new Error(p); return r.text(); }));

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Konnte ' + src + ' nicht laden'));
    document.head.appendChild(s);
  });
}

async function saxon() {
  if (!window.SaxonJS) {
    window.global = window.global || window;
    window.module = window.module || { exports: {} };
    window.process = window.process || { env: {}, versions: {}, platform: 'browser', cwd: () => '/' };
    await loadScript(asset('lib/saxonjs/saxon.browser.js'));
  }
  return window.SaxonJS;
}

export async function checkXsd(xml) {
  const { validateXML } = await import(/* @vite-ignore */ asset('lib/xmllint/index-browser.mjs'));
  const files = await Promise.all(XSD_FILES.map(async (f) => ({ fileName: f, contents: await text('rules/xsd/' + f) })));
  const r = await validateXML({ xml: [{ fileName: 'rechnung.xml', contents: xml }], schema: [files[0]], preload: files.slice(1) });
  return {
    name: 'XML-Schema (EN 16931)', ok: r.valid,
    findings: r.errors.map((e) => ({ rule: 'XSD', level: 'fehler', text: e.message })),
  };
}

async function runRules(xml, sefFile, name) {
  const S = await saxon();
  const sef = (cache[sefFile + ':json'] ??= fetch(asset('rules/') + sefFile).then((r) => r.json()));
  const codedbUrl = new URL(asset('rules/FACTUR-X_EN16931_codedb.xml'), location.href).href;
  cache.codedb ??= text('rules/FACTUR-X_EN16931_codedb.xml').then((t) => S.getResource({ text: t, type: 'xml' }));
  const r = await S.transform({
    stylesheetInternal: await sef,
    stylesheetBaseURI: new URL(asset('rules/x.xsl'), location.href).href,
    sourceText: xml, destination: 'serialized', documentPool: { [codedbUrl]: await cache.codedb },
  }, 'async');
  const doc = new DOMParser().parseFromString(r.principalResult, 'application/xml');
  const findings = [];
  for (const el of doc.getElementsByTagName('*')) {
    const ln = el.localName;
    if (ln !== 'failed-assert' && ln !== 'successful-report' && ln !== 'failed') continue;
    const flag = (el.getAttribute('flag') || 'fatal').toLowerCase();
    findings.push({
      rule: el.getAttribute('id') || '', level: ['warning', 'information'].includes(flag) ? 'warnung' : 'fehler',
      text: el.textContent.replace(/\s+/g, ' ').trim(), location: el.getAttribute('location') || '',
    });
  }
  return { name, ok: !findings.some((f) => f.level === 'fehler'), findings };
}

export const checkEn16931 = (xml) => runRules(xml, 'en16931.sef.json', 'Geschäftsregeln EN 16931 / Factur-X');
export const checkXrechnung = (xml) => runRules(xml, 'xrechnung.sef.json', 'XRechnung-Regeln (KoSIT)');

// Strukturprüfung des erzeugten PDF/A-3 (wie rk/validate.py check_pdfa3_structure)
export async function checkPdfa3(bytes, expectedXml) {
  const f = [];
  const err = (rule, t) => f.push({ rule, level: 'fehler', text: t });
  let doc;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) {
    return { name: 'PDF/A-3-Struktur', ok: false, findings: [{ rule: 'PDF', level: 'fehler', text: 'PDF nicht lesbar: ' + e.message }] };
  }
  const cat = doc.catalog;
  const meta = cat.lookup(PDFName.of('Metadata'));
  if (!(meta instanceof PDFRawStream || meta instanceof PDFStream)) err('PDFA-XMP', 'Keine XMP-Metadaten vorhanden.');
  else {
    const x = new TextDecoder().decode(meta.getContents ? meta.getContents() : meta.contents);
    if (!/<pdfaid:part>3<\/pdfaid:part>/.test(x)) err('PDFA-PART', 'XMP-Kennung PDF/A-3 fehlt.');
    if (!/<pdfaid:conformance>[BUA]<\/pdfaid:conformance>/.test(x)) err('PDFA-CONF', 'XMP-Konformitätsstufe fehlt.');
    if (!/<fx:DocumentFileName>factur-x\.xml<\/fx:DocumentFileName>/.test(x)) err('FX-XMP', 'Factur-X-XMP-Erweiterung fehlt.');
  }
  const ois = cat.lookup(PDFName.of('OutputIntents'));
  if (!(ois instanceof PDFArray) || ois.size() === 0 || !ois.lookup(0, PDFDict).has(PDFName.of('DestOutputProfile'))) err('PDFA-OI', 'OutputIntent mit Farbprofil fehlt.');
  const af = cat.lookup(PDFName.of('AF'));
  if (!(af instanceof PDFArray) || af.size() === 0) err('PDFA-AF', 'Katalog-Eintrag /AF fehlt.');
  let xmlSpec = null;
  const names = cat.lookup(PDFName.of('Names'));
  const ef = names instanceof PDFDict ? names.lookup(PDFName.of('EmbeddedFiles')) : null;
  const arr = ef instanceof PDFDict ? ef.lookup(PDFName.of('Names')) : null;
  if (arr instanceof PDFArray) {
    for (let i = 0; i < arr.size(); i += 2) {
      const nm = arr.lookup(i);
      if (nm && nm.decodeText && nm.decodeText() === 'factur-x.xml') xmlSpec = arr.lookup(i + 1, PDFDict);
    }
  }
  if (!xmlSpec) err('FX-ATT', "Eingebettete Datei 'factur-x.xml' fehlt.");
  else {
    const rel = xmlSpec.get(PDFName.of('AFRelationship'));
    if (!rel || !['/Alternative', '/Data', '/Source'].includes(rel.toString())) err('FX-AFREL', 'AFRelationship der XML-Datei ist ungültig.');
    const stream = xmlSpec.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'));
    if (expectedXml && stream) {
      const { inflate } = await import('pako');
      const raw = stream.getContents();
      let data = raw;
      try { data = inflate(raw); } catch { /* nicht komprimiert */ }
      if (new TextDecoder().decode(data) !== expectedXml) err('FX-READBACK', 'Eingebettetes XML weicht vom erzeugten XML ab.');
    }
  }
  if (!doc.context.trailerInfo.ID) err('PDFA-ID', 'Datei-ID im Trailer fehlt.');
  return { name: 'PDF/A-3-Struktur (ZUGFeRD)', ok: f.length === 0, findings: f };
}

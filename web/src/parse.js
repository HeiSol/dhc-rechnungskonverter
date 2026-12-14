// Regelbasierte Erkennung von Rechnungsangaben (Port von rk/parse.py).
// Grundsatz: Es wird nichts erfunden. Nicht Gefundenes bleibt leer.
import { D, q2, mul, div, abs, sum, fmt, numStr, fromInt, CENT } from './dec.js';
import { emptyInvoice, ST_CALC, ST_DEFAULT, ST_FOUND, ST_MISSING, ST_UNSURE } from './model.js';
import { ibanValid } from './iban.js';

const W = 'A-Za-z0-9_ÄÖÜäöüßéèáàóòúùçñ'; // Wortzeichen (Ersatz für Pythons Unicode-\w)
const AMOUNT = String.raw`-?\d{1,3}(?:[.\s]\d{3})*,\d{2}-?|-?\d+,\d{2}-?|-?\d{1,3}(?:,\d{3})*\.\d{2}`;
const AMOUNT_RE = new RegExp(String.raw`(?<![\d,.])(${AMOUNT})(?![.,]?\d)`, 'g');
const MONTHS = {
  januar: 1, jan: 1, februar: 2, feb: 2, 'märz': 3, maerz: 3, 'mär': 3, mrz: 3, april: 4, apr: 4, mai: 5, juni: 6,
  jun: 6, juli: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, oktober: 10, okt: 10, november: 11,
  nov: 11, dezember: 12, dez: 12,
};
const DATE_SRC = String.raw`(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\.?\s+(Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jan|Feb|Mär|Mrz|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Nov|Dez)\.?\s+(\d{4})`;
const DATE_RE = new RegExp(DATE_SRC, 'i');
const COMPANY_RE = /\b(GmbH|AG|e\.\s?K\.|KG|OHG|UG|GbR|e\.\s?V\.|mbH|Inc\.|Ltd\.?|SE|eG|Partnerschaft|& Co\.?)(?![A-Za-z0-9_])/;
const ZIP_CITY_RE = new RegExp(String.raw`(?:(?:D|DE)[-\s])?\b(\d{5})\s+([A-ZÄÖÜ][${W}.\- ]{1,40}?)\s*$`);
const STREET_RE = new RegExp(String.raw`^([A-ZÄÖÜ][${W}.\- ]{2,50}?(?:str\.?|straße|strasse|weg|allee|platz|ring|gasse|damm|ufer|chaussee|markt|steig|pfad|hof|berg|feld|park)\s*\d+\s?[a-zA-Z]?(?:\s?[-/]\s?\d+[a-zA-Z]?)?)\s*$`, 'i');
const STREET_ANY_RE = new RegExp(String.raw`^([A-ZÄÖÜ][${W}.\- ]{2,50}?\s\d{1,4}\s?[a-zA-Z]?)$`);
const VAT_RE = /\b(DE\s?\d{3}\s?\d{3}\s?\d{3}|ATU\d{8}|[A-Z]{2}[0-9A-Z]{8,12})\b/g;
const TAXNO_RE = /(?:St(?:euer)?\.?\s?-?\s?Nr\.?|Steuernummer)\s*[:.]?\s*(\d{2,3}\s?\/\s?\d{3,4}\s?\/\s?\d{4,5}|\d{10,13})/i;
const EMAIL_RE = /[A-Za-z0-9_.+\-]+@[A-Za-z0-9_\-]+(?:\.[A-Za-z0-9_\-]+)+/g;
const PHONE_RE = /(?:Tel(?:efon)?\.?|Fon|Phone|T)\s*[:.]?\s*(\+?[\d][\d /()\-]{5,20}\d)/i;
const IBAN_RE = /\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?)\b/g;
const BIC_RE = /(?:BIC|SWIFT)\s*[:.]?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/;

export function parseDate(s) {
  const m = DATE_RE.exec(s || '');
  if (!m) return '';
  let d, mth, y;
  if (m[1]) { d = +m[1]; mth = +m[2]; y = +m[3]; if (y < 100) y += 2000; }
  else if (m[4]) { y = +m[4]; mth = +m[5]; d = +m[6]; }
  else { d = +m[7]; y = +m[9]; mth = MONTHS[m[8].toLowerCase().replace(/\.$/, '')]; }
  if (!mth || mth > 12 || d < 1) return '';
  const dt = new Date(Date.UTC(y, mth - 1, d));
  if (dt.getUTCMonth() !== mth - 1 || dt.getUTCDate() !== d) return '';
  return `${y}-${String(mth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function amounts(line) {
  const out = [];
  for (const m of line.matchAll(AMOUNT_RE)) {
    const v = D(m[1].replace(/ /g, ''));
    if (v !== null) out.push(v);
  }
  return out;
}

const splitLines = (text) => text.split(/\r?\n/).map((l) => l.replace(/[ \t]+/g, ' ').trim());

// ---- Spaltenlogik: Textzeilen behalten große Lücken (≥3 Leerzeichen) als Spaltengrenzen
const cellsOf = (raw) => raw.trim().split(/\s{3,}|\t+/).map((c) => c.replace(/\s+/g, ' ').trim()).filter((c) => c && /[\wÄÖÜäöü€%]/.test(c));
const hasAmount = (s) => { AMOUNT_RE.lastIndex = 0; const r = AMOUNT_RE.test(s); AMOUNT_RE.lastIndex = 0; return r; };
const letters = (s) => (s.match(/[A-Za-zÄÖÜäöüß]/g) || []).length;
const labelLike = (c) => !hasAmount(c) && letters(c) >= 2 && c.length <= 45 && !/^\d{5}\s/.test(c);
const valueLike = (c) => hasAmount(c) || DATE_RE.test(c) || /^[-+]?\d/.test(c) || (/\d{3,}/.test(c) && letters(c) <= 3);
const posLike = (c) => c.filter(hasAmount).length >= 2 || (c.length >= 3 && hasAmount(c[c.length - 1]) && /^\d/.test(c[0]));
const HEADER_ALIAS = { rechnung: 'Rechnungsnummer', 'rechnung nr.': 'Rechnungsnummer', 'rechnung nr': 'Rechnungsnummer', nummer: 'Rechnungsnummer', datum: 'Rechnungsdatum' };

export function expandLines(text) {
  const raw = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const c = cellsOf(raw[i]);
    if (!c.length) { out.push(''); continue; }
    const n = i + 1 < raw.length ? cellsOf(raw[i + 1]) : [];
    // Tabellenkopf + Wertezeile darunter: "Netto | MWSt 19 % | Endbetrag" / "3.429,00 € | 651,51 € | 4.080,51 €"
    if (c.length >= 2 && n.length === c.length && c.every(labelLike) && n.filter(valueLike).length >= Math.ceil(n.length / 2)) {
      c.forEach((h, k) => out.push(`${HEADER_ALIAS[h.toLowerCase()] || h.replace(/:$/, '')}: ${n[k]}`));
      out.push(n.join(' '));
      i++;
      continue;
    }
    if (c.length === 1 || posLike(c) || /^\d{1,3}[.)]?$/.test(c[0])) { out.push(c.join(' ')); continue; }
    // nebeneinanderliegende Spalten trennen, "Bezeichnung   Wert" zusammenhalten
    for (let k = 0; k < c.length; k++) {
      if (k + 1 < c.length && labelLike(c[k]) && valueLike(c[k + 1])) { out.push(`${c[k]} ${c[k + 1]}`); k++; }
      else out.push(c[k]);
    }
  }
  return out;
}

// Zweizeilige Positionen zusammenführen: "01 Beschreibung" + "1,00 Stck. 700,00 700,00"; Rabattzeilen erkennen
function mergePositionLines(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], nx = lines[i + 1] || '';
    const head = /^(?:Pos\.?\s*)?(\d{1,3})[.)]?\s+(.*[A-Za-zÄÖÜäöü].*)$/.exec(l);
    if (head && !/\d,\d{2}(?!\d)/.test(l) && /^[-+]?\d+(?:[.,]\d+)?\s*%?\s*\S*\s.*\d,\d{2}/.test(nx) && amounts(nx).length >= 2) {
      out.push(`${head[1]} ${head[2]} ${nx}`);
      i++;
      continue;
    }
    out.push(l);
  }
  return out;
}

const COLUMN_LABEL_RE = /\s(?=(?:Rechnungs-?\s?(?:nummer|nr\.?|datum)|Rechnung Nr|Beleg-?(?:nummer|nr|datum)|Kunden-?(?:nummer|nr\.?)|Leistungs-?\s?(?:datum|zeitraum)|Lieferdatum|Lieferschein|Auftrags-?(?:nummer|nr\.?)|Bestell-?(?:nummer|nr\.?)|Datum|Seite|Ihr Zeichen|Unser Zeichen|Bearbeiter|Fälligkeit)(?![A-Za-zäöüß]))/i;

export function splitColumns(lines) {
  const out = [];
  for (const line of lines) {
    const m = COLUMN_LABEL_RE.exec(line);
    if (m && m.index > 3 && !/^(zahlbar|bitte|wir|vielen|gemäß|zzgl|inkl)/i.test(line)) {
      out.push(line.slice(0, m.index).trim(), line.slice(m.index).trim());
    } else out.push(line);
  }
  return out;
}

function findLabelValue(lines, labels, valueRe = null, lookahead = 2) {
  const lab = new RegExp(labels, 'i');
  for (let i = 0; i < lines.length; i++) {
    const m = lab.exec(lines[i]);
    if (!m) continue;
    const cands = [lines[i].slice(m.index + m[0].length), ...lines.slice(i + 1, i + 1 + lookahead)];
    for (const c of cands) {
      if (!valueRe) {
        const v = c.replace(/^[ :.#-]+|[ :.#-]+$/g, '');
        if (v) return v;
      } else {
        const vm = valueRe.exec(c);
        if (vm) return vm[0];
      }
    }
  }
  return '';
}

// ------------------------------------------------------------ Kopfdaten
const INVNO_LABEL = /(?:^(?:Nummer|Nr\.?)(?=\s*[:#]?\s*[A-Z0-9-]*\d)|Rechnungs?[\s-]?(?:nummer|nr\.?|no\.?)|Rechnung\s+(?:Nr\.?|Nummer)|Beleg[\s-]?(?:nummer|nr\.?)|Invoice\s+(?:No\.?|Number|#)|Rg\.?[\s-]?Nr\.?|Gutschrift(?:s)?[\s-]?(?:nummer|nr\.?))\s*[:#.]?/i;
const INVNO_VALUE = /^\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-/_.]{1,30}[A-Z0-9]|[0-9]+)/i;
const DATE_FULL = new RegExp(`^(?:${DATE_SRC})$`, 'i');

export function findInvoiceNumber(lines) {
  for (let i = 0; i < lines.length; i++) {
    const m = INVNO_LABEL.exec(lines[i]);
    if (!m) continue;
    for (const cand of [lines[i].slice(m.index + m[0].length), ...lines.slice(i + 1, i + 2)]) {
      const vm = INVNO_VALUE.exec(cand);
      if (vm) {
        const v = vm[1].replace(/\.+$/, '');
        if (/\d/.test(v) && !DATE_FULL.test(v) && !['datum', 'date'].includes(v.toLowerCase())) return v;
      }
    }
  }
  // unbeschriftet: Titel "Rechnung" und darunter eine Belegnummer wie "RE-202510/10415"
  const ID_RE = /^(?:RE|RG|R|RN|INV|AR)?[-/ ]?\d[\dA-Z\-/]{3,}\d$|^[A-Z]{1,4}[-/]\d[\dA-Z\-/]{3,}$/;
  for (let i = 0; i < lines.length; i++) {
    if (!/^Rechnung$/i.test(lines[i])) continue;
    for (const l of lines.slice(i + 1, i + 4)) if (ID_RE.test(l) && !DATE_FULL.test(l)) return l;
  }
  return '';
}

export function findDates(lines) {
  const res = {};
  res.invoice_date = parseDate(findLabelValue(lines, '(?:Rechnungs-?\\s?datum|Rechnungsdatum|Belegdatum|Invoice date|Datum der Rechnung|Ausstellungsdatum)', DATE_RE));
  if (!res.invoice_date) res.invoice_date = parseDate(findLabelValue(lines, '(?<![a-zäöü])Datum(?![A-Za-zäöü])', DATE_RE, 1));
  res.delivery_date = parseDate(findLabelValue(lines, '(?:Leistungs-?\\s?datum|Lieferdatum|Liefertag|Leistungszeitraum|Leistungserbringung|Lieferzeitraum|Leistung erbracht am|Leistungsdatum entspricht)', DATE_RE));
  res.due_date = parseDate(findLabelValue(lines, '(?:fällig\\s*(?:am|bis|zum)?|Fälligkeit(?:sdatum)?|zahlbar[^\\d\\n]{0,30}?(?:bis|am|zum)|innerhalb von \\d+ Tagen[^\\d\\n]{0,15}(?:bis|zum)|Zahlungsziel|due date|spätestens\\s*(?:bis|am)?)', DATE_RE, 1));
  return res;
}

function findPaymentTerms(lines) {
  const pat = /(zahlbar|Zahlungsziel|Zahlungsbedingung|innerhalb von \d+ Tagen|Skonto|sofort fällig|ohne Abzug|bitte überweisen|wird .*abgebucht|Lastschrift|bar bezahlt|Betrag erhalten|per PayPal|Kreditkarte)/i;
  const out = [];
  for (const line of lines) {
    const clean = line.replace(/(\d,\d{2}\s*(?:EUR|€|Euro))\b.*$/i, '$1').trim();
    if (pat.test(clean) && !out.some((o) => o.includes(clean) || clean.includes(o)) && !/^[^:]{0,30}:\s*$/.test(clean) && !/^Zahlungsbedingungen?:\s*Bezahlen/i.test(clean)) out.push(clean);
    if (out.length >= 3) break;
  }
  return out.join(' ');
}

function findPaymentMeans(text, iban) {
  const t = text.toLowerCase();
  if (/(lastschrift|wird .{0,40}abgebucht|bankeinzug|sepa-mandat|mandatsreferenz)/.test(t)) return '59';
  if (/(bar bezahlt|barzahlung|bar erhalten|betrag (dankend )?erhalten|gegeben bar)/.test(t)) return '10';
  if (/(kreditkarte|visa|mastercard|amex)/.test(t)) return '54';
  if (t.includes('paypal')) return 'ZZZ';
  return iban ? '58' : '';
}

const OCR_FIX = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' };

export function findIbans(text, ocr = false) {
  const found = [];
  const up = text.toUpperCase();
  if (ocr) {
    for (const m of up.matchAll(/\bD[E3]\s?[0-9OQDILSBZG]{2}(?:\s?[0-9OQDILSBZG]{4}){4}\s?[0-9OQDILSBZG]{2}\b/g)) {
      const raw = m[0].replace(/\s/g, '');
      const fixed = 'DE' + [...raw.slice(2)].map((c) => OCR_FIX[c] || c).join('');
      if (ibanValid(fixed) && !found.includes(fixed)) found.push(fixed);
    }
  }
  for (const m of up.matchAll(IBAN_RE)) {
    const cand = m[1].replace(/\s/g, '');
    for (let ln = Math.min(cand.length, 34); ln > 14; ln--) {
      const c = cand.slice(0, ln);
      if (ibanValid(c)) { if (!found.includes(c)) found.push(c); break; }
    }
  }
  return found;
}

function findVatIds(text) {
  const out = [];
  for (const m of text.matchAll(VAT_RE)) {
    const v = m[1].replace(/ /g, '');
    if (/^(DE\d{9}|ATU\d{8})$/.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

// ------------------------------------------------------------ Steuern/Beträge
const TAX_LINE_RE = /(?:MwSt|Mwst|USt|Ust|Umsatzsteuer|Mehrwertsteuer|VAT|MWST)\.?/i;
const RATE_RE = /(\d{1,2}(?:[,.]\d{1,2})?)\s?%/;
const TWO = 2n * CENT;

function findTaxLines(lines) {
  const out = [];
  for (const line of lines) {
    const rateFirst = /^\s*(\d{1,2}(?:[,.]\d{1,2})?)\s?%\s+(.*)$/.exec(line);
    if (rateFirst && !TAX_LINE_RE.test(line)) {
      const a = amounts(rateFirst[2]);
      const r = D(rateFirst[1]);
      if (r !== null && a.length >= 2) {
        const exp = div(mul(a[0], r), fromInt(100));
        if (abs(exp - a[1]) <= TWO && (a.length < 3 || abs(a[0] + a[1] - a[2]) <= TWO)) out.push([r, a[1], a[0]]);
      }
      continue;
    }
    if (!TAX_LINE_RE.test(line)) continue;
    if (/(USt-?Id|Ust\.?-?Id|Identifikationsnummer|St\.-?Nr|inkl\. ges\.|enthält keine|befreit|§ ?19)/i.test(line)) continue;
    const rm = RATE_RE.exec(line);
    if (!rm) continue;
    const amts = amounts(line.slice(rm.index + rm[0].length));
    if (!amts.length) continue;
    const rate = D(rm[1]);
    if (rate === null || rate > fromInt(30)) continue;
    const tax = amts[amts.length - 1];
    let basis = null;
    if (amts.length >= 2) {
      const b = amts[amts.length - 2];
      const exp = div(mul(b, rate), fromInt(100));
      if (q2(exp) === q2(tax) || abs(exp - tax) <= TWO) basis = b;
    }
    out.push([rate, tax, basis]);
  }
  const uniq = [];
  for (const t of out) if (!uniq.some((u) => u[0] === t[0] && u[1] === t[1])) uniq.push(t);
  return uniq;
}

function labeledAmount(lines, labelSrc, exclude = null) {
  const lab = new RegExp(labelSrc, 'i');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (exclude && exclude.test(lines[i])) continue;
    const m = lab.exec(lines[i]);
    if (!m) continue;
    let a = amounts(lines[i].slice(m.index + m[0].length));
    if (!a.length && i + 1 < lines.length) {
      a = amounts(lines[i + 1]);
      if (a.length !== 1) a = [];
    }
    if (a.length) hits.push(a[a.length - 1]);
  }
  return hits.length ? hits[hits.length - 1] : null;
}

const TERMS_RE = /(innerhalb|zahlbar|Tage[n]?\b|Skonto|fällig|Verzug)/i;
function findTotals(lines) {
  const net = labeledAmount(lines, '(?:Netto[\\s-]?(?:betrag|summe|gesamt)?|Summe netto|Gesamt netto|Zwischensumme(?: netto)?|Rechnungsbetrag netto|Warenwert netto|Total net|Nettowert)(?![a-zäöü])', TERMS_RE);
  const taxWord = /(MwSt|Mwst|USt|Umsatzsteuer|Mehrwertsteuer|Steuerbetrag|netto)/i;
  const strong = labeledAmount(lines, '(?:Rechnungs(?:gesamt)?betrag|Gesamtbetrag|Endbetrag|Brutto[\\s-]?(?:betrag|summe)?|Summe brutto|Gesamtsumme|Rechnungssumme|zu zahlen(?:der Betrag)?|Zahlbetrag)(?![a-zäöü])', new RegExp(taxWord.source + '|' + TERMS_RE.source, 'i'));
  const weak = strong === null ? labeledAmount(lines, '(?:^Summe|^Total|^Gesamt(?: EUR| €)?|^Betrag)(?![a-zäöü])', new RegExp(taxWord.source + '|' + TERMS_RE.source, 'i')) : null;
  const paid = labeledAmount(lines, '(?:bereits (?:bezahlt|gezahlt)|Anzahlung erhalten|abzüglich Anzahlung)');
  return [net, strong ?? weak, paid];
}

// ------------------------------------------------------------ Positionen
const UNIT_WORDS = '(?:Stck\\.?|Stk\\.?|St\\.?|Stück|Std\\.?|Stunden?|h|x|pauschal|Pauschal|Pausch\\.?|Psch\\.?|pausch\\.?|kg|g|m|m²|qm|lfm|l|Liter|Paket|Pck\\.?|Pal\\.?|Tag(?:e)?|Monat(?:e)?|Nacht|Nächte|Person(?:en)?|Pers\\.?|Einheit(?:en)?|Satz)';
const UNIT_CODES = {
  std: 'HUR', stunde: 'HUR', stunden: 'HUR', h: 'HUR', kg: 'KGM', g: 'GRM', m: 'MTR', 'm²': 'MTK', qm: 'MTK', l: 'LTR',
  liter: 'LTR', pers: 'IE', person: 'IE', personen: 'IE', tag: 'DAY', tage: 'DAY', monat: 'MON', monate: 'MON', pauschal: 'LS', psch: 'LS', pausch: 'LS', stck: 'C62',
};
const POS_RE = new RegExp(`^(?:(?:Pos\\.?\\s*)?\\d{1,3}[.)]?\\s+)?(?<desc>.+?)\\s+(?<qty>\\d+(?:[.,]\\d{1,3})?)\\s*(?<unit>${UNIT_WORDS})?\\s+(?:(?:à|a|je|x)\\s+)?(?<price>${AMOUNT})\\s*(?:€|EUR)?\\s+(?:(?<rate>\\d{1,2})\\s?%\\s+)?(?<total>${AMOUNT})\\s*(?:€|EUR)?(?:\\s+[A-Z])?$`, 'i');
const POS_RE_QTY_FIRST = new RegExp(`^(?:(?:Pos\\.?\\s*)?\\d{1,3}[.)]?\\s+)?(?<qty>\\d+(?:[.,]\\d{1,3})?)\\s*(?<unit>${UNIT_WORDS})?\\s+(?<desc>.+?)\\s+(?<price>${AMOUNT})\\s*(?:€|EUR)?\\s+(?:(?<rate>\\d{1,2})\\s?%\\s+)?(?<total>${AMOUNT})\\s*(?:€|EUR)?(?:\\s+[A-Z])?$`, 'i');

const unitCode = (u) => (u ? UNIT_CODES[u.toLowerCase().replace(/\.$/, '')] || 'C62' : 'C62');

const DISCOUNT_RE = /(Rabatt|Nachlass|Abzug|abzüglich|Gutschrift)/i;

function findPositions(lines) {
  const out = [];
  const skip = /(summe|netto|brutto|mwst|ust\b|umsatzsteuer|gesamt|zwischen|iban|bic|skonto|übertrag)/i;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Rabattzeile: "06 abzüglich 5 % Rabatt -5,00 % aus 1.203,40 -60,17"
    if (DISCOUNT_RE.test(line) && /^\d{1,3}\s/.test(line)) {
      const a = amounts(line);
      const last = a[a.length - 1];
      if (last !== undefined && last < 0n) {
        const desc = line.replace(/^\d{1,3}[.)]?\s+/, '').split(/\s[-+]?\d+,\d{2}/)[0].trim();
        out.push({ description: desc || 'Rabatt', quantity: '1', unit: 'C62', unit_price: fmt(last), net_amount: fmt(last), tax_rate: '', tax_category: '' });
        continue;
      }
    }
    if (skip.test(line) || DISCOUNT_RE.test(line)) continue;
    for (const rx of [POS_RE, POS_RE_QTY_FIRST]) {
      const m = rx.exec(line);
      if (!m) continue;
      const g = m.groups;
      const qty = D(g.qty), price = D(g.price), total = D(g.total);
      if (qty === null || price === null || total === null || qty === 0n) continue;
      if (abs(q2(mul(qty, price)) - total) > CENT) continue;
      let desc = g.desc.replace(/^[ \-–:]+|[ \-–:]+$/g, '');
      if (desc.length < 2 || !/[A-Za-zÄÖÜäöü]/.test(desc)) continue;
      // Fortsetzungszeilen ohne Beträge an die Beschreibung anhängen (max. 2)
      for (let j = i + 1, n = 0; j < lines.length && n < 2; j++, n++) {
        const nx = lines[j];
        if (!nx || hasAmount(nx) || DATE_RE.test(nx) || /^\d{1,3}\s/.test(nx) || skip.test(nx) || /^[A-ZÄÖÜ][\wäöüß]+:/.test(nx)) break;
        desc = g.desc.endsWith('-') && n === 0 ? desc.replace(/-$/, '') + nx : `${desc} ${nx}`;
      }
      out.push({
        description: desc, quantity: numStr(qty), unit: unitCode(g.unit), unit_price: fmt(price),
        net_amount: fmt(total), tax_rate: g.rate || '', tax_category: '',
      });
      break;
    }
  }
  return out;
}

// Zeilen "Beschreibung 19,00% 85,71€ 102,00€" (Satz, Netto, Brutto): Einzelzeilen oder Zwischensummen,
// je nachdem welche Gruppe genau den Nettobetrag ergibt
const RATE_ROW_RE = new RegExp(`^(?<desc>.*?)\\s*(?<rate>\\d{1,2}(?:,\\d{1,2})?)\\s?%\\s+(?<net>${AMOUNT})\\s*€?\\s+(?<gross>${AMOUNT})\\s*€?$`);
function rateRowPositions(lines, netTotal) {
  const detail = [], subtotal = [];
  for (const l of lines) {
    const m = RATE_ROW_RE.exec(l);
    if (!m) continue;
    const r = D(m.groups.rate), n = D(m.groups.net), g = D(m.groups.gross);
    if (r === null || n === null || g === null || abs(n + div(mul(n, r), fromInt(100)) - g) > TWO) continue;
    let desc = m.groups.desc.replace(/^(?:von|bis)\s+\d{1,2}\.\d{1,2}\.\d{2,4},?\s*(?:\d{1,2}:\d{2})?\s*/i, '').replace(/^\d+\s*km\s+/i, '').trim();
    if (!desc || !/[A-Za-zÄÖÜäöü]/.test(desc)) continue;
    const row = { description: desc, quantity: '1', unit: 'C62', unit_price: fmt(n), net_amount: fmt(n), tax_rate: numStr(r), tax_category: r > 0n ? 'S' : 'Z' };
    (/^Summe|\bSumme\b/i.test(desc) ? subtotal : detail).push(row);
  }
  for (const grp of [detail, subtotal]) if (grp.length && netTotal !== null && abs(sum(grp.map((p) => D(p.net_amount))) - netTotal) <= CENT) return grp;
  return [];
}

// ------------------------------------------------------------ Parteien
const SENDER_LINE_RE = new RegExp(`^(?<name>[^·|•,]{3,60}?)\\s*[·|•,+–-]\\s*(?<street>[^·|•,+]{3,50}?\\d+\\s?[a-zA-Z]?)\\.?\\s*[·|•,+–-]\\s*(?<zip>\\d{5})\\s+(?<city>[A-ZÄÖÜ][${W}.\\- ]{1,40})$`);

// Zeilen, die zu einer rechten Spalte (Rechnungsnummer, Datum …) gehören, nicht zu einer Anschrift
const LABEL_LINE_RE = /^(?:Rechnungs|Rechnung\b|Beleg|Kunden|Leistungs|Liefer|Auftrags|Bestell|Datum|Seite|Ihr Zeichen|Unser Zeichen|Bearbeiter|Fälligkeit|Telefon|Tel\.|E-?Mail|Fax|USt|Steuer)/i;
const RECIPIENT_LABEL_RE = /^(?:Rechnungsempfänger|Rechnungsadresse|Rechnungsanschrift|Empfänger|Kunde|An|Bill to|Invoice to)\s*:?\s*$/i;
const isLabelLine = (l) => LABEL_LINE_RE.test(l) || (DATE_RE.test(l) && l.length < 30);
// OCR-Reste, Web-/Mail-Adressen, Aufzählungen von Leistungen im Briefkopf
const isNoise = (l) => letters(l) < 4 || letters(l) / l.length < 0.5 || /@|www\.|https?:|\.de\b|\.com\b/i.test(l) || /^[@®©•■□*–-]/.test(l);

function addressBlocks(lines) {
  const blocks = [];
  lines.forEach((line, i) => {
    const zm = ZIP_CITY_RE.exec(line);
    if (!zm || line.length > 60 || SENDER_LINE_RE.test(line)) return;
    // rückwärts die nächsten Nicht-Label-Zeilen suchen (Straße, dann Name)
    const prev = [];
    for (let j = i - 1; j >= 0 && prev.length < 3 && i - j <= 6; j--) {
      if (!lines[j] || isLabelLine(lines[j]) || isNoise(lines[j])) continue;
      if (RECIPIENT_LABEL_RE.test(lines[j]) || SENDER_LINE_RE.test(lines[j]) || /^(Rechnung|Gutschrift)$/i.test(lines[j])) break;
      prev.push({ j, l: lines[j] });
    }
    let street = '', name = '', extra = '';
    if (prev[0] && (STREET_RE.test(prev[0].l) || STREET_ANY_RE.test(prev[0].l) || /postfach/i.test(prev[0].l))) {
      street = prev[0].l; name = prev[1]?.l || '';
      // Liegt zwischen Name und Straße eine fremde Zeile (rechte Spalte), den Firmen-/Vereinsnamen bevorzugen
      if (prev[2] && !COMPANY_RE.test(name) && COMPANY_RE.test(prev[2].l)) name = prev[2].l;
      // zweizeiliger Name, z. B. "Musterverein e. V." + "z. Hd. Kassenwart"
      if (prev[2] && !ZIP_CITY_RE.test(prev[2].l) && /^(z\.\s?Hd|c\/o|Abt|Herrn?|Frau)/i.test(prev[1]?.l || '')) { extra = name; name = prev[2].l; }
    } else name = prev[0]?.l || '';
    blocks.push({ idx: i, street, zip: zm[1], city: zm[2].trim(), name: name.replace(/^(Herrn?|Frau|Firma)\s+/i, ''), extra });
  });
  return blocks;
}

// Absender-/Fußzeile mit weiteren Angaben dahinter: "Firma · Straße 1 · 12345 Ort · Geschäftsführer …"
const SENDER_ANY_RE = new RegExp(`^(?<name>[^·|•,]{3,60}?)\\s*[·|•,+–-]\\s*(?<street>[^·|•,+]{3,50}?\\d+\\s?[a-zA-Z]?)\\.?\\s*[·|•,+–-]\\s*(?<zip>\\d{5})\\s+(?<city>[A-ZÄÖÜ][${W}.\\- ]{1,40}?)\\s*(?:[·|•,–-].*)?$`);

function findParties(lines) {
  let seller = {}, buyer = {};
  const fromSender = (m) => ({ seller_name: m.groups.name.trim(), seller_street: m.groups.street.trim(), seller_zip: m.groups.zip, seller_city: m.groups.city.trim() });
  // 1) Absenderzeile über dem Anschriftenfeld: "Firma · Straße 1 · 12345 Ort"
  let senderIdx = -1;
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const m = SENDER_LINE_RE.exec(lines[i]);
    if (m) { seller = fromSender(m); senderIdx = i; break; }
  }
  const blocks = addressBlocks(lines);
  const sameAsSeller = (b) => seller.seller_zip && b.zip === seller.seller_zip && (!b.street || b.street === seller.seller_street || (b.name && seller.seller_name && b.name.includes(seller.seller_name.slice(0, 10))));
  const toBuyer = (b, unsure) => ({ buyer_name: b.name, buyer_street: b.street, buyer_zip: b.zip, buyer_city: b.city, ...(unsure ? { _unsure: true } : {}) });

  // Briefkopf ohne Absenderzeile: Anschriftenblock ganz oben = Rechnungssteller
  const header = senderIdx < 0 && blocks.length && blocks[0].idx <= 4 && !lines.slice(0, blocks[0].idx).some((l) => RECIPIENT_LABEL_RE.test(l)) ? blocks[0] : null;

  // 2) Empfänger: ausdrücklich beschriftet ("Rechnungsempfänger:", "Kunde:")
  const labelIdx = lines.findIndex((l) => RECIPIENT_LABEL_RE.test(l));
  let b = labelIdx >= 0 ? blocks.find((x) => x.idx > labelIdx && x.idx - labelIdx <= 6) : null;
  // 3) sonst: erster Anschriftenblock nach der Absenderzeile (Fensterumschlag)
  if (!b && senderIdx >= 0) b = blocks.find((x) => x.idx > senderIdx && x.idx - senderIdx <= 10 && !sameAsSeller(x));
  // 4) sonst: erster Block im oberen Teil, der nicht der Briefkopf/Rechnungssteller ist
  let unsure = false;
  if (!b) {
    b = blocks.find((x) => x.idx < 35 && x.name && x !== header && !sameAsSeller(x));
    unsure = !!b;
  }
  if (b) { buyer = toBuyer(b, unsure); b.used = true; }

  // Rechnungssteller ohne Absenderzeile: Briefkopf, Fußzeile oder Firmenname im Kopf
  if (!Object.keys(seller).length) {
    if (header) {
      seller = { seller_name: header.name || lines[0], seller_street: header.street, seller_zip: header.zip, seller_city: header.city };
      if (!header.street && !header.name) seller._unsure = true;
    } else {
      const foot = [...lines].reverse().map((l) => SENDER_ANY_RE.exec(l)).find((m) => m && !(buyer.buyer_name && m.groups.name.includes(buyer.buyer_name.slice(0, 10))));
      if (foot) seller = fromSender(foot);
      else {
        const notBuyer = (l) => !(buyer.buyer_name && l.includes(buyer.buyer_name.slice(0, 10)));
        const cand = blocks.find((x) => !x.used && x.name && notBuyer(x.name));
        const head = lines.slice(0, 6).find((l) => COMPANY_RE.test(l) && l.length < 70 && !ZIP_CITY_RE.test(l) && notBuyer(l));
        if (cand) seller = { seller_name: head || cand.name, seller_street: cand.street, seller_zip: cand.zip, seller_city: cand.city, _unsure: true };
        else if (head) seller = { seller_name: head, _unsure: true };
      }
    }
  }
  return [seller, buyer];
}

// ------------------------------------------------------------ Hauptfunktion
export function parseInvoice(text, cfg = {}, ocrUnsureWords = null, isOcr = false) {
  const inv = emptyInvoice();
  const st = inv.status;
  const lines = mergePositionLines(splitColumns(expandLines(text)));
  const nonempty = lines.filter((l) => l);
  const setv = (key, value, status = ST_FOUND) => { if (value !== null && value !== undefined && value !== '') { inv[key] = value; st[key] = status; } };

  const [seller, buyer] = findParties(nonempty);
  const sUnsure = seller._unsure; delete seller._unsure;
  const bUnsure = buyer._unsure; delete buyer._unsure;
  // OCR-/Layout-Reste am Ende entfernen ("München -", "GmbH |")
  for (const o of [seller, buyer]) for (const k of Object.keys(o)) if (typeof o[k] === 'string') o[k] = o[k].replace(/[\s|·•,–-]+$/, '').replace(/^[\s|·•,–-]+/, '');
  for (const [k, v] of Object.entries(seller)) setv(k, v, sUnsure ? ST_UNSURE : ST_FOUND);
  for (const [k, v] of Object.entries(buyer)) setv(k, v, bUnsure ? ST_UNSURE : ST_FOUND);
  if (inv.seller_zip) setv('seller_country', 'DE', ST_UNSURE);

  const own = (cfg.verein_ust_id || '').replace(/ /g, '');
  const vats = findVatIds(text).filter((v) => v !== own);
  if (vats.length) setv('seller_vat_id', vats[0]);
  const tn = TAXNO_RE.exec(text);
  if (tn && tn[1].replace(/ /g, '') !== (cfg.verein_steuernummer || '').replace(/ /g, '')) setv('seller_tax_number', tn[1].replace(/ /g, ''));

  const emails = text.match(EMAIL_RE) || [];
  if (emails.length) setv('seller_email', emails[0], ST_UNSURE);
  const ph = PHONE_RE.exec(text);
  if (ph) setv('seller_phone', ph[1].trim(), ST_UNSURE);

  setv('invoice_number', findInvoiceNumber(nonempty));
  for (const [k, v] of Object.entries(findDates(nonempty))) setv(k, v);
  if (/\bGutschrift\b/.test(text) && !/\bRechnung\b/.test(text)) setv('document_type', '381', ST_UNSURE);

  const ownIban = (cfg.verein_iban || '').replace(/ /g, '').toUpperCase();
  const ibans = findIbans(text, isOcr).filter((i) => i !== ownIban);
  if (ibans.length) {
    setv('iban', ibans[0], isOcr ? ST_UNSURE : ST_FOUND);
    if (ibans.length > 1) { inv.notes.push(`Mehrere IBANs gefunden (${ibans.join(', ')}). Bitte die richtige auswählen.`); st.iban = ST_UNSURE; }
  }
  const bic = BIC_RE.exec(text);
  if (bic) setv('bic', bic[1]);
  setv('payment_terms', findPaymentTerms(nonempty), ST_UNSURE);
  setv('payment_means', findPaymentMeans(text, inv.iban), ST_UNSURE);

  let category = 'S', exemption = '';
  if (/(§\s?19\s?(Abs\.?\s?1\s?)?UStG|Kleinunternehmer)/i.test(text)) { category = 'E'; exemption = 'Kleinunternehmer gemäß § 19 UStG'; }
  else if (/(Steuerschuldnerschaft des Leistungsempfängers|§\s?13b\s?UStG|reverse charge)/i.test(text)) { category = 'AE'; exemption = 'Steuerschuldnerschaft des Leistungsempfängers'; }
  else if (/(umsatzsteuerfrei|steuerfrei(?:e)? (?:Leistung|Umsatz)|gemäß §\s?4 Nr\.?\s?\d+)/i.test(text)) {
    const m = /(?:gemäß|nach|gem\.)\s*§\s?4\s?Nr\.?\s?\d+\s?[a-z]?\)?\s?UStG/i.exec(text);
    category = 'E'; exemption = m ? 'Steuerbefreit ' + m[0] : 'Steuerbefreite Leistung';
  }

  let [net, gross, paid] = findTotals(nonempty);
  const taxes = category === 'S' ? findTaxLines(nonempty) : [];
  if (paid) setv('paid_amount', fmt(paid), ST_UNSURE);

  const breakdown = [];
  if (category !== 'S') {
    let stNet = ST_FOUND;
    if (net === null && gross !== null) { net = gross; stNet = ST_CALC; }
    if (net !== null) {
      breakdown.push({ category, rate: '0', basis: fmt(net), amount: '0.00', exemption_reason: exemption });
      setv('net_total', fmt(net), stNet);
      setv('tax_total', '0.00', ST_CALC);
      setv('gross_total', fmt(gross !== null ? gross : net), gross !== null ? ST_FOUND : ST_CALC);
    }
  } else {
    for (let [rate, tax, basis] of taxes) {
      if (basis === null && taxes.length === 1 && net !== null) basis = net;
      if (basis === null && rate > 0n) {
        basis = q2(div(mul(tax, fromInt(100)), rate));
        inv.notes.push(`Bemessungsgrundlage für ${numStr(rate)} % aus dem Steuerbetrag zurückgerechnet – bitte prüfen.`);
      }
      breakdown.push({ category: rate > 0n ? 'S' : 'Z', rate: numStr(rate), basis: fmt(basis), amount: fmt(tax), exemption_reason: '' });
    }
    const taxSum = breakdown.length ? sum(breakdown.map((b) => D(b.amount))) : null;
    if (net !== null) setv('net_total', fmt(net));
    if (gross !== null) setv('gross_total', fmt(gross));
    if (taxSum !== null) setv('tax_total', fmt(taxSum));
    if (net === null && gross !== null && taxSum !== null) setv('net_total', fmt(gross - taxSum), ST_CALC);
    if (gross === null && net !== null && taxSum !== null) setv('gross_total', fmt(net + taxSum), ST_CALC);
    if (!breakdown.length && net !== null && gross !== null && gross !== net) {
      for (const r of [19, 7]) {
        if (abs(q2(div(mul(net, fromInt(r)), fromInt(100))) - (gross - net)) <= CENT) {
          breakdown.push({ category: 'S', rate: String(r), basis: fmt(net), amount: fmt(gross - net), exemption_reason: '' });
          setv('tax_total', fmt(gross - net), ST_CALC);
          inv.notes.push(`Steuersatz ${r} % aus Netto/Brutto abgeleitet – bitte prüfen.`);
          break;
        }
      }
    }
    if (breakdown.length === 1 && !D(breakdown[0].basis) && inv.net_total) breakdown[0].basis = inv.net_total;
  }
  inv.tax_breakdown = breakdown;
  st.tax_breakdown = breakdown.length ? ST_FOUND : ST_MISSING;

  let positions = findPositions(nonempty);
  {
    const netD0 = D(inv.net_total);
    const pSum = sum(positions.map((p) => D(p.net_amount)));
    if (netD0 !== null && (!positions.length || abs(pSum - netD0) > CENT)) {
      const alt = rateRowPositions(nonempty, netD0);
      if (alt.length) positions = alt;
    }
  }
  if (positions.length) {
    if (breakdown.length === 1) {
      for (const p of positions) { p.tax_rate = p.tax_rate || breakdown[0].rate; p.tax_category = breakdown[0].category; }
    } else {
      for (const p of positions) p.tax_category = p.tax_rate && p.tax_rate !== '0' ? 'S' : '';
    }
    if (breakdown.length > 1 && !positions.every((p) => p.tax_rate)) assignRates(positions, breakdown);
    const posSum = sum(positions.map((p) => D(p.net_amount)));
    const netD = D(inv.net_total);
    if (netD !== null && abs(posSum - netD) <= CENT && positions.every((p) => p.tax_rate)) {
      inv.lines = positions;
      st.lines = ST_FOUND;
    } else {
      inv.detected_positions = positions;
      inv.notes.push(`${positions.length} mögliche Position(en) erkannt, deren Summe (${fmt(posSum)}) nicht zum Nettobetrag passt (z. B. Bruttopreise, Rabatte, Versand). Sie wurden nicht automatisch übernommen.`);
    }
  }
  if (!inv.lines.length) st.lines = ST_MISSING;

  for (const key of ['seller_name', 'invoice_number', 'invoice_date', 'buyer_name', 'net_total', 'tax_total', 'gross_total']) {
    if (!inv[key]) st[key] = ST_MISSING;
  }
  if (ocrUnsureWords && ocrUnsureWords.length) {
    const unsure = ocrUnsureWords.filter((w) => w.length > 2);
    for (const [key, val] of Object.entries(inv)) {
      if (typeof val === 'string' && val && unsure.some((w) => val.includes(w)) && st[key] === ST_FOUND) st[key] = ST_UNSURE;
    }
  }
  return inv;
}

function assignRates(positions, breakdown) {
  const n = positions.length;
  if (n > 12 || breakdown.length > 3) return;
  const k = breakdown.length;
  const bases = breakdown.map((b) => D(b.basis));
  const amts = positions.map((p) => D(p.net_amount));
  const solutions = [];
  const total = k ** n;
  for (let c = 0; c < total; c++) {
    const combo = [];
    let x = c;
    for (let i = 0; i < n; i++) { combo.push(x % k); x = Math.floor(x / k); }
    const sums = new Array(k).fill(0n);
    combo.forEach((r, i) => { sums[r] += amts[i]; });
    if (sums.every((s, j) => bases[j] !== null && abs(s - bases[j]) <= CENT)) {
      solutions.push(combo);
      if (solutions.length > 1) return;
    }
  }
  if (solutions.length === 1) {
    solutions[0].forEach((r, i) => { positions[i].tax_rate = breakdown[r].rate; positions[i].tax_category = breakdown[r].category; });
  }
}

export function buildSummaryLines(inv) {
  const out = [];
  for (const b of inv.tax_breakdown || []) {
    const basis = D(b.basis);
    if (basis === null) continue;
    const rate = b.rate || '0';
    out.push({
      description: `Leistung gemäß Originalrechnung ${inv.invoice_number || ''} (${rate} % USt)`.replace(/ {2}/g, ' '),
      quantity: '1', unit: 'C62', unit_price: fmt(basis), net_amount: fmt(basis), tax_rate: rate, tax_category: b.category || 'S',
    });
  }
  return out;
}

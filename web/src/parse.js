// Regelbasierte Erkennung von Rechnungsangaben (Port von rk/parse.py).
// Grundsatz: Es wird nichts erfunden. Nicht Gefundenes bleibt leer.
import { D, q2, mul, div, abs, sum, fmt, numStr, fromInt, CENT } from './dec.js';
import { emptyInvoice, ST_CALC, ST_DEFAULT, ST_FOUND, ST_MISSING, ST_UNSURE } from './model.js';
import { ibanValid } from './iban.js';

const W = 'A-Za-z0-9_ÄÖÜäöüßéèáàóòúùçñ'; // Wortzeichen (Ersatz für Pythons Unicode-\w)
const AMOUNT = String.raw`-?\d{1,3}(?:[.\s]\d{3})*,\d{2}-?|-?\d+,\d{2}-?|-?\d{1,3}(?:,\d{3})*\.\d{2}`;
const AMOUNT_RE = new RegExp(String.raw`(?<![\d,.])(${AMOUNT})(?!\d)`, 'g');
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
const INVNO_LABEL = /(?:Rechnungs?[\s-]?(?:nummer|nr\.?|no\.?)|Rechnung\s+(?:Nr\.?|Nummer)|Beleg[\s-]?(?:nummer|nr\.?)|Invoice\s+(?:No\.?|Number|#)|Rg\.?[\s-]?Nr\.?|Gutschrift(?:s)?[\s-]?(?:nummer|nr\.?))\s*[:#.]?/i;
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
  return '';
}

export function findDates(lines) {
  const res = {};
  res.invoice_date = parseDate(findLabelValue(lines, '(?:Rechnungs-?\\s?datum|Rechnungsdatum|Belegdatum|Invoice date|Datum der Rechnung|Ausstellungsdatum)', DATE_RE));
  if (!res.invoice_date) res.invoice_date = parseDate(findLabelValue(lines, '(?<![a-zäöü])Datum(?![A-Za-zäöü])', DATE_RE, 1));
  res.delivery_date = parseDate(findLabelValue(lines, '(?:Leistungs-?\\s?datum|Lieferdatum|Liefertag|Leistungszeitraum|Leistungserbringung|Lieferzeitraum|Leistung erbracht am|Leistungsdatum entspricht)', DATE_RE));
  res.due_date = parseDate(findLabelValue(lines, '(?:fällig\\s*(?:am|bis|zum)?|Fälligkeit(?:sdatum)?|zahlbar[^\\d\\n]{0,30}?(?:bis|am|zum)|Zahlungsziel|due date|spätestens\\s*(?:bis|am)?)', DATE_RE, 1));
  return res;
}

function findPaymentTerms(lines) {
  const pat = /(zahlbar|Zahlungsziel|Zahlungsbedingung|innerhalb von \d+ Tagen|Skonto|sofort fällig|ohne Abzug|bitte überweisen|wird .*abgebucht|Lastschrift|bar bezahlt|Betrag erhalten|per PayPal|Kreditkarte)/i;
  const out = [];
  for (const line of lines) {
    if (pat.test(line) && !out.includes(line)) out.push(line);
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

function labeledAmount(lines, labelSrc) {
  const lab = new RegExp(labelSrc, 'i');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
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

function findTotals(lines) {
  const net = labeledAmount(lines, '(?:Netto[\\s-]?(?:betrag|summe|gesamt)?|Summe netto|Gesamt netto|Zwischensumme(?: netto)?|Rechnungsbetrag netto|Warenwert netto|Total net|Nettowert)(?![a-zäöü])');
  const gross = labeledAmount(lines, '(?:Brutto[\\s-]?(?:betrag|summe)?|Gesamtbetrag(?: brutto)?|Rechnungsbetrag(?: brutto)?|Endbetrag|Gesamtsumme|Summe brutto|zu zahlen(?:der Betrag)?|Zahlbetrag|Total|Gesamt(?: brutto| EUR| €)?(?=\\s|:|$)|Betrag)(?![a-zäöü])');
  const paid = labeledAmount(lines, '(?:bereits (?:bezahlt|gezahlt)|Anzahlung erhalten|abzüglich Anzahlung)');
  return [net, gross, paid];
}

// ------------------------------------------------------------ Positionen
const UNIT_WORDS = '(?:Stk\\.?|St\\.?|Stück|Std\\.?|Stunden?|h|x|pauschal|Psch\\.?|pausch\\.?|kg|g|m|m²|qm|lfm|l|Liter|Paket|Pck\\.?|Pal\\.?|Tag(?:e)?|Monat(?:e)?|Nacht|Nächte|Person(?:en)?|Pers\\.?|Einheit(?:en)?|Satz)';
const UNIT_CODES = {
  std: 'HUR', stunde: 'HUR', stunden: 'HUR', h: 'HUR', kg: 'KGM', g: 'GRM', m: 'MTR', 'm²': 'MTK', qm: 'MTK', l: 'LTR',
  liter: 'LTR', tag: 'DAY', tage: 'DAY', monat: 'MON', monate: 'MON', pauschal: 'LS', psch: 'LS', pausch: 'LS',
};
const POS_RE = new RegExp(`^(?:(?:Pos\\.?\\s*)?\\d{1,3}[.)]?\\s+)?(?<desc>.+?)\\s+(?<qty>\\d+(?:[.,]\\d{1,3})?)\\s*(?<unit>${UNIT_WORDS})?\\s+(?:(?:à|a|je|x)\\s+)?(?<price>${AMOUNT})\\s*(?:€|EUR)?\\s+(?:(?<rate>\\d{1,2})\\s?%\\s+)?(?<total>${AMOUNT})\\s*(?:€|EUR)?(?:\\s+[A-Z])?$`, 'i');
const POS_RE_QTY_FIRST = new RegExp(`^(?:(?:Pos\\.?\\s*)?\\d{1,3}[.)]?\\s+)?(?<qty>\\d+(?:[.,]\\d{1,3})?)\\s*(?<unit>${UNIT_WORDS})?\\s+(?<desc>.+?)\\s+(?<price>${AMOUNT})\\s*(?:€|EUR)?\\s+(?:(?<rate>\\d{1,2})\\s?%\\s+)?(?<total>${AMOUNT})\\s*(?:€|EUR)?(?:\\s+[A-Z])?$`, 'i');

const unitCode = (u) => (u ? UNIT_CODES[u.toLowerCase().replace(/\.$/, '')] || 'C62' : 'C62');

function findPositions(lines) {
  const out = [];
  const skip = /(summe|netto|brutto|mwst|ust|umsatzsteuer|gesamt|zwischen|iban|bic|rabatt|skonto|übertrag)/i;
  for (const line of lines) {
    if (skip.test(line)) continue;
    for (const rx of [POS_RE, POS_RE_QTY_FIRST]) {
      const m = rx.exec(line);
      if (!m) continue;
      const g = m.groups;
      const qty = D(g.qty), price = D(g.price), total = D(g.total);
      if (qty === null || price === null || total === null || qty === 0n) continue;
      if (abs(q2(mul(qty, price)) - total) > CENT) continue;
      const desc = g.desc.replace(/^[ \-–:]+|[ \-–:]+$/g, '');
      if (desc.length < 2 || !/[A-Za-zÄÖÜäöü]/.test(desc)) continue;
      out.push({
        description: desc, quantity: numStr(qty), unit: unitCode(g.unit), unit_price: fmt(price),
        net_amount: fmt(total), tax_rate: g.rate || '', tax_category: '',
      });
      break;
    }
  }
  return out;
}

// ------------------------------------------------------------ Parteien
const SENDER_LINE_RE = new RegExp(`^(?<name>[^·|•,]{3,60}?)\\s*[·|•,–-]\\s*(?<street>[^·|•,]{3,50}?\\d+\\s?[a-zA-Z]?)\\.?\\s*[·|•,–-]\\s*(?<zip>\\d{5})\\s+(?<city>[A-ZÄÖÜ][${W}.\\- ]{1,40})$`);

function addressBlocks(lines) {
  const blocks = [];
  lines.forEach((line, i) => {
    const zm = ZIP_CITY_RE.exec(line);
    if (!zm || line.length > 60) return;
    let street = '';
    let nameIdx;
    if (i >= 1 && (STREET_RE.test(lines[i - 1]) || STREET_ANY_RE.test(lines[i - 1]))) { street = lines[i - 1]; nameIdx = i - 2; }
    else nameIdx = i - 1;
    blocks.push({ idx: i, street, zip: zm[1], city: zm[2].trim(), name: nameIdx >= 0 ? lines[nameIdx] : '' });
  });
  return blocks;
}

function findParties(lines, cfg) {
  let seller = {}, buyer = {};
  const verein = (cfg.verein_name || '').trim().toLowerCase();
  const vereinZip = (cfg.verein_plz || '').trim();
  for (const line of lines.slice(0, 25)) {
    const m = SENDER_LINE_RE.exec(line);
    if (m && (!verein || !m.groups.name.toLowerCase().includes(verein))) {
      seller = { seller_name: m.groups.name.trim(), seller_street: m.groups.street.trim(), seller_zip: m.groups.zip, seller_city: m.groups.city.trim() };
      break;
    }
  }
  const blocks = addressBlocks(lines);
  const isVerein = (b, byName) => {
    const ctx = lines.slice(Math.max(0, b.idx - 4), b.idx + 1).join(' ').toLowerCase();
    const sender = SENDER_LINE_RE.test(lines[b.idx]);
    return byName ? !!verein && ctx.includes(verein.slice(0, 12)) && !sender : !!vereinZip && b.zip === vereinZip && !sender;
  };
  const ordered = [...blocks.filter((b) => isVerein(b, true)), ...blocks.filter((b) => isVerein(b, false))];
  if (ordered.length) {
    const b = ordered[0];
    let nm = b.name;
    for (let j = Math.max(0, b.idx - 4); j < b.idx; j++) if (verein && lines[j].toLowerCase().includes(verein.slice(0, 12))) { nm = lines[j]; break; }
    buyer = { buyer_name: nm, buyer_street: b.street, buyer_zip: b.zip, buyer_city: b.city };
    b.used = true;
  }
  if (!Object.keys(buyer).length) {
    for (const b of blocks.slice(0, 4)) {
      if (seller.seller_zip && b.zip === seller.seller_zip) continue;
      if ((b.idx < 30 && b.name && !COMPANY_RE.test(b.name)) || (b.idx < 30 && Object.keys(seller).length)) {
        buyer = { buyer_name: b.name, buyer_street: b.street, buyer_zip: b.zip, buyer_city: b.city, _unsure: true };
        b.used = true;
        break;
      }
    }
  }
  if (!Object.keys(seller).length) {
    for (const b of blocks) {
      if (b.used || (buyer.buyer_zip && b.zip === buyer.buyer_zip)) continue;
      let nm = b.name;
      for (let j = Math.max(0, b.idx - 4); j < b.idx; j++) if (COMPANY_RE.test(lines[j])) { nm = lines[j]; break; }
      if (nm) { seller = { seller_name: nm, seller_street: b.street, seller_zip: b.zip, seller_city: b.city, _unsure: true }; break; }
    }
  }
  if (!Object.keys(seller).length) {
    for (const line of lines.slice(0, 8)) if (COMPANY_RE.test(line) && line.length < 70) { seller = { seller_name: line, _unsure: true }; break; }
  }
  return [seller, buyer];
}

// ------------------------------------------------------------ Hauptfunktion
export function parseInvoice(text, cfg = {}, ocrUnsureWords = null, isOcr = false) {
  const inv = emptyInvoice();
  const st = inv.status;
  const lines = splitColumns(splitLines(text));
  const nonempty = lines.filter((l) => l);
  const setv = (key, value, status = ST_FOUND) => { if (value !== null && value !== undefined && value !== '') { inv[key] = value; st[key] = status; } };

  const [seller, buyer] = findParties(nonempty, cfg);
  const sUnsure = seller._unsure; delete seller._unsure;
  const bUnsure = buyer._unsure; delete buyer._unsure;
  if (seller.seller_name) seller.seller_name = seller.seller_name.replace(/[\s|·•,–-]+$/, '');
  for (const [k, v] of Object.entries(seller)) setv(k, v, sUnsure ? ST_UNSURE : ST_FOUND);
  for (const [k, v] of Object.entries(buyer)) setv(k, v, bUnsure ? ST_UNSURE : ST_FOUND);
  if (inv.seller_zip) setv('seller_country', 'DE', ST_UNSURE);

  if (!inv.buyer_name && cfg.verein_name) setv('buyer_name', cfg.verein_name, ST_DEFAULT);
  for (const [src, dst] of [['verein_strasse', 'buyer_street'], ['verein_plz', 'buyer_zip'], ['verein_ort', 'buyer_city']]) {
    if (!inv[dst] && cfg[src]) setv(dst, cfg[src], ST_DEFAULT);
  }
  if (cfg.standard_kaeuferreferenz) setv('buyer_reference', cfg.standard_kaeuferreferenz, ST_DEFAULT);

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

  const positions = findPositions(nonempty);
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

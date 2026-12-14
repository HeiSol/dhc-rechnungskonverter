// Plausibilitäts- und Pflichtfeldprüfungen (Port von rk/checks.py)
import { D, q2, mul, div, abs, sum, numStr, fromInt, CENT } from './dec.js';
import { FIELDS, ST_CALC, ST_DEFAULT, ST_UNSURE } from './model.js';
import { ibanValid } from './iban.js';

const TOL = 2n * CENT;
const label = (f) => (FIELDS[f] || [f])[0];
const issue = (level, text, field = '') => ({ level, text, field });

export function plausibility(inv) {
  const out = [];
  const net = D(inv.net_total), tax = D(inv.tax_total), gross = D(inv.gross_total);
  if (net !== null && tax !== null && gross !== null && abs(net + tax - gross) > TOL) {
    out.push(issue('fehler', `Netto (${numStr(net)}) + Umsatzsteuer (${numStr(tax)}) = ${numStr(net + tax)}, ausgewiesen sind aber ${numStr(gross)} brutto.`, 'gross_total'));
  }
  const br = inv.tax_breakdown || [];
  const rates = [...new Set(br.map((b) => numStr(b.rate || 0)))].sort();
  if (rates.length > 1) out.push(issue('info', `Mehrere Steuersätze erkannt: ${rates.map((r) => r + ' %').join(', ')}.`));
  if (br.length && tax !== null) {
    const s = sum(br.map((b) => D(b.amount) ?? 0n));
    if (abs(s - tax) > TOL) out.push(issue('fehler', `Summe der Steuerbeträge je Satz (${numStr(s)}) passt nicht zum Umsatzsteuerbetrag (${numStr(tax)}).`, 'tax_total'));
  }
  if (br.length && net !== null) {
    const s = sum(br.map((b) => D(b.basis) ?? 0n));
    if (abs(s - net) > TOL) out.push(issue('fehler', `Summe der Bemessungsgrundlagen (${numStr(s)}) passt nicht zum Nettobetrag (${numStr(net)}).`, 'net_total'));
  }
  for (const b of br) {
    const basis = D(b.basis), amount = D(b.amount), rate = D(b.rate || 0);
    if (basis !== null && amount !== null && (b.category || 'S') === 'S') {
      const exp = q2(div(mul(basis, rate), fromInt(100)));
      if (abs(exp - amount) > CENT) out.push(issue('fehler', `${numStr(rate)} % von ${numStr(basis)} sind ${numStr(exp)}, ausgewiesen sind ${numStr(amount)}.`, 'tax_breakdown'));
    }
  }
  const lines = inv.lines || [];
  if (lines.length && net !== null) {
    const s = sum(lines.map((l) => D(l.net_amount) ?? 0n));
    if (abs(s - net) > CENT / 2n) out.push(issue('fehler', `Summe der Positionen (${numStr(s)}) entspricht nicht dem Nettobetrag (${numStr(net)}).`, 'lines'));
  }
  lines.forEach((l, i) => {
    const qty = D(l.quantity), price = D(l.unit_price), tot = D(l.net_amount);
    if (qty !== null && price !== null && tot !== null && abs(q2(mul(qty, price)) - tot) > CENT) {
      out.push(issue('warnung', `Position ${i + 1}: Menge × Preis (${numStr(q2(mul(qty, price)))}) ≠ Betrag (${numStr(tot)}).`, 'lines'));
    }
  });
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (inv.invoice_date && !isDate(inv.invoice_date)) out.push(issue('fehler', 'Rechnungsdatum hat kein gültiges Format.', 'invoice_date'));
  const today = new Date().toISOString().slice(0, 10);
  if (isDate(inv.invoice_date) && inv.invoice_date > today) out.push(issue('warnung', 'Rechnungsdatum liegt in der Zukunft.', 'invoice_date'));
  if (isDate(inv.invoice_date) && isDate(inv.due_date) && inv.due_date < inv.invoice_date) out.push(issue('warnung', 'Fälligkeitsdatum liegt vor dem Rechnungsdatum.', 'due_date'));
  if (inv.iban && !ibanValid(inv.iban)) out.push(issue('fehler', 'IBAN ist ungültig (Prüfziffer).', 'iban'));
  for (const [f, s] of Object.entries(inv.status || {})) {
    if (!FIELDS[f] || !inv[f]) continue;
    if (s === ST_UNSURE) out.push(issue('warnung', `${label(f)}: unsicher erkannt – bitte prüfen.`, f));
    else if (s === ST_CALC) out.push(issue('info', `${label(f)}: rechnerisch ermittelt – bitte prüfen.`, f));
    else if (s === ST_DEFAULT) out.push(issue('info', `${label(f)}: aus den Vereinsdaten vorbelegt – bitte prüfen.`, f));
  }
  return out;
}

export function requiredZugferd(inv) {
  const out = [];
  for (const f of ['invoice_number', 'invoice_date', 'seller_name', 'seller_country', 'buyer_name', 'currency']) {
    if (!String(inv[f] || '').trim()) out.push(issue('fehler', `Pflichtangabe fehlt: ${label(f)} (${FIELDS[f][1]}).`, f));
  }
  if (inv.seller_country && inv.seller_country.length !== 2) out.push(issue('fehler', 'Land des Rechnungsstellers als zweistelligen ISO-Code angeben (z. B. DE).', 'seller_country'));
  const lines = inv.lines || [];
  if (!lines.length) out.push(issue('fehler', 'Keine Rechnungspositionen vorhanden. Bitte Positionen erfassen oder die Sammelposition je Steuersatz übernehmen.', 'lines'));
  lines.forEach((l, i) => {
    if (!String(l.description || '').trim()) out.push(issue('fehler', `Position ${i + 1}: Beschreibung fehlt.`, 'lines'));
    for (const [k, lab] of [['quantity', 'Menge'], ['unit_price', 'Einzelpreis'], ['net_amount', 'Nettobetrag']]) {
      if (D(l[k]) === null) out.push(issue('fehler', `Position ${i + 1}: ${lab} fehlt.`, 'lines'));
    }
    if ((l.tax_category || 'S') === 'S' && !D(l.tax_rate)) out.push(issue('fehler', `Position ${i + 1}: Steuersatz fehlt.`, 'lines'));
  });
  for (const f of ['net_total', 'tax_total', 'gross_total']) if (D(inv[f]) === null) out.push(issue('fehler', `Pflichtangabe fehlt: ${label(f)}.`, f));
  const cats = new Set(lines.map((l) => l.tax_category || 'S'));
  if (['S', 'Z', 'E', 'AE'].some((c) => cats.has(c)) && !(inv.seller_vat_id || inv.seller_tax_number)) {
    out.push(issue('fehler', 'USt-IdNr. oder Steuernummer des Rechnungsstellers fehlt (EN 16931 BR-S-02).', 'seller_vat_id'));
  }
  if (!(inv.seller_vat_id || inv.seller_id || inv.seller_tax_number)) {
    out.push(issue('fehler', 'Ohne USt-IdNr. des Rechnungsstellers verlangt EN 16931 (BR-CO-26) eine Kennung des Lieferanten: Bitte die Lieferanten-/Kreditorennummer eintragen, unter der der Verein diesen Lieferanten führt.', 'seller_id'));
  }
  if (cats.has('AE') && !inv.seller_vat_id) out.push(issue('fehler', 'Bei § 13b UStG ist die USt-IdNr. des Rechnungsstellers erforderlich.', 'seller_vat_id'));
  for (const b of inv.tax_breakdown || []) {
    if (['E', 'AE'].includes(b.category) && !String(b.exemption_reason || '').trim()) out.push(issue('fehler', 'Für steuerbefreite Umsätze ist ein Befreiungsgrund anzugeben.', 'tax_breakdown'));
  }
  if (inv.payment_means === '58' && !inv.iban) out.push(issue('fehler', 'Zahlungsart Überweisung gewählt, aber keine IBAN angegeben.', 'iban'));
  return out;
}

export function requiredXrechnung(inv) {
  const out = requiredZugferd(inv);
  const need = {
    buyer_reference: 'Käuferreferenz/Leitweg-ID (BR-DE-15)', seller_city: 'Ort des Rechnungsstellers (BR-DE-3)',
    seller_zip: 'PLZ des Rechnungsstellers (BR-DE-4)', seller_phone: 'Telefon des Rechnungsstellers (BR-DE-6)',
    seller_email: 'E-Mail des Rechnungsstellers (BR-DE-7)', buyer_city: 'Ort des Empfängers (BR-DE-8)',
    buyer_zip: 'PLZ des Empfängers (BR-DE-9)', payment_means: 'Zahlungsart (BR-DE-1)',
  };
  for (const [f, txt] of Object.entries(need)) if (!String(inv[f] || '').trim()) out.push(issue('fehler', `XRechnung-Pflichtangabe fehlt: ${txt}.`, f));
  if (inv.payment_means === '59') out.push(issue('fehler', 'SEPA-Lastschrift erfordert in der XRechnung Mandatsreferenz und Gläubiger-ID; bitte andere Zahlungsart wählen oder nur ZUGFeRD erzeugen.', 'payment_means'));
  return out;
}

export const blocking = (issues) => issues.filter((i) => i.level === 'fehler');

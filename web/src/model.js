// Datenmodell einer Rechnung (wie rk/model.py)
export const FIELDS = {
  seller_name: ['Rechnungssteller', 'BT-27'],
  seller_id: ['Lieferantennummer im Verein (Kreditor-Nr.)', 'BT-29'],
  seller_street: ['Straße/Hausnr. Rechnungssteller', 'BT-35'],
  seller_zip: ['PLZ Rechnungssteller', 'BT-38'],
  seller_city: ['Ort Rechnungssteller', 'BT-37'],
  seller_country: ['Land Rechnungssteller (ISO, z. B. DE)', 'BT-40'],
  seller_vat_id: ['USt-IdNr. Rechnungssteller', 'BT-31'],
  seller_tax_number: ['Steuernummer Rechnungssteller', 'BT-32'],
  seller_contact: ['Ansprechpartner Rechnungssteller', 'BT-41'],
  seller_phone: ['Telefon Rechnungssteller', 'BT-42'],
  seller_email: ['E-Mail Rechnungssteller', 'BT-43'],
  buyer_name: ['Rechnungsempfänger', 'BT-44'],
  buyer_street: ['Straße/Hausnr. Empfänger', 'BT-50'],
  buyer_zip: ['PLZ Empfänger', 'BT-53'],
  buyer_city: ['Ort Empfänger', 'BT-52'],
  buyer_country: ['Land Empfänger', 'BT-55'],
  buyer_reference: ['Käuferreferenz / Leitweg-ID', 'BT-10'],
  invoice_number: ['Rechnungsnummer', 'BT-1'],
  invoice_date: ['Rechnungsdatum', 'BT-2'],
  delivery_date: ['Leistungsdatum', 'BT-72'],
  due_date: ['Fälligkeitsdatum', 'BT-9'],
  document_type: ['Belegart', 'BT-3'],
  currency: ['Währung', 'BT-5'],
  net_total: ['Nettobetrag', 'BT-109'],
  tax_total: ['Umsatzsteuerbetrag', 'BT-110'],
  gross_total: ['Bruttobetrag', 'BT-112'],
  paid_amount: ['Bereits gezahlt', 'BT-113'],
  iban: ['IBAN', 'BT-84'],
  bic: ['BIC', 'BT-86'],
  payment_means: ['Zahlungsart', 'BT-81'],
  payment_terms: ['Zahlungsbedingungen', 'BT-20'],
};

export const DOCUMENT_TYPES = { 380: 'Rechnung', 381: 'Gutschrift', 384: 'Rechnungskorrektur' };
export const PAYMENT_MEANS = {
  58: 'SEPA-Überweisung', 59: 'SEPA-Lastschrift', 10: 'Barzahlung', 54: 'Kreditkarte', ZZZ: 'Sonstige (z. B. PayPal)',
};
export const TAX_CATEGORIES = {
  S: 'Umsatzsteuerpflichtig', Z: 'Nullsatz (0 %)', E: 'Steuerbefreit / Kleinunternehmer § 19 UStG',
  AE: 'Reverse Charge (§ 13b UStG)', O: 'Nicht steuerbar',
};
export const UNITS = { C62: 'Stück', HUR: 'Stunde', DAY: 'Tag', MON: 'Monat', KGM: 'kg', LTR: 'Liter', MTR: 'Meter', MTK: 'm²', LS: 'pauschal', IE: 'Person' };

export const ST_FOUND = 'erkannt';
export const ST_UNSURE = 'unsicher';
export const ST_MISSING = 'nicht erkannt';
export const ST_CALC = 'berechnet';
export const ST_DEFAULT = 'Vorgabe';
export const ST_MANUAL = 'manuell';

export function emptyInvoice() {
  const inv = {};
  for (const k of Object.keys(FIELDS)) inv[k] = '';
  Object.assign(inv, {
    buyer_country: 'DE', currency: 'EUR', document_type: '380', payment_means: '',
    lines: [], tax_breakdown: [], status: {}, lines_are_summary: false, notes: [],
  });
  return inv;
}

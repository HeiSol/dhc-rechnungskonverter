// CII-XML nach EN 16931 (ZUGFeRD/Factur-X EN16931 bzw. XRechnung 3.0) – Port von rk/cii.py
import { D, q2, mul, div, sum, fmt, numStr, fromInt } from './dec.js';

export const PROFILE_EN16931 = 'urn:cen.eu:en16931:2017';
export const PROFILE_XRECHNUNG = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
const PEPPOL = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class X {
  constructor() { this.out = []; this.depth = 0; }
  open(tag, attrs = {}) { this.out.push(`${'  '.repeat(this.depth)}<${tag}${this.attrs(attrs)}>`); this.depth++; return this; }
  close(tag) { this.depth--; this.out.push(`${'  '.repeat(this.depth)}</${tag}>`); return this; }
  leaf(tag, text, attrs = {}) { this.out.push(`${'  '.repeat(this.depth)}<${tag}${this.attrs(attrs)}>${esc(text)}</${tag}>`); return this; }
  attrs(a) { return Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join(''); }
  date(tag, iso) { return this.open(tag).leaf('udt:DateTimeString', iso.replace(/-/g, ''), { format: '102' }).close(tag); }
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function conversionNote(inv, meta) {
  return `Technisch konvertierte Lieferantenrechnung. Diese Datei wurde am ${meta.created} vom Rechnungsempfänger (${inv.buyer_name || 'Rechnungsempfänger'}) aus dem Originalbeleg '${meta.originalName}' (SHA-256 ${(meta.sha256 || '').slice(0, 16)}…) maschinell erzeugt. Sie ist kein vom Rechnungssteller ausgestelltes oder signiertes Dokument; maßgeblich ist ausschließlich der Originalbeleg.`;
}

export function computeBreakdown(inv) {
  const groups = new Map();
  for (const ln of inv.lines) {
    const key = `${ln.tax_category || 'S'}|${numStr(ln.tax_rate || 0)}`;
    groups.set(key, (groups.get(key) || 0n) + D(ln.net_amount));
  }
  const known = new Map((inv.tax_breakdown || []).map((b) => [`${b.category || 'S'}|${numStr(b.rate || 0)}`, b]));
  const out = [];
  for (const [key, basis] of groups) {
    const [cat, rate] = key.split('|');
    const b = known.get(key) || {};
    let amount = b.amount !== undefined && b.amount !== '' ? D(b.amount) : q2(div(mul(basis, D(rate)), fromInt(100)));
    if (['E', 'AE', 'Z', 'O'].includes(cat)) amount = 0n;
    out.push({ category: cat, rate, basis: q2(basis), amount: q2(amount), exemption_reason: b.exemption_reason || '' });
  }
  return out;
}

export function buildCii(inv, meta, { xrechnung = false, attachOriginal = null, originalName = 'Originalbeleg.pdf', originalMime = 'application/pdf' } = {}) {
  const x = new X();
  x.open('rsm:CrossIndustryInvoice', {
    'xmlns:rsm': 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
    'xmlns:ram': 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
    'xmlns:qdt': 'urn:un:unece:uncefact:data:standard:QualifiedDataType:100',
    'xmlns:udt': 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
  });
  x.open('rsm:ExchangedDocumentContext');
  if (xrechnung) x.open('ram:BusinessProcessSpecifiedDocumentContextParameter').leaf('ram:ID', PEPPOL).close('ram:BusinessProcessSpecifiedDocumentContextParameter');
  x.open('ram:GuidelineSpecifiedDocumentContextParameter').leaf('ram:ID', xrechnung ? PROFILE_XRECHNUNG : PROFILE_EN16931).close('ram:GuidelineSpecifiedDocumentContextParameter');
  x.close('rsm:ExchangedDocumentContext');

  x.open('rsm:ExchangedDocument').leaf('ram:ID', inv.invoice_number).leaf('ram:TypeCode', inv.document_type || '380');
  x.date('ram:IssueDateTime', inv.invoice_date);
  x.open('ram:IncludedNote').leaf('ram:Content', conversionNote(inv, meta)).leaf('ram:SubjectCode', 'AAI').close('ram:IncludedNote');
  x.close('rsm:ExchangedDocument');

  x.open('rsm:SupplyChainTradeTransaction');
  inv.lines.forEach((ln0, i) => {
    // BR-27: Preis darf nicht negativ sein → Abzüge/Gutschriften als negative Menge
    const ln = { ...ln0 };
    if (String(ln.unit_price || '').trim().startsWith('-')) {
      ln.unit_price = String(ln.unit_price).trim().slice(1);
      const q = String(ln.quantity || '1').trim();
      ln.quantity = q.startsWith('-') ? q.slice(1) : '-' + q;
    }
    x.open('ram:IncludedSupplyChainTradeLineItem');
    x.open('ram:AssociatedDocumentLineDocument').leaf('ram:LineID', String(i + 1)).close('ram:AssociatedDocumentLineDocument');
    x.open('ram:SpecifiedTradeProduct').leaf('ram:Name', ln.description || `Position ${i + 1}`).close('ram:SpecifiedTradeProduct');
    x.open('ram:SpecifiedLineTradeAgreement').open('ram:NetPriceProductTradePrice').leaf('ram:ChargeAmount', fmt(ln.unit_price)).close('ram:NetPriceProductTradePrice').close('ram:SpecifiedLineTradeAgreement');
    x.open('ram:SpecifiedLineTradeDelivery').leaf('ram:BilledQuantity', numStr(ln.quantity) || '1', { unitCode: ln.unit || 'C62' }).close('ram:SpecifiedLineTradeDelivery');
    x.open('ram:SpecifiedLineTradeSettlement').open('ram:ApplicableTradeTax').leaf('ram:TypeCode', 'VAT');
    const cat = ln.tax_category || 'S';
    x.leaf('ram:CategoryCode', cat);
    if (cat !== 'O') x.leaf('ram:RateApplicablePercent', numStr(ln.tax_rate || 0));
    x.close('ram:ApplicableTradeTax');
    x.open('ram:SpecifiedTradeSettlementLineMonetarySummation').leaf('ram:LineTotalAmount', fmt(ln.net_amount)).close('ram:SpecifiedTradeSettlementLineMonetarySummation');
    x.close('ram:SpecifiedLineTradeSettlement').close('ram:IncludedSupplyChainTradeLineItem');
  });

  x.open('ram:ApplicableHeaderTradeAgreement');
  if (inv.buyer_reference) x.leaf('ram:BuyerReference', inv.buyer_reference);
  x.open('ram:SellerTradeParty');
  const sellerId = inv.seller_id || (!inv.seller_vat_id && inv.seller_tax_number ? inv.seller_tax_number : '');
  if (sellerId) x.leaf('ram:ID', sellerId);
  x.leaf('ram:Name', inv.seller_name);
  if (inv.seller_contact || inv.seller_phone || inv.seller_email) {
    x.open('ram:DefinedTradeContact');
    if (inv.seller_contact || xrechnung) x.leaf('ram:PersonName', inv.seller_contact || inv.seller_name);
    if (inv.seller_phone) x.open('ram:TelephoneUniversalCommunication').leaf('ram:CompleteNumber', inv.seller_phone).close('ram:TelephoneUniversalCommunication');
    if (inv.seller_email) x.open('ram:EmailURIUniversalCommunication').leaf('ram:URIID', inv.seller_email).close('ram:EmailURIUniversalCommunication');
    x.close('ram:DefinedTradeContact');
  }
  x.open('ram:PostalTradeAddress');
  if (inv.seller_zip) x.leaf('ram:PostcodeCode', inv.seller_zip);
  if (inv.seller_street) x.leaf('ram:LineOne', inv.seller_street);
  if (inv.seller_city) x.leaf('ram:CityName', inv.seller_city);
  x.leaf('ram:CountryID', (inv.seller_country || 'DE').toUpperCase()).close('ram:PostalTradeAddress');
  if (inv.seller_vat_id) x.open('ram:SpecifiedTaxRegistration').leaf('ram:ID', inv.seller_vat_id.replace(/ /g, ''), { schemeID: 'VA' }).close('ram:SpecifiedTaxRegistration');
  if (inv.seller_tax_number) x.open('ram:SpecifiedTaxRegistration').leaf('ram:ID', inv.seller_tax_number, { schemeID: 'FC' }).close('ram:SpecifiedTaxRegistration');
  x.close('ram:SellerTradeParty');
  x.open('ram:BuyerTradeParty').leaf('ram:Name', inv.buyer_name).open('ram:PostalTradeAddress');
  if (inv.buyer_zip) x.leaf('ram:PostcodeCode', inv.buyer_zip);
  if (inv.buyer_street) x.leaf('ram:LineOne', inv.buyer_street);
  if (inv.buyer_city) x.leaf('ram:CityName', inv.buyer_city);
  x.leaf('ram:CountryID', (inv.buyer_country || 'DE').toUpperCase()).close('ram:PostalTradeAddress').close('ram:BuyerTradeParty');
  if (attachOriginal) {
    x.open('ram:AdditionalReferencedDocument').leaf('ram:IssuerAssignedID', 'Originalbeleg').leaf('ram:TypeCode', '916')
      .leaf('ram:Name', 'Originalbeleg des Rechnungsstellers (unverändert)')
      .leaf('ram:AttachmentBinaryObject', bytesToBase64(attachOriginal), { mimeCode: originalMime, filename: originalName })
      .close('ram:AdditionalReferencedDocument');
  }
  x.close('ram:ApplicableHeaderTradeAgreement');

  x.open('ram:ApplicableHeaderTradeDelivery');
  if (inv.delivery_date) x.open('ram:ActualDeliverySupplyChainEvent').date('ram:OccurrenceDateTime', inv.delivery_date).close('ram:ActualDeliverySupplyChainEvent');
  x.close('ram:ApplicableHeaderTradeDelivery');

  const cur = inv.currency || 'EUR';
  x.open('ram:ApplicableHeaderTradeSettlement').leaf('ram:InvoiceCurrencyCode', cur);
  if (inv.payment_means) {
    x.open('ram:SpecifiedTradeSettlementPaymentMeans').leaf('ram:TypeCode', inv.payment_means);
    if (inv.payment_means === '58' && inv.iban) {
      x.open('ram:PayeePartyCreditorFinancialAccount').leaf('ram:IBANID', inv.iban.replace(/ /g, '')).close('ram:PayeePartyCreditorFinancialAccount');
      if (inv.bic) x.open('ram:PayeeSpecifiedCreditorFinancialInstitution').leaf('ram:BICID', inv.bic).close('ram:PayeeSpecifiedCreditorFinancialInstitution');
    }
    x.close('ram:SpecifiedTradeSettlementPaymentMeans');
  }
  const breakdown = computeBreakdown(inv);
  for (const b of breakdown) {
    x.open('ram:ApplicableTradeTax').leaf('ram:CalculatedAmount', fmt(b.amount)).leaf('ram:TypeCode', 'VAT');
    if (['E', 'AE', 'O'].includes(b.category) && b.exemption_reason) x.leaf('ram:ExemptionReason', b.exemption_reason);
    x.leaf('ram:BasisAmount', fmt(b.basis)).leaf('ram:CategoryCode', b.category);
    if (b.category === 'AE') x.leaf('ram:ExemptionReasonCode', 'VATEX-EU-AE');
    if (b.category !== 'O') x.leaf('ram:RateApplicablePercent', numStr(b.rate));
    x.close('ram:ApplicableTradeTax');
  }
  if (inv.payment_terms || inv.due_date) {
    x.open('ram:SpecifiedTradePaymentTerms');
    if (inv.payment_terms) x.leaf('ram:Description', inv.payment_terms);
    if (inv.due_date) x.date('ram:DueDateDateTime', inv.due_date);
    x.close('ram:SpecifiedTradePaymentTerms');
  }
  const lineTotal = sum(inv.lines.map((l) => D(l.net_amount)));
  const taxTotal = sum(breakdown.map((b) => b.amount));
  const grand = lineTotal + taxTotal;
  const paid = D(inv.paid_amount) || 0n;
  x.open('ram:SpecifiedTradeSettlementHeaderMonetarySummation')
    .leaf('ram:LineTotalAmount', fmt(lineTotal)).leaf('ram:TaxBasisTotalAmount', fmt(lineTotal))
    .leaf('ram:TaxTotalAmount', fmt(taxTotal), { currencyID: cur }).leaf('ram:GrandTotalAmount', fmt(grand));
  if (paid) x.leaf('ram:TotalPrepaidAmount', fmt(paid));
  x.leaf('ram:DuePayableAmount', fmt(grand - paid)).close('ram:SpecifiedTradeSettlementHeaderMonetarySummation');
  x.close('ram:ApplicableHeaderTradeSettlement').close('rsm:SupplyChainTradeTransaction').close('rsm:CrossIndustryInvoice');
  return "<?xml version='1.0' encoding='UTF-8'?>\n" + x.out.join('\n') + '\n';
}

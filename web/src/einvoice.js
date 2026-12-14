// Liest strukturierte E-Rechnungen exakt ein: ZUGFeRD/Factur-X/XRechnung in CII-Syntax sowie XRechnung/Peppol in UBL-Syntax.
// Arbeitet mit jedem DOM (Browser: DOMParser, Tests: @xmldom/xmldom). Ergebnis: dasselbe Datenmodell wie die Texterkennung.
import { D, fmt, numStr, sum } from './dec.js';
import { emptyInvoice, ST_FOUND, ST_MISSING } from './model.js';

const kids = (el, name) => (el ? [...el.childNodes].filter((n) => n.nodeType === 1 && n.localName === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
const path = (el, ...names) => names.reduce((cur, n) => kid(cur, n), el);
const txt = (el) => (el ? String(el.textContent || '').trim() : '');
const isoFrom102 = (s) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '');
const money = (s) => (D(s) === null ? '' : fmt(s));

export function detectSyntax(root) {
  if (!root) return null;
  if (root.localName === 'CrossIndustryInvoice') return 'CII';
  if (root.localName === 'Invoice' || root.localName === 'CreditNote') return 'UBL';
  return null;
}

/** xmlText -> { inv, syntax, profile } oder null, wenn keine unterstützte E-Rechnung */
export function parseEInvoiceXml(xmlText, DOMParserImpl = globalThis.DOMParser) {
  const doc = new DOMParserImpl().parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement;
  const syntax = detectSyntax(root);
  if (!syntax) return null;
  const inv = syntax === 'CII' ? fromCii(root) : fromUbl(root);
  // Status: alles stammt exakt aus der E-Rechnung
  for (const k of Object.keys(inv)) {
    if (['lines', 'tax_breakdown', 'status', 'notes', 'lines_are_summary'].includes(k)) continue;
    if (inv[k]) inv.status[k] = ST_FOUND;
  }
  inv.status.lines = inv.lines.length ? ST_FOUND : ST_MISSING;
  inv.status.tax_breakdown = inv.tax_breakdown.length ? ST_FOUND : ST_MISSING;
  const profile = syntax === 'CII'
    ? txt(path(root, 'ExchangedDocumentContext', 'GuidelineSpecifiedDocumentContextParameter', 'ID'))
    : txt(kid(root, 'CustomizationID'));
  return { inv, syntax, profile };
}

function fromCii(root) {
  const inv = emptyInvoice();
  const docEl = kid(root, 'ExchangedDocument');
  const tx = kid(root, 'SupplyChainTradeTransaction');
  const agr = kid(tx, 'ApplicableHeaderTradeAgreement');
  const dlv = kid(tx, 'ApplicableHeaderTradeDelivery');
  const stl = kid(tx, 'ApplicableHeaderTradeSettlement');
  inv.invoice_number = txt(kid(docEl, 'ID'));
  inv.document_type = txt(kid(docEl, 'TypeCode')) || '380';
  inv.invoice_date = isoFrom102(txt(path(docEl, 'IssueDateTime', 'DateTimeString')));

  const party = (p, pre) => {
    if (!p) return;
    inv[`${pre}_name`] = txt(kid(p, 'Name'));
    const a = kid(p, 'PostalTradeAddress');
    inv[`${pre}_street`] = [txt(kid(a, 'LineOne')), txt(kid(a, 'LineTwo'))].filter(Boolean).join(', ');
    inv[`${pre}_zip`] = txt(kid(a, 'PostcodeCode'));
    inv[`${pre}_city`] = txt(kid(a, 'CityName'));
    inv[`${pre}_country`] = txt(kid(a, 'CountryID')) || inv[`${pre}_country`];
    if (pre === 'seller') {
      inv.seller_id = txt(kid(p, 'ID')) || txt(kid(p, 'GlobalID'));
      for (const r of kids(p, 'SpecifiedTaxRegistration')) {
        const id = kid(r, 'ID');
        if (id?.getAttribute('schemeID') === 'VA') inv.seller_vat_id = txt(id);
        if (id?.getAttribute('schemeID') === 'FC') inv.seller_tax_number = txt(id);
      }
      const c = kid(p, 'DefinedTradeContact');
      inv.seller_contact = txt(kid(c, 'PersonName'));
      inv.seller_phone = txt(path(c, 'TelephoneUniversalCommunication', 'CompleteNumber'));
      inv.seller_email = txt(path(c, 'EmailURIUniversalCommunication', 'URIID')) || txt(path(p, 'URIUniversalCommunication', 'URIID'));
    }
  };
  party(kid(agr, 'SellerTradeParty'), 'seller');
  party(kid(agr, 'BuyerTradeParty'), 'buyer');
  inv.buyer_reference = txt(kid(agr, 'BuyerReference'));
  inv.delivery_date = isoFrom102(txt(path(dlv, 'ActualDeliverySupplyChainEvent', 'OccurrenceDateTime', 'DateTimeString')))
    || isoFrom102(txt(path(stl, 'BillingSpecifiedPeriod', 'EndDateTime', 'DateTimeString')));

  inv.currency = txt(kid(stl, 'InvoiceCurrencyCode')) || 'EUR';
  const pm = kid(stl, 'SpecifiedTradeSettlementPaymentMeans');
  inv.payment_means = txt(kid(pm, 'TypeCode'));
  inv.iban = txt(path(pm, 'PayeePartyCreditorFinancialAccount', 'IBANID')).replace(/\s/g, '');
  inv.bic = txt(path(pm, 'PayeeSpecifiedCreditorFinancialInstitution', 'BICID'));
  const terms = kid(stl, 'SpecifiedTradePaymentTerms');
  inv.payment_terms = txt(kid(terms, 'Description'));
  inv.due_date = isoFrom102(txt(path(terms, 'DueDateDateTime', 'DateTimeString')));

  inv.tax_breakdown = kids(stl, 'ApplicableTradeTax').map((t) => ({
    category: txt(kid(t, 'CategoryCode')) || 'S', rate: numStr(txt(kid(t, 'RateApplicablePercent')) || '0'),
    basis: money(txt(kid(t, 'BasisAmount'))), amount: money(txt(kid(t, 'CalculatedAmount'))), exemption_reason: txt(kid(t, 'ExemptionReason')),
  }));
  const sm = kid(stl, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  inv.net_total = money(txt(kid(sm, 'TaxBasisTotalAmount')) || txt(kid(sm, 'LineTotalAmount')));
  const taxAmounts = kids(sm, 'TaxTotalAmount');
  const taxEl = taxAmounts.find((e) => !e.getAttribute('currencyID') || e.getAttribute('currencyID') === inv.currency) || taxAmounts[0];
  inv.tax_total = money(txt(taxEl)) || fmt(sum(inv.tax_breakdown.map((b) => D(b.amount) || 0n)));
  inv.gross_total = money(txt(kid(sm, 'GrandTotalAmount')));
  inv.paid_amount = D(txt(kid(sm, 'TotalPrepaidAmount'))) ? money(txt(kid(sm, 'TotalPrepaidAmount'))) : '';

  inv.lines = kids(tx, 'IncludedSupplyChainTradeLineItem').map((li) => {
    const qtyEl = path(li, 'SpecifiedLineTradeDelivery', 'BilledQuantity');
    const priceEl = path(li, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice');
    const basisQty = D(txt(kid(priceEl, 'BasisQuantity'))) || null;
    let price = D(txt(kid(priceEl, 'ChargeAmount')));
    if (price !== null && basisQty && basisQty !== 1000000n) price = (price * 1000000n) / basisQty;
    const tax = path(li, 'SpecifiedLineTradeSettlement', 'ApplicableTradeTax');
    return {
      description: txt(path(li, 'SpecifiedTradeProduct', 'Name')) || txt(path(li, 'SpecifiedTradeProduct', 'Description')),
      quantity: numStr(txt(qtyEl) || '1'), unit: qtyEl?.getAttribute('unitCode') || 'C62', unit_price: price === null ? '' : fmt(price),
      net_amount: money(txt(path(li, 'SpecifiedLineTradeSettlement', 'SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount'))),
      tax_rate: numStr(txt(kid(tax, 'RateApplicablePercent')) || '0'), tax_category: txt(kid(tax, 'CategoryCode')) || 'S',
    };
  });
  return inv;
}

function fromUbl(root) {
  const inv = emptyInvoice();
  const credit = root.localName === 'CreditNote';
  inv.invoice_number = txt(kid(root, 'ID'));
  inv.document_type = txt(kid(root, credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode')) || (credit ? '381' : '380');
  inv.invoice_date = isoFrom102(txt(kid(root, 'IssueDate')));
  inv.due_date = isoFrom102(txt(kid(root, 'DueDate'))) || isoFrom102(txt(path(root, 'PaymentMeans', 'PaymentDueDate')));
  inv.currency = txt(kid(root, 'DocumentCurrencyCode')) || 'EUR';
  inv.buyer_reference = txt(kid(root, 'BuyerReference'));
  inv.delivery_date = isoFrom102(txt(path(root, 'Delivery', 'ActualDeliveryDate'))) || isoFrom102(txt(path(root, 'InvoicePeriod', 'EndDate')));

  const party = (p, pre) => {
    if (!p) return;
    inv[`${pre}_name`] = txt(path(p, 'PartyName', 'Name')) || txt(path(p, 'PartyLegalEntity', 'RegistrationName'));
    const a = kid(p, 'PostalAddress');
    inv[`${pre}_street`] = [txt(kid(a, 'StreetName')), txt(kid(a, 'AdditionalStreetName'))].filter(Boolean).join(', ');
    inv[`${pre}_zip`] = txt(kid(a, 'PostalZone'));
    inv[`${pre}_city`] = txt(kid(a, 'CityName'));
    inv[`${pre}_country`] = txt(path(a, 'Country', 'IdentificationCode')) || inv[`${pre}_country`];
    if (pre === 'seller') {
      inv.seller_id = txt(path(p, 'PartyIdentification', 'ID'));
      for (const ts of kids(p, 'PartyTaxScheme')) {
        const scheme = txt(path(ts, 'TaxScheme', 'ID')).toUpperCase();
        if (scheme === 'VAT') inv.seller_vat_id = txt(kid(ts, 'CompanyID'));
        else inv.seller_tax_number = txt(kid(ts, 'CompanyID'));
      }
      const c = kid(p, 'Contact');
      inv.seller_contact = txt(kid(c, 'Name'));
      inv.seller_phone = txt(kid(c, 'Telephone'));
      inv.seller_email = txt(kid(c, 'ElectronicMail'));
    }
  };
  party(path(root, 'AccountingSupplierParty', 'Party'), 'seller');
  party(path(root, 'AccountingCustomerParty', 'Party'), 'buyer');

  const pm = kid(root, 'PaymentMeans');
  inv.payment_means = txt(kid(pm, 'PaymentMeansCode'));
  inv.iban = txt(path(pm, 'PayeeFinancialAccount', 'ID')).replace(/\s/g, '');
  inv.bic = txt(path(pm, 'PayeeFinancialAccount', 'FinancialInstitutionBranch', 'ID'));
  inv.payment_terms = txt(path(root, 'PaymentTerms', 'Note'));

  const taxTotals = kids(root, 'TaxTotal');
  const tt = taxTotals.find((t) => kid(t, 'TaxSubtotal')) || taxTotals[0];
  inv.tax_breakdown = kids(tt, 'TaxSubtotal').map((s) => ({
    category: txt(path(s, 'TaxCategory', 'ID')) || 'S', rate: numStr(txt(path(s, 'TaxCategory', 'Percent')) || '0'),
    basis: money(txt(kid(s, 'TaxableAmount'))), amount: money(txt(kid(s, 'TaxAmount'))),
    exemption_reason: txt(path(s, 'TaxCategory', 'TaxExemptionReason')),
  }));
  const lmt = kid(root, 'LegalMonetaryTotal');
  inv.net_total = money(txt(kid(lmt, 'TaxExclusiveAmount')));
  inv.tax_total = money(txt(kid(tt, 'TaxAmount')));
  inv.gross_total = money(txt(kid(lmt, 'TaxInclusiveAmount')));
  inv.paid_amount = D(txt(kid(lmt, 'PrepaidAmount'))) ? money(txt(kid(lmt, 'PrepaidAmount'))) : '';

  inv.lines = kids(root, credit ? 'CreditNoteLine' : 'InvoiceLine').map((li) => {
    const qtyEl = kid(li, credit ? 'CreditedQuantity' : 'InvoicedQuantity');
    const priceEl = kid(li, 'Price');
    const basisQty = D(txt(kid(priceEl, 'BaseQuantity'))) || null;
    let price = D(txt(kid(priceEl, 'PriceAmount')));
    if (price !== null && basisQty && basisQty !== 1000000n) price = (price * 1000000n) / basisQty;
    const cat = path(li, 'Item', 'ClassifiedTaxCategory');
    return {
      description: txt(path(li, 'Item', 'Name')) || txt(path(li, 'Item', 'Description')),
      quantity: numStr(txt(qtyEl) || '1'), unit: qtyEl?.getAttribute('unitCode') || 'C62', unit_price: price === null ? '' : fmt(price),
      net_amount: money(txt(kid(li, 'LineExtensionAmount'))), tax_rate: numStr(txt(kid(cat, 'Percent')) || '0'), tax_category: txt(kid(cat, 'ID')) || 'S',
    };
  });
  return inv;
}

export const looksLikeXml = (bytes) => {
  const head = new TextDecoder().decode(bytes.slice(0, 400)).replace(/^﻿/, '').trimStart();
  return head.startsWith('<?xml') || /^<([A-Za-z_][\w.-]*:)?(CrossIndustryInvoice|Invoice|CreditNote)\b/.test(head);
};

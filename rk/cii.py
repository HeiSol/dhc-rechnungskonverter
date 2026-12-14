"""Erzeugt CII-XML (UN/CEFACT Cross Industry Invoice) nach EN 16931.

* ZUGFeRD 2.x / Factur-X, Profil EN 16931 ("Comfort")
* XRechnung 3.0 (CII-Syntax)

Die erzeugte Datei bildet die Lieferantenrechnung ab: Verkäufer bleibt der
ursprüngliche Rechnungssteller. Eine Notiz (BT-22) kennzeichnet sie eindeutig
als nachträglich technisch konvertierte Kopie des Rechnungsempfängers.
"""
from __future__ import annotations

import base64
from collections import OrderedDict
from datetime import datetime
from decimal import Decimal

from lxml import etree

from .model import D, fmt, num_str, q2

NS = {
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "qdt": "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
    "udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
    "xsi": "http://www.w3.org/2001/XMLSchema-instance",
}
PROFILE_EN16931 = "urn:cen.eu:en16931:2017"
PROFILE_XRECHNUNG = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0"
PEPPOL_PROCESS = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0"


def _e(parent, tag, text=None, **attrs):
    prefix, name = tag.split(":")
    el = etree.SubElement(parent, "{%s}%s" % (NS[prefix], name))
    for k, v in attrs.items():
        el.set(k, v)
    if text is not None:
        el.text = str(text)
    return el


def _date(parent, tag, iso):
    w = _e(parent, tag)
    _e(w, "udt:DateTimeString", iso.replace("-", ""), format="102")
    return w


def _amt(v) -> str:
    return fmt(v)


def conversion_note(inv: dict, meta: dict) -> str:
    return (
        "Technisch konvertierte Lieferantenrechnung. Diese Datei wurde am {when} vom Rechnungsempfänger "
        "({buyer}) aus dem Originalbeleg '{file}' (SHA-256 {sha}) maschinell erzeugt. Sie ist kein vom "
        "Rechnungssteller ausgestelltes oder signiertes Dokument; maßgeblich ist ausschließlich der Originalbeleg."
    ).format(when=meta.get("created", datetime.now().strftime("%d.%m.%Y %H:%M")),
             buyer=inv.get("buyer_name") or "Rechnungsempfänger",
             file=meta.get("original_name", "unbekannt"), sha=(meta.get("sha256") or "")[:16] + "…")


def compute_breakdown(inv: dict) -> list[dict]:
    """Steueraufschlüsselung aus den Positionen (Basis) und den erkannten Steuerbeträgen."""
    groups: "OrderedDict[tuple, Decimal]" = OrderedDict()
    for ln in inv["lines"]:
        key = (ln.get("tax_category") or "S", num_str(ln.get("tax_rate") or 0))
        groups[key] = groups.get(key, Decimal("0")) + D(ln["net_amount"])
    known = {(b.get("category") or "S", num_str(b.get("rate") or 0)): b for b in inv.get("tax_breakdown", [])}
    out = []
    for (cat, rate), basis in groups.items():
        b = known.get((cat, rate), {})
        amount = D(b.get("amount")) if b.get("amount") not in (None, "") else q2(basis * D(rate) / 100)
        if cat in ("E", "AE", "Z", "O"):
            amount = Decimal("0")
        out.append({"category": cat, "rate": rate, "basis": q2(basis), "amount": q2(amount),
                    "exemption_reason": b.get("exemption_reason") or inv.get("tax_exemption_reason", "")})
    return out


def build_cii(inv: dict, meta: dict, xrechnung: bool = False, attach_original: bytes | None = None,
              original_name: str = "Originalbeleg.pdf", original_mime: str = "application/pdf") -> bytes:
    root = etree.Element("{%s}CrossIndustryInvoice" % NS["rsm"], nsmap={k: v for k, v in NS.items() if k != "xsi"})

    # ---- Kontext
    ctx = _e(root, "rsm:ExchangedDocumentContext")
    if xrechnung:
        _e(_e(ctx, "ram:BusinessProcessSpecifiedDocumentContextParameter"), "ram:ID", PEPPOL_PROCESS)
    _e(_e(ctx, "ram:GuidelineSpecifiedDocumentContextParameter"), "ram:ID",
       PROFILE_XRECHNUNG if xrechnung else PROFILE_EN16931)

    # ---- Kopf
    doc = _e(root, "rsm:ExchangedDocument")
    _e(doc, "ram:ID", inv["invoice_number"])
    _e(doc, "ram:TypeCode", inv.get("document_type") or "380")
    _date(doc, "ram:IssueDateTime", inv["invoice_date"])
    note = _e(doc, "ram:IncludedNote")
    _e(note, "ram:Content", conversion_note(inv, meta))
    _e(note, "ram:SubjectCode", "AAI")
    if inv.get("payment_terms") and xrechnung is False:
        pass  # Zahlungsbedingungen stehen in BT-20

    tx = _e(root, "rsm:SupplyChainTradeTransaction")

    # ---- Positionen
    for i, ln in enumerate(inv["lines"], start=1):
        item = _e(tx, "ram:IncludedSupplyChainTradeLineItem")
        _e(_e(item, "ram:AssociatedDocumentLineDocument"), "ram:LineID", str(i))
        _e(_e(item, "ram:SpecifiedTradeProduct"), "ram:Name", ln["description"] or f"Position {i}")
        agr = _e(item, "ram:SpecifiedLineTradeAgreement")
        _e(_e(agr, "ram:NetPriceProductTradePrice"), "ram:ChargeAmount", _amt(ln["unit_price"]))
        dlv = _e(item, "ram:SpecifiedLineTradeDelivery")
        _e(dlv, "ram:BilledQuantity", num_str(ln["quantity"]) or "1",
           unitCode=ln.get("unit") or "C62")
        stl = _e(item, "ram:SpecifiedLineTradeSettlement")
        tax = _e(stl, "ram:ApplicableTradeTax")
        _e(tax, "ram:TypeCode", "VAT")
        cat = ln.get("tax_category") or "S"
        _e(tax, "ram:CategoryCode", cat)
        if cat != "O":
            _e(tax, "ram:RateApplicablePercent", num_str(ln.get("tax_rate") or 0))
        _e(_e(stl, "ram:SpecifiedTradeSettlementLineMonetarySummation"), "ram:LineTotalAmount", _amt(ln["net_amount"]))

    # ---- Vereinbarung (Parteien)
    agr = _e(tx, "ram:ApplicableHeaderTradeAgreement")
    if inv.get("buyer_reference"):
        _e(agr, "ram:BuyerReference", inv["buyer_reference"])
    seller = _e(agr, "ram:SellerTradeParty")
    if inv.get("seller_id"):
        _e(seller, "ram:ID", inv["seller_id"])
    _e(seller, "ram:Name", inv["seller_name"])
    if inv.get("seller_contact") or inv.get("seller_phone") or inv.get("seller_email"):
        c = _e(seller, "ram:DefinedTradeContact")
        if inv.get("seller_contact") or xrechnung:
            _e(c, "ram:PersonName", inv.get("seller_contact") or inv["seller_name"])
        if inv.get("seller_phone"):
            _e(_e(c, "ram:TelephoneUniversalCommunication"), "ram:CompleteNumber", inv["seller_phone"])
        if inv.get("seller_email"):
            _e(_e(c, "ram:EmailURIUniversalCommunication"), "ram:URIID", inv["seller_email"])
    addr = _e(seller, "ram:PostalTradeAddress")
    if inv.get("seller_zip"):
        _e(addr, "ram:PostcodeCode", inv["seller_zip"])
    if inv.get("seller_street"):
        _e(addr, "ram:LineOne", inv["seller_street"])
    if inv.get("seller_city"):
        _e(addr, "ram:CityName", inv["seller_city"])
    _e(addr, "ram:CountryID", (inv.get("seller_country") or "DE").upper())
    if inv.get("seller_vat_id"):
        _e(seller, "ram:SpecifiedTaxRegistration")
        _e(seller[-1], "ram:ID", inv["seller_vat_id"].replace(" ", ""), schemeID="VA")
    if inv.get("seller_tax_number"):
        _e(seller, "ram:SpecifiedTaxRegistration")
        _e(seller[-1], "ram:ID", inv["seller_tax_number"], schemeID="FC")

    buyer = _e(agr, "ram:BuyerTradeParty")
    _e(buyer, "ram:Name", inv["buyer_name"])
    baddr = _e(buyer, "ram:PostalTradeAddress")
    if inv.get("buyer_zip"):
        _e(baddr, "ram:PostcodeCode", inv["buyer_zip"])
    if inv.get("buyer_street"):
        _e(baddr, "ram:LineOne", inv["buyer_street"])
    if inv.get("buyer_city"):
        _e(baddr, "ram:CityName", inv["buyer_city"])
    _e(baddr, "ram:CountryID", (inv.get("buyer_country") or "DE").upper())

    if attach_original is not None:
        ard = _e(agr, "ram:AdditionalReferencedDocument")
        _e(ard, "ram:IssuerAssignedID", "Originalbeleg")
        _e(ard, "ram:TypeCode", "916")
        _e(ard, "ram:Name", "Originalbeleg des Rechnungsstellers (unverändert)")
        _e(ard, "ram:AttachmentBinaryObject", base64.b64encode(attach_original).decode("ascii"),
           mimeCode=original_mime, filename=original_name)

    # ---- Lieferung
    dlv = _e(tx, "ram:ApplicableHeaderTradeDelivery")
    if inv.get("delivery_date"):
        ev = _e(dlv, "ram:ActualDeliverySupplyChainEvent")
        _date(ev, "ram:OccurrenceDateTime", inv["delivery_date"])

    # ---- Abrechnung
    stl = _e(tx, "ram:ApplicableHeaderTradeSettlement")
    _e(stl, "ram:InvoiceCurrencyCode", inv.get("currency") or "EUR")
    pm = inv.get("payment_means")
    if pm:
        means = _e(stl, "ram:SpecifiedTradeSettlementPaymentMeans")
        _e(means, "ram:TypeCode", pm)
        if pm == "58" and inv.get("iban"):
            _e(_e(means, "ram:PayeePartyCreditorFinancialAccount"), "ram:IBANID", inv["iban"].replace(" ", ""))
            if inv.get("bic"):
                _e(_e(means, "ram:PayeeSpecifiedCreditorFinancialInstitution"), "ram:BICID", inv["bic"])

    breakdown = compute_breakdown(inv)
    for b in breakdown:
        t = _e(stl, "ram:ApplicableTradeTax")
        _e(t, "ram:CalculatedAmount", _amt(b["amount"]))
        _e(t, "ram:TypeCode", "VAT")
        if b["category"] in ("E", "AE", "O") and b.get("exemption_reason"):
            _e(t, "ram:ExemptionReason", b["exemption_reason"])
        _e(t, "ram:BasisAmount", _amt(b["basis"]))
        _e(t, "ram:CategoryCode", b["category"])
        if b["category"] == "AE":
            _e(t, "ram:ExemptionReasonCode", "VATEX-EU-AE")
        if b["category"] != "O":
            _e(t, "ram:RateApplicablePercent", num_str(b["rate"]))

    if inv.get("payment_terms") or inv.get("due_date"):
        terms = _e(stl, "ram:SpecifiedTradePaymentTerms")
        if inv.get("payment_terms"):
            _e(terms, "ram:Description", inv["payment_terms"])
        if inv.get("due_date"):
            _date(terms, "ram:DueDateDateTime", inv["due_date"])

    line_total = sum((D(l["net_amount"]) for l in inv["lines"]), Decimal("0"))
    tax_total = sum((b["amount"] for b in breakdown), Decimal("0"))
    grand = line_total + tax_total
    paid = D(inv.get("paid_amount")) or Decimal("0")
    summ = _e(stl, "ram:SpecifiedTradeSettlementHeaderMonetarySummation")
    _e(summ, "ram:LineTotalAmount", _amt(line_total))
    _e(summ, "ram:TaxBasisTotalAmount", _amt(line_total))
    _e(summ, "ram:TaxTotalAmount", _amt(tax_total), currencyID=inv.get("currency") or "EUR")
    _e(summ, "ram:GrandTotalAmount", _amt(grand))
    if paid:
        _e(summ, "ram:TotalPrepaidAmount", _amt(paid))
    _e(summ, "ram:DuePayableAmount", _amt(grand - paid))

    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", pretty_print=True)

"""Exporte: Excel, CSV, JSON."""
from __future__ import annotations

import csv
import io
import json

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

from .model import D, FIELDS

HEAD_FILL = PatternFill("solid", fgColor="0D2B5E")
HEAD_FONT = Font(color="FFFFFF", bold=True)


def _clean(inv: dict) -> dict:
    return {k: v for k, v in inv.items() if k not in ("detected_positions",)}


def to_json(invoices: list[dict]) -> bytes:
    return json.dumps([_clean(i) for i in invoices], ensure_ascii=False, indent=2).encode("utf-8")


def _num(v):
    d = D(v)
    return float(d) if d is not None else v


def to_csv(invoices: list[dict]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";")
    keys = list(FIELDS)
    w.writerow([FIELDS[k][0] for k in keys] + ["Steuersätze"])
    for inv in invoices:
        row = []
        for k in keys:
            v = inv.get(k, "")
            if k in ("net_total", "tax_total", "gross_total", "paid_amount") and D(v) is not None:
                v = str(D(v)).replace(".", ",")
            row.append(v)
        row.append(", ".join(f"{b.get('rate')} %: {b.get('basis')} / {b.get('amount')}" for b in inv.get("tax_breakdown", [])))
        w.writerow(row)
    return ("﻿" + buf.getvalue()).encode("utf-8")  # BOM für Excel


def to_xlsx(invoices: list[dict]) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Rechnungen"
    keys = list(FIELDS)
    ws.append(["Nr."] + [FIELDS[k][0] for k in keys])
    for n, inv in enumerate(invoices, 1):
        ws.append([n] + [_num(inv.get(k, "")) if k in ("net_total", "tax_total", "gross_total", "paid_amount") else inv.get(k, "") for k in keys])
    ws2 = wb.create_sheet("Positionen")
    ws2.append(["Rechnung", "Rechnungsnummer", "Pos.", "Beschreibung", "Menge", "Einheit", "Einzelpreis netto", "Betrag netto", "Steuersatz %", "Steuerkategorie"])
    ws3 = wb.create_sheet("Steuern")
    ws3.append(["Rechnung", "Rechnungsnummer", "Kategorie", "Satz %", "Bemessungsgrundlage", "Steuerbetrag", "Befreiungsgrund"])
    for n, inv in enumerate(invoices, 1):
        for p, l in enumerate(inv.get("lines", []), 1):
            ws2.append([n, inv.get("invoice_number"), p, l.get("description"), _num(l.get("quantity")), l.get("unit"),
                        _num(l.get("unit_price")), _num(l.get("net_amount")), _num(l.get("tax_rate")), l.get("tax_category")])
        for b in inv.get("tax_breakdown", []):
            ws3.append([n, inv.get("invoice_number"), b.get("category"), _num(b.get("rate")), _num(b.get("basis")),
                        _num(b.get("amount")), b.get("exemption_reason")])
    for sheet in (ws, ws2, ws3):
        for c in sheet[1]:
            c.fill, c.font = HEAD_FILL, HEAD_FONT
        for col in sheet.columns:
            width = max(len(str(c.value or "")) for c in col)
            sheet.column_dimensions[col[0].column_letter].width = min(max(10, width + 2), 50)
        for row in sheet.iter_rows(min_row=2):
            for c in row:
                if isinstance(c.value, float):
                    c.number_format = "#,##0.00"
        sheet.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()

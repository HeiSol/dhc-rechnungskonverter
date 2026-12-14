// Exporte: Excel, CSV, JSON (Port von rk/export.py)
import * as XLSX from 'xlsx';
import { D, numStr } from './dec.js';
import { FIELDS } from './model.js';

const AMOUNT_KEYS = ['net_total', 'tax_total', 'gross_total', 'paid_amount'];
const num = (v) => { const d = D(v); return d === null ? v : Number(numStr(d)); };
const clean = (inv) => { const c = { ...inv }; delete c.detected_positions; return c; };

export const toJson = (invs) => new TextEncoder().encode(JSON.stringify(invs.map(clean), null, 2));

export function toCsv(invs) {
  const keys = Object.keys(FIELDS);
  const q = (v) => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [[...keys.map((k) => FIELDS[k][0]), 'Steuersätze'].map(q).join(';')];
  for (const inv of invs) {
    const row = keys.map((k) => (AMOUNT_KEYS.includes(k) && D(inv[k]) !== null ? numStr(D(inv[k])).replace('.', ',') : inv[k] ?? ''));
    row.push((inv.tax_breakdown || []).map((b) => `${b.rate} %: ${b.basis} / ${b.amount}`).join(', '));
    rows.push(row.map(q).join(';'));
  }
  return new TextEncoder().encode('﻿' + rows.join('\r\n'));
}

export function toXlsx(invs) {
  const keys = Object.keys(FIELDS);
  const head = [['Nr.', ...keys.map((k) => FIELDS[k][0])]];
  const main = invs.map((inv, n) => [n + 1, ...keys.map((k) => (AMOUNT_KEYS.includes(k) ? num(inv[k]) : inv[k] ?? ''))]);
  const pos = [['Rechnung', 'Rechnungsnummer', 'Pos.', 'Beschreibung', 'Menge', 'Einheit', 'Einzelpreis netto', 'Betrag netto', 'Steuersatz %', 'Steuerkategorie']];
  const tax = [['Rechnung', 'Rechnungsnummer', 'Kategorie', 'Satz %', 'Bemessungsgrundlage', 'Steuerbetrag', 'Befreiungsgrund']];
  invs.forEach((inv, n) => {
    (inv.lines || []).forEach((l, p) => pos.push([n + 1, inv.invoice_number, p + 1, l.description, num(l.quantity), l.unit, num(l.unit_price), num(l.net_amount), num(l.tax_rate), l.tax_category]));
    (inv.tax_breakdown || []).forEach((b) => tax.push([n + 1, inv.invoice_number, b.category, num(b.rate), num(b.basis), num(b.amount), b.exemption_reason]));
  });
  const wb = XLSX.utils.book_new();
  for (const [name, data] of [['Rechnungen', [...head, ...main]], ['Positionen', pos], ['Steuern', tax]]) {
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = data[0].map((_, i) => ({ wch: Math.min(50, Math.max(10, ...data.map((r) => String(r[i] ?? '').length + 2))) }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

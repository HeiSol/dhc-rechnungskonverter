// Exakte Dezimalrechnung mit BigInt (Einheit: Millionstel), damit Cent-Beträge nie durch
// Gleitkommafehler verfälscht werden.
const SCALE = 1000000n;

export function D(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value;
  let s = String(value).trim().replace(/€|EUR/g, '').replace(/[\s ]/g, '');
  if (!s) return null;
  const neg = s.startsWith('-') || s.endsWith('-');
  s = s.replace(/^[-+]+|[-+]+$/g, '');
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  if (!/^\d*\.?\d*$/.test(s) || s === '.' || s === '') return null;
  const [ip, fp = ''] = s.split('.');
  const frac = (fp + '000000').slice(0, 6);
  let v = BigInt(ip || '0') * SCALE + BigInt(frac);
  // weitere Nachkommastellen kaufmännisch runden
  if (fp.length > 6 && Number(fp[6]) >= 5) v += 1n;
  return neg ? -v : v;
}

function roundTo(v, unit) {
  const half = unit / 2n;
  if (v >= 0n) return ((v + half) / unit) * unit;
  return -(((-v + half) / unit) * unit);
}

export const q2 = (v) => (v === null ? null : roundTo(v, 10000n));
export const mul = (a, b) => roundTo(a * b, SCALE) / SCALE; // a*b in Basis-Einheit
export const div = (a, b) => roundTo(a * SCALE * SCALE / b, SCALE) / SCALE;
export const abs = (v) => (v < 0n ? -v : v);
export const fromInt = (n) => BigInt(n) * SCALE;
export const ZERO = 0n;
export const CENT = 10000n;

export function fmt(value) {
  const v = typeof value === 'bigint' ? value : D(value);
  if (v === null) return '';
  const r = q2(v);
  const neg = r < 0n;
  const a = neg ? -r : r;
  const ip = a / SCALE;
  const cents = (a % SCALE) / 10000n;
  return `${neg ? '-' : ''}${ip}.${String(cents).padStart(2, '0')}`;
}

export function numStr(value) {
  const v = typeof value === 'bigint' ? value : D(value);
  if (v === null) return '';
  const neg = v < 0n;
  const a = neg ? -v : v;
  const ip = a / SCALE;
  let fp = String(a % SCALE).padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${ip}${fp ? '.' + fp : ''}`;
}

export function fmtDe(value) {
  const s = fmt(value);
  if (!s) return '';
  const [ip, fp] = s.split('.');
  const neg = ip.startsWith('-');
  const digits = neg ? ip.slice(1) : ip;
  return `${neg ? '-' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fp}`;
}

export const sum = (arr) => arr.reduce((a, b) => a + (b ?? 0n), 0n);

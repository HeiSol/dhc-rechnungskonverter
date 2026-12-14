// IBAN-Prüfziffer (ISO 13616, mod 97)
const LENGTHS = { DE: 22, AT: 20, CH: 21, NL: 18, BE: 16, FR: 27, LU: 20, IT: 27, ES: 24, DK: 18, PL: 28, CZ: 24, GB: 22, IE: 22, LI: 21 };

export function ibanValid(raw) {
  const s = String(raw || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const cc = s.slice(0, 2);
  if (LENGTHS[cc] && s.length !== LENGTHS[cc]) return false;
  const re = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of re) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

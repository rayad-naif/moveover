export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
const blank = (v) => v === undefined || v === null || v === '';
export const truthy = (v) => v === true || /^(true|yes|y|1|x|v|checked|unsubscribed|opted.?out|archived)$/i.test(String(v ?? '').trim());
export const text = (v) => String(v ?? '').replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

export function phone(v) {
  const s = String(v ?? '').replace(/(ext|x)\.?\s*\d+$/i, '').trim();
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  if (s.startsWith('+')) return '+' + digits;
  if (s.startsWith('00')) return '+' + digits.slice(2);
  return digits; // no country code: the CRM applies the contact's or account's country
}
export function date(v, order = 'mdy') {
  if (blank(v)) return null;
  const s = String(v).trim();
  if (/^\d{12,13}$/.test(s)) return new Date(Number(s)).toISOString().slice(0, 10);
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/); let y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/))) { y = m[3]; [mo, d] = order === 'dmy' ? [m[2], m[1]] : [m[1], m[2]]; if (Number(mo) > 12) [mo, d] = [d, mo]; }
  else { const t = new Date(s); return isNaN(t) ? null : t.toISOString().slice(0, 10); }
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = new Date(iso + 'T00:00:00Z');
  return isNaN(t) || t.toISOString().slice(0, 10) !== iso ? null : iso;
}
export function number(v) {
  if (blank(v)) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim(); const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[^\d.,]/g, ''); if (!/\d/.test(s)) return null;
  if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
  const n = Number(s); return Number.isNaN(n) ? null : neg ? -n : n;
}
export function dateTime(v) {
  if (blank(v)) return null;
  const s = /^\d{12,13}$/.test(String(v)) ? Number(v) : v; const t = new Date(s);
  if (!isNaN(t)) return t.toISOString();
  const d = date(v); return d ? d + 'T09:00:00.000Z' : null;
}

/** Turn one source value into what the target field needs. Returns null when there is nothing usable. */
export function convert(v, field, type, order) {
  if (blank(v)) return null;
  if (field?.options) {
    const label = (x) => field.options.find((o) => o.value === String(x).trim())?.label ?? String(x).trim();
    const parts = field.type === 'multiselect' ? String(v).split(/[;,]\s*/).filter(Boolean).map(label) : [label(v)];
    return type === 'multiselect' ? parts : parts.join(', ');
  }
  switch (type) {
    case 'number': return number(v);
    case 'date': return date(v, order);
    case 'phone': return phone(v);
    case 'boolean': return truthy(v) ? 'Yes' : 'No';
    case 'email': return EMAIL.test(String(v).trim()) ? String(v).trim().toLowerCase() : null;
    case 'multiselect': return String(v).split(/[;,]\s*/).filter(Boolean);
    default: return text(v);
  }
}

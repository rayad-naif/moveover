import { getStore } from '../store.js';
import { hash } from '../crypto.js';
import { UserError } from '../http.js';

export const ROLES = { contacts: 'Contacts', companies: 'Companies', deals: 'Deals', notes: 'Notes', tasks: 'Tasks' };
const find = (headers, ...res) => { for (const re of res) { const h = headers.find((x) => re.test(x)); if (h) return h; } };

/** Work out which columns identify and link rows. */
export function columns(role, headers) {
  const contactEmail = find(headers, /^(contact|person|client|associated contact|primary contact).*e-?mail/i, /^e-?mail/i, /e-?mail/i);
  return {
    id: find(headers, /^(record |contact |deal |member |company )?id$/i),
    email: contactEmail,
    phone: find(headers, /phone|mobile/i),
    company: role === 'companies' ? find(headers, /^(company|organi[sz]ation|account)?\s*name$/i, /company|organi[sz]ation|account/i) : find(headers, /^(company|organi[sz]ation|account)( name)?$/i),
    pipeline: find(headers, /^pipeline/i), stage: find(headers, /^(deal |pipeline )?stage/i), status: find(headers, /^(deal )?status$/i),
    title: find(headers, /^(title|subject|task|name)$/i), body: find(headers, /^(note|body|content|description|details)s?$/i), at: find(headers, /due|date|created/i), done: find(headers, /^(done|completed?|status)$/i),
    owner: find(headers, /owner|assigned/i),
  };
}
export async function connect(c) {
  if (!(await (await getStore()).count('uploads', { migrationId: c.migrationId }))) throw new UserError('Upload at least one CSV file.');
  return { account: c.source === 'skool' ? 'Skool export' : 'CSV files' };
}
export async function discover(c) {
  const chunks = await (await getStore()).find('uploads', { migrationId: c.migrationId }, { sort: 'n' });
  const objects = [], stages = new Map(), owners = new Set();
  for (const role of Object.keys(ROLES)) {
    const mine = chunks.filter((x) => x.object === role); if (!mine.length) continue;
    const { headers } = mine[0], rows = mine.flatMap((x) => x.rows), col = columns(role, headers);
    const at = (r, h) => (h ? r[headers.indexOf(h)] : '');
    objects.push({ key: role, role, label: c.source === 'skool' ? 'Members' : ROLES[role], count: rows.length, fields: role === 'notes' || role === 'tasks' ? [] : headers.map((h, i) => {
      const v = rows.slice(0, 300).map((r) => r[i]).filter(Boolean);
      const all = (re) => v.length && v.every((x) => re.test(x));
      return { key: h, label: h, custom: true, type: all(/^-?[$£€]?[\d,]*\.?\d+$/) && !/phone|zip|post|id$/i.test(h) ? 'number' : all(/^\d{4}-\d\d?-\d\d?([T ]|$)|^\d\d?\/\d\d?\/\d{4}/) ? 'date' : v.some((x) => x.length > 200) ? 'longtext' : 'text' };
    }) });
    if (col.owner) rows.forEach((r) => at(r, col.owner) && owners.add(at(r, col.owner)));
    if (role === 'deals') for (const r of rows) { const p = at(r, col.pipeline) || 'Imported deals', s = at(r, col.stage) || 'New'; if (!stages.has(p)) stages.set(p, new Set()); stages.get(p).add(s); }
  }
  return {
    objects, automations: [], owners: [...owners].slice(0, 200).map((o) => ({ id: o, name: o, email: o.includes('@') ? o : '' })),
    pipelines: [...stages].map(([p, s]) => ({ id: p, name: p, stages: [...s].map((x) => ({ id: x, name: x, status: /won/i.test(x) ? 'won' : /lost/i.test(x) ? 'lost' : 'open' })) })),
    notes: c.source === 'skool' ? ['Skool does not export posts, comments, points or payment methods, so those cannot be moved. Members must pay again through your new checkout.', 'Imported members are tagged, so a workflow can grant them their course access.'] : ['Deals, notes and tasks are linked to people by the contact email column.'],
  };
}
export async function page(c, object, { cursor }) {
  const n = Number(cursor || 0);
  const store = await getStore();
  const chunk = await store.get('uploads', `${c.migrationId}:${object.key}:${n}`);
  if (!chunk) return { records: [], next: null };
  const { headers } = chunk, col = columns(object.role, headers);
  const more = await store.count('uploads', { _id: `${c.migrationId}:${object.key}:${n + 1}` });
  return { next: more ? String(n + 1) : null, records: chunk.rows.map((r, i) => {
    const f = Object.fromEntries(headers.map((h, j) => [h, r[j]]));
    const email = (f[col.email] || '').toLowerCase(), company = (f[col.company] || '').toLowerCase();
    const st = String(f[col.status] || '').toLowerCase();
    // Contacts are keyed by email so that deals and notes files can point at them.
    const id = object.role === 'contacts' ? email || f[col.id] || hash(r) : object.role === 'companies' ? company || hash(r) : f[col.id] || hash([n, i, r]);
    return {
      id, fields: f, owner: f[col.owner] || null, contacts: object.role === 'contacts' ? [] : [email].filter(Boolean), companies: object.role === 'companies' ? [] : [company].filter(Boolean), deals: [],
      ...(object.role === 'deals' && { pipeline: f[col.pipeline] || 'Imported deals', stage: f[col.stage] || 'New', status: /won/.test(st) ? 'won' : /lost/.test(st) ? 'lost' : undefined }),
      ...(object.role === 'notes' && { body: f[col.body] || f[col.title], at: f[col.at] }),
      ...(object.role === 'tasks' && { title: f[col.title] || f[col.body], body: f[col.body], at: f[col.at], done: /^(done|completed?|yes|true|1)$/i.test(f[col.done] || '') }),
    };
  }) };
}

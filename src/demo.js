/** Simulated CRMs for DEMO_MODE and the tests. Nothing here talks to the network. */
import { ApiError } from './http.js';

let n = 7; const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const First = 'Maya,Jon,Priya,Luca,Sara,Omar,Elena,Tom,Aisha,Ben,Chloe,Diego,Nora,Ivan,Grace,Kofi,Lena,Sam,Yuki,Raj'.split(','), Last = 'Alvarez,Bennett,Chen,Doyle,Eriksen,Farah,Gupta,Hughes,Ito,Jensen,Khan,Lopez,Mensah,Novak,Okafor,Patel,Quinn,Rossi,Silva,Turner'.split(',');
const Co = 'Northgate Roofing,Bluebird Dental,Harbor Legal,Summit HVAC,Oak & Pine Realty,Kite Media,Fernwood Clinic,Atlas Movers,Copper Kettle,Pioneer Solar,Juniper Spa,Redline Autos'.split(',');
const STAGES = [['s1', 'New enquiry', 'open'], ['s2', 'Qualified', 'open'], ['s3', 'Proposal sent', 'open'], ['s4', 'Negotiation', 'open'], ['s5', 'Closed won', 'won'], ['s6', 'Closed lost', 'lost']];
const day = (d) => new Date(Date.UTC(2026, 11, 20) - d * 864e5).toISOString();

function build() {
  n = 7;
  const companies = Co.map((c, i) => ({ id: `co${i}`, fields: { name: c, domain: `https://${c.toLowerCase().replace(/[^a-z]/g, '')}.example`, city: pick(['Austin', 'Leeds', 'Denver', 'Toronto']), phone: `+1512555${1000 + i}`, employees: String(5 + i * 9) }, createdAt: day(900 - i * 10), updatedAt: day(i * 40), owner: 'o1' }));
  const contacts = Array.from({ length: 420 }, (_, i) => {
    const f = pick(First), l = pick(Last), c = Math.floor(rnd() * Co.length);
    return { id: `c${i}`, createdAt: day(720 - Math.floor(i * 1.7)), updatedAt: day(Math.floor(rnd() * 900)), owner: pick(['o1', 'o2', 'o3', null]), companies: [`co${c}`], contacts: [], fields: {
      firstname: f, lastname: l, email: i % 41 === 0 ? '' : i % 53 === 0 ? `${f}.at.example` : i % 29 === 0 && i > 30 ? `contact${i - 29}@mail.example` : `contact${i}@mail.example`, phone: i % 41 === 0 && i % 2 ? '' : i % 3 ? `+1512${String(4000000 + i * 37)}` : `(512) 5${String(550100 + i).slice(-2)}-${String(1000 + i)}`,
      unsub: i % 17 === 0 ? 'true' : 'false', lifecycle: pick(['lead', 'mql', 'customer']), budget: rnd() > 0.4 ? String(Math.round(rnd() * 90) * 100) : '', renewal: rnd() > 0.6 ? day(-Math.floor(rnd() * 300)).slice(0, 10) : '', region: pick(['Texas', 'Colorado', '']), internal_score: '' } };
  });
  const deals = Array.from({ length: 130 }, (_, i) => { const s = pick(STAGES), c = Math.floor(rnd() * 420); return { id: `d${i}`, createdAt: day(400 - i * 2), updatedAt: day(Math.floor(rnd() * 200)), owner: pick(['o1', 'o2']), pipeline: 'p1', stage: s[0], contacts: i % 19 === 0 ? [] : [`c${c}`], companies: [], fields: { dealname: `${pick(['Website', 'Retainer', 'Install', 'Audit', 'Renewal'])} for ${contacts[c].fields.firstname} ${contacts[c].fields.lastname}`, amount: i % 23 === 0 ? '' : String(500 + Math.round(rnd() * 240) * 50), closedate: day(-Math.floor(rnd() * 120)).slice(0, 10), product_line: pick(['Core', 'Plus', 'Pro']) } }; });
  const notes = Array.from({ length: 260 }, (_, i) => ({ id: `n${i}`, fields: {}, at: day(i), updatedAt: day(i), body: `<p>${pick(['Called and left a message.', 'Wants pricing for two locations.', 'Prefers email over phone.', 'Asked us to follow up next quarter.'])}</p>`, contacts: i % 31 === 0 ? [] : [`c${Math.floor(rnd() * 420)}`], deals: [], companies: [] }));
  const tasks = Array.from({ length: 90 }, (_, i) => ({ id: `t${i}`, fields: {}, title: pick(['Send proposal', 'Book site visit', 'Check in']), at: day(20 - i), done: i % 2 === 0, contacts: [`c${Math.floor(rnd() * 420)}`], owner: 'o1', deals: [], companies: [] }));
  const custom = Array.from({ length: 38 }, (_, i) => ({ id: `x${i}`, contacts: [`c${i * 3}`], companies: [], deals: [], updatedAt: day(i), fields: { title: `${100 + i} Mesa Street`, beds: String(1 + (i % 5)), price: String(150000 + i * 7300), listed: day(i).slice(0, 10) } }));
  return { contacts, companies, deals, notes, tasks, custom };
}
export const demoData = build();
const sel = (...o) => o.map((x) => ({ value: x.toLowerCase(), label: x }));
export const demoSchema = () => ({
  objects: [
    { key: 'contacts', label: 'Contacts', role: 'contacts', count: 420, fields: [{ key: 'firstname', label: 'First Name', type: 'text' }, { key: 'lastname', label: 'Last Name', type: 'text' }, { key: 'email', label: 'Email', type: 'text' }, { key: 'phone', label: 'Phone Number', type: 'phone' }, { key: 'region', label: 'State/Region', type: 'text' }, { key: 'unsub', label: 'Unsubscribed from all email', type: 'boolean' }, { key: 'lifecycle', label: 'Lifecycle Stage', type: 'select', custom: true, options: [{ value: 'lead', label: 'Lead' }, { value: 'mql', label: 'Marketing Qualified' }, { value: 'customer', label: 'Customer' }] }, { key: 'budget', label: 'Annual Budget', type: 'number', custom: true }, { key: 'renewal', label: 'Renewal Date', type: 'date', custom: true }, { key: 'internal_score', label: 'Internal Score', type: 'number' }] },
    { key: 'companies', label: 'Companies', role: 'companies', count: 12, fields: [{ key: 'name', label: 'Company name', type: 'text' }, { key: 'domain', label: 'Website URL', type: 'text' }, { key: 'city', label: 'City', type: 'text' }, { key: 'phone', label: 'Phone Number', type: 'phone' }, { key: 'employees', label: 'Number of Employees', type: 'number' }] },
    { key: 'deals', label: 'Deals', role: 'deals', count: 130, fields: [{ key: 'dealname', label: 'Deal Name', type: 'text' }, { key: 'amount', label: 'Amount', type: 'number' }, { key: 'closedate', label: 'Close Date', type: 'date' }, { key: 'product_line', label: 'Product Line', type: 'select', custom: true, options: sel('Core', 'Plus', 'Pro') }] },
    { key: 'custom', label: 'Properties', role: 'custom', count: 38, fields: [{ key: 'title', label: 'Title', type: 'text', custom: true }, { key: 'beds', label: 'Bedrooms', type: 'number', custom: true }, { key: 'price', label: 'Asking Price', type: 'number', custom: true }, { key: 'listed', label: 'Listed On', type: 'date', custom: true }] },
    { key: 'notes', label: 'Notes', role: 'notes', count: 260, fields: [] }, { key: 'tasks', label: 'Tasks', role: 'tasks', count: 90, fields: [] },
  ],
  owners: [{ id: 'o1', name: 'Dana Whitfield', email: 'dana@company.example' }, { id: 'o2', name: 'Marcus Reyes', email: 'marcus@company.example' }, { id: 'o3', name: 'Former Employee', email: 'left@company.example' }],
  pipelines: [{ id: 'p1', name: 'Sales Pipeline', stages: STAGES.map(([id, name, status]) => ({ id, name, status })) }],
  automations: [{ id: 'f1', name: 'New lead follow-up', active: true, steps: [{ type: 'manual', text: 'Set the trigger to match the enrolment rules' }, { type: 'sms', text: 'Hi {{contact.first_name}}, thanks for your enquiry!' }, { type: 'wait', value: 2, unit: 'days' }, { type: 'tag', tags: ['followed-up'] }, { type: 'manual', text: 'Send marketing email "Welcome"' }] }, { id: 'f2', name: 'Lost deal win-back', active: false, steps: [{ type: 'wait', value: 30, unit: 'days' }, { type: 'manual', text: 'Create task: call again' }] }],
  notes: ['Demo data. No real account is connected.'],
});
export const demoSource = (name) => ({
  connect: async () => ({ account: `Demo ${name[0].toUpperCase() + name.slice(1)} account` }), discover: async () => demoSchema(),
  page: async (o, { cursor, limit = 50, since }) => { const all = demoData[o.key].filter((r) => !since || (r.updatedAt || '') > since), i = Number(cursor || 0); await new Promise((r) => setTimeout(r, process.env.DEMO_FAST ? 0 : 60)); return { records: structuredClone(all.slice(i, i + limit)), next: i + limit < all.length ? String(i + limit) : null }; },
});
export const demoLocations = () => [{ id: 'loc_sunset', name: 'Sunset Home Services' }, { id: 'loc_harbor', name: 'Harbor Dental Group' }, { id: 'loc_peak', name: 'Peak Performance Coaching' }];

const worlds = new Map();
/** A stand-in for the CRM API that enforces the same rules the real one documents. */
export function demoWorld(loc) {
  if (!worlds.has(loc)) worlds.set(loc, { seq: 0, calls: [], contacts: new Map(), companies: new Map([['b_old', { id: 'b_old', name: 'Harbor Legal' }]]), opportunities: new Map(), notes: new Map(), tasks: new Map(), records: new Map(), relations: [], objects: [], objectFields: [], folders: [], fields: [{ id: 'cf_budget', name: 'Annual Budget', dataType: 'NUMERICAL', objectKey: 'contact', fieldKey: 'contact.annual_budget' }], pipelines: [], workflows: [], courses: [], links: [], settings: { allowDuplicateContact: false, allowDuplicateOpportunity: true } });
  return worlds.get(loc);
}
export const resetWorld = (loc) => worlds.delete(loc);
export function demoTransport(loc) {
  const w = demoWorld(loc), id = (p) => `${p}_${++w.seq}`;
  const fail = (status, message, extra = {}) => { throw new ApiError(`CRM: ${message}`, { status, body: { message, ...extra } }); };
  const need = (m, k) => m.get(k) || fail(404, 'Not found');
  const match = (c) => [...w.contacts.values()].find((x) => (c.email && x.email === c.email) || (c.phone && x.phone === c.phone));
  const put = (c, b) => Object.assign(c, b, { customFields: [...(c.customFields || []).filter((x) => !(b.customFields || []).some((y) => y.id === x.id)), ...(b.customFields || [])] });
  const checkContact = (b) => { if (b.email && !/^\S+@\S+\.\S+$/.test(b.email)) fail(422, 'email must be an email'); for (const f of b.customFields || []) if (!w.fields.some((x) => x.id === f.id)) fail(422, 'unknown custom field'); else { const o = w.fields.find((x) => x.id === f.id).options; if (o && [f.fieldValue].flat().some((v) => !o.some((y) => y.label === v))) fail(422, 'invalid custom field value'); } };
  return async (method, path, { query = {}, json: b = {} } = {}) => {
    w.calls.push(`${method} ${path}`); w.intercept?.(method, path, b);
    if (!process.env.DEMO_FAST) await new Promise((r) => setTimeout(r, 25));
    const s = path.split('/').filter(Boolean), at = `${method} ${s[0]}`;
    if (path === `/locations/${loc}`) return { location: { id: loc, name: demoLocations().find((l) => l.id === loc)?.name || loc, country: 'US', settings: w.settings } };
    // v4 takes the account from the token and refuses a locationId on these endpoints.
    if (['contacts', 'opportunities', 'custom-fields', 'notes'].includes(s[0]) && ('locationId' in query || 'locationId' in b)) fail(422, 'locationId is not accepted in v4');
    if (s[0] === 'custom-fields') {
      if (method === 'GET') return { customFields: w.fields.filter((f) => f.objectKey === query.objectKey), total: w.fields.length };
      if (method === 'DELETE') { w.fields = w.fields.filter((f) => f.id !== s[1]); return {}; }
      if (b.documentType === 'FOLDER') { let f = w.folders.find((x) => x.objectKey === b.objectKey && x.name === b.name); if (!f) w.folders.push(f = { id: id('folder'), objectKey: b.objectKey, name: b.name }); return f; }
      if (!w.folders.some((f) => f.id === b.parentId && f.objectKey === b.objectKey)) fail(422, 'parentId is not a folder of this object');
      if (!b.fieldKey || ['contact.source', 'contact.type'].includes(b.fieldKey) || [...w.fields, ...w.objectFields].some((f) => f.fieldKey === b.fieldKey)) fail(409, 'A field with this key already exists');
      const f = { ...b, id: id('cf') }; (['contact', 'opportunity'].includes(b.objectKey) ? w.fields : w.objectFields).push(f); return f;
    }
    if (s[0] === 'notes') { if (method === 'DELETE') { need(w.notes, s[1]); w.notes.delete(s[1]); return {}; } const c = need(w.contacts, b.relations?.find((r) => r.objectKey === 'contact')?.recordId); const x = { ...b, id: id('notes'), contactId: c.id }; w.notes.set(x.id, x); return x; }
    if (s[0] === 'users') return { users: [{ id: 'u1', name: 'Dana Whitfield', email: 'dana@company.example' }, { id: 'u2', name: 'Marcus Reyes', email: 'marcus@company.example' }] };
    if (path === '/opportunities/pipelines') { if (method === 'GET') return { pipelines: w.pipelines }; if (w.pipelines.some((p) => p.name.toLowerCase() === b.name.toLowerCase())) fail(400, 'Pipeline name exists'); const p = { id: id('pipe'), name: b.name, stages: b.stages.map((x) => ({ ...x, id: id('stage') })) }; w.pipelines.push(p); return { pipeline: p }; }
    if (path === '/opportunities/search') return { opportunities: [], meta: { total: [...w.opportunities.values()].filter((o) => o.pipelineId === query.pipelineId).length } };
    if (at === 'POST opportunities') { if (!w.settings.allowDuplicateOpportunity && b.contactId && [...w.opportunities.values()].some((o) => o.contactId === b.contactId && o.pipelineId === b.pipelineId)) fail(400, 'Can not create duplicate opportunity for the contact.'); const o = { ...b, id: id('opp') }; w.opportunities.set(o.id, o); return { opportunity: o }; }
    if (at === 'PUT opportunities') return { opportunity: Object.assign(need(w.opportunities, s[1]), b) };
    if (at === 'DELETE opportunities') { need(w.opportunities, s[1]); w.opportunities.delete(s[1]); return {}; }
    if (s[0] === 'businesses') { if (method === 'GET') return { businesses: [...w.companies.values()] }; if (method === 'POST') { const c = { ...b, id: id('biz') }; w.companies.set(c.id, c); return { buiseness: c }; } const c = need(w.companies, s[1]); if (method === 'PUT') return { buiseness: Object.assign(c, b) }; w.companies.delete(s[1]); return {}; }
    if (path === '/contacts/search') return { contacts: [], total: [...w.contacts.values()].filter((c) => c.tags?.includes(b.filters[0].value[0])).length };
    if (path === '/contacts/bulk/business') { for (const i of b.ids) need(w.contacts, i).businessId = b.businessId; return { success: true }; }
    if (path === '/contacts/upsert' || (at === 'POST contacts' && s.length === 1)) {
      checkContact(b); const hit = match(b);
      if (hit && path === '/contacts/upsert') { put(hit, b); return { new: false, contact: hit }; }
      if (hit) fail(400, 'This location does not allow duplicated contacts.', { error: { message: 'This location does not allow duplicated contacts.', details: { contactId: hit.id } } });
      const c = put({ id: id('con'), tags: [] }, b); w.contacts.set(c.id, c); return { new: true, contact: c };
    }
    if (s[0] === 'contacts') {
      const c = need(w.contacts, s[1]);
      if (s[2] === 'tags') { c.tags = [...new Set([...c.tags, ...b.tags])]; return { tags: c.tags }; }
      if (s[2] === 'tasks') { const m = w[s[2]]; if (method === 'DELETE') { m.delete(s[3]); return {}; } const x = { ...b, id: id(s[2]), contactId: c.id }; m.set(x.id, x); return { [s[2].slice(0, -1)]: x }; }
      if (method === 'PATCH') { checkContact(b); return { contact: put(c, b) }; }
      w.contacts.delete(s[1]); for (const k of ['notes', 'tasks']) for (const [i, x] of w[k]) if (x.contactId === s[1]) w[k].delete(i); return {};
    }
    if (path === '/objects/') { if (method === 'GET') return { objects: w.objects }; const o = { id: id('obj'), key: b.key, labels: b.labels }; w.objects.push(o); return { object: o }; }
    if (s[0] === 'objects') { if (method === 'POST') { const r = { id: id('rec'), key: decodeURIComponent(s[1]), properties: b.properties }; w.records.set(r.id, r); return { record: r }; } const r = need(w.records, s[3]); if (method === 'PUT') { Object.assign(r.properties, b.properties); return { record: r }; } w.records.delete(s[3]); return {}; }
    if (path === '/associations/') return { id: id('assoc') };
    if (path === '/associations/relations') { w.relations.push(b); return { id: id('rel') }; }
    if (path === '/workflows/') { const x = { workflowId: id('wf'), status: 'draft', definition: b, warnings: [] }; w.workflows.push(x); return x; }
    if (s[0] === 'courses') { const x = { ...b, id: id('course'), path }; w.courses.push(x); return x; }
    return fail(404, `Not simulated: ${method} ${path}`);
  };
}

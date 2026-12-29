import { request, UserError, pool } from '../http.js';

const V = '2026-09'; // HubSpot's dated API version. Workflows are the exception: they are still served from /automation/v4.
const call = (c, path, o = {}) => request('https://api.hubapi.com' + path, { ...o, idempotent: true, label: 'HubSpot', headers: { Authorization: `Bearer ${c.token}` } });
const optional = (p, what, notes) => p.catch((e) => { notes.push(`${what} could not be read: ${e.message}`); return null; });
const TYPES = { number: 'number', date: 'date', datetime: 'date', bool: 'boolean', enumeration: 'select', phone_number: 'phone' };
const STD = [['contacts', 'Contacts', 'contacts'], ['companies', 'Companies', 'companies'], ['deals', 'Deals', 'deals'], ['notes', 'Notes', 'notes'], ['tasks', 'Tasks', 'tasks']];

export async function connect(c) {
  if (!c.token) throw new UserError('Paste your HubSpot service key.');
  await call(c, `/crm/objects/${V}/contacts?limit=1`);
  const a = await call(c, `/account-info/${V}/details`).catch(() => null);
  return { account: a?.portalId ? `HubSpot portal ${a.portalId}` : 'HubSpot' };
}

const countOf = async (c, o) => (await call(c, `/crm/objects/${V}/${o}/search`, { method: 'POST', json: { limit: 1, after: '0', filterGroups: [], properties: [], sorts: [] } })).total;

export async function discover(c) {
  const notes = [];
  const schemas = await optional(call(c, `/crm-object-schemas/${V}/schemas`), 'Custom objects', notes);
  const defs = [...STD, ...(schemas?.results || []).filter((s) => !s.archived).map((s) => [s.objectTypeId, s.labels?.plural || s.name, 'custom'])];
  const objects = (await pool(defs, 3, async ([key, label, role]) => {
    const props = await optional(call(c, `/crm/properties/${V}/${key}`), label, notes);
    if (!props) return null;
    return {
      key, label, role, count: await countOf(c, key).catch(() => null),
      fields: props.results.filter((p) => !p.hidden && !(p.calculated && p.name.startsWith('hs_'))).map((p) => ({
        key: p.name, label: p.label || p.name, custom: !p.hubspotDefined,
        type: p.fieldType === 'checkbox' ? 'multiselect' : p.fieldType === 'textarea' || p.fieldType === 'html' ? 'longtext' : TYPES[p.type] || 'text',
        ...(p.options?.length && { options: p.options.map((o) => ({ value: o.value, label: o.label })) }),
      })),
    };
  })).filter(Boolean);
  const owners = []; let after = '';
  do {
    const r = await optional(call(c, `/crm/owners/${V}?limit=100${after ? `&after=${after}` : ''}`), 'Owners', notes);
    if (!r) break;
    owners.push(...r.results.map((o) => ({ id: String(o.id), name: [o.firstName, o.lastName].filter(Boolean).join(' ') || o.email, email: o.email })));
    after = r.paging?.next?.after;
  } while (after);
  const pipes = await optional(call(c, `/crm/pipelines/${V}/deals`), 'Pipelines', notes);
  const pipelines = (pipes?.results || []).map((p) => ({ id: p.id, name: p.label, stages: p.stages.sort((a, b) => a.displayOrder - b.displayOrder).map((s) => {
    const closed = String(s.metadata?.isClosed) === 'true';
    return { id: s.id, name: s.label, status: closed ? (Number(s.metadata?.probability) > 0 ? 'won' : 'lost') : 'open' };
  }) }));
  return { objects, owners, pipelines, automations: await flows(c, notes), notes };
}

async function flows(c, notes) {
  const list = await optional(call(c, '/automation/v4/flows?limit=100'), 'Workflows', notes);
  if (!list) return [];
  if (list.paging?.next) notes.push('Only the first 100 HubSpot workflows were read.');
  return pool(list.results, 3, async (f) => {
    const full = await call(c, `/automation/v4/flows/${f.id}`).catch(() => null);
    return { id: String(f.id), name: f.name || `Workflow ${f.id}`, active: !!f.isEnabled, steps: full ? steps(full) : [{ type: 'manual', text: 'Steps could not be read. Open it in HubSpot and copy them.' }] };
  });
}
function steps(flow) {
  const byId = new Map((flow.actions || []).map((a) => [a.actionId, a]));
  const out = [{ type: 'manual', text: 'Set the trigger to match the HubSpot enrolment rules' }];
  const seen = new Set();
  for (let id = flow.startActionId; id && byId.has(id) && !seen.has(id);) {
    seen.add(id); const a = byId.get(id), f = a.fields || {};
    if (a.type === 'LIST_BRANCH' || a.type === 'STATIC_BRANCH' || a.type === 'AB_TEST_BRANCH') { out.push({ type: 'manual', text: 'Branch: rebuild the If/Else and every step after it' }); break; }
    if (a.actionTypeId === '0-1' && f.delta) out.push({ type: 'wait', value: Number(f.delta), unit: String(f.time_unit || 'MINUTES').toLowerCase() });
    else if (a.actionTypeId === '0-3') out.push({ type: 'manual', text: `Create task: ${f.subject || 'untitled'}` });
    else if (a.actionTypeId === '0-4') out.push({ type: 'manual', text: `Send marketing email ${f.content_id || ''}`.trim() });
    else if (a.actionTypeId === '0-5') out.push({ type: 'manual', text: `Set property ${f.property_name || ''}`.trim() });
    else out.push({ type: 'manual', text: `HubSpot action ${a.actionTypeId || a.type}` });
    id = a.connection?.nextActionId;
  }
  return out;
}

const ASSOC = { contacts: ['companies'], deals: ['contacts', 'companies'], notes: ['contacts', 'deals', 'companies'], tasks: ['contacts', 'deals', 'companies'] };
const NEED = { deals: ['pipeline', 'dealstage'], notes: ['hs_note_body', 'hs_timestamp'], tasks: ['hs_task_subject', 'hs_task_body', 'hs_task_status', 'hs_timestamp'] };

export async function page(c, object, { cursor, fields = [], limit = 50, since }) {
  const assoc = ASSOC[object.key] || (object.role === 'custom' ? ['contacts'] : []);
  const q = new URLSearchParams({ limit, archived: 'false', properties: 'hs_object_id' });
  if (assoc.length) q.set('associations', assoc.join(','));
  if (cursor) q.set('after', cursor);
  const list = await call(c, `/crm/objects/${V}/${object.key}?${q}`);
  // Properties go in a POST body, because a long property list does not fit in a URL.
  const wanted = list.results.filter((r) => !since || !r.updatedAt || r.updatedAt > since);
  const properties = [...new Set([...fields, 'hubspot_owner_id', ...(NEED[object.key] || [])])];
  const full = wanted.length ? await call(c, `/crm/objects/${V}/${object.key}/batch/read`, { method: 'POST', json: { properties, propertiesWithHistory: [], inputs: wanted.map((r) => ({ id: r.id })) } }) : { results: [] };
  const byId = new Map(full.results.map((r) => [r.id, r]));
  const ids = (r, k) => [...new Set((r.associations?.[k]?.results || []).map((a) => String(a.id)))];
  const records = wanted.filter((r) => byId.has(r.id)).map((r) => {
    const p = byId.get(r.id).properties;
    return {
      id: String(r.id), fields: p, createdAt: r.createdAt, updatedAt: r.updatedAt, owner: p.hubspot_owner_id || null,
      contacts: ids(r, 'contacts'), companies: ids(r, 'companies'), deals: ids(r, 'deals'), pipeline: p.pipeline, stage: p.dealstage,
      ...(object.key === 'notes' && { body: p.hs_note_body, at: p.hs_timestamp }),
      ...(object.key === 'tasks' && { title: p.hs_task_subject, body: p.hs_task_body, at: p.hs_timestamp, done: p.hs_task_status === 'COMPLETED' }),
    };
  });
  return { records, next: list.paging?.next?.after || null };
}

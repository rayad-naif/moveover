import { request, UserError, pool } from '../http.js';

const call = (c, path) => request('https://api.pipedrive.com' + path, { label: 'Pipedrive', headers: { 'x-api-token': c.token } });
const TYPES = { double: 'number', int: 'number', monetary: 'number', date: 'date', daterange: 'text', time: 'text', enum: 'select', set: 'multiselect', phone: 'phone', text: 'longtext', status: 'text' };
const OBJ = [['persons', 'People', 'contacts', 'personFields'], ['organizations', 'Organizations', 'companies', 'organizationFields'], ['deals', 'Deals', 'deals', 'dealFields'], ['notes', 'Notes', 'notes'], ['activities', 'Activities', 'tasks']];

async function all(c, path) {
  const out = []; let cursor;
  do { const r = await call(c, `${path}${path.includes('?') ? '&' : '?'}limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`); out.push(...(r.data || [])); cursor = r.additional_data?.next_cursor; } while (cursor);
  return out;
}

export async function connect(c) {
  if (!c.token) throw new UserError('Paste your Pipedrive API token.');
  const me = await call(c, '/v1/users/me');
  return { account: me.data?.company_name || 'Pipedrive' };
}

export async function discover(c) {
  const notes = ['Pipedrive does not share automations through its API. Describe them in the Automations tab and we build them for you.', 'Pipedrive does not report record totals, so counts appear after the health scan.'];
  const objects = await pool(OBJ, 2, async ([key, label, role, f]) => ({
    key, label, role, count: null,
    fields: f ? (await all(c, `/api/v2/${f}`)).map((x) => ({
      key: x.field_code, label: x.field_name, custom: !!x.is_custom_field, type: TYPES[x.field_type] || 'text',
      ...(x.options?.length && { options: x.options.map((o) => ({ value: String(o.id), label: o.label })) }),
    })) : [],
  }));
  const [users, pipes, stages] = await Promise.all([call(c, '/v1/users'), all(c, '/api/v2/pipelines'), all(c, '/api/v2/stages')]);
  return {
    objects, notes, automations: [],
    owners: (users.data || []).map((u) => ({ id: String(u.id), name: u.name, email: u.email })),
    pipelines: pipes.filter((p) => !p.is_deleted).map((p) => ({ id: String(p.id), name: p.name, stages: stages.filter((s) => s.pipeline_id === p.id && !s.is_deleted).sort((a, b) => a.order_nr - b.order_nr).map((s) => ({ id: String(s.id), name: s.name, status: 'open' })) })),
  };
}

const scalar = (v) => {
  if (v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    if (v[0] && typeof v[0] === 'object') return (v.find((x) => x.primary) || v[0]).value ?? v.map((x) => x.id ?? x.label).join(';');
    return v.join(';');
  }
  return v.value ?? v.formatted_address ?? v.id ?? null;
};
const str = (v) => (v == null ? null : String(v));
const list = (...v) => v.filter((x) => x != null).map(String);

const ARCHIVED = 'archived:';

export async function page(c, object, { cursor, limit = 50, since }) {
  const q = new URLSearchParams({ limit });
  if (since) q.set('updated_since', since.replace(/\.\d+Z$/, 'Z'));
  if (object.key === 'notes') {
    if (since) q.set('updated_since', since.slice(0, 19).replace('T', ' ')); // v1 uses a different date format
    q.set('start', cursor || 0); q.set('sort', 'id ASC');
    const r = await call(c, `/v1/notes?${q}`); const p = r.additional_data?.pagination;
    return { next: p?.more_items_in_collection ? String(p.next_start) : null, records: (r.data || []).map((n) => ({ id: String(n.id), fields: {}, body: n.content, at: n.add_time, updatedAt: n.update_time, contacts: list(n.person_id), companies: list(n.org_id), deals: list(n.deal_id) })) };
  }
  // Pipedrive lists archived deals separately, so read them after the active ones.
  const old = object.key === 'deals' && !!cursor?.startsWith(ARCHIVED), at = old ? cursor.slice(ARCHIVED.length) : cursor;
  if (at) q.set('cursor', at);
  const r = await call(c, `/api/v2/${object.key}${old ? '/archived' : ''}?${q}`), more = r.additional_data?.next_cursor;
  return { next: more ? (old ? ARCHIVED : '') + more : object.key === 'deals' && !old ? ARCHIVED : null, records: (r.data || []).filter((x) => !x.is_deleted).map((x) => {
    const f = {};
    for (const [k, v] of Object.entries({ ...x, ...(x.custom_fields || {}) })) if (k !== 'custom_fields') f[k] = scalar(v);
    if (x.emails) f.email = scalar(x.emails);
    if (x.phones) f.phone = scalar(x.phones);
    return {
      id: String(x.id), fields: f, createdAt: x.add_time, updatedAt: x.update_time, owner: str(x.owner_id),
      contacts: list(x.person_id), companies: list(x.org_id), deals: object.key === 'activities' ? list(x.deal_id) : [],
      pipeline: str(x.pipeline_id), stage: str(x.stage_id), status: x.status,
      ...(object.key === 'activities' && { title: x.subject, body: x.note, at: x.due_date ? `${x.due_date}T${x.due_time || '09:00'}`.slice(0, 16) + ':00Z' : x.add_time, done: !!x.done }),
    };
  }) };
}

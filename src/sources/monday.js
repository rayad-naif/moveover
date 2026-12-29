import { request, UserError } from '../http.js';

async function gql(c, query, variables) {
  const r = await request('https://api.monday.com/v2', { method: 'POST', idempotent: true, label: 'monday', headers: { Authorization: c.token, 'API-Version': '2026-10' }, json: { query, variables } });
  if (r.errors?.length) throw new UserError(`monday: ${r.errors[0].message}`, 502);
  return r.data;
}
const TYPES = { numbers: 'number', date: 'date', checkbox: 'boolean', status: 'select', dropdown: 'multiselect', phone: 'phone', long_text: 'longtext', link: 'url' };
const SKIP = new Set(['subtasks', 'board_relation', 'button', 'formula', 'mirror', 'file', 'doc', 'people', 'time_tracking', 'auto_number', 'item_id']);

export async function connect(c) {
  if (!c.token) throw new UserError('Paste your monday token.');
  return { account: (await gql(c, '{ me { account { name } } }')).me.account.name };
}
const guess = (name) => (/contact|people|lead|client|customer|subscriber/i.test(name) ? 'contacts' : /compan|account|organi[sz]ation/i.test(name) ? 'companies' : /deal|opportunit|sales|pipeline/i.test(name) ? 'deals' : 'custom');

export async function discover(c) {
  const boards = [];
  for (let page = 1; page <= 10; page++) {
    const b = (await gql(c, 'query ($p: Int!) { boards(limit: 25, page: $p, state: active) { id name type items_count groups { id title } columns { id title type settings } } }', { p: page })).boards;
    boards.push(...b.filter((x) => !x.type || x.type === 'board')); if (b.length < 25) break;
  }
  const users = [];
  for (let page = 1; page <= 20; page++) { const u = (await gql(c, 'query ($p: Int!) { users(limit: 500, page: $p) { id name email } }', { p: page })).users; users.push(...u); if (u.length < 500) break; }
  const objects = boards.map((b) => ({
    key: b.id, label: b.name, role: guess(b.name), count: b.items_count, flexible: true,
    fields: [{ key: 'name', label: 'Item name', type: 'text' }, ...b.columns.filter((x) => x.type !== 'name' && !SKIP.has(x.type)).map((x) => ({ key: x.id, label: x.title, type: TYPES[x.type] || 'text', custom: true, ...options(x) }))],
  }));
  for (const b of objects.slice()) objects.push({ key: `updates:${b.key}`, label: `${b.label}: updates`, role: 'notes', count: null, fields: [], parent: b.key });
  return {
    objects, owners: users.map((u) => ({ id: String(u.id), name: u.name, email: u.email })), automations: [],
    pipelines: boards.map((b) => ({ id: b.id, name: b.name, board: b.id, stages: b.groups.map((g) => ({ id: g.id, name: g.title, status: /won/i.test(g.title) ? 'won' : /lost/i.test(g.title) ? 'lost' : 'open' })) })),
    notes: ['monday has boards instead of contacts and deals. Check what each board should become in the Mapping tab.', 'Board groups become pipeline stages. Mirror, formula, file and button columns are not copied.', 'monday does not share automations through its API. Describe them in the Automations tab and we build them for you.'],
  };
}
function options(col) {
  try {
    const s = (typeof col.settings === 'string' ? JSON.parse(col.settings) : col.settings || {}).labels;
    const l = Array.isArray(s) ? s.filter((x) => !x?.is_deactivated) : Object.values(s || {});
    const v = l.map((x) => (typeof x === 'string' ? x : x?.label || x?.name)).filter(Boolean);
    return v.length ? { options: v.map((x) => ({ value: x, label: x })) } : {};
  } catch { return {}; }
}

export async function page(c, object, { cursor, limit = 50, since, relations = {} }) {
  const updates = object.key.startsWith('updates:'); const board = object.key.replace('updates:', '');
  const body = updates
    ? 'id updates(limit: 25) { id text_body created_at updated_at creator { name } }'
    : 'id name created_at updated_at group { id } column_values { id text type ... on BoardRelationValue { linked_item_ids } ... on PeopleValue { persons_and_teams { id kind } } }';
  const d = cursor
    ? (await gql(c, `query ($c: String!, $l: Int!) { next_items_page(cursor: $c, limit: $l) { cursor items { ${body} } } }`, { c: cursor, l: limit })).next_items_page
    : (await gql(c, `query ($b: [ID!], $l: Int!) { boards(ids: $b) { items_page(limit: $l) { cursor items { ${body} } } } }`, { b: [board], l: limit })).boards[0]?.items_page || { items: [] };
  const own = relations[board];
  const records = updates
    ? d.items.flatMap((i) => i.updates.map((u) => ({ id: String(u.id), fields: {}, body: u.text_body, by: u.creator?.name, at: u.created_at, updatedAt: u.updated_at, contacts: own === 'contacts' ? [String(i.id)] : [], deals: own === 'opportunities' ? [String(i.id)] : [], companies: [] })))
    : d.items.map((i) => {
      const linked = i.column_values.flatMap((v) => v.linked_item_ids || []).map(String);
      const person = i.column_values.flatMap((v) => v.persons_and_teams || []).find((p) => p.kind === 'person');
      return { id: String(i.id), createdAt: i.created_at, updatedAt: i.updated_at, owner: person ? String(person.id) : null, pipeline: board, stage: i.group?.id, contacts: linked, companies: linked, deals: [], fields: { name: i.name, ...Object.fromEntries(i.column_values.map((v) => [v.id, v.text])) } };
    });
  return { records: since ? records.filter((r) => !r.updatedAt || r.updatedAt > since) : records, next: d.cursor || null };
}

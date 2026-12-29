import test from 'node:test';
import assert from 'node:assert/strict';
import * as hubspot from '../src/sources/hubspot.js';
import * as pipedrive from '../src/sources/pipedrive.js';
import * as salesforce from '../src/sources/salesforce.js';
import * as monday from '../src/sources/monday.js';
import * as files from '../src/sources/files.js';
import { parseCsv } from '../public/csv.js';
import { getStore } from '../src/store.js';
import { convert, date, number, phone, text } from '../src/engine/transform.js';
import { suggest } from '../src/engine/mapping.js';

const real = globalThis.fetch; let calls = [];
const mock = (fn) => { calls = []; globalThis.fetch = async (url, o = {}) => { calls.push({ url: String(url), ...o }); const b = fn(new URL(url), o); return new Response(JSON.stringify(b.body ?? b), { status: b.status || 200, headers: b.headers }); }; };
test.afterEach(() => { globalThis.fetch = real; });

test('HubSpot: properties go in the body, associations and paging are kept, 429 is retried', async () => {
  let limited = false;
  mock((u, o) => {
    if (!limited) { limited = true; return { status: 429, body: {}, headers: { 'retry-after': '0.01' } }; }
    if (u.pathname.endsWith('/batch/read')) return { results: [{ id: '1', properties: { dealname: 'A', pipeline: 'p', dealstage: 's', hubspot_owner_id: '9' } }] };
    return { results: [{ id: '1', updatedAt: '2026-02-01', associations: { contacts: { results: [{ id: '5' }, { id: '5' }] } } }, { id: '2', updatedAt: '2025-01-01' }], paging: { next: { after: 'NEXT' } } };
  });
  const r = await hubspot.page({ token: 't' }, { key: 'deals', role: 'deals' }, { fields: ['dealname'], since: '2026-01-01' });
  assert.equal(r.next, 'NEXT'); assert.equal(r.records.length, 1); assert.deepEqual(r.records[0].contacts, ['5']); assert.equal(r.records[0].stage, 's'); assert.equal(r.records[0].owner, '9');
  assert.deepEqual(JSON.parse(calls.at(-1).body).inputs, [{ id: '1' }]); assert.equal(calls[0].headers.Authorization, 'Bearer t');
  assert.equal(new URL(calls.at(-1).url).pathname, '/crm/objects/2026-09/deals/batch/read'); assert.deepEqual(JSON.parse(calls.at(-1).body).propertiesWithHistory, []);
});
test('Pipedrive: nested emails, phones and custom fields are flattened', async () => {
  mock(() => ({ data: [{ id: 3, name: 'Al', emails: [{ value: 'x@y.co' }, { value: 'main@y.co', primary: true }], phones: [], owner_id: 4, org_id: 8, custom_fields: { abc: { value: 12, currency: 'USD' }, opt: [1, 2] } }], additional_data: { next_cursor: 'c2' } }));
  const { records: [p], next } = await pipedrive.page({ token: 't' }, { key: 'persons' }, { limit: 50 });
  assert.equal(p.fields.email, 'main@y.co'); assert.equal(p.fields.abc, 12); assert.equal(p.fields.opt, '1;2'); assert.deepEqual(p.companies, ['8']); assert.equal(next, 'c2');
});
test('Salesforce: only salesforce.com hosts, keyset paging, contact roles', async () => {
  for (const domain of ['https://evil.com', 'http://a.my.salesforce.com', 'https://salesforce.com.evil.com', 'https://a.my.salesforce.com:8443']) await assert.rejects(salesforce.connect({ domain, clientId: 'a', clientSecret: 'b' }), /My Domain/);
  mock((u) => (u.pathname === '/services/data' ? [{ version: '9.0' }, { version: '68.0' }, { version: '67.0' }] : u.pathname.endsWith('/token') ? { access_token: 'T', instance_url: 'https://acme.my.salesforce.com' } : { records: [{ Id: '006A', AccountId: '001A', StageName: 'Won', OwnerId: 'U', attributes: {}, OpportunityContactRoles: { records: [{ ContactId: '003A' }] } }] }));
  const c = { domain: 'acme.my.salesforce.com', clientId: 'a', clientSecret: 'b' };
  const r = await salesforce.page(c, { key: 'Opportunity', role: 'deals' }, { cursor: "0'06", fields: ['Amount', 'bad name;'], limit: 1 });
  const q = new URL(calls.at(-1).url).searchParams.get('q'); assert.match(q, /WHERE Id > '006' ORDER BY Id LIMIT 1$/); assert.ok(q.includes('Amount') && !q.includes('bad name'));
  assert.deepEqual(r.records[0].contacts, ['003A']); assert.deepEqual(r.records[0].companies, ['001A']); assert.equal(r.next, '006A'); assert.equal(new URL(calls.at(-1).url).pathname, '/services/data/v68.0/query');
});
test('monday: groups are stages, linked items are relations, GraphQL errors surface', async () => {
  mock(() => ({ data: { boards: [{ items_page: { cursor: 'c', items: [{ id: 1, name: 'Deal', group: { id: 'g' }, column_values: [{ id: 'n', text: '5' }, { id: 'l', text: '', linked_item_ids: ['77'] }] }] } }] } }));
  const r = await monday.page({ token: 't' }, { key: '10' }, {}); assert.equal(r.records[0].stage, 'g'); assert.equal(r.records[0].fields.n, '5'); assert.deepEqual(r.records[0].contacts, ['77']); assert.equal(r.next, 'c');
  mock(() => ({ errors: [{ message: 'Not authorised' }] })); await assert.rejects(monday.connect({ token: 'x' }), /Not authorised/);
});
test('monday: dropdown and status choices are read from the settings object', async () => {
  mock((u, o) => { const { query } = JSON.parse(o.body); assert.equal(o.headers['API-Version'], '2026-10');
    return { data: /users/.test(query) ? { users: [{ id: 1, name: 'A', email: 'a@x.co' }] } : { boards: [{ id: '1', name: 'Leads', type: 'board', items_count: 2, groups: [], columns: [{ id: 's', title: 'Status', type: 'status', settings: { labels: [{ id: 1, label: 'Done' }, { id: 2, label: 'Old', is_deactivated: true }] } }, { id: 'd', title: 'Kind', type: 'dropdown', settings: { labels: [{ id: 1, label: 'VIP' }] } }] }] } }; });
  const f = (await monday.discover({ token: 't' })).objects[0].fields; assert.deepEqual(f[1].options.map((o) => o.value), ['Done']); assert.deepEqual(f[2].options.map((o) => o.value), ['VIP']);
});
test('Skool export: members are read, mapped and tagged for access', async () => {
  const { headers, rows } = parseCsv('\uFEFFFirstName,LastName,Email,JoinedDate,Tier,Question1,Answer1\r\nAda,Byrne,ADA@x.co,2026-01-04,Premium,"What do you want, exactly?","More ""clients""\nand time"\r\nBo,Lin,bo@x.co,2026-02-01,Free,,\r\n');
  assert.equal(rows.length, 2); assert.equal(rows[0][6], 'More "clients"\nand time');
  const s = await getStore(); await s.put('uploads', { _id: 'k:contacts:0', migrationId: 'k', object: 'contacts', n: 0, headers, rows });
  const c = { migrationId: 'k', source: 'skool' }, d = await files.discover(c); assert.equal(d.objects[0].label, 'Members'); assert.equal(d.objects[0].count, 2); assert.ok(d.notes[0].includes('Skool does not export posts'));
  const by = Object.fromEntries(suggest(d.objects[0], 'contacts').map((m) => [m.from, m.to])); assert.equal(by.FirstName, 'std:firstName'); assert.equal(by.LastName, 'std:lastName'); assert.equal(by.Email, 'std:email'); assert.equal(by.Tier, 'new');
  const p = await files.page(c, d.objects[0], {}); assert.equal(p.records[0].id, 'ada@x.co'); assert.equal(p.next, null);
});
test('values are cleaned safely', () => {
  assert.equal(phone('(512) 555-0100'), '5125550100'); assert.equal(phone('+44 20 7946 0958 ext 3'), '+442079460958'); assert.equal(phone('12'), null);
  assert.equal(date('03/04/2026'), '2026-03-04'); assert.equal(date('03/04/2026', 'dmy'), '2026-04-03'); assert.equal(date('2026-02-31'), null); assert.equal(date('1767225600000'), '2026-01-01');
  assert.equal(number('$1,234.50'), 1234.5); assert.equal(number('1.234,50 €'), 1234.5); assert.equal(number('(20)'), -20); assert.equal(number('n/a'), null); assert.equal(number('12,500'), 12500);
  assert.equal(text('<p>A&amp;B</p><p>C</p>'), 'A&B\nC'); assert.deepEqual(convert('a;b', { type: 'multiselect', options: [{ value: 'a', label: 'A' }] }, 'multiselect'), ['A', 'b']);
});

test('Pipedrive: archived deals are read after the active ones', async () => {
  mock((u) => ({ data: [{ id: u.pathname.endsWith('/archived') ? 2 : 1, title: 'D', status: 'won' }], additional_data: { next_cursor: u.searchParams.has('cursor') ? null : 'n1' } }));
  const ids = []; let cursor = null; do { const r = await pipedrive.page({ token: 't' }, { key: 'deals' }, { cursor }); ids.push(r.records[0].id); cursor = r.next; } while (cursor);
  assert.deepEqual(ids, ['1', '1', '2', '2']);
  assert.deepEqual(calls.map((c) => { const u = new URL(c.url); return u.pathname + ' ' + u.searchParams.get('cursor'); }), ['/api/v2/deals null', '/api/v2/deals n1', '/api/v2/deals/archived null', '/api/v2/deals/archived n1']);
  mock(() => ({ data: [{ id: 1 }], additional_data: { next_cursor: null } }));
  assert.equal((await pipedrive.page({ token: 't' }, { key: 'persons' }, {})).next, null);
});

test('Salesforce: archived tasks are included and deleted ones are not', async () => {
  mock((u) => u.pathname.endsWith('/token') ? { access_token: 'a', instance_url: 'https://arch.my.salesforce.com' } : u.pathname.endsWith('/services/data') ? [{ version: '67.0' }] : { records: [], totalSize: 0 });
  const c = { domain: 'arch.my.salesforce.com', clientId: 'i', clientSecret: 's' };
  await salesforce.page(c, { key: 'Task', role: 'tasks' }, { cursor: '00T1' }); await salesforce.page(c, { key: 'Contact', role: 'contacts' }, {});
  const [task, contact] = calls.slice(-2).map((x) => new URL(x.url));
  assert.equal(task.pathname, '/services/data/v67.0/queryAll'); assert.match(task.searchParams.get('q'), /WHERE Id > '00T1' AND IsDeleted = false ORDER BY Id/);
  assert.equal(contact.pathname, '/services/data/v67.0/query'); assert.doesNotMatch(contact.searchParams.get('q'), /IsDeleted/);
});

process.env.DEMO_MODE = '1'; process.env.DEMO_FAST = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
const { getStore } = await import('../src/store.js');
const { demoWorld, resetWorld, demoSchema, demoData } = await import('../src/demo.js');
const { buildPlan, validatePlan } = await import('../src/engine/mapping.js');
const { readTarget } = await import('../src/engine/setup.js');
const { start, tick } = await import('../src/engine/runner.js');
const { report } = await import('../src/engine/health.js');
const { ghlFor } = await import('../src/ghl.js');
const { ApiError } = await import('../src/http.js');
const { encrypt } = await import('../src/crypto.js');
const store = await getStore(); let seq = 0;

async function fresh(edit = () => {}) {
  const loc = `loc_t${++seq}`; resetWorld(loc); const schema = demoSchema(), target = await readTarget('co', loc);
  const m = { _id: `m${seq}`, companyId: 'co', locationId: loc, source: 'hubspot', sourceName: 'HubSpot', status: 'draft', schema, target, creds: encrypt({}), history: [] };
  m.plan = buildPlan(m, schema, target); m.plan.objects.custom.enabled = true; edit(m.plan, demoWorld(loc)); await store.put('migrations', m);
  return { id: m._id, w: demoWorld(loc), get: () => store.get('migrations', m._id) };
}
async function go(x, mode, o) { await start(await x.get(), mode, o); for (let i = 0; i < 200; i++) { await tick(x.id, 5000); const m = await x.get(); if (!['running', 'rolling_back'].includes(m.status)) return m; } throw new Error('never finished'); }
const step = (m, k) => m.run.steps.find((s) => s.object === k);

test('suggested plan is valid and carries opt-outs', async () => {
  const x = await fresh(), m = await x.get(), v = validatePlan(m.plan, m.schema, m.target); assert.deepEqual(v.problems, []);
  const by = Object.fromEntries(m.plan.objects.contacts.fields.map((f) => [f.from, f.to]));
  assert.equal(by.email, 'std:email'); assert.equal(by.unsub, 'std:dnd.email'); assert.equal(by.budget, 'cf:cf_budget'); assert.equal(by.lifecycle, 'new'); assert.equal(by.internal_score, 'skip');
  assert.equal(m.plan.owners.o1, 'u1'); assert.equal(m.plan.owners.o3, '');
});

test('test run is limited, full run moves everything, and nothing is duplicated', async () => {
  const x = await fresh(); let m = await go(x, 'test');
  assert.equal(m.status, 'tested'); assert.equal(m.run.error, null); assert.ok(x.w.contacts.size <= 50 && x.w.contacts.size > 0);
  m = await go(x, 'full'); assert.equal(m.status, 'done', m.run.error);
  for (const s of m.run.steps) assert.equal(s.read, s.created + s.updated + s.unchanged + s.skipped + s.failed, s.object);
  assert.equal(x.w.opportunities.size, 130); assert.equal(x.w.records.size, 38); assert.equal(x.w.relations.length, 38); assert.equal(x.w.tasks.size, 90);
  assert.equal(x.w.companies.size, 12, 'existing company was matched, not duplicated');
  const mails = [...x.w.contacts.values()].map((c) => c.email).filter(Boolean); assert.equal(new Set(mails).size, mails.length);
  const c = [...x.w.contacts.values()].find((q) => q.email === 'contact17@mail.example'); assert.equal(c.dndSettings.email.status, 'active'); assert.ok(c.tags.includes('hubspot-import')); assert.ok(c.businessId);
  const won = [...x.w.opportunities.values()].filter((o) => o.status === 'won').length; assert.equal(won, demoData.deals.filter((d) => d.stage === 's5').length);
  const before = [x.w.contacts.size, x.w.notes.size, x.w.fields.length, x.w.pipelines.length];
  m = await go(x, 'full'); assert.equal(step(m, 'contacts').created, 0); assert.deepEqual([x.w.contacts.size, x.w.notes.size, x.w.fields.length, x.w.pipelines.length], before);
  const r = await report(store, m, await ghlFor('co', m.locationId)); for (const c of r.checks) assert.equal(c.found, c.expected, c.label);
  assert.equal(r.stages.reduce((n, s) => n + s.value, 0), demoData.deals.reduce((n, d) => n + Number(d.fields.amount || 0), 0));
});

test('one bad record is reported and can be retried', async () => {
  const x = await fresh(); let broken = true;
  x.w.intercept = (method, path, b) => { if (broken && path === '/contacts/upsert' && b.email === 'contact5@mail.example') throw new ApiError('CRM: bad record', { status: 422 }); };
  let m = await go(x, 'full'); assert.equal(step(m, 'contacts').failed, 1);
  m = await go(x, 'retry'); assert.equal(m.status, 'done'); assert.equal(step(m, 'contacts').failed, 1, 'a second failure does not loop forever');
  broken = false; m = await go(x, 'retry'); assert.equal(await store.count('errors', { migrationId: x.id, level: 'error', object: 'contacts' }), 0); assert.ok([...x.w.contacts.values()].some((c) => c.email === 'contact5@mail.example'));
});

test('a lost connection pauses the run and it resumes where it stopped', async () => {
  const x = await fresh(); let calls = 0; x.w.intercept = (me, p) => { if (p === '/contacts/upsert' && ++calls === 120) throw new ApiError('CRM: token revoked', { status: 401 }); };
  let m = await go(x, 'full'); assert.equal(m.status, 'paused'); assert.match(m.run.error, /token revoked/);
  await store.patch('migrations', x.id, { status: 'running', 'run.error': null }); while ((m = await x.get()).status === 'running') await tick(x.id, 5000);
  assert.equal(m.status, 'done'); assert.equal(x.w.opportunities.size, 130); assert.equal(await store.count('idmap', { migrationId: x.id, result: 'pending' }), 0);
});

test('a create with an unknown outcome is never repeated silently', async () => {
  const x = await fresh(); let hit = 0; x.w.intercept = (me, p) => { if (me === 'POST' && p === '/opportunities/' && ++hit === 3) throw new ApiError('CRM did not answer', { unknown: true }); };
  let m = await go(x, 'full'); assert.equal(step(m, 'deals').failed, 1); assert.equal(m.status, 'done');
  const n = x.w.opportunities.size; m = await go(x, 'full'); assert.equal(x.w.opportunities.size, n); assert.equal(step(m, 'deals').failed, 1);
});

test('existing contacts keep their tags, and "keep" leaves their data alone', async () => {
  for (const existing of ['update', 'keep']) {
    const x = await fresh((p, w) => { p.options.existing = existing; w.contacts.set('old', { id: 'old', email: 'contact3@mail.example', firstName: 'Original', tags: ['vip'] }); });
    const m = await go(x, 'full'); assert.equal(m.status, 'done'); const c = x.w.contacts.get('old'); assert.ok(c.tags.includes('vip') && c.tags.includes('hubspot-import')); assert.equal(c.firstName === 'Original', existing === 'keep');
  }
});

test('undo removes only what the app created', async () => {
  const x = await fresh((_p, w) => w.contacts.set('old', { id: 'old', email: 'contact3@mail.example', tags: [] }));
  await go(x, 'full'); const m = await go(x, 'rollback'); assert.equal(m.status, 'rolled_back');
  assert.deepEqual([...x.w.contacts.keys()], ['old']); assert.deepEqual([...x.w.companies.keys()], ['b_old']); assert.equal(x.w.opportunities.size + x.w.records.size + x.w.tasks.size, 0);
  const again = await go(x, 'full'); assert.equal(again.status, 'done'); assert.equal(x.w.pipelines.length, 1); assert.equal(x.w.opportunities.size, 130);
});

test('sync sends only what changed', async () => {
  const x = await fresh(); await go(x, 'full'); const d = demoData.contacts[8], was = structuredClone(d); d.fields.lastname = 'Renamed'; d.updatedAt = '2027-01-05T00:00:00Z';
  const m = await go(x, 'sync', { since: '2027-01-01T00:00:00Z' }); assert.equal(step(m, 'contacts').read, 1); assert.equal(step(m, 'contacts').updated, 1); assert.ok([...x.w.contacts.values()].some((c) => c.lastName === 'Renamed')); Object.assign(d, was);
});

test('two workers cannot run the same migration at once', async () => {
  const x = await fresh(); await start(await x.get(), 'full'); const r = await Promise.all([tick(x.id, 3000), tick(x.id, 3000)]); assert.deepEqual(r.sort(), [false, true]);
});

test('health scan finds the planted problems and writes nothing', async () => {
  const x = await fresh(); const m = await go(x, 'scan'); assert.equal(x.w.contacts.size, 0); assert.equal(m.status, 'draft'); assert.ok(m.health.score > 50 && m.health.score < 100);
  for (const t of ['share an email', 'no email and no phone', 'not valid', 'opted out', 'no linked contact']) assert.ok(m.health.issues.some((i) => i.text.includes(t)), t);
  assert.equal(m.health.stages.reduce((n, s) => n + s.count, 0), 130);
});

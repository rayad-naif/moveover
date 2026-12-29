process.env.DEMO_MODE = '1'; process.env.DEMO_FAST = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const { app } = await import('../src/app.js');
const { getStore } = await import('../src/store.js');
const { demoWorld } = await import('../src/demo.js');
const { decryptSso, encrypt, decrypt, readSession, signSession } = await import('../src/crypto.js');
const { toWorkflow, parseRecipe } = await import('../src/tools/recipes.js');
const { rebuild, isPublic, fetchPage } = await import('../src/tools/site.js');
const { lessonHtml, parseOutline } = await import('../src/tools/courses.js');
const srv = app.listen(0), base = `http://localhost:${srv.address().port}`; test.after(() => srv.close());
const as = async (who) => { const { token } = await (await fetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ as: who }) })).json(); return client(token); };
const client = (token) => async (method, p, body) => { const r = await fetch(base + '/api' + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };

test('whole journey over HTTP', async () => {
  const a = await as('company'); const { body: { id } } = await a('POST', '/migrations', { source: 'pipedrive', locationId: 'loc_harbor' }); assert.ok(id);
  assert.equal((await a('POST', `/migrations/${id}/connect`, { token: 'x' })).status, 200);
  let m = (await a('GET', `/migrations/${id}`)).body; assert.equal(m.creds, undefined); assert.equal(m.connected, true);
  assert.deepEqual((await a('PUT', `/migrations/${id}/plan`, m.plan)).body.problems, []);
  for (const mode of ['scan', 'test', 'full']) { assert.equal((await a('POST', `/migrations/${id}/run`, { mode })).status, 200); while (['running'].includes((await a('POST', `/migrations/${id}/tick`)).body.status)); }
  m = (await a('GET', `/migrations/${id}`)).body; assert.equal(m.status, 'done'); assert.equal(m.history.length, 3);
  assert.ok((await a('GET', `/migrations/${id}/report`)).body.checks.every((c) => c.found === c.expected));
  const csv = (await a('GET', `/migrations/${id}/errors.csv`)).body; assert.match(csv, /^"Type"/);
  assert.equal((await a('POST', `/migrations/${id}/run`, { mode: 'rollback' })).status, 400);
  const wf = await a('POST', `/migrations/${id}/automations`, { name: 'Follow up', text: 'Wait 2 days\nSMS: Hello\nCall them' }); assert.equal(wf.status, 200); assert.equal(wf.body.todo.length, 1); assert.equal(demoWorld('loc_harbor').workflows.at(-1).definition.edges.length, 1);
  const co = await a('POST', '/tools/course', { title: 'C', locationId: 'loc_harbor', outline: '# M1\n## L1 | https://youtu.be/abc\nHi\n## L2' }); assert.deepEqual([co.body.done, co.body.lessons], [true, 2]);
});
test('clients cannot see other accounts or company settings', async () => {
  const a = await as('company'), c = await as('client'); const { body: { id } } = await a('POST', '/migrations', { source: 'hubspot', locationId: 'loc_harbor' });
  assert.equal((await c('GET', `/migrations/${id}`)).status, 404); assert.equal((await c('GET', '/company')).status, 403); assert.equal((await c('GET', '/locations')).status, 403);
  const mine = (await c('POST', '/migrations', { source: 'hubspot', locationId: 'loc_harbor' })).body.id; assert.equal((await (await getStore()).get('migrations', mine)).locationId, 'loc_sunset');
  const other = client(signSession({ c: 'another', agency: true, admin: true })); assert.equal((await other('GET', `/migrations/${id}`)).status, 404);
  const staff = client(signSession({ c: 'demo_agency', agency: true, admin: false })); assert.equal((await staff('DELETE', `/migrations/${id}`)).status, 403);
  assert.equal((await client('bad.token')('GET', '/me')).status, 401);
});
test('clients pay before the full import, agencies do not', async () => {
  const a = await as('company'), c = await as('client'); assert.equal((await a('PUT', '/company', { price: 999, currency: 'usd' })).status, 400);
  assert.equal((await a('PUT', '/company', { price: 999, currency: 'usd', stripeKey: 'sk_test_abc123', brand: { name: 'Acme' } })).status, 200); assert.equal((await a('GET', '/company')).body.stripe, true);
  const { body: { id } } = await c('POST', '/migrations', { source: 'hubspot' }); await c('POST', `/migrations/${id}/connect`, { token: 'x' });
  assert.equal((await c('POST', `/migrations/${id}/run`, { mode: 'full' })).status, 402); assert.equal((await c('POST', `/migrations/${id}/checkout`)).body.paid, true); assert.equal((await c('POST', `/migrations/${id}/run`, { mode: 'full' })).status, 200);
  await a('PUT', '/company', { price: 0, removeStripe: true });
});
test('plans from the browser are checked', async () => {
  const a = await as('company'), { body: { id } } = await a('POST', '/migrations', { source: 'hubspot', locationId: 'loc_peak' }); await a('POST', `/migrations/${id}/connect`, { token: 'x' });
  const { plan } = (await a('GET', `/migrations/${id}`)).body; plan.objects.contacts.fields.forEach((f) => { f.to = 'cf:made-up'; }); plan.objects.contacts.target = 'notes'; plan.owners.o1 = 'nobody';
  const r = (await a('PUT', `/migrations/${id}/plan`, plan)).body; assert.ok(r.problems.length); assert.equal(r.plan.objects.contacts.target, 'contacts'); assert.equal(r.plan.owners.o1, ''); assert.ok(r.plan.objects.contacts.fields.every((f) => f.to === 'skip'));
});
test('webhook and cron need proof', async () => {
  assert.equal((await fetch(base + '/webhooks/crm', { method: 'POST', body: '{"type":"UNINSTALL","companyId":"demo_agency"}' })).status, 401); assert.equal((await fetch(base + '/api/cron')).status, 401);
});
test('crypto', () => {
  assert.deepEqual(decrypt(encrypt({ a: 1 })), { a: 1 }); const t = signSession({ c: 'x' }); assert.equal(readSession(t).c, 'x'); assert.equal(readSession(t.replace(/^./, 'Z')), null);
  const salt = crypto.randomBytes(8); let o = Buffer.alloc(0), p = Buffer.alloc(0); while (o.length < 48) { p = crypto.createHash('md5').update(Buffer.concat([p, Buffer.from('s'), salt])).digest(); o = Buffer.concat([o, p]); }
  const e = crypto.createCipheriv('aes-256-cbc', o.subarray(0, 32), o.subarray(32)); assert.equal(decryptSso(Buffer.concat([Buffer.from('Salted__'), salt, e.update('{"companyId":"c"}'), e.final()]).toString('base64'), 's').companyId, 'c');
});
test('site tool: private addresses are refused and output is clean', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'fd00::1']) assert.equal(isPublic(ip), false, ip);
  assert.equal(isPublic('8.8.8.8'), true); assert.equal(isPublic('2606:4700::1'), true);
  for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd', 'http://localhost/', 'http://a.com:8080/']) await assert.rejects(fetchPage(u));
  const r = rebuild('https://x.co/about', '<title>About</title><body><nav><p>menu</p></nav><h1>Hi <script>alert(1)</script></h1><p>A &amp; B</p><img src="/a.png" alt="&quot;x"><a class="btn" href="javascript:alert(1)">Bad</a><a class="btn" href="/go">Go</a><form><input name="email" type="email"></form>');
  assert.ok(!/script|javascript|menu/.test(r.code)); assert.ok(r.code.includes('A &amp; B') && r.code.includes('https://x.co/a.png') && r.code.includes('https://x.co/go')); assert.equal(r.forms[0][0].name, 'email');
});
test('recipes and outlines', () => {
  const { definition, todo } = toWorkflow('W', parseRecipe('1. Wait 2 weeks\n- Text: Hi\nTag: a, b\nEmail them')); assert.equal(definition.actions[0].attributes.startAfter.value, 14); assert.deepEqual(definition.actions[2].attributes.tags, ['a', 'b']); assert.match(todo[0], /After "Add tag"/);
  assert.throws(() => parseOutline('## L | javascript:alert(1)')); assert.ok(!lessonHtml({ link: null, body: ['<img onerror=x>'] }).includes('<img'));
});
test('CSV with awkward headers imports end to end', async () => {
  const a = await as('company'), { body: { id } } = await a('POST', '/migrations', { source: 'csv', locationId: 'loc_peak' });
  await a('POST', `/migrations/${id}/upload`, { object: 'contacts', part: 0, last: true, name: 'a.csv', headers: ['First Name', 'E-mail 1 - Value', 'Plan.Level', '$cost', '__proto__'], rows: [['Zed', 'zed@mail.example', 'Gold', '12', 'x'], ['Yan', 'yan@mail.example', '', '', '']] });
  await a('POST', `/migrations/${id}/upload`, { object: 'deals', part: 0, last: true, name: 'd.csv', headers: ['Deal Name', 'Contact Email', 'Stage', 'Amount', 'Status'], rows: [['Big', 'ZED@mail.example', 'Demo', '$1,200.00', 'won']] });
  const c = await a('POST', `/migrations/${id}/connect`, {}); assert.equal(c.status, 200, JSON.stringify(c.body)); const { plan } = (await a('GET', `/migrations/${id}`)).body;
  assert.deepEqual((await a('PUT', `/migrations/${id}/plan`, plan)).body.problems, []); await a('POST', `/migrations/${id}/run`, { mode: 'full' }); while ((await a('POST', `/migrations/${id}/tick`)).body.status === 'running');
  const m = (await a('GET', `/migrations/${id}`)).body; assert.equal(m.status, 'done', m.run.error); const w = demoWorld('loc_peak'), z = [...w.contacts.values()].find((x) => x.email === 'zed@mail.example');
  assert.ok(z.customFields.some((f) => f.fieldValue === 'Gold')); const d = [...w.opportunities.values()].find((x) => x.name === 'Big'); assert.deepEqual([d.contactId, d.monetaryValue, d.status], [z.id, 1200, 'won']);
});

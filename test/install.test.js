// The live install path: settings, OAuth, webhooks and public pages, against a mocked CRM.
Object.assign(process.env, { ENCRYPTION_KEY: 'c'.repeat(64), SESSION_SECRET: 't'.repeat(40), GHL_CLIENT_ID: ' app123-suffix\n', GHL_CLIENT_SECRET: 'sec', GHL_SHARED_SECRET: 'sso', APP_URL: 'https://move.example/', GHL_INSTALL_URL: 'https://marketplace.example/v2/oauth/chooselocation?client_id=app123-suffix', LEGAL_NAME: 'Acme <Ltd>', SUPPORT_EMAIL: 'help@move.example' });
const uri = process.env.MONGODB_URI; process.env.MONGODB_URI ||= 'memory';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const { config, configProblems } = await import('../src/config.js');
const { app } = await import('../src/app.js'); if (!uri) config.mongoUri = ''; // the memory store
const { getStore } = await import('../src/store.js');
const { ghlFor, listLocations, saveInstall } = await import('../src/ghl.js');
const store = await getStore();
const srv = app.listen(0), base = `http://localhost:${srv.address().port}`; test.after(async () => { srv.close(); await store.db?.client?.close(); });
const real = globalThis.fetch; let crm = () => ({}), seen = [];
globalThis.fetch = async (url, o = {}) => {
  if (String(url).startsWith(base)) return real(url, { redirect: 'manual', ...o });
  const u = new URL(url); seen.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), ...o }); const r = crm(u, o); return new Response(JSON.stringify(r.body ?? r), { status: r.status || 200 });
};
test.beforeEach(() => { seen = []; crm = () => ({}); });
const tokens = { userType: 'Company', companyId: 'C1', access_token: 'A', refresh_token: 'R', expires_in: 86400 };

test('settings are trimmed and problems name the variable, never the value', () => {
  assert.equal(config.ghl.clientId, 'app123-suffix'); assert.equal(config.ghl.appId, 'app123'); assert.equal(config.appUrl, 'https://move.example');
  const k = config.encryptionKey; config.encryptionKey = 'my-secret'; const p = configProblems().join(); config.encryptionKey = k;
  assert.match(p, /ENCRYPTION_KEY/); assert.ok(!p.includes('my-secret'));
});
test('install from our site: state is random, tied to the browser and checked', async () => {
  const a = await fetch(base + '/oauth/start'), to = new URL(a.headers.get('location')), state = to.searchParams.get('state'), set = a.headers.get('set-cookie');
  assert.equal(to.host, 'marketplace.example'); assert.equal(to.searchParams.get('client_id'), 'app123-suffix'); assert.ok(state.length >= 32); assert.match(set, /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  const cookie = set.split(';')[0]; crm = () => tokens;
  for (const [q, c] of [[`code=x&state=${state}`, ''], [`code=x&state=${'0'.repeat(48)}`, cookie]]) assert.equal((await fetch(`${base}/oauth/callback?${q}`, { headers: { cookie: c } })).headers.get('location'), '/installed?error=state');
  assert.equal(seen.length, 0, 'no code is exchanged when the state is wrong');
  const ok = await fetch(`${base}/oauth/callback?code=abc&state=${state}`, { headers: { cookie } }); assert.equal(ok.headers.get('location'), '/installed'); assert.match(ok.headers.get('set-cookie'), /Max-Age=0/);
  const f = seen[0].body; assert.equal(seen[0].path, '/oauth/token'); assert.deepEqual([f.get('client_id'), f.get('client_secret'), f.get('grant_type'), f.get('code'), f.get('redirect_uri')], ['app123-suffix', 'sec', 'authorization_code', 'abc', 'https://move.example/oauth/callback']);
  const doc = await store.get('installs', 'co:C1'); assert.ok(doc.installedAt); assert.ok(!JSON.stringify(doc).includes('"R"'));
});
test('install from the marketplace has no state, and errors are explained', async () => {
  const go = async (q) => (await fetch(`${base}/oauth/callback?${q}`)).headers.get('location');
  crm = () => tokens; assert.equal(await go('code=abc'), '/installed'); assert.equal(await go('error=access_denied'), '/installed?error=denied'); assert.equal(await go(''), '/installed?error=failed');
  crm = () => ({ status: 400, body: { message: 'Invalid grant: authorization code is invalid' } }); assert.equal(await go('code=old'), '/installed?error=expired');
  crm = () => ({ status: 401, body: {} }); assert.equal(await go('code=x'), '/installed?error=client');
});
test('only installed accounts are listed, across pages', async () => {
  await saveInstall(tokens); crm = (u) => (u.searchParams.get('pageToken') ? { items: [{ _id: 'l2', name: 'Two' }], pagination: { hasNextPage: false } } : { items: [{ _id: 'l1', name: 'One' }], pagination: { hasNextPage: true, nextPageToken: 'p2' } });
  assert.deepEqual(await listLocations('C1'), [{ id: 'l1', name: 'One' }, { id: 'l2', name: 'Two' }]); assert.deepEqual([seen[0].path, seen[0].q.appId, seen[0].q.isInstalled], ['/oauth/installed-locations', 'app123', 'true']);
});
test('a dead refresh token and an account without the app give clear messages', async () => {
  await saveInstall({ ...tokens, companyId: 'C2', expires_in: 0 }); crm = () => ({ status: 400, body: { message: 'Invalid grant: refresh token is invalid' } });
  const g = await ghlFor('C2', 'lx'); await assert.rejects(g.pipelines(), (e) => e.status === 409 && /Install the app again/.test(e.message));
  await saveInstall({ ...tokens, companyId: 'C3' }); crm = () => ({ status: 400, body: { message: 'Location not found' } }); await assert.rejects((await ghlFor('C3', 'ly')).pipelines(), /not installed for that account/);
});
test('duplicate contacts are recognised in the v4 error format', async () => {
  await saveInstall({ ...tokens, companyId: 'C4' }); crm = (u) => (u.pathname === '/oauth/location-token' ? { access_token: 'L', expires_in: 86400 } : { status: 400, body: { error: { message: 'This location does not allow duplicated contacts.', details: { contactId: 'old1' } } } });
  await assert.rejects((await ghlFor('C4', 'lz')).createContact({ email: 'a@b.co' }), (e) => e.body.error.details.contactId === 'old1' && /does not allow duplicated/.test(e.message));
});

const pair = crypto.generateKeyPairSync('ed25519'), pem = pair.publicKey.export({ type: 'spki', format: 'pem' });
const hook = (e, { kid = 'Kid_1234567890ab', key = pair.privateKey, sig } = {}) => { const body = JSON.stringify(e); return fetch(base + '/webhooks/crm', { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'x-ghl-signature-kid': kid, 'x-ghl-signature': sig ?? crypto.sign(null, Buffer.from(body), key).toString('base64') } }); };
test('webhooks: key by ID, forged and foreign messages do nothing', async () => {
  await saveInstall({ ...tokens, companyId: 'W1' }); await store.put('migrations', { _id: 'mW', companyId: 'W1', locationId: 'x' });
  const keys = () => (u) => (u.pathname.endsWith('/Kid_1234567890ab') ? { kid: 'k', algorithm: 'Ed25519', publicKey: pem } : { status: 404, body: {} }); crm = keys();
  const e = { type: 'UNINSTALL', appId: 'app123', companyId: 'W1', webhookId: 'w1', timestamp: new Date(Date.now() + 1000).toISOString() };
  assert.equal((await hook(e, { key: crypto.generateKeyPairSync('ed25519').privateKey })).status, 401); assert.equal((await hook(e, { sig: 'N/A' })).status, 401); assert.equal((await hook(e, { kid: 'Unknown_12345678' })).status, 401); assert.equal((await hook(e, { kid: '../../evil' })).status, 401);
  assert.equal((await hook({ ...e, appId: 'other' })).status, 200); assert.ok(await store.get('migrations', 'mW'), 'another app being removed must not touch our data');
  assert.equal((await hook({ ...e, webhookId: 'w0', timestamp: '2026-01-01T00:00:00.000Z' })).status, 200); assert.ok(await store.get('installs', 'co:W1'), 'an old message must not undo a newer install');
  assert.equal((await hook(e)).status, 200); assert.equal(await store.get('migrations', 'mW'), null); assert.equal(await store.get('installs', 'co:W1'), null);
  assert.equal(seen.filter((x) => x.path.endsWith('/Kid_1234567890ab')).length, 1, 'the key is cached');
  await store.put('migrations', { _id: 'mW', companyId: 'W1', locationId: 'x' }); await hook(e); assert.ok(await store.get('migrations', 'mW'), 'a repeated message is ignored'); await store.delete('migrations', 'mW');
});
test('public pages work, are filled in and escape settings', async () => {
  for (const p of ['/', '/docs', '/privacy', '/terms', '/app', '/installed', '/paid']) { const r = await fetch(base + p), t = await r.text(); assert.equal(r.status, 200, p); assert.ok(!/\{\{|<script(?! type="module" src=)| style=| on\w+=/.test(t), `${p} has a placeholder or inline code`); }
  const t = await (await fetch(base + '/privacy')).text(); assert.ok(t.includes('Acme &lt;Ltd&gt;') && t.includes('mailto:help@move.example')); assert.ok((await (await fetch(base + '/')).text()).includes('href="/oauth/start"'));
  const ids = new Set(), d = await (await fetch(base + '/docs')).text(); for (const m of d.matchAll(/id="([\w-]+)"/g)) ids.add(m[1]); for (const m of d.matchAll(/href="#([\w-]+)"/g)) assert.ok(ids.has(m[1]), m[1]);
  const h = await (await fetch(base + '/health')).json(); assert.equal(h.ok, true); assert.deepEqual(h.missing, []);
});

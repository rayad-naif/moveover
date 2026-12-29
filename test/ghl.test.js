process.env.ENCRYPTION_KEY = 'b'.repeat(64); process.env.SESSION_SECRET = 's'.repeat(40); process.env.GHL_CLIENT_ID = 'cid'; process.env.GHL_CLIENT_SECRET = 'sec';
import test from 'node:test';
import assert from 'node:assert/strict';
const { ghlFor, saveInstall } = await import('../src/ghl.js');
const { getStore } = await import('../src/store.js');

test('live client: refreshes once, swaps for an account token, and sends documented requests', async () => {
  const store = await getStore(); let refreshes = 0; const seen = [];
  await saveInstall({ companyId: 'co1', userType: 'Company', access_token: 'OLD', refresh_token: 'R1', expires_in: 0 });
  assert.ok(!JSON.stringify(await store.get('installs', 'co:co1')).includes('R1'), 'tokens are encrypted');
  globalThis.fetch = async (url, o) => {
    const u = new URL(url); seen.push({ path: u.pathname, search: u.search, ...o }); let b = {};
    if (u.pathname === '/oauth/token') { refreshes++; await new Promise((r) => setTimeout(r, 50)); assert.equal(o.body.get('refresh_token'), 'R1'); b = { access_token: 'NEW', refresh_token: 'R2', expires_in: 86400 }; }
    else if (u.pathname === '/oauth/location-token') { assert.equal(o.headers.Authorization, 'Bearer NEW'); b = { access_token: 'LOC', expires_in: 86400 }; }
    else { assert.equal(o.headers.Authorization, 'Bearer LOC'); assert.equal(o.headers.Version, 'v4'); if (u.pathname === '/businesses/') b = { buiseness: { id: 'b1' } }; if (u.pathname === '/contacts/upsert') b = { new: true, contact: { id: 'c1' } }; if (u.pathname === '/workflows/') return new Response('{"message":"off"}', { status: 403 }); }
    return new Response(JSON.stringify(b), { status: 200 });
  };
  const g = await ghlFor('co1', 'l1');
  const [b, c] = await Promise.all([g.createBusiness({ name: 'A' }), g.upsertContact({ email: 'a@b.co' })]);
  assert.equal(b.id, 'b1'); assert.equal(c.contact.id, 'c1'); assert.equal(refreshes, 1);
  assert.deepEqual(JSON.parse(seen.find((s) => s.path === '/contacts/upsert').body), { email: 'a@b.co' }, 'v4 refuses a locationId on contacts'); assert.equal(JSON.parse(seen.find((s) => s.path === '/businesses/').body).locationId, 'l1');
  await assert.rejects(g.createWorkflow({ name: 'x' }), (e) => e.status === 403); assert.equal(seen.at(-1).search, '?locationId=l1');
  let tries = 0; globalThis.fetch = async () => { tries++; return new Response('{}', { status: 502 }); };
  await assert.rejects(g.createOpportunity({ name: 'x' }), (e) => e.unknown === true); assert.equal(tries, 1, 'a create with an unknown result is not repeated');
});

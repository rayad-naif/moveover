// A fresh deployment without settings must stay up and say what is missing.
for (const k of ['DEMO_MODE', 'MONGODB_URI', 'ENCRYPTION_KEY', 'SESSION_SECRET', 'GHL_CLIENT_ID', 'GHL_CLIENT_SECRET', 'GHL_SHARED_SECRET', 'APP_URL']) delete process.env[k];
process.env.VERCEL_PROJECT_PRODUCTION_URL = 'x.vercel.app';
import test from 'node:test';
import assert from 'node:assert/strict';
const { app } = await import('../src/app.js'), { config } = await import('../src/config.js');
const srv = app.listen(0), base = `http://localhost:${srv.address().port}`; test.after(() => srv.close());
test('missing settings: pages work, health lists names, the rest answers 503', async () => {
  assert.equal(config.appUrl, 'https://x.vercel.app'); assert.equal((await fetch(base + '/')).status, 200);
  const r = await fetch(base + '/health'), j = await r.json(); assert.equal(r.status, 503); for (const k of ['MONGODB_URI', 'GHL_SHARED_SECRET']) assert.ok(j.missing.join().includes(k));
  for (const p of ['/api/config', '/api/cron', '/oauth/start', '/webhooks/crm']) assert.equal((await fetch(base + p)).status, 503, p);
});

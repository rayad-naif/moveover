import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, configAdvice, configProblems } from './config.js';
import { decryptSso, encrypt, decrypt, newId, readSession, safeEqual, signSession, verifyWebhook } from './crypto.js';
import { getStore } from './store.js';
import { ApiError, request, UserError } from './http.js';
import { ghlFor, listLocations, oauthToken, saveInstall } from './ghl.js';
import { catalog, sourceFor } from './sources/index.js';
import { buildPlan, suggest, TARGETS, validatePlan } from './engine/mapping.js';
import { readTarget } from './engine/setup.js';
import { ACTIVE, start, tick } from './engine/runner.js';
import { report } from './engine/health.js';
import { parseRecipe, recipeText, toWorkflow } from './tools/recipes.js';
import { buildCourse, parseOutline } from './tools/courses.js';
import { fetchPage, rebuild } from './tools/site.js';
import { runDue } from './cron.js';
import { pages } from './pages/index.js';

const problems = configProblems();
if (problems.length) console.error('Missing or invalid settings: ' + problems.join(', '));
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
export const app = express();
app.disable('x-powered-by'); app.set('trust proxy', 1);
app.use((_q, res, next) => {
  // The app runs inside the CRM, whose address differs per white-label agency, so any parent frame is allowed.
  res.set({ 'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors *", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
  next();
});
const h = (fn) => (q, s, n) => Promise.resolve(fn(q, s, n)).catch(n);

app.use(pages);
app.get('/health', h(async (_q, s) => {
  const database = problems.length ? 'not checked' : await getStore().then((x) => x.count('installs', { _id: '-' })).then(() => 'ok', () => 'cannot connect'), ok = !problems.length && database === 'ok';
  s.status(ok ? 200 : 503).set('Cache-Control', 'no-store').json({ ok, demo: config.demo, database, missing: problems, recommended: config.demo ? [] : configAdvice() });
}));
// The public pages work without any settings. Everything else explains what is missing instead of crashing.
app.use(['/api', '/oauth', '/webhooks'], (_q, s, n) => (problems.length ? s.status(503).json({ error: `This app is not set up yet. The /health page lists what is missing.` }) : n()));

app.post('/webhooks/crm', express.raw({ type: '*/*', limit: '1mb' }), h(async (q, s) => {
  if (!(await verifyWebhook(q.body, q.get('x-ghl-signature'), q.get('x-ghl-signature-kid')))) return s.sendStatus(401);
  const e = JSON.parse(q.body.toString()), store = await getStore();
  // Every app's webhooks are signed with the same key, so a valid signature alone does not make it ours.
  if (e.appId !== config.ghl.appId) return s.sendStatus(200);
  if (e.type === 'UNINSTALL' && (e.companyId || e.locationId)) {
    const seen = e.webhookId ? `hook:${e.webhookId}` : null; if (seen && (await store.get('events', seen))) return s.sendStatus(200);
    // A late or repeated message must not wipe an account that has installed the app again since.
    const inst = await store.get('installs', e.locationId ? `loc:${e.locationId}` : `co:${e.companyId}`), sent = Date.parse(e.timestamp || '');
    if (inst?.installedAt && sent < inst.installedAt) return s.sendStatus(200);
    const byLoc = !!e.locationId, f = byLoc ? { locationId: e.locationId } : { companyId: e.companyId };
    for (const m of await store.find('migrations', f)) await wipe(store, m._id);
    await store.delete('installs', byLoc ? `loc:${e.locationId}` : `co:${e.companyId}`);
    if (!byLoc) { await store.deleteMany('installs', f); await store.delete('agencies', e.companyId); }
    if (seen) await store.put('events', { _id: seen, at: new Date() });
  }
  s.sendStatus(200);
}));
async function wipe(store, id) { for (const c of ['idmap', 'errors', 'uploads', 'scratch']) await store.deleteMany(c, { migrationId: id }); await store.delete('migrations', id); }

app.use(express.json({ limit: '4mb' }));
// ---- install (OAuth 2.0, authorization code) ----
const COOKIE = 'mo_state', secure = config.appUrl.startsWith('https:') ? '; Secure' : '';
app.get('/oauth/start', (_q, s) => {
  s.set('Cache-Control', 'no-store');
  let u; try { u = new URL(config.ghl.installUrl); } catch { return s.redirect('/installed?error=link'); }
  const state = newId() + newId(); u.searchParams.set('state', state);
  s.set('Set-Cookie', `${COOKIE}=${signSession({ state }, 1 / 6)}; Path=/oauth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`).redirect(u.href);
});
app.get('/oauth/callback', h(async (q, s) => {
  s.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Set-Cookie': `${COOKIE}=; Path=/oauth; HttpOnly; SameSite=Lax; Max-Age=0${secure}` });
  const fail = (why) => s.redirect(`/installed?error=${why}`);
  if (q.query.error) return fail(q.query.error === 'access_denied' ? 'denied' : 'failed');
  // Installs that start on our site carry a state we can check. Installs that start in the marketplace never do. Those are
  // safe to accept: the code decides which agency is saved, and this step signs nobody in.
  if (q.query.state) {
    const raw = (q.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1), saved = readSession(raw)?.state;
    if (!saved || !safeEqual(String(q.query.state), saved)) return fail('state');
  }
  if (!q.query.code) return fail('failed');
  try { await saveInstall(await oauthToken({ grant_type: 'authorization_code', code: String(q.query.code), redirect_uri: `${config.appUrl}/oauth/callback` })); } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    console.error('install failed', e.status, e.message); return fail(e.status === 400 ? 'expired' : e.status === 401 ? 'client' : 'failed');
  }
  s.redirect('/installed');
}));
app.all('/api/cron', h(async (q, s) => {
  if (!config.cronSecret || !safeEqual(q.get('authorization') || '', `Bearer ${config.cronSecret}`)) return s.sendStatus(401);
  s.json(await runDue());
}));

const api = express.Router(); app.use('/api', api);
api.get('/config', (_q, s) => s.json({ appName: config.appName, demo: config.demo, support: config.supportEmail, installUrl: config.ghl.installUrl && '/oauth/start' }));
api.post('/session', h(async (q, s) => {
  let u;
  if (config.demo) u = q.body.as === 'client' ? { companyId: 'demo_company', type: 'account', role: 'admin', activeLocation: 'loc_sunset', userName: 'Client user' } : { companyId: 'demo_company', type: 'agency', role: 'admin', userName: 'Dana Whitfield' };
  else try { u = decryptSso(String(q.body.payload || ''), config.ghl.sharedSecret); } catch { throw new UserError('Open this app from inside your CRM.', 401); }
  if (!u.companyId || (u.type !== 'agency' && !u.activeLocation)) throw new UserError('Open this app from inside an account.', 401);
  s.json({ token: signSession({ c: u.companyId, l: u.activeLocation || null, company: u.type === 'agency', admin: u.role === 'admin', name: u.userName || '' }) });
}));

api.use((q, _s, n) => {
  q.user = readSession((q.get('authorization') || '').replace(/^Bearer /, ''));
  if (!q.user?.c) return n(new UserError('Your session ended. Reload the page.', 401));
  if (!q.user.admin && q.method !== 'GET') return n(new UserError('Only account admins can do this.', 403));
  n();
});
const companyOf = async (c) => (await (await getStore()).get('agencies', c)) || { _id: c, brand: {}, price: 0, currency: 'usd' };
const companyOnly = (q, _s, n) => n(q.user.company ? undefined : new UserError('Only the company can do this.', 403));

api.get('/me', h(async (q, s) => {
  const a = await companyOf(q.user.c);
  s.json({ name: q.user.name, company: q.user.company, admin: q.user.admin, location: q.user.l, brand: a.brand, price: a.stripe ? a.price : 0, currency: a.currency, sources: catalog, targets: Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [k, v.map(([key, label]) => ({ key, label }))])) });
}));
api.get('/locations', companyOnly, h(async (q, s) => s.json(await listLocations(q.user.c))));
api.get('/company', companyOnly, h(async (q, s) => { const a = await companyOf(q.user.c); s.json({ brand: a.brand, price: a.price, currency: a.currency, stripe: !!a.stripe }); }));
api.put('/company', companyOnly, h(async (q, s) => {
  const a = await companyOf(q.user.c), b = q.body, brand = b.brand || {};
  if (brand.color && !/^#[0-9a-f]{6}$/i.test(brand.color)) throw new UserError('Use a colour like #1f4fd8.');
  if (brand.logo && !/^https:\/\/\S+$/.test(brand.logo)) throw new UserError('The logo must be an https:// address.');
  const price = Number(b.price || 0); if (!(price >= 0 && price <= 100000)) throw new UserError('Enter a valid price.');
  if (!/^[a-z]{3}$/i.test(b.currency || 'usd')) throw new UserError('Use a three-letter currency code, such as usd.');
  Object.assign(a, { brand: { name: String(brand.name || '').slice(0, 60), logo: brand.logo || '', color: brand.color || '' }, price, currency: (b.currency || 'usd').toLowerCase() });
  if (b.removeStripe) delete a.stripe;
  else if (b.stripeKey) {
    if (!/^(sk|rk)_(live|test)_\w+$/.test(b.stripeKey)) throw new UserError('That does not look like a Stripe secret or restricted key.');
    if (!config.demo) await stripe(b.stripeKey, 'GET', '/checkout/sessions?limit=1');
    a.stripe = encrypt(b.stripeKey);
  }
  if (price && !a.stripe) throw new UserError('Add your Stripe key to charge clients.');
  await (await getStore()).put('agencies', a); s.json({ ok: true });
}));
const stripe = (key, method, p, form) => request('https://api.stripe.com/v1' + p, { method, form, headers: { Authorization: `Bearer ${key}` }, label: 'Stripe' });

const M = express.Router({ mergeParams: true });
api.get('/migrations', h(async (q, s) => {
  const f = { companyId: q.user.c, ...(!q.user.company && { locationId: q.user.l }) };
  s.json((await (await getStore()).find('migrations', f, { sort: 'createdAt', desc: true, limit: 200 })).map((m) => ({ id: m._id, source: m.source, locationId: m.locationId, locationName: m.locationName, account: m.account, status: m.status, createdAt: m.createdAt, run: m.run && { mode: m.run.mode, steps: m.run.steps.map((x) => ({ read: x.read, total: x.total, done: x.done })) } })));
}));
api.post('/migrations', h(async (q, s) => {
  const { source } = q.body; if (!Object.hasOwn(catalog, source)) throw new UserError('Choose where you are moving from.');
  const locationId = q.user.company ? String(q.body.locationId || q.user.l || '') : q.user.l;
  let locationName = '';
  if (q.user.company) { const l = (await listLocations(q.user.c).catch((e) => { if (locationId === q.user.l) return []; throw e; })).find((x) => x.id === locationId); if (!l && locationId !== q.user.l) throw new UserError('Choose an account to move into.'); locationName = l?.name || ''; }
  if (!locationId) throw new UserError('Choose an account to move into.');
  const m = { _id: newId(), companyId: q.user.c, locationId, locationName, source, sourceName: catalog[source].name.replace(/ files.*/, ''), status: 'new', createdAt: new Date().toISOString(), paid: false, history: [], workflows: [] };
  await (await getStore()).put('migrations', m); s.json({ id: m._id });
}));
api.use('/migrations/:id', h(async (q, _s, n) => {
  const m = await (await getStore()).get('migrations', q.params.id);
  if (!m || m.companyId !== q.user.c || (!q.user.company && m.locationId !== q.user.l)) throw new UserError('Migration not found.', 404);
  q.mig = m; n();
}), M);
const idle = (q, _s, n) => n(ACTIVE.includes(q.mig.status) ? new UserError('Pause the current run first.', 409) : undefined);

M.get('/', h(async (q, s) => {
  const { creds, resources, lease, ...m } = q.mig; const store = await getStore();
  s.json({ ...m, id: m._id, connected: !!creds || !!m.account, log: resources?.log || [], setupDone: !!resources, errorCount: await store.count('errors', { migrationId: m._id, level: 'error' }), needsPayment: await owes(q) });
}));
M.get('/status', (q, s) => s.json({ status: q.mig.status, run: q.mig.run, control: q.mig.control || null }));
M.delete('/', idle, h(async (q, s) => { await wipe(await getStore(), q.mig._id); s.json({ ok: true }); }));

M.post('/upload', idle, h(async (q, s) => {
  const { object, headers, rows, part, last } = q.body, store = await getStore(), id = q.mig._id;
  if (catalog[q.mig.source].kind !== 'files') throw new UserError('This source connects by API.');
  if (!['contacts', 'companies', 'deals', 'notes', 'tasks'].includes(object) || (q.mig.source === 'skool' && object !== 'contacts')) throw new UserError('Unknown file type.');
  if (!Array.isArray(headers) || !headers.length || headers.length > 300 || !Array.isArray(rows) || rows.length > 500 || !Number.isInteger(part) || part < 0 || part > 1000) throw new UserError('That file could not be read.');
  if (part === 0) { await store.deleteMany('uploads', { migrationId: id, object }); await store.patch('migrations', id, { [`files.${object}`]: undefined }); }
  const docs = []; for (let i = 0; i < rows.length; i += 50) { const k = part * 10 + i / 50; docs.push({ _id: `${id}:${object}:${k}`, migrationId: id, object, n: k, headers: headers.map(String), rows: rows.slice(i, i + 50).map((r) => headers.map((_, j) => String(r[j] ?? '').slice(0, 20000))) }); }
  await store.putMany('uploads', docs);
  if (last) await store.patch('migrations', id, { [`files.${object}`]: { name: String(q.body.name || '').slice(0, 120), rows: part * 500 + rows.length } });
  s.json({ ok: true });
}));

M.post('/connect', idle, h(async (q, s) => {
  const spec = catalog[q.mig.source], creds = {};
  for (const f of spec.fields) { creds[f.key] = String(q.body[f.key] || '').trim().slice(0, 4000); if (!creds[f.key] && !config.demo) throw new UserError(`${f.label} is required.`); }
  await (await sourceFor(q.mig, creds)).connect();
  const m = { ...q.mig, creds: encrypt(creds) }; s.json(await discover(m, q));
}));
M.post('/refresh', idle, h(async (q, s) => { if (!q.mig.creds) throw new UserError('Connect the source first.'); s.json(await discover(q.mig, q)); }));

async function discover(m, q) {
  const store = await getStore(), src = await sourceFor(m, decrypt(m.creds));
  const [{ account }, schema, target] = await Promise.all([src.connect(), src.discover(), readTarget(m.companyId, m.locationId)]);
  if (!schema.objects.length) throw new UserError('Nothing to import was found. Check the permissions of the key you used.');
  const fresh = buildPlan(m, schema, target), plan = m.plan ? mergePlan(m.plan, fresh) : fresh;
  await store.patch('migrations', m._id, { creds: m.creds, account, schema, target, plan, status: m.lastFull ? 'done' : 'draft', locationName: m.locationName || target.name });
  return { ok: true, id: q.mig._id };
}
/** After a refresh, keep every choice the user made and add suggestions only for what is new. */
function mergePlan(old, fresh) {
  for (const [k, o] of Object.entries(fresh.objects)) { const was = old.objects[k]; if (!was) continue; const by = new Map(was.fields.map((f) => [f.from, f])); fresh.objects[k] = { ...was, fields: o.fields.map((f) => by.get(f.from) || (was.target === o.target ? f : { ...f, to: 'skip' })) }; }
  for (const [k, p] of Object.entries(fresh.pipelines)) if (old.pipelines[k]) fresh.pipelines[k] = { to: old.pipelines[k].to, stages: { ...p.stages, ...old.pipelines[k].stages } };
  fresh.owners = { ...fresh.owners, ...old.owners }; fresh.options = old.options; return fresh;
}

M.post('/suggest', h(async (q, s) => {
  const o = q.mig.schema?.objects.find((x) => x.key === q.body.object), t = q.body.target; if (!o || !Object.hasOwn(TARGETS, t)) throw new UserError('Unknown object.');
  const model = { contacts: 'contact', opportunities: 'opportunity' }[t]; s.json(suggest(o, t, model ? q.mig.target.fields.filter((f) => f.model === model) : []));
}));
M.put('/plan', idle, h(async (q, s) => {
  const { schema, target } = q.mig; if (!schema) throw new UserError('Connect the source first.');
  const b = q.body, plan = { objects: {}, pipelines: {}, owners: {}, options: {} };
  for (const o of schema.objects) {
    const i = b.objects?.[o.key] || {}, natural = q.mig.plan.objects[o.key].target, t = o.flexible && Object.hasOwn(TARGETS, i.target) ? i.target : natural;
    const by = new Map((i.fields || []).map((f) => [f.from, f])), std = new Set(TARGETS[t].map(([k]) => `std:${k}`)), cf = new Set(target.fields.map((f) => `cf:${f.id}`));
    plan.objects[o.key] = { enabled: !!i.enabled, target: t, fields: o.fields.map((f) => { const m = by.get(f.key) || {}; const ok = m.to === 'skip' || (m.to === 'new' && t !== 'companies') || std.has(m.to) || cf.has(m.to); return { from: f.key, to: ok ? m.to : 'skip', confidence: Number(m.confidence) || 0, why: String(m.why || '').slice(0, 80) }; }) };
  }
  for (const p of schema.pipelines) { const i = b.pipelines?.[p.id] || {}, hit = target.pipelines.find((x) => x.id === i.to); plan.pipelines[p.id] = { to: hit ? hit.id : i.to === 'skip' ? 'skip' : 'new', stages: Object.fromEntries(p.stages.map((x) => [x.id, hit?.stages.some((y) => y.id === i.stages?.[x.id]) ? i.stages[x.id] : ''])) }; }
  for (const o of schema.owners) plan.owners[o.id] = target.users.some((u) => u.id === b.owners?.[o.id]) ? b.owners[o.id] : '';
  const x = b.options || {}; plan.options = { tag: String(x.tag || '').trim().slice(0, 60), dateOrder: x.dateOrder === 'dmy' ? 'dmy' : 'mdy', existing: x.existing === 'keep' ? 'keep' : 'update', country: /^[a-z]{2}$/i.test(x.country || '') ? x.country.toUpperCase() : '' };
  // Forget resolved ids whose mapping changed. Things we created stay, so they are never created twice.
  const res = q.mig.resources;
  if (res) {
    for (const [k, v] of Object.entries(res.fields)) { const i = k.indexOf('|'); if (!v.made || plan.objects[k.slice(0, i)]?.fields.find((f) => f.from === k.slice(i + 1))?.to !== 'new') delete res.fields[k]; }
    for (const [k, v] of Object.entries(res.pipelines)) if (!v.made || plan.pipelines[k]?.to !== 'new') delete res.pipelines[k];
  }
  await (await getStore()).patch('migrations', q.mig._id, { plan, ...(res && { resources: res }) });
  s.json({ plan, ...validatePlan(plan, schema, target) });
}));
M.get('/check', (q, s) => s.json(q.mig.plan ? validatePlan(q.mig.plan, q.mig.schema, q.mig.target) : { problems: ['Connect the source first.'], warnings: [] }));

async function owes(q) { if (q.user.company || q.mig.paid) return false; const a = await companyOf(q.user.c); return !!(a.stripe && a.price > 0); }
M.post('/run', h(async (q, s) => {
  const { mode } = q.body; if (!['scan', 'test', 'full', 'sync', 'retry', 'rollback'].includes(mode)) throw new UserError('Unknown action.');
  if (!q.mig.schema) throw new UserError('Connect the source first.');
  if (!['scan', 'rollback'].includes(mode)) { const v = validatePlan(q.mig.plan, q.mig.schema, q.mig.target); if (v.problems.length) throw new UserError(v.problems.join(' ')); }
  if (['full', 'sync', 'retry'].includes(mode) && (await owes(q))) throw new UserError('Payment is needed before the full import.', 402);
  if (mode === 'sync' && (!q.mig.lastFull || catalog[q.mig.source].kind === 'files')) throw new UserError('Run a full import first. File imports are updated by uploading a new file.');
  if (mode === 'rollback' && q.body.confirm !== 'UNDO') throw new UserError('Type UNDO to confirm.');
  s.json(await start(q.mig, mode, { since: mode === 'sync' ? q.mig.lastFull : null }));
}));
M.post('/tick', h(async (q, s) => { const worked = await tick(q.mig._id); const m = await (await getStore()).get('migrations', q.mig._id); s.json({ worked, status: m.status }); }));
M.post('/pause', h(async (q, s) => { if (ACTIVE.includes(q.mig.status)) await (await getStore()).patch('migrations', q.mig._id, { control: 'pause' }); s.json({ ok: true }); }));
M.post('/resume', h(async (q, s) => {
  if (q.mig.status !== 'paused' || !q.mig.run) throw new UserError('Nothing is paused.');
  if (['full', 'sync', 'retry'].includes(q.mig.run.mode) && (await owes(q))) throw new UserError('Payment is needed before the full import.', 402);
  await (await getStore()).patch('migrations', q.mig._id, { status: q.mig.run.mode === 'rollback' ? 'rolling_back' : 'running', control: null, 'run.error': null }); s.json({ ok: true });
}));
M.post('/sync', h(async (q, s) => {
  if (catalog[q.mig.source].kind === 'files') throw new UserError('File imports cannot be synced automatically.');
  if (q.body.enabled && !q.mig.lastFull) throw new UserError('Run a full import first.');
  if (q.body.enabled && (await owes(q))) throw new UserError('Payment is needed first.', 402);
  const hours = [1, 6, 24].includes(q.body.hours) ? q.body.hours : 24;
  await (await getStore()).patch('migrations', q.mig._id, { sync: { enabled: !!q.body.enabled, hours, nextAt: Date.now() + hours * 3600e3 } }); s.json({ ok: true });
}));

M.get('/errors', h(async (q, s) => s.json((await (await getStore()).find('errors', { migrationId: q.mig._id, ...(q.query.level && { level: String(q.query.level) }) }, { limit: 200 })).map(({ record, ...e }) => e))));
M.get('/errors.csv', h(async (q, s) => {
  const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
  const rows = await (await getStore()).find('errors', { migrationId: q.mig._id }, { limit: 50000 });
  s.type('text/csv').send([['Type', 'Object', 'Record', 'Source ID', 'Reason', 'Time'], ...rows.map((e) => [e.level, e.objectLabel, e.label, e.sourceId, e.message, e.at])].map((r) => r.map(cell).join(',')).join('\r\n'));
}));
// "Unknown" means a create timed out. Only the user can say whether the record exists, so clearing it is their decision.
M.post('/errors/recheck', idle, h(async (q, s) => {
  const store = await getStore(), list = await store.find('errors', { migrationId: q.mig._id, unknown: true });
  for (const e of list) { const d = await store.get('idmap', e._id); if (d?.result === 'pending') await store.delete('idmap', e._id); await store.patch('errors', e._id, { unknown: false, state: 'open' }); }
  s.json({ cleared: list.length });
}));
M.get('/report', h(async (q, s) => s.json(q.mig.plan ? await report(await getStore(), q.mig, await ghlFor(q.mig.companyId, q.mig.locationId)) : { rows: [], stages: [], checks: [] })));

M.post('/checkout', h(async (q, s) => {
  const a = await companyOf(q.user.c); if (!(await owes(q))) throw new UserError('Nothing to pay.');
  if (config.demo) { await (await getStore()).patch('migrations', q.mig._id, { paid: true }); return s.json({ paid: true }); }
  const zero = ['jpy', 'krw', 'vnd', 'clp', 'xaf', 'xof', 'pyg', 'ugx', 'rwf', 'bif', 'djf', 'gnf', 'kmf', 'mga', 'vuv', 'xpf'].includes(a.currency);
  const c = await stripe(decrypt(a.stripe), 'POST', '/checkout/sessions', { mode: 'payment', success_url: `${config.appUrl}/paid`, cancel_url: `${config.appUrl}/paid?cancelled=1`, client_reference_id: q.mig._id, 'metadata[migration]': q.mig._id, 'line_items[0][quantity]': 1, 'line_items[0][price_data][currency]': a.currency, 'line_items[0][price_data][unit_amount]': Math.round(a.price * (zero ? 1 : 100)), 'line_items[0][price_data][product_data][name]': `${q.mig.sourceName} migration` });
  await (await getStore()).patch('migrations', q.mig._id, { checkout: c.id }); s.json({ url: c.url });
}));
M.post('/checkout/verify', h(async (q, s) => {
  if (q.mig.paid || !q.mig.checkout) return s.json({ paid: !!q.mig.paid });
  const a = await companyOf(q.user.c); if (!a.stripe) return s.json({ paid: false });
  const c = await stripe(decrypt(a.stripe), 'GET', `/checkout/sessions/${encodeURIComponent(q.mig.checkout)}`), paid = c.payment_status === 'paid' && c.client_reference_id === q.mig._id;
  if (paid) await (await getStore()).patch('migrations', q.mig._id, { paid: true }); s.json({ paid });
}));

M.get('/automations', (q, s) => s.json({ found: (q.mig.schema?.automations || []).map((a) => ({ id: a.id, name: a.name, active: a.active, text: recipeText(a.steps) })), built: q.mig.workflows || [] }));
M.post('/automations', h(async (q, s) => {
  const name = String(q.body.name || '').trim().slice(0, 120); if (!name) throw new UserError('Give the workflow a name.');
  const { definition, todo } = toWorkflow(name, parseRecipe(q.body.text || ''));
  if (q.body.preview) return s.json({ actions: definition.actions.map((a) => a.name), todo });
  if (!definition.actions.length) throw new UserError('None of these steps can be created automatically. Add a Wait, SMS, Tag or Webhook step, or build this one by hand.');
  let r; try { r = await (await ghlFor(q.mig.companyId, q.mig.locationId)).createWorkflow(definition); } catch (e) {
    if (e.status === 403) throw new UserError('The workflow API is off for this account. Turn it on under Settings, Labs, then try again.', 409); throw e;
  }
  const w = { id: r.workflowId, name, todo, warnings: (r.warnings || []).map((x) => x.message), at: new Date().toISOString() };
  await (await getStore()).patch('migrations', q.mig._id, { workflows: [...(q.mig.workflows || []), w] }); s.json(w);
}));

const place = async (q) => { const l = q.user.company ? String(q.body.locationId || q.user.l || '') : q.user.l; if (!l) throw new UserError('Choose an account.'); if (q.user.company && l !== q.user.l && !(await listLocations(q.user.c)).some((x) => x.id === l)) throw new UserError('Choose an account.'); return l; };
api.post('/tools/course', h(async (q, s) => {
  const title = String(q.body.title || '').trim().slice(0, 150), modules = parseOutline(String(q.body.outline || '').slice(0, 500000));
  if (q.body.preview) return s.json({ modules: modules.map((m) => ({ title: m.title, lessons: m.lessons.map((l) => ({ title: l.title, link: l.link })) })) });
  if (!title) throw new UserError('Give the course a name.');
  const store = await getStore(), locationId = await place(q), id = q.body.id ? String(q.body.id) : newId();
  let d = await store.get('courses', id); if (d && (d.companyId !== q.user.c || d.locationId !== locationId)) throw new UserError('Course not found.', 404);
  if (!d) { d = { _id: id, companyId: q.user.c, locationId, title, outline: String(q.body.outline), state: { product: null, cats: {}, lessons: {} } }; await store.put('courses', d); }
  // The saved outline is used on resume, so an edit half-way cannot shift lessons into the wrong place.
  const saved = parseOutline(d.outline), done = await buildCourse(await ghlFor(q.user.c, locationId), d.title, saved, d.state, () => store.patch('courses', id, { state: d.state }), Date.now() + 30000);
  s.json({ id, done, lessons: Object.keys(d.state.lessons).length, total: saved.reduce((n, m) => n + m.lessons.length, 0) });
}));
api.post('/tools/site', h(async (q, s) => { if (!q.body.owner) throw new UserError('Confirm that you have permission to copy this website.'); const p = await fetchPage(String(q.body.url || '')); s.json(rebuild(p.url, p.html)); }));
api.use((_q, _s, n) => n(new UserError('Not found.', 404)));

app.use(express.static(pub, { extensions: ['html'] }));
app.use((e, _q, s, _n) => {
  const known = e instanceof UserError || e instanceof ApiError;
  if (!known && !(e.status >= 400 && e.status < 500)) console.error(e);
  // A 401 from another service is not a problem with this app's own session.
  const status = e instanceof ApiError ? 502 : e.status || 500;
  s.status(status).json({ error: known ? e.message : status < 500 ? 'That request could not be read.' : 'Something went wrong. Try again.' });
});

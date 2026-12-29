import { getStore } from '../store.js';
import { config } from '../config.js';
import { decrypt, encrypt, hash, newId } from '../crypto.js';
import { ghlFor } from '../ghl.js';
import { sourceFor } from '../sources/index.js';
import { pool, UserError } from '../http.js';
import { convert, dateTime, text, truthy } from './transform.js';
import { setup } from './setup.js';
import { scanPage, scanSummary } from './health.js';

export const ORDER = ['companies', 'contacts', 'opportunities', 'object', 'notes', 'tasks'];
export const ACTIVE = ['running', 'rolling_back'];
const PAGE = 50, TEST = 50, SCAN_CAP = 5000;
const zero = () => ({ read: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 });

/** Queue a run. The work itself happens in tick(). */
export async function start(mig, mode, { since } = {}) {
  const store = await getStore();
  if (ACTIVE.includes(mig.status)) throw new UserError('This migration is already running.', 409);
  if (mode !== 'scan' && mode !== 'rollback' && !mig.plan) throw new UserError('Finish the mapping first.');
  const objects = mig.schema.objects.map((o) => ({ ...o, target: mode === 'scan' ? { contacts: 'contacts', companies: 'companies', deals: 'opportunities' }[o.role] : mig.plan?.objects[o.key]?.enabled && mig.plan.objects[o.key].target })).filter((o) => o.target);
  objects.sort((a, b) => ORDER.indexOf(a.target) - ORDER.indexOf(b.target));
  const run = { id: newId(), mode, since: since || null, startedAt: new Date().toISOString(), finishedAt: null, setup: ['scan', 'rollback'].includes(mode), error: null, steps: mode === 'rollback' ? [] : objects.map((o) => ({ object: o.key, label: o.label, target: o.target, total: mode === 'test' ? Math.min(TEST, o.count ?? TEST) : o.count ?? null, cursor: null, done: false, ...zero() })) };
  if (mode === 'rollback') run.total = await store.count('idmap', { migrationId: mig._id, created: true });
  await store.deleteMany('scratch', { migrationId: mig._id });
  if (mode === 'retry') for (const e of await store.find('errors', { migrationId: mig._id, state: 'retried' })) await store.patch('errors', e._id, { state: 'open' });
  await store.patch('migrations', mig._id, { run, control: null, status: mode === 'rollback' ? 'rolling_back' : 'running', ...(mode === 'scan' && { health: null }) });
  return run;
}

/** Do as much work as fits in the time budget. Safe to call from many places: a lease lets only one worker in. */
export async function tick(id, budget = config.tickMs) {
  const store = await getStore(), me = newId(), end = Date.now() + budget;
  if (!(await store.lease('migrations', id, me, budget + 60000))) return false;
  try {
    let mig = await store.get('migrations', id);
    if (!ACTIVE.includes(mig.status)) return false;
    const ctx = await context(store, mig);
    try {
      if (!mig.run.setup) { await setup(ctx); mig.run.setup = true; await store.patch('migrations', id, { 'run.setup': true, resources: ctx.resources }); }
      let more = true;
      while (more && Date.now() < end) {
        const now = await store.get('migrations', id);
        if (now?.control === 'pause') { await store.patch('migrations', id, { status: 'paused', control: null }); return true; }
        if (!now) return false;
        more = await (mig.run.mode === 'rollback' ? rollbackPage(ctx) : mig.run.mode === 'retry' ? retryPage(ctx) : nextPage(ctx));
      }
      if (!more) await finish(ctx);
    } catch (e) {
      // A page that fails as a whole (lost connection, revoked key) stops the run. The cursor is kept, so Resume continues from here.
      await store.patch('migrations', id, { status: 'paused', 'run.error': e.message.slice(0, 400) });
      if (!e.status && !(e instanceof UserError)) console.error('run failed', id, e);
    }
    return true;
  } finally { await store.unlease('migrations', id, me); }
}

async function context(store, mig) {
  const resources = mig.resources || { fields: {}, pipelines: {}, objects: {}, businesses: null, log: [] };
  return {
    store, mig, resources, plan: mig.plan, schema: mig.schema, options: mig.plan?.options || {},
    ghl: await ghlFor(mig.companyId, mig.locationId), source: await sourceFor(mig, mig.creds ? decrypt(mig.creds) : {}),
    save: () => store.patch('migrations', mig._id, { resources }),
  };
}

async function finish({ store, mig }) {
  const now = new Date().toISOString(), { mode } = mig.run;
  const set = { 'run.finishedAt': now, status: { scan: mig.lastFull ? 'done' : 'draft', test: 'tested', rollback: 'rolled_back' }[mode] || 'done' };
  if (mode === 'full' || mode === 'sync') set.lastFull = mig.run.startedAt; // the next sync picks up everything changed since this run began
  if (mode === 'rollback') { await store.deleteMany('idmap', { migrationId: mig._id }); await store.deleteMany('errors', { migrationId: mig._id }); Object.assign(set, { lastFull: null, 'sync.enabled': false }); }
  if (mode === 'scan') set.health = await scanSummary(store, mig);
  await store.patch('migrations', mig._id, set);
  await store.deleteMany('scratch', { migrationId: mig._id });
  const history = [...(mig.history || []), { mode, at: now, startedAt: mig.run.startedAt, ...mig.run.steps.reduce((a, s) => { for (const k of Object.keys(a)) a[k] += s[k]; return a; }, zero()), ...(mode === 'rollback' && { removed: mig.run.removed || 0 }) }].slice(-30);
  await store.patch('migrations', mig._id, { history });
}

async function nextPage(ctx) {
  const { mig, store, plan, schema } = ctx, { run } = mig;
  const i = run.steps.findIndex((s) => !s.done); if (i < 0) return false;
  const step = run.steps[i], object = schema.objects.find((o) => o.key === step.object), scan = run.mode === 'scan';
  const relations = plan ? Object.fromEntries(Object.entries(plan.objects).filter(([, p]) => p.enabled).map(([k, p]) => [k, p.target])) : {};
  const fields = scan ? object.fields.slice(0, 250).map((f) => f.key) : plan.objects[object.key].fields.filter((f) => f.to !== 'skip').map((f) => f.from);
  let { records, next } = await ctx.source.page(object, { cursor: step.cursor, fields, limit: scan ? 100 : PAGE, since: run.since, relations });
  if (run.mode === 'test') { records = records.slice(0, TEST); next = null; }
  if (scan) { await scanPage(store, mig, object, records); if (step.read + records.length >= SCAN_CAP) next = null; step.read += records.length; } else {
    const c = await importRecords(ctx, object, records);
    for (const k of Object.keys(c)) step[k] += c[k];
  }
  step.cursor = next; step.done = !next;
  await store.patch('migrations', mig._id, { [`run.steps.${i}`]: undefinedless(step), 'run.beat': new Date().toISOString() });
  return true;
}
const undefinedless = (o) => JSON.parse(JSON.stringify(o));

async function retryPage(ctx) {
  const { store, mig, schema } = ctx, { run } = mig;
  const batch = (await store.find('errors', { migrationId: mig._id, state: 'open', level: 'error', unknown: false }, { limit: PAGE })).filter((e) => e.record);
  if (!batch.length) return false;
  await pool(batch, 10, (e) => store.patch('errors', e._id, { state: 'retried' }));
  for (const o of schema.objects) {
    const i = run.steps.findIndex((s) => s.object === o.key), mine = batch.filter((e) => e.object === o.key).map((e) => decrypt(e.record));
    if (i < 0 || !mine.length) continue;
    const c = await importRecords(ctx, o, mine); for (const k of Object.keys(c)) run.steps[i][k] += c[k];
    await store.patch('migrations', mig._id, { [`run.steps.${i}`]: undefinedless(run.steps[i]) });
  }
  return true;
}

async function rollbackPage(ctx) {
  const { store, mig, ghl, resources } = ctx;
  for (const target of [...ORDER].reverse()) {
    const batch = await store.find('idmap', { migrationId: mig._id, target, created: true }, { limit: 40 });
    if (!batch.length) continue;
    await pool(batch, 6, async (m) => {
      try { await ghl.remove(target, m.ghlId, { contactId: m.contactId, key: resources.objects[m.object]?.key }); await store.delete('idmap', m._id); mig.run.removed = (mig.run.removed || 0) + 1; } catch (e) {
        if (!e.status || e.status === 401 || e.status === 403) throw e;
        mig.run.stuck = (mig.run.stuck || 0) + 1; await store.patch('idmap', m._id, { created: 'stuck' });
      }
    });
    await store.patch('migrations', mig._id, { 'run.removed': mig.run.removed || 0, 'run.stuck': mig.run.stuck || 0 });
    return true;
  }
  return false;
}

// ---- importing one page of records ----

export async function importRecords(ctx, object, records) {
  const { store, mig, plan } = ctx, p = plan.objects[object.key], c = { ...zero(), read: records.length };
  const key = (o, id) => `${mig._id}:${o}:${id}`;
  const byTarget = (t) => Object.entries(plan.objects).filter(([, x]) => x.enabled && x.target === t).map(([k]) => k);
  const contactKeys = byTarget('contacts'), companyKeys = byTarget('companies'), dealKeys = byTarget('opportunities');
  const ids = new Set();
  for (const r of records) {
    ids.add(key(object.key, r.id));
    for (const x of r.contacts || []) contactKeys.forEach((k) => ids.add(key(k, x)));
    for (const x of r.companies || []) companyKeys.forEach((k) => ids.add(key(k, x)));
    for (const x of r.deals || []) dealKeys.forEach((k) => ids.add(key(k, x)));
  }
  const map = new Map((await store.getMany('idmap', [...ids])).map((d) => [d._id, d]));
  const look = (keys, list) => { for (const x of list || []) for (const k of keys) { const h = map.get(key(k, x)); if (h?.ghlId) return h; } };
  const links = new Map();
  const w = {
    ...ctx, p, object, links,
    contact: (r) => look(contactKeys, r.contacts)?.ghlId || look(dealKeys, r.deals)?.contactId || null,
    company: (r) => look(companyKeys, r.companies),
  };
  // Two source records with the same email must not race each other, so they run one after the other.
  const groups = new Map();
  for (const r of records) { const g = p.target === 'contacts' ? contactKey(w, r) || r.id : r.id; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
  await pool([...groups.values()], 6, async (group) => {
    for (const r of group) {
      const id = key(object.key, r.id), prev = map.get(id);
      try {
        if (prev?.result === 'pending') throw Object.assign(new Error('The connection dropped while this was being created. Check whether it exists before importing it again.'), { unknown: true });
        const out = await WRITERS[p.target](w, r, prev, () => store.put('idmap', { _id: id, migrationId: mig._id, object: object.key, target: p.target, result: 'pending', created: false }));
        c[out.result]++;
        if (out.ghlId && out.result !== 'unchanged') {
          const doc = { _id: id, migrationId: mig._id, object: object.key, target: p.target, sourceId: r.id, ghlId: out.ghlId, contactId: out.contactId || null, created: prev?.created ?? out.result === 'created', result: 'ok', hash: out.hash, ...(out.value !== undefined && { value: out.value, stage: out.stage, status: out.status }) };
          await store.put('idmap', doc); map.set(id, doc);
        }
        if (out.warn) await issue(w, r, out.warn, 'warn'); else if (out.result !== 'skipped') await store.delete('errors', id);
        else if (run(mig) !== 'test' && out.why) await issue(w, r, out.why, 'skipped');
      } catch (e) {
        if (!e.unknown && !prev?.ghlId) await store.delete('idmap', id);
        if ([401, 403, 429].includes(e.status) || (!e.status && !e.unknown && !e.record)) throw e; // a broken connection or a bug, not a bad record
        c.failed++; await issue(w, r, e.message, 'error', !!e.unknown);
      }
    }
  });
  if (p.target === 'contacts') await pool([...links], 4, ([biz, list]) => ctx.ghl.linkBusiness(biz, list).catch((e) => { if (e.status === 401) throw e; ctx.resources.log.length < 50 && ctx.resources.log.push(`Contacts could not be linked to a company: ${e.message}`); }));
  return c;
}
const run = (mig) => mig.run?.mode;
const bad = (m) => Object.assign(new Error(m), { record: true });
const labelOf = (r) => { const f = r.fields || {}; return String(r.title || f.dealname || f.Name || f.name || f.title || [f.firstname || f.FirstName || f.first_name, f.lastname || f.LastName || f.last_name].filter(Boolean).join(' ') || f.email || f.Email || r.id).slice(0, 80); };
const issue = (w, r, message, level, unknown = false) => w.store.put('errors', { _id: `${w.mig._id}:${w.object.key}:${r.id}`, migrationId: w.mig._id, object: w.object.key, objectLabel: w.object.label, sourceId: r.id, label: labelOf(r), message: String(message).slice(0, 400), level, unknown, state: run(w.mig) === 'retry' ? 'retried' : 'open', at: new Date().toISOString(), record: level === 'error' ? encrypt(r) : null });

function contactKey(w, r) {
  const at = (t) => { const m = w.p.fields.find((f) => f.to === 'std:' + t); return m && r.fields[m.from]; };
  return String(at('email') || at('phone') || '').toLowerCase().trim();
}

/** Split a record into built-in values and custom field values, using the approved mapping. */
export function mapped(w, r) {
  const std = {}, custom = [], lost = [], stdTypes = { email: 'email', phone: 'phone', monetaryValue: 'number', forecastProbability: 'number', forecastExpectedCloseDate: 'date', dateOfBirth: 'date', tags: 'multiselect' };
  for (const m of w.p.fields) {
    if (m.to === 'skip') continue;
    const f = w.object.fields.find((x) => x.key === m.from), raw = r.fields[m.from];
    if (m.to.startsWith('std:')) {
      const k = m.to.slice(4), v = k.startsWith('dnd.') ? truthy(raw) || null : convert(raw, f, stdTypes[k] || 'text', w.options.dateOrder);
      if (v !== null && v !== '') std[k] = v;
    } else {
      const t = w.resources.fields[`${w.object.key}|${m.from}`]; if (!t) continue;
      let v = convert(raw, f, f?.type === 'boolean' && t.type === 'text' ? 'boolean' : t.type, w.options.dateOrder);
      if (t.options && v !== null && v !== '') { // the CRM refuses the whole record when one choice is unknown
        const fit = [v].flat().map((x) => t.options.find((o) => o.trim().toLowerCase() === String(x).trim().toLowerCase()) ?? (lost.push(`${f?.label || m.from}: ${x}`), null)).filter((x) => x !== null);
        v = Array.isArray(v) ? fit : fit[0] ?? null;
      }
      if (v !== null && v !== '' && !(Array.isArray(v) && !v.length)) custom.push({ id: t.id, fieldValue: v });
    }
  }
  return { std, custom, ...(lost.length && { warn: `Imported without a value that is not one of the field's choices (${lost.join(', ').slice(0, 200)})` }) };
}
const owner = (w, r) => (r.owner && w.plan.owners[r.owner]) || undefined;
const clean = (o) => JSON.parse(JSON.stringify(o));

const WRITERS = {
  async contacts(w, r, prev, pending) {
    const { std, custom, warn } = mapped(w, r), { tags = [], name, ...rest } = std, dnd = {};
    for (const ch of ['email', 'call', 'sms']) { if (rest['dnd.' + ch]) dnd[ch] = { status: 'active', message: `Opted out in ${w.mig.sourceName}` }; delete rest['dnd.' + ch]; }
    if (name && !rest.firstName && !rest.lastName) { const s = name.split(/\s+/); rest.firstName = s[0]; if (s.length > 1) rest.lastName = s.slice(1).join(' '); }
    if (!rest.email && !rest.phone && !rest.firstName && !rest.lastName) return { result: 'skipped', why: 'No name, email or phone' };
    const company = w.company(r); if (company && !rest.companyName && company.name) rest.companyName = company.name;
    const body = clean({ ...rest, country: country(rest.country) || (w.options.country || undefined), source: rest.source || `${w.mig.sourceName} import`, assignedTo: owner(w, r), ...(custom.length && { customFields: custom }), ...(Object.keys(dnd).length && { dndSettings: dnd }) });
    const allTags = [...new Set([w.options.tag, ...(r.tags || []), ...tags].filter(Boolean).map((t) => String(t).toLowerCase()))];
    const h = hash([body, allTags, company?.ghlId]);
    const link = (id) => { if (company?.ghlId) { if (!w.links.has(company.ghlId)) w.links.set(company.ghlId, []); w.links.get(company.ghlId).push(id); } };
    if (prev?.ghlId) {
      if (prev.hash === h) return { result: 'unchanged', ghlId: prev.ghlId };
      if (w.options.existing === 'update' || prev.created) await w.ghl.updateContact(prev.ghlId, body);
      if (allTags.length) await w.ghl.addTags(prev.ghlId, allTags);
      link(prev.ghlId); return { result: 'updated', ghlId: prev.ghlId, hash: h, warn };
    }
    const reachable = body.email || body.phone; let id, made;
    if (reachable && w.options.existing === 'update') {
      const x = await w.ghl.upsertContact(body); id = x.contact.id; made = x.new;
    } else {
      if (!reachable) await pending();
      try { id = (await w.ghl.createContact(body)).contact.id; made = true; } catch (e) {
        id = e.status === 400 && e.body?.error?.details?.contactId; if (!id) throw e; made = false; // already in the CRM: keep it as it is
      }
    }
    // Tags are added separately, because sending them with an upsert would replace the tags a contact already has.
    if (allTags.length) await w.ghl.addTags(id, allTags);
    link(id); return { result: made ? 'created' : 'updated', ghlId: id, hash: h, warn };
  },

  async companies(w, r, prev, pending) {
    const { std } = mapped(w, r); if (!std.name) return { result: 'skipped', why: 'No company name' };
    const h = hash(std);
    if (prev?.ghlId) { if (prev.hash === h) return { result: 'unchanged', ghlId: prev.ghlId }; await w.ghl.updateBusiness(prev.ghlId, std); return { result: 'updated', ghlId: prev.ghlId, hash: h }; }
    const hit = w.resources.businesses?.find(([n]) => n === std.name.trim().toLowerCase());
    if (hit) { if (w.options.existing === 'update') await w.ghl.updateBusiness(hit[1], std); return { result: 'updated', ghlId: hit[1], hash: h }; }
    await pending(); return { result: 'created', ghlId: (await w.ghl.createBusiness(std)).id, hash: h };
  },

  async opportunities(w, r, prev, pending) {
    const { std, custom, warn } = mapped(w, r), pipe = w.resources.pipelines[r.pipeline];
    if (!std.name) return { result: 'skipped', why: 'No deal name' };
    if (!pipe) { if (w.plan.pipelines[r.pipeline]?.to === 'skip') return { result: 'skipped', why: 'Its pipeline is switched off' }; throw bad(`Its pipeline (${r.pipeline || 'none'}) is not in the mapping. Refresh the source and map it.`); }
    const stage = pipe.stages[r.stage]; if (!stage) throw bad(`Its stage (${r.stage || 'none'}) is not in the mapping. Refresh the source and map it.`);
    const contactId = w.contact(r);
    if (!contactId && r.contacts?.length && run(w.mig) === 'test') return { result: 'skipped' };
    const src = w.schema.pipelines.find((x) => x.id === r.pipeline)?.stages.find((x) => x.id === r.stage)?.status;
    const status = ['won', 'lost', 'open'].includes(r.status) ? r.status : src || 'open';
    const prob = std.forecastProbability; if (prob !== undefined) std.forecastProbability = Math.max(0, Math.min(100, prob > 0 && prob <= 1 && w.mig.source === 'hubspot' ? prob * 100 : prob));
    const body = clean({ ...std, pipelineId: pipe.id, pipelineStageId: stage, status, assignedTo: owner(w, r), ...(custom.length && { customFields: custom }) });
    const h = hash([body, contactId]), info = { hash: h, contactId, value: std.monetaryValue || 0, stage: `${r.pipeline}|${r.stage}`, status };
    if (prev?.ghlId) { if (prev.hash === h) return { result: 'unchanged', ghlId: prev.ghlId }; await w.ghl.updateOpportunity(prev.ghlId, body); return { result: 'updated', ghlId: prev.ghlId, ...info, warn }; }
    await pending();
    const made = await w.ghl.createOpportunity({ ...body, ...(contactId && { contactId }) });
    return { result: 'created', ghlId: made.id, ...info, warn, ...(!contactId && r.contacts?.length && { warn: 'Imported without a contact, because its contact was not imported' }) };
  },

  async object(w, r, prev, pending) {
    const o = w.resources.objects[w.object.key], props = {};
    for (const [from, t] of Object.entries(o.props)) { const f = w.object.fields.find((x) => x.key === from), v = convert(r.fields[from], f, f?.type === 'boolean' ? 'boolean' : t.type, w.options.dateOrder); if (v !== null && v !== '') props[t.prop] = v; }
    if (!Object.keys(props).length) return { result: 'skipped', why: 'Every mapped field is empty' };
    const contactId = w.contact(r), h = hash([props, contactId]);
    if (!contactId && r.contacts?.length && run(w.mig) === 'test') return { result: 'skipped' };
    const link = async (id) => {
      if (!contactId || !o.association || prev?.contactId === contactId) return;
      try { await w.ghl.send('POST', '/associations/relations', { idempotent: true, json: { locationId: w.ghl.locationId, associationId: o.association, firstRecordId: id, secondRecordId: contactId } }); } catch (e) { return `Imported, but not linked to its contact: ${e.message}`; }
    };
    if (prev?.ghlId) {
      if (prev.hash === h) return { result: 'unchanged', ghlId: prev.ghlId };
      await w.ghl.updateRecord(o.key, prev.ghlId, props); const warn = await link(prev.ghlId);
      return { result: 'updated', ghlId: prev.ghlId, hash: h, contactId: warn ? null : contactId, warn };
    }
    await pending(); const made = await w.ghl.createRecord(o.key, props), warn = await link(made.id);
    return { result: 'created', ghlId: made.id, hash: h, contactId: warn ? null : contactId, warn };
  },

  async notes(w, r, prev, pending) {
    if (prev?.ghlId) return { result: 'unchanged', ghlId: prev.ghlId };
    const body = text(r.body); if (!body) return { result: 'skipped', why: 'Empty note' };
    const contactId = w.contact(r); if (!contactId) return { result: 'skipped', why: 'Not attached to an imported contact' };
    const day = dateTime(r.at)?.slice(0, 10);
    await pending(); const n = await w.ghl.createNote(contactId, `[${[w.mig.sourceName, day, r.by].filter(Boolean).join(', ')}]\n${body}`);
    return { result: 'created', ghlId: n.id, contactId, hash: '-' };
  },

  async tasks(w, r, prev, pending) {
    if (prev?.ghlId) return { result: 'unchanged', ghlId: prev.ghlId };
    if (!text(r.title) && !text(r.body)) return { result: 'skipped', why: 'Empty task' };
    const contactId = w.contact(r); if (!contactId) return { result: 'skipped', why: 'Not attached to an imported contact' };
    await pending(); const t = await w.ghl.createTask(contactId, clean({ title: (text(r.title) || text(r.body)).slice(0, 250), body: text(r.body) || undefined, dueDate: dateTime(r.at) || new Date().toISOString(), completed: !!r.done, assignedTo: owner(w, r) }));
    return { result: 'created', ghlId: t.id, contactId, hash: '-' };
  },
};
// The CRM rejects a contact when the country is not one it knows, so anything unclear is left out.
let names;
function country(v) {
  if (!v) return null; const s = String(v).trim(); if (/^[a-z]{2}$/i.test(s)) return s.toUpperCase() === 'UK' ? 'GB' : s.toUpperCase();
  if (!names) { const d = new Intl.DisplayNames(['en'], { type: 'region' }); names = new Map([['usa', 'US'], ['united states of america', 'US'], ['uk', 'GB'], ['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB']]); for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) { const k = String.fromCharCode(a, b); const n = d.of(k); if (n && n !== k && !names.has(n.toLowerCase())) names.set(n.toLowerCase(), k); } }
  return names.get(s.toLowerCase()) || null;
}

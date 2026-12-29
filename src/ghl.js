import { config } from './config.js';
import { encrypt, decrypt } from './crypto.js';
import { getStore } from './store.js';
import { request, sleep, UserError } from './http.js';

const V = { Version: 'v4' };
export const oauthToken = (form) => request(`${config.ghl.api}/oauth/token`, {
  method: 'POST', headers: V, label: 'CRM sign-in',
  form: { client_id: config.ghl.clientId, client_secret: config.ghl.clientSecret, ...form },
});

export async function saveInstall(t) {
  const store = await getStore();
  const id = t.userType === 'Location' || (!t.companyId && t.locationId) ? `loc:${t.locationId}` : `co:${t.companyId}`;
  await store.put('installs', { _id: id, companyId: t.companyId || '', locationId: t.locationId || '', tokens: encrypt({ access: t.access_token, refresh: t.refresh_token }), scope: t.scope || '', installedAt: Date.now(), expiresAt: Date.now() + (t.expires_in - 120) * 1000 });
  locTokens.clear();
  return id;
}

/** Valid access token for an install. Refresh tokens rotate, so only one worker may refresh at a time. */
async function installToken(id) {
  const store = await getStore(); const me = Math.random().toString(36);
  for (let i = 0; i < 20; i++) {
    const doc = await store.get('installs', id);
    if (!doc) return null;
    const t = decrypt(doc.tokens);
    if (doc.expiresAt > Date.now()) return t.access;
    if (await store.lease('installs', id, me, 30000)) {
      try {
        // Another worker may have refreshed between our read and our lease. Its refresh token replaced ours.
        const now = await store.get('installs', id); if (!now) return null;
        if (now.expiresAt > Date.now()) return decrypt(now.tokens).access;
        const refresh = decrypt(now.tokens).refresh;
        const n = await oauthToken({ grant_type: 'refresh_token', refresh_token: refresh, user_type: id.startsWith('loc:') ? 'Location' : 'Company' });
        await store.patch('installs', id, { tokens: encrypt({ access: n.access_token, refresh: n.refresh_token || refresh }), expiresAt: Date.now() + (n.expires_in - 120) * 1000 });
        return n.access_token;
      } catch (e) {
        if (e.status === 400 && /grant|refresh token/i.test(e.message)) throw new UserError('The connection to your CRM has ended. Install the app again from the marketplace. Your migrations are kept.', 409);
        throw e;
      } finally { await store.unlease('installs', id, me); }
    }
    await sleep(500);
  }
  throw new UserError('The CRM connection is busy. Try again in a moment.', 503);
}

const locTokens = new Map();
async function locationToken(companyId, locationId) {
  const direct = await installToken(`loc:${locationId}`);
  if (direct) return direct;
  const hit = locTokens.get(locationId);
  if (hit && hit.until > Date.now() && hit.companyId === companyId) return hit.token;
  const company = await installToken(`co:${companyId}`);
  if (!company) throw new UserError('This app is not installed for your account yet. Install it from the marketplace first.', 409);
  const t = await request(`${config.ghl.api}/oauth/location-token`, { method: 'POST', idempotent: true, headers: { ...V, Authorization: `Bearer ${company}` }, form: { companyId, locationId }, label: 'CRM' }).catch((e) => {
    if ([400, 403, 404, 422].includes(e.status)) throw new UserError('This app is not installed for that account. Install it there from the marketplace, then try again.', 409);
    throw e;
  });
  locTokens.set(locationId, { token: t.access_token, companyId, until: Date.now() + (t.expires_in - 300) * 1000 });
  return t.access_token;
}

export async function listLocations(companyId) {
  if (config.demo) return (await import('./demo.js')).demoLocations();
  const token = await installToken(`co:${companyId}`);
  if (!token) throw new UserError('Install the app for the whole company to see all accounts.', 409);
  // Only accounts where the app is installed: the others would refuse a token.
  const out = [];
  for (let pageToken = ''; ;) {
    const qs = new URLSearchParams({ companyId, appId: config.ghl.appId, isInstalled: 'true', pageSize: '100', ...(pageToken && { pageToken }) });
    const r = await request(`${config.ghl.api}/oauth/installed-locations?${qs}`, { headers: { ...V, Authorization: `Bearer ${token}` }, label: 'CRM' });
    out.push(...(r.items || []).map((l) => ({ id: l._id, name: l.name })));
    pageToken = r.pagination?.hasNextPage ? r.pagination.nextPageToken : ''; if (!pageToken) return out;
  }
}

// GHL allows 100 requests per 10 seconds per account. Stay a little below it.
const windows = new Map();
async function throttle(locationId) {
  const w = windows.get(locationId) || []; windows.set(locationId, w);
  for (;;) {
    const now = Date.now();
    while (w.length && w[0] < now - 10000) w.shift();
    if (w.length < 90) { w.push(now); return; }
    await sleep(w[0] + 10000 - now + 5);
  }
}

export async function ghlFor(companyId, locationId) {
  if (config.demo) return new Ghl(locationId, (await import('./demo.js')).demoTransport(locationId));
  return new Ghl(locationId, async (method, path, { query, json, idempotent }) => {
    await throttle(locationId);
    const qs = query ? '?' + new URLSearchParams(query) : '';
    return request(config.ghl.api + path + qs, { method, json, idempotent, headers: { ...V, Authorization: `Bearer ${await locationToken(companyId, locationId)}` }, label: 'CRM' });
  });
}

export class Ghl {
  constructor(locationId, transport) { this.locationId = locationId; this.send = transport; }
  #get(p, query) { return this.send('GET', p, { query }); }
  #post(p, json, o = {}) { return this.send('POST', p, { json, idempotent: false, ...o }); }
  #del(p, query) { return this.send('DELETE', p, { query }); }
  // In v4 the token names the account for contacts, deals, fields and notes, and sending a locationId is an error.
  // Businesses, objects, associations, workflows and courses still need it.
  get #l() { return this.locationId; }

  async location() { const r = await this.#get(`/locations/${this.#l}`); return r.location || r; }
  async users(companyId) { return (await this.#get('/users/search', { companyId, locationId: this.#l, limit: 100 })).users || []; }
  /** Custom fields of contacts and deals. v4 calls the owner of a field its objectKey. */
  async customFields() {
    const out = [];
    for (const objectKey of ['contact', 'opportunity']) for (let skip = 0; ; skip += 1000) {
      const f = (await this.#get('/custom-fields/', { objectKey, documentType: 'FIELD', includeStandards: false, limit: 1000, skip })).customFields || [];
      out.push(...f.map((x) => ({ ...x, model: objectKey }))); if (f.length < 1000) break;
    }
    return out;
  }
  /** Asking again for a folder that exists returns that folder, so this is safe to repeat. */
  createFolder(objectKey, name) { return this.#post('/custom-fields/', { documentType: 'FOLDER', objectKey, name }, { idempotent: true }); }
  createField(f) { return this.#post('/custom-fields/', f); }
  deleteCustomField(id) { return this.#del(`/custom-fields/${id}`); }
  async pipelines() { return (await this.#get('/opportunities/pipelines')).pipelines || []; }
  async createPipeline(p) { const r = await this.#post('/opportunities/pipelines', p); return r.pipeline || r; }
  async businesses() {
    const out = [];
    for (let skip = 0; ; skip += 100) {
      const r = await this.#get('/businesses/', { locationId: this.#l, limit: 100, skip });
      const b = r.businesses || []; out.push(...b);
      if (b.length < 100 || out.length >= 5000) return out;
    }
  }
  async createBusiness(b) { const r = await this.#post('/businesses/', { ...b, locationId: this.#l }); return r.buiseness || r.business; } // "buiseness" is how the API spells it
  updateBusiness(id, b) { return this.send('PUT', `/businesses/${id}`, { json: b }); }
  // Upsert matches on email/phone, so repeating it is safe when one of them is present.
  upsertContact(c) { return this.#post('/contacts/upsert', c, { idempotent: !!(c.email || c.phone) }); }
  updateContact(id, c) { return this.send('PATCH', `/contacts/${id}`, { json: c }); }
  createContact(c) { return this.#post('/contacts/', c); }
  addTags(id, tags) { return this.#post(`/contacts/${id}/tags`, { tags }, { idempotent: true }); }
  linkBusiness(businessId, ids) { return this.#post('/contacts/bulk/business', { ids, businessId }, { idempotent: true }); }
  async countContactsWithTag(tag) {
    const r = await this.#post('/contacts/search', { page: 1, pageLimit: 1, filters: [{ field: 'tags', operator: 'contains', value: [tag] }] }, { idempotent: true });
    return r.total ?? null;
  }
  async countOpportunities(pipelineId) { const r = await this.#get('/opportunities/search', { pipelineId, status: 'all', limit: 1 }); return r.meta?.total ?? r.total ?? null; }
  async createOpportunity(o) { return (await this.#post('/opportunities/', o)).opportunity; }
  updateOpportunity(id, o) { return this.send('PUT', `/opportunities/${id}`, { json: o }); }
  createNote(contactId, body) { return this.#post('/notes/', { body: body.slice(0, 65000), relations: [{ objectKey: 'contact', recordId: contactId }] }); }
  async createTask(contactId, t) { return (await this.#post(`/contacts/${contactId}/tasks`, t)).task; }
  async objects() { return (await this.#get('/objects/', { locationId: this.#l })).objects || []; }
  async createObject(o) { return (await this.#post('/objects/', { ...o, locationId: this.#l })).object; }
  async createRecord(key, properties) { return (await this.#post(`/objects/${encodeURIComponent(key)}/records`, { locationId: this.#l, properties })).record; }
  updateRecord(key, id, properties) { return this.send('PUT', `/objects/${encodeURIComponent(key)}/records/${id}`, { query: { locationId: this.#l }, json: { properties } }); }
  createWorkflow(def) { return this.send('POST', '/workflows/', { query: { locationId: this.#l }, json: def, idempotent: false }); }
  createCourse(c) { return this.send('POST', '/courses/products', { query: { locationId: this.#l }, json: c, idempotent: false }); }
  createCategory(p, c) { return this.send('POST', `/courses/products/${p}/categories`, { query: { locationId: this.#l }, json: c, idempotent: false }); }
  createLesson(p, c) { return this.send('POST', `/courses/products/${p}/lessons`, { query: { locationId: this.#l }, json: c, idempotent: false }); }

  /** Remove something this app created. Already-gone counts as removed. */
  async remove(kind, id, extra = {}) {
    const p = {
      contacts: `/contacts/${id}`, companies: `/businesses/${id}`, opportunities: `/opportunities/${id}`,
      notes: `/notes/${id}`, tasks: `/contacts/${extra.contactId}/tasks/${id}`,
      object: `/objects/${encodeURIComponent(extra.key || '')}/records/${id}`,
    }[kind];
    try { await this.#del(p); } catch (e) { if (e.status !== 404) throw e; }
  }
}

import { config } from './config.js';

/**
 * Small document store. Filters are plain equality on top-level or dotted fields, or { in: [...] } / { lt: x }.
 * MongoDB in production, memory for the demo and tests.
 */
const read = (doc, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const write = (doc, path, v) => {
  const ks = path.split('.'); const last = ks.pop();
  let o = doc; for (const k of ks) o = o[k] ??= {};
  if (v === undefined) delete o[last]; else o[last] = v;
};
const matches = (doc, f) => Object.entries(f).every(([k, v]) => {
  const x = read(doc, k);
  if (v && typeof v === 'object') return 'in' in v ? v.in.includes(x) : x != null && x < v.lt;
  return x === v;
});

export class MemoryStore {
  c = {};
  #m(name) { return (this.c[name] ??= new Map()); }
  async get(n, id) { const d = this.#m(n).get(id); return d ? structuredClone(d) : null; }
  async getMany(n, ids) { return (await Promise.all(ids.map((i) => this.get(n, i)))).filter(Boolean); }
  async put(n, doc) { this.#m(n).set(doc._id, structuredClone(doc)); }
  async putMany(n, docs) { for (const d of docs) await this.put(n, d); }
  async patch(n, id, set) {
    const d = this.#m(n).get(id); if (!d) return false;
    for (const [k, v] of Object.entries(set)) write(d, k, structuredClone(v));
    return true;
  }
  async find(n, f = {}, { limit = 0, sort = '_id', desc = false } = {}) {
    const r = [...this.#m(n).values()].filter((d) => matches(d, f));
    r.sort((a, b) => { const x = read(a, sort), y = read(b, sort); return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
    return structuredClone(limit ? r.slice(0, limit) : r);
  }
  async count(n, f = {}) { let c = 0; for (const d of this.#m(n).values()) if (matches(d, f)) c++; return c; }
  async delete(n, id) { this.#m(n).delete(id); }
  async deleteMany(n, f) { for (const d of [...this.#m(n).values()]) if (matches(d, f)) this.#m(n).delete(d._id); }
  async lease(n, id, owner, ms) {
    const d = this.#m(n).get(id); if (!d) return false;
    if (d.lease && d.lease.owner !== owner && d.lease.until > Date.now()) return false;
    d.lease = { owner, until: Date.now() + ms }; return true;
  }
  async unlease(n, id, owner) { const d = this.#m(n).get(id); if (d?.lease?.owner === owner) delete d.lease; }
}

class MongoStore {
  constructor(db) { this.db = db; }
  static async open(uri) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(uri, { maxPoolSize: 5 });
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || undefined);
    await Promise.all([
      db.collection('migrations').createIndex({ companyId: 1, locationId: 1 }),
      db.collection('migrations').createIndex({ status: 1 }),
      db.collection('events').createIndex({ at: 1 }, { expireAfterSeconds: 60 * 86400 }),
      db.collection('idmap').createIndex({ migrationId: 1, object: 1, result: 1 }),
      db.collection('errors').createIndex({ migrationId: 1, state: 1 }),
      db.collection('uploads').createIndex({ migrationId: 1, object: 1, n: 1 }),
    ]);
    return new MongoStore(db);
  }
  #f(f) { return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v && typeof v === 'object' ? ('in' in v ? { $in: v.in } : { $lt: v.lt, $ne: null }) : v])); }
  get(n, id) { return this.db.collection(n).findOne({ _id: id }); }
  getMany(n, ids) { return ids.length ? this.db.collection(n).find({ _id: { $in: ids } }).toArray() : []; }
  async put(n, doc) { await this.db.collection(n).replaceOne({ _id: doc._id }, doc, { upsert: true }); }
  async putMany(n, docs) { if (docs.length) await this.db.collection(n).bulkWrite(docs.map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })), { ordered: false }); }
  async patch(n, id, set) {
    const $set = {}, $unset = {};
    for (const [k, v] of Object.entries(set)) if (v === undefined) $unset[k] = 1; else $set[k] = v;
    const u = {}; if (Object.keys($set).length) u.$set = $set; if (Object.keys($unset).length) u.$unset = $unset;
    return (await this.db.collection(n).updateOne({ _id: id }, u)).matchedCount > 0;
  }
  find(n, f = {}, { limit = 0, sort = '_id', desc = false } = {}) { return this.db.collection(n).find(this.#f(f)).sort({ [sort]: desc ? -1 : 1 }).limit(limit).toArray(); }
  count(n, f = {}) { return this.db.collection(n).countDocuments(this.#f(f)); }
  async delete(n, id) { await this.db.collection(n).deleteOne({ _id: id }); }
  async deleteMany(n, f) { await this.db.collection(n).deleteMany(this.#f(f)); }
  async lease(n, id, owner, ms) {
    const now = Date.now();
    const r = await this.db.collection(n).updateOne(
      { _id: id, $or: [{ lease: null }, { 'lease.until': { $lte: now } }, { 'lease.owner': owner }] },
      { $set: { lease: { owner, until: now + ms } } });
    return r.matchedCount > 0;
  }
  async unlease(n, id, owner) { await this.db.collection(n).updateOne({ _id: id, 'lease.owner': owner }, { $unset: { lease: 1 } }); }
}

let opening;
export function getStore() {
  return (opening ??= (config.mongoUri ? MongoStore.open(config.mongoUri) : Promise.resolve(new MemoryStore())).catch((e) => { opening = null; throw e; }));
}

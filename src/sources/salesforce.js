import { request, UserError, pool } from '../http.js';

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const TYPES = { double: 'number', int: 'number', long: 'number', currency: 'number', percent: 'number', date: 'date', datetime: 'date', boolean: 'boolean', picklist: 'select', multipicklist: 'multiselect', phone: 'phone', textarea: 'longtext', url: 'url' };
const STD = [['Contact', 'contacts'], ['Lead', 'contacts'], ['Account', 'companies'], ['Opportunity', 'deals'], ['Note', 'notes'], ['Task', 'tasks']];

function origin(domain) {
  let u; try { u = new URL(/^https?:/.test(domain) ? domain : 'https://' + domain); } catch { throw new UserError('That Salesforce address is not valid.'); }
  if (u.protocol !== 'https:' || !/(^|\.)salesforce\.com$/.test(u.hostname) || u.port) throw new UserError('Use your My Domain address, such as https://yourcompany.my.salesforce.com');
  return u.origin;
}
const tokens = new Map();
async function auth(c, fresh) {
  const base = origin(c.domain || ''), k = base + c.clientId + c.clientSecret;
  const hit = tokens.get(k);
  if (hit && !fresh && hit.until > Date.now()) return hit;
  const t = await request(`${base}/services/oauth2/token`, { method: 'POST', idempotent: true, label: 'Salesforce', form: { grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret } });
  const v = { token: t.access_token, base: origin(t.instance_url || base), until: Date.now() + 20 * 60e3 };
  tokens.set(k, v); return v;
}
/** The newest API version this Salesforce org offers, so the app never ends up on a retired one. */
async function version(a) {
  if (!a.api) {
    const v = await request(`${a.base}/services/data`, { label: 'Salesforce', headers: { Authorization: `Bearer ${a.token}` } }).catch(() => null);
    const top = (Array.isArray(v) ? v : []).map((x) => x.version).filter((x) => /^\d+\.\d$/.test(x)).sort((x, y) => y - x)[0];
    a.api = `/services/data/v${top || '62.0'}`;
  }
  return a.api;
}
async function call(c, path) {
  const go = async (a) => request(a.base + (await version(a)) + path, { label: 'Salesforce', headers: { Authorization: `Bearer ${a.token}` } });
  try { return await go(await auth(c)); } catch (e) { if (e.status !== 401) throw e; return go(await auth(c, true)); }
}
// Salesforce archives old completed tasks, and only queryAll returns them. It returns deleted ones too, so those are filtered out.
const soql = (c, q, all) => call(c, `/${all ? 'queryAll' : 'query'}?q=${encodeURIComponent(q)}`);
const hasArchive = (key) => key === 'Task';

export async function connect(c) {
  const r = await soql(c, 'SELECT Name FROM Organization LIMIT 1');
  return { account: r.records[0]?.Name || 'Salesforce' };
}

export async function discover(c) {
  const notes = [];
  const all = (await call(c, `/sobjects`)).sobjects.filter((s) => s.queryable);
  const custom = all.filter((s) => s.custom && s.name.endsWith('__c') && s.layoutable !== false).slice(0, 40).map((s) => [s.name, 'custom']);
  const objects = (await pool([...STD, ...custom], 4, async ([key, role]) => {
    if (!all.some((s) => s.name === key)) return null;
    try {
      const d = await call(c, `/sobjects/${key}/describe`);
      const count = (await soql(c, `SELECT COUNT() FROM ${key}${hasArchive(key) ? ' WHERE IsDeleted = false' : ''}`, hasArchive(key))).totalSize;
      const fields = d.fields.filter((f) => !['address', 'location', 'base64', 'complexvalue'].includes(f.type) && f.name !== 'Id').map((f) => ({
        key: f.name, label: f.label, custom: f.custom, type: TYPES[f.type] || 'text', ...(f.referenceTo?.length && { ref: f.referenceTo }),
        ...(f.picklistValues?.length && { options: f.picklistValues.filter((v) => v.active).map((v) => ({ value: v.value, label: v.label })) }),
      }));
      return { key, role, label: key === 'Lead' ? 'Leads' : d.labelPlural || key, count, fields };
    } catch (e) { notes.push(`${key} could not be read: ${e.message}`); return null; }
  })).filter(Boolean);
  const users = (await soql(c, "SELECT Id, Name, Email FROM User WHERE IsActive = true AND UserType = 'Standard' LIMIT 2000")).records;
  const st = (await soql(c, 'SELECT MasterLabel, ApiName, IsClosed, IsWon FROM OpportunityStage WHERE IsActive = true ORDER BY SortOrder')).records;
  let automations = [];
  try {
    const f = await call(c, `/tooling/query?q=${encodeURIComponent('SELECT Id, DeveloperName, ActiveVersionId FROM FlowDefinition LIMIT 200')}`);
    automations = f.records.map((x) => ({ id: x.Id, name: x.DeveloperName.replace(/_/g, ' '), active: !!x.ActiveVersionId, steps: [{ type: 'manual', text: 'Open this Flow in Salesforce and describe its steps here' }] }));
  } catch (e) { notes.push('Flows could not be listed: ' + e.message); }
  notes.push('Salesforce Lead records are imported as contacts and tagged "lead". Leads already converted are skipped. Files and enhanced notes are not included.');
  return {
    objects, notes, automations, owners: users.map((u) => ({ id: u.Id, name: u.Name, email: u.Email })),
    pipelines: [{ id: 'sales', name: 'Salesforce Opportunities', stages: st.map((s) => ({ id: s.ApiName || s.MasterLabel, name: s.MasterLabel, status: s.IsWon ? 'won' : s.IsClosed ? 'lost' : 'open' })) }],
  };
}

const REL = {
  Contact: ['AccountId'], Account: [], Lead: [], Opportunity: ['AccountId', 'StageName', '(SELECT ContactId FROM OpportunityContactRoles ORDER BY IsPrimary DESC LIMIT 1)'],
  Task: ['WhoId', 'WhatId', 'Subject', 'Description', 'ActivityDate', 'Status', 'IsClosed'], Note: ['ParentId', 'Title', 'Body'],
};
const list = (...v) => v.filter(Boolean);
const is = (id, prefix) => (id && id.startsWith(prefix) ? id : null);

export async function page(c, object, { cursor, fields = [], limit = 50, since }) {
  if (!NAME.test(object.key)) throw new UserError('Invalid object');
  const lookups = object.role === 'custom' ? (object.fields || []).filter((f) => f.ref?.includes('Contact')).map((f) => f.key) : [];
  const owned = object.role !== 'custom' || (object.fields || []).some((f) => f.key === 'OwnerId');
  const sel = [...new Set(['Id', 'CreatedDate', 'LastModifiedDate', ...(owned ? ['OwnerId'] : []), ...(REL[object.key] || []), ...lookups, ...fields.filter((f) => NAME.test(f))])];
  const where = [];
  if (cursor) where.push(`Id > '${cursor.replace(/[^A-Za-z0-9]/g, '')}'`);
  if (since) where.push(`SystemModstamp > ${new Date(since).toISOString()}`);
  if (hasArchive(object.key)) where.push('IsDeleted = false');
  if (object.key === 'Lead') where.push('IsConverted = false');
  // Paging by Id keeps its place even when the job pauses for days.
  const r = await soql(c, `SELECT ${sel.join(', ')} FROM ${object.key}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY Id LIMIT ${Number(limit)}`, hasArchive(object.key));
  const records = r.records.map((x) => ({
    id: x.Id, createdAt: x.CreatedDate, updatedAt: x.LastModifiedDate, owner: x.OwnerId || null,
    fields: Object.fromEntries(Object.entries(x).filter(([k, v]) => k !== 'attributes' && (v === null || typeof v !== 'object'))),
    contacts: object.key === 'Opportunity' ? list(x.OpportunityContactRoles?.records?.[0]?.ContactId) : object.key === 'Note' ? list(is(x.ParentId, '003'), is(x.ParentId, '00Q')) : object.key === 'Task' ? list(x.WhoId) : lookups.map((k) => x[k]).filter(Boolean),
    companies: list(object.key === 'Account' ? null : x.AccountId, is(x.WhatId || x.ParentId, '001')),
    deals: list(is(x.WhatId || x.ParentId, '006')), pipeline: 'sales', stage: x.StageName,
    ...(object.key === 'Lead' && { tags: ['lead'] }),
    ...(object.key === 'Note' && { title: x.Title, body: [x.Title, x.Body].filter(Boolean).join('\n'), at: x.CreatedDate }),
    ...(object.key === 'Task' && { title: x.Subject, body: x.Description, at: x.ActivityDate || x.CreatedDate, done: !!x.IsClosed }),
  }));
  return { records, next: r.records.length === Number(limit) ? r.records.at(-1).Id : null };
}

/** What each target object accepts without creating a custom field. */
export const TARGETS = {
  contacts: [
    ['firstName', 'First name', 'text', 'first name|firstname|given name|fname|forename'], ['lastName', 'Last name', 'text', 'last name|lastname|surname|family name|lname'],
    ['name', 'Full name', 'text', 'name|full name|contact name|member name|item name|person name'], ['email', 'Email', 'email', 'email|e mail|email address|work email|primary email|member email|e mail 1 value'],
    ['phone', 'Phone', 'phone', 'phone|phone number|mobile phone number|mobile|mobile phone|cell|telephone|business phone'], ['companyName', 'Company name', 'text', 'company|company name|organization|organisation|account name|business name'],
    ['address1', 'Street address', 'text', 'address|street|street address|mailing street|address 1|address line 1|other street'], ['city', 'City', 'text', 'city|mailing city|town'], ['state', 'State', 'text', 'state|region|state region|mailing state province|mailing state|province|state province'],
    ['postalCode', 'Postal code', 'text', 'zip|zip code|postal code|postcode|mailing zip postal code|zip postal code'], ['country', 'Country', 'text', 'country|country region|mailing country'], ['website', 'Website', 'text', 'website|website url|url|web site'],
    ['dateOfBirth', 'Date of birth', 'date', 'date of birth|birthday|birthdate|dob'], ['source', 'Lead source', 'text', 'lead source|original source|source|contact source'], ['timezone', 'Time zone', 'text', 'time zone|timezone'],
    ['dnd.email', 'Email opt-out', 'boolean', 'unsubscribed from all email|email opt out|unsubscribed|opted out of email|email opted out'], ['dnd.call', 'Call opt-out', 'boolean', 'do not call|call opt out'], ['dnd.sms', 'SMS opt-out', 'boolean', 'sms opt out|text opt out|do not text'],
    ['tags', 'Tags', 'multiselect', 'tags|labels|label|tag'],
  ],
  companies: [
    ['name', 'Company name', 'text', 'name|company name|account name|organization name|company|item name|organization'], ['phone', 'Phone', 'phone', 'phone|phone number|account phone'], ['email', 'Email', 'email', 'email|company email'],
    ['website', 'Website', 'text', 'website|website url|company domain name|domain|url'], ['address', 'Street address', 'text', 'address|street address|billing street|street'], ['city', 'City', 'text', 'city|billing city'], ['state', 'State', 'text', 'state|state region|billing state province|region'],
    ['postalCode', 'Postal code', 'text', 'postal code|zip|billing zip postal code|zip code'], ['country', 'Country', 'text', 'country|country region|billing country'], ['description', 'Description', 'text', 'description|about us|company description|account description|notes'],
  ],
  opportunities: [
    ['name', 'Deal name', 'text', 'name|deal name|title|opportunity name|item name|deal title'], ['monetaryValue', 'Value', 'number', 'amount|value|deal value|deal amount|price|opportunity value|budget'],
    ['forecastExpectedCloseDate', 'Expected close date', 'date', 'close date|expected close date|expected closing'], ['forecastProbability', 'Probability', 'number', 'probability|deal probability|probability %'],
  ],
  object: [], notes: [], tasks: [],
};
const GHL_TYPE = { number: 'NUMERICAL', date: 'DATE', select: 'SINGLE_OPTIONS', multiselect: 'MULTIPLE_OPTIONS', longtext: 'LARGE_TEXT', boolean: 'TEXT', phone: 'PHONE' };
export const ghlType = (t) => GHL_TYPE[t] || 'TEXT';
const FROM_GHL = { NUMERICAL: 'number', FLOAT: 'number', MONETORY: 'number', DATE: 'date', PHONE: 'phone', MULTIPLE_OPTIONS: 'multiselect', CHECKBOX: 'multiselect', TEXTBOX_LIST: 'multiselect' };
export const typeOfGhl = (t) => FROM_GHL[t] || 'text';
export const ROLE_TARGET = { contacts: 'contacts', companies: 'companies', deals: 'opportunities', notes: 'notes', tasks: 'tasks', custom: 'object' };

const norm = (s) => String(s).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/__c$/i, '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
function similar(a, b) { // Dice coefficient on letter pairs
  if (a === b) return 1; if (a.length < 3 || b.length < 3) return 0;
  const g = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const x = g(a), y = g(b); let hit = 0; for (const [k, n] of x) hit += Math.min(n, y.get(k) || 0);
  return (2 * hit) / (a.length + b.length - 2);
}
const compatible = (from, to) => to === 'text' || from === to || from === 'text' || (to === 'phone' && from === 'number') || (to === 'boolean' && from === 'select') || (to === 'multiselect' && from === 'select');

/**
 * Suggest a target for every field of a source object.
 * Result: [{ from, to: 'std:email' | 'cf:<id>' | 'new' | 'skip', confidence, why }]
 */
export function suggest(object, target, ghlFields = []) {
  const std = TARGETS[target] || [], pairs = [];
  object.fields.forEach((f, i) => {
    const names = [norm(f.label), norm(f.key)];
    std.forEach(([k, , type, syn], order) => syn.split('|').forEach((s, rank) => {
      const base = names[0] === s ? 1 : names[1] === s ? 0.96 : Math.max(similar(names[0], s) * 0.85, 0);
      if (base >= 0.72 && compatible(f.type, type)) pairs.push({ i, to: `std:${k}`, score: base - rank * 0.004 - order * 0.0001, why: base >= 0.95 ? 'Same meaning' : 'Similar name' });
    }));
    for (const c of ghlFields) {
      const s = Math.max(...names.map((n) => similar(n, norm(c.name)))), t = typeOfGhl(c.dataType);
      if (s >= 0.8 && compatible(f.type, t)) pairs.push({ i, to: `cf:${c.id}`, score: s === 1 ? 0.97 : s * 0.85, why: s === 1 ? 'Existing custom field' : 'Similar custom field' });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  const done = new Map(), used = new Set();
  for (const p of pairs) if (!done.has(p.i) && !used.has(p.to)) { done.set(p.i, p); used.add(p.to); }
  // "Name" plus first/last name would write the same thing twice.
  if (target === 'contacts' && used.has('std:firstName')) for (const [i, p] of done) if (p.to === 'std:name') done.delete(i);
  return object.fields.map((f, i) => {
    const p = done.get(i);
    if (p) return { from: f.key, to: p.to, confidence: Math.round(Math.min(p.score, 1) * 100), why: p.why };
    const make = target === 'companies' ? false : target === 'object' ? f.custom || /name|title/i.test(f.label) : f.custom;
    return make ? { from: f.key, to: 'new', confidence: 60, why: 'No match, so a new field is created' } : { from: f.key, to: 'skip', confidence: 50, why: target === 'companies' ? 'The CRM has no matching company field' : 'Built-in field with no match' };
  });
}

/** First draft of the whole plan. The user edits it before anything is written. */
export function buildPlan(migration, schema, ghl) {
  const objects = {};
  for (const o of schema.objects) {
    const target = ROLE_TARGET[o.role];
    objects[o.key] = { enabled: !(o.role === 'custom' && !o.count) && o.role !== 'custom', target, fields: suggest(o, target, ghl.fields.filter((f) => (target === 'opportunities' ? f.model === 'opportunity' : target === 'contacts' ? f.model === 'contact' : false))) };
  }
  const byMail = new Map(ghl.users.map((u) => [u.email?.toLowerCase(), u.id]));
  const pipelines = {};
  for (const p of schema.pipelines) {
    const hit = ghl.pipelines.find((x) => norm(x.name) === norm(p.name));
    pipelines[p.id] = { to: hit?.id || 'new', stages: Object.fromEntries(p.stages.map((s) => [s.id, hit?.stages.find((x) => norm(x.name) === norm(s.name))?.id || ''])) };
  }
  return {
    objects, pipelines, owners: Object.fromEntries(schema.owners.map((o) => [o.id, byMail.get(o.email?.toLowerCase()) || ''])),
    options: { tag: `${migration.source}-import`, dateOrder: 'mdy', existing: 'update', country: '' },
  };
}

export function validatePlan(plan, schema, ghl) {
  const problems = [], warn = [];
  const on = schema.objects.filter((o) => plan.objects[o.key]?.enabled);
  if (!on.length) problems.push('Turn on at least one object to import.');
  for (const o of on) {
    const p = plan.objects[o.key], seen = new Map();
    for (const f of p.fields) if (!['skip', 'new'].includes(f.to)) { if (seen.has(f.to)) problems.push(`${o.label}: two fields go to the same place (${seen.get(f.to)} and ${f.from}).`); seen.set(f.to, f.from); }
    const has = (k) => seen.has('std:' + k);
    if (p.target === 'contacts' && !has('email') && !has('phone')) problems.push(`${o.label}: map an email or phone, or contacts cannot be matched.`);
    if (p.target === 'contacts' && !has('dnd.email')) warn.push(`${o.label}: no email opt-out field is mapped. People who unsubscribed could be emailed again.`);
    if (['companies', 'opportunities'].includes(p.target) && !has('name')) problems.push(`${o.label}: map a name field.`);
    if (p.target === 'object' && !p.fields.some((f) => f.to === 'new')) problems.push(`${o.label}: choose at least one field to create.`);
  }
  const deals = on.some((o) => plan.objects[o.key].target === 'opportunities');
  if (deals && !on.some((o) => plan.objects[o.key].target === 'contacts')) warn.push('Deals are on but contacts are off, so deals will have no contact.');
  if (deals && ghl.settings && !ghl.settings.allowDuplicateOpportunity) warn.push('This account allows one deal per contact in each pipeline. Extra deals will fail unless you turn on "Allow Duplicate Opportunity" in the account settings.');
  return { problems, warnings: warn };
}

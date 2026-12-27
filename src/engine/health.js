import { hash } from '../crypto.js';
import { EMAIL, number, phone, truthy } from './transform.js';
import { suggest, ROLE_TARGET } from './mapping.js';

/** Source-side analytics: reads up to 5,000 records per object and never writes to the CRM. */
export async function scanPage(store, mig, object, records) {
  const id = `${mig._id}:${object.key}`;
  const s = (await store.get('scratch', id)) || { _id: id, migrationId: mig._id, read: 0, fill: object.fields.slice(0, 250).map(() => 0), noReach: 0, badEmail: 0, badPhone: 0, noCountryCode: 0, optedOut: 0, dup: 0, stale: 0, noOwner: 0, noContact: 0, noValue: 0, seen: [], months: [], stages: [] };
  const map = Object.fromEntries(suggest(object, ROLE_TARGET[object.role]).filter((m) => m.to.startsWith('std:')).map((m) => [m.to.slice(4), m.from]));
  const seen = new Set(s.seen), months = new Map(s.months), stages = new Map(s.stages.map((x) => [x[0], x])), old = Date.now() - 730 * 864e5;
  for (const r of records) {
    s.read++;
    object.fields.slice(0, 250).forEach((f, i) => { const v = r.fields[f.key]; if (v !== null && v !== undefined && v !== '') s.fill[i]++; });
    if (!r.owner) s.noOwner++;
    if (r.updatedAt && Date.parse(r.updatedAt) < old) s.stale++;
    if (r.createdAt) { const m = String(r.createdAt).slice(0, 7); months.set(m, (months.get(m) || 0) + 1); }
    if (object.role === 'contacts') {
      const e = String(r.fields[map.email] || '').trim().toLowerCase(), p = String(r.fields[map.phone] || '').trim();
      if (!e && !p) s.noReach++;
      if (e && !EMAIL.test(e)) s.badEmail++;
      if (p && !phone(p)) s.badPhone++; else if (p && !/^(\+|00)/.test(p)) s.noCountryCode++;
      if (map['dnd.email'] && truthy(r.fields[map['dnd.email']])) s.optedOut++;
      if (e || p) { const h = hash(e || p.replace(/\D/g, '')).slice(0, 10); if (seen.has(h)) s.dup++; else seen.add(h); }
    }
    if (object.role === 'deals') {
      const v = number(r.fields[map.monetaryValue]) || 0; if (!v) s.noValue++; if (!r.contacts?.length) s.noContact++;
      const k = `${r.pipeline}|${r.stage}`, x = stages.get(k) || [k, 0, 0]; x[1]++; x[2] += v; stages.set(k, x);
    }
  }
  Object.assign(s, { seen: [...seen], months: [...months], stages: [...stages.values()] });
  await store.put('scratch', s);
}

export async function scanSummary(store, mig) {
  const out = { at: new Date().toISOString(), objects: [], issues: [], stages: [], months: [], score: 100 };
  const issue = (severity, text, n, of) => { if (n > 0) out.issues.push({ severity, text, n, pct: of ? Math.round((n / of) * 1000) / 10 : null }); };
  let contacts = 0, weak = 0;
  for (const step of mig.run.steps) {
    const o = mig.schema.objects.find((x) => x.key === step.object), s = await store.get('scratch', `${mig._id}:${o.key}`);
    if (!s || !s.read) { out.objects.push({ key: o.key, label: o.label, total: o.count ?? 0, scanned: 0, empty: 0, fields: [] }); continue; }
    const fields = o.fields.slice(0, 250).map((f, i) => ({ label: f.label, custom: !!f.custom, pct: Math.round((s.fill[i] / s.read) * 100) }));
    const partial = !!step.cursor || (o.count ?? 0) > s.read;
    out.objects.push({ key: o.key, label: o.label, total: o.count ?? (partial ? null : s.read), scanned: s.read, empty: fields.filter((f) => !f.pct).length, fields: fields.sort((a, b) => b.pct - a.pct) });
    if (o.role === 'contacts') {
      contacts += s.read; weak += s.noReach + s.badEmail + s.dup;
      issue('high', `${o.label} that share an email or phone with an earlier record. They will be merged into one contact.`, s.dup, s.read);
      issue('high', `${o.label} with no email and no phone. They cannot be matched or contacted.`, s.noReach, s.read);
      issue('high', `${o.label} with an email address that is not valid. The address will be left out.`, s.badEmail, s.read);
      issue('low', `${o.label} with a phone number that is not valid. The number will be left out.`, s.badPhone, s.read);
      issue('low', `${o.label} with a phone number that has no country code. Set the default country in Mapping.`, s.noCountryCode, s.read);
      issue('info', `${o.label} that opted out of email. The opt-out is carried over.`, s.optedOut, s.read);
      issue('info', `${o.label} that have not changed in two years.`, s.stale, s.read);
    }
    if (o.role === 'deals') {
      issue('high', `${o.label} with no linked contact.`, s.noContact, s.read);
      issue('low', `${o.label} with no value.`, s.noValue, s.read);
      for (const [k, n, v] of s.stages) { const [p, st] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)], pipe = mig.schema.pipelines.find((x) => x.id === p), pos = pipe?.stages.findIndex((x) => x.id === st) ?? -1; out.stages.push({ pipeline: pipe?.name || 'Unknown pipeline', stage: pipe?.stages[pos]?.name || 'Unknown stage', pos: pos < 0 ? 999 : pos, count: n, value: v }); }
    }
    if (o.role === 'contacts' && s.months.length) for (const [m, n] of s.months) { const x = out.months.find((y) => y[0] === m); if (x) x[1] += n; else out.months.push([m, n]); }
  }
  out.stages.sort((a, b) => a.pipeline.localeCompare(b.pipeline) || a.pos - b.pos);
  out.months = out.months.sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-24);
  const rank = { high: 0, low: 1, info: 2 }; out.issues.sort((a, b) => rank[a.severity] - rank[b.severity] || b.n - a.n);
  out.score = contacts ? Math.max(0, Math.round(100 - (weak / contacts) * 100)) : null;
  // The CRM allows 100 calls per 10 seconds. A contact needs two or three calls, everything else needs one.
  const calls = mig.schema.objects.reduce((n, o) => n + (o.count ?? out.objects.find((x) => x.key === o.key)?.scanned ?? 0) * (o.role === 'contacts' ? 2.2 : 1), 0);
  out.minutes = Math.max(1, Math.ceil(calls / 9 / 60));
  return out;
}

/** Destination-side proof: compares what we recorded with what the CRM says it holds. */
export async function report(store, mig, ghl) {
  const rows = [];
  for (const o of mig.schema.objects) {
    const p = mig.plan?.objects[o.key]; if (!p?.enabled) continue;
    const f = { migrationId: mig._id, object: o.key };
    const [moved, failed, skipped, warned] = await Promise.all([store.count('idmap', { ...f, result: 'ok' }), store.count('errors', { ...f, level: 'error' }), store.count('errors', { ...f, level: 'skipped' }), store.count('errors', { ...f, level: 'warn' })]);
    const total = o.count ?? null;
    rows.push({ key: o.key, label: o.label, target: p.target, total, moved, failed, skipped, warned, missing: total === null ? null : Math.max(0, total - moved - failed - skipped) });
  }
  const deals = await store.find('idmap', { migrationId: mig._id, target: 'opportunities', result: 'ok' }, { limit: 20000 });
  const value = new Map();
  for (const d of deals) { const x = value.get(d.stage) || [0, 0]; x[0]++; x[1] += d.value || 0; value.set(d.stage, x); }
  const stages = (mig.schema.pipelines || []).flatMap((p) => p.stages.map((s) => ({ pipeline: p.name, stage: s.name, count: value.get(`${p.id}|${s.id}`)?.[0] || 0, value: value.get(`${p.id}|${s.id}`)?.[1] || 0, source: mig.health?.stages.find((x) => x.pipeline === p.name && x.stage === s.name) || null }))).filter((x) => x.count || x.source);
  const tag = mig.plan?.options.tag?.toLowerCase(), checks = [];
  if (tag && ghl) {
    const n = await ghl.countContactsWithTag(tag).catch(() => null);
    const people = new Set((await store.find('idmap', { migrationId: mig._id, target: 'contacts', result: 'ok' }, { limit: 50000 })).map((x) => x.ghlId));
    checks.push({ label: `Contacts tagged "${tag}"`, expected: people.size, found: n });
    for (const [src, p] of Object.entries(mig.resources?.pipelines || {})) if (p.made) checks.push({ label: `Deals in "${mig.schema.pipelines.find((x) => x.id === src)?.name}"`, expected: deals.filter((d) => d.stage.startsWith(src + '|')).length, found: await ghl.countOpportunities(p.id).catch(() => null) });
  }
  return { rows, stages, checks, at: new Date().toISOString() };
}

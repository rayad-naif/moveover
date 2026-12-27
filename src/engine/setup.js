import { ghlType, typeOfGhl } from './mapping.js';
import { sourceFor } from '../sources/index.js';
import { ghlFor } from '../ghl.js';

const low = (s) => String(s || '').trim().toLowerCase();
export const slug = (s) => low(s).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40) || 'field';

/** Everything we need to know about the destination account. */
export async function readTarget(companyId, locationId) {
  const ghl = await ghlFor(companyId, locationId);
  const [location, users, fields, pipelines] = await Promise.all([ghl.location().catch(() => ({})), ghl.users(companyId).catch(() => []), ghl.customFields(), ghl.pipelines()]);
  return {
    name: location.name || '', settings: location.settings || null, country: location.country || '',
    users: users.map((u) => ({ id: u.id, name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' '), email: u.email })),
    fields: fields.map((f) => ({ id: f.id, name: f.name, dataType: f.dataType, model: f.model || 'contact' })),
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, stages: (p.stages || []).map((s) => ({ id: s.id, name: s.name })) })),
  };
}

async function createField(ghl, model, f, log) {
  const wanted = ghlType(f.type);
  if (f.options?.length && f.options.length <= 200 && ['SINGLE_OPTIONS', 'MULTIPLE_OPTIONS'].includes(wanted)) {
    const options = [...new Set(f.options.map((o) => o.label))];
    try {
      const made = await ghl.createCustomField({ name: f.label, dataType: wanted, model, options });
      if (options.every((o) => made.picklistOptions?.includes(o))) return { id: made.id, type: wanted === 'MULTIPLE_OPTIONS' ? 'multiselect' : 'text' };
      await ghl.deleteCustomField(made.id); // the choices did not stick, so do not leave a broken dropdown behind
    } catch (e) { if (e.unknown || !e.status || e.status >= 500 || e.status === 401 || e.status === 403) throw e; }
    log.push(`"${f.label}" was created as a text field, because its choices could not be created.`);
  }
  const dataType = ['SINGLE_OPTIONS', 'MULTIPLE_OPTIONS'].includes(wanted) ? 'TEXT' : wanted;
  const made = await ghl.createCustomField({ name: f.label, dataType, model });
  return { id: made.id, type: typeOfGhl(dataType) };
}

/** Create fields, pipelines and custom objects. Saves after every creation, so it can resume. */
export async function setup(ctx) {
  const { ghl, plan, schema, save } = ctx;
  const res = ctx.resources, log = res.log;
  const on = schema.objects.filter((o) => plan.objects[o.key]?.enabled);
  const target = await readTarget(ctx.mig.companyId, ctx.mig.locationId);
  for (const o of on) {
    const p = plan.objects[o.key]; const model = { contacts: 'contact', opportunities: 'opportunity' }[p.target]; if (!model) continue;
    for (const m of p.fields) {
      const k = `${o.key}|${m.from}`; if (res.fields[k]) continue;
      if (m.to.startsWith('cf:')) {
        const hit = target.fields.find((x) => x.id === m.to.slice(3)); if (hit) res.fields[k] = { id: hit.id, type: typeOfGhl(hit.dataType) };
      } else if (m.to === 'new') {
        const f = o.fields.find((x) => x.key === m.from); if (!f) continue;
        const same = target.fields.find((x) => x.model === model && low(x.name) === low(f.label));
        res.fields[k] = same ? { id: same.id, type: typeOfGhl(same.dataType) } : { ...(await createField(ghl, model, f, log)), made: true };
        if (!same) { target.fields.push({ id: res.fields[k].id, name: f.label, model, dataType: ghlType(res.fields[k].type) }); await save(); }
      }
    }
  }
  const deals = on.filter((o) => plan.objects[o.key].target === 'opportunities');
  for (const p of deals.length ? schema.pipelines : []) {
    if (p.board && !deals.some((o) => o.key === p.board)) continue;
    const choice = plan.pipelines[p.id] || { to: 'new', stages: {} };
    if (choice.to === 'skip' || res.pipelines[p.id] || !p.stages.length) continue;
    const existing = target.pipelines.find((x) => x.id === choice.to);
    if (existing) {
      res.pipelines[p.id] = { id: existing.id, stages: Object.fromEntries(p.stages.map((s) => [s.id, choice.stages[s.id] || existing.stages[0]?.id])) };
    } else {
      const names = []; for (const s of p.stages) { let n = s.name, i = 2; while (names.some((x) => low(x) === low(n))) n = `${s.name} ${i++}`; names.push(n); }
      let name = p.name; for (let i = 1; target.pipelines.some((x) => low(x.name) === low(name)); i++) name = `${p.name} (imported${i > 1 ? ' ' + i : ''})`;
      const made = await ghl.createPipeline({ name, showInFunnel: true, showInPieChart: true, stages: names.map((n, i) => ({ name: n, position: i, showInFunnel: true, showInPieChart: true })) });
      target.pipelines.push({ id: made.id, name, stages: made.stages });
      res.pipelines[p.id] = { id: made.id, made: true, stages: Object.fromEntries(p.stages.map((s, i) => [s.id, made.stages.find((x) => low(x.name) === low(names[i]))?.id])) };
    }
    await save();
  }
  for (const o of on.filter((x) => plan.objects[x.key].target === 'object')) {
    const chosen = plan.objects[o.key].fields.filter((m) => m.to === 'new').map((m) => o.fields.find((f) => f.key === m.from)).filter(Boolean);
    let r = res.objects[o.key];
    if (!r) {
      const primary = chosen.find((f) => /^(name|title|item name)$/i.test(f.label)) || chosen.find((f) => /name|title/i.test(f.label)) || chosen[0];
      const short = slug(o.label), prop = slug(primary.label);
      const clash = (await ghl.objects()).find((x) => x.key === `custom_objects.${short}`);
      const name = clash ? `${short}_import` : short;
      const made = await ghl.createObject({ key: `custom_objects.${name}`, labels: { singular: o.label.replace(/ies$/, 'y').replace(/([^s])s$/, '$1'), plural: o.label }, primaryDisplayPropertyDetails: { key: `custom_objects.${name}.${prop}`, name: primary.label, dataType: 'TEXT' } });
      r = res.objects[o.key] = { key: made.key, props: { [primary.key]: { prop, type: 'text' } } }; await save();
    }
    if (!r.folder) { r.folder = (await ghl.createObjectFolder(r.key, 'Imported fields')).id; await save(); }
    for (const f of chosen) if (!r.props[f.key]) {
      const taken = Object.values(r.props).map((x) => x.prop); let prop = slug(f.label); for (let i = 2; taken.includes(prop); i++) prop = `${slug(f.label)}_${i}`;
      const type = ['number', 'date', 'longtext'].includes(f.type) ? f.type : 'text';
      await ghl.createObjectField({ name: f.label, dataType: ghlType(type), fieldKey: `${r.key}.${prop}`, objectKey: r.key, parentId: r.folder });
      r.props[f.key] = { prop, type }; await save();
    }
    if (r.association === undefined) {
      try { const a = await ghl.send('POST', '/associations/', { idempotent: false, json: { locationId: ghl.locationId, key: `${slug(o.label)}_contact`, firstObjectLabel: o.label, firstObjectKey: r.key, secondObjectLabel: 'Contact', secondObjectKey: 'contact' } }); r.association = a.id; } catch (e) { r.association = null; log.push(`${o.label} could not be linked to contacts: ${e.message}`); }
      await save();
    }
  }
  if (!res.businesses) {
    res.businesses = on.some((o) => plan.objects[o.key].target === 'companies') ? (await ghl.businesses()).map((b) => [low(b.name), b.id]) : [];
    await save();
  }
}
export { sourceFor };

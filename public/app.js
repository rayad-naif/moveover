import { parseCsv } from './csv.js';
const $app = document.getElementById('app'), $toast = document.getElementById('toast');
let token = '', cfg = {}, me = {}, view = 0;
const state = { page: 'migrations', id: null, tab: 'source' };

/** h('div.card', {onclick}, ...children). Strings always become text, never HTML. */
function h(tag, props, ...kids) {
  if (props instanceof Node || Array.isArray(props) || typeof props !== 'object' || props === null) { kids.unshift(props); props = {}; }
  const [name, ...cls] = tag.split('.'), el = document.createElement(name); if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null || v === false) continue; if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'style') Object.assign(el.style, v); else if (k in el && !['list', 'form'].includes(k)) el[k] = v; else el.setAttribute(k, v === true ? '' : v); }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false)); return el;
}
const toast = (m) => { $toast.textContent = m; $toast.className = 'on'; clearTimeout(toast.t); toast.t = setTimeout(() => ($toast.className = ''), 5000); };
async function api(method, path, body) {
  const r = await fetch('/api' + path, { method, headers: { ...(body && { 'Content-Type': 'application/json' }), Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }).catch(() => { throw new Error('No connection. Check your internet and try again.'); });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Try again.'), { status: r.status }); return j;
}
/** Runs a click handler with the button disabled, and shows any error. */
const act = (fn) => async (e) => { const b = e.currentTarget; e.preventDefault?.(); b.disabled = true; try { await fn(e); } catch (x) { toast(x.message); } finally { b.disabled = false; } };
const n = (x) => (x === null || x === undefined ? 'unknown' : Number(x).toLocaleString());
const money = (x) => Number(x || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
const when = (d) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const field = (label, input, hint) => h('label.f', label, input, hint && h('small', hint));
const opt = (v, t, cur) => h('option', { value: v, selected: v === cur }, t);
const select = (cur, list, onchange, label) => h('select', { onchange: (e) => onchange?.(e.target.value), 'aria-label': label }, list.map(([v, t]) => opt(v, t, cur)));
const STATUS = { new: 'Not connected', draft: 'Ready to map', running: 'Running', paused: 'Paused', tested: 'Test done', done: 'Complete', rolling_back: 'Undoing', rolled_back: 'Undone' };
const pill = (s) => h(`span.pill${s === 'paused' ? '.warn' : ''}`, STATUS[s] || s);
const save = (name, text, type) => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };

async function boot() {
  cfg = await api('GET', '/config');
  if (cfg.demo) token = (await api('POST', '/session', { as: new URLSearchParams(location.search).get('as') || 'company' })).token;
  else {
    if (window.parent === window) return $app.replaceChildren(h('main.note', h('h1', cfg.appName), h('p', 'Open this app from the left menu inside your CRM.'), h('p', cfg.installUrl && h('a', { href: cfg.installUrl }, 'Install it'), ' ', h('a', { href: '/docs' }, 'Read the guide'))));
    const payload = await new Promise((ok, no) => {
      const t = setTimeout(() => no(new Error('Your CRM did not answer. Reload the page.')), 10000);
      addEventListener('message', ({ data }) => { if (data?.message === 'REQUEST_USER_DATA_RESPONSE') { clearTimeout(t); ok(data.payload); } });
      window.parent.postMessage({ message: 'REQUEST_USER_DATA' }, '*');
    });
    token = (await api('POST', '/session', { payload })).token;
  }
  me = await api('GET', '/me'); theme(); draw();
}
function theme() {
  const c = me.brand?.color; if (!/^#[0-9a-f]{6}$/i.test(c || '')) return;
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }), l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const s = document.documentElement.style; s.setProperty('--accent', c); s.setProperty('--accent-ink', l > 0.36 ? '#14211f' : '#fff');
}
const PAGES = () => [['migrations', 'Migrations'], ['course', 'Course builder'], ['site', 'Website mover'], ...(me.company ? [['company', 'Company settings']] : [])];
async function draw() {
  const v = ++view, name = me.brand?.name || cfg.appName; document.title = name;
  const main = h('main.wrap', h('p.soft', { role: 'status' }, 'Loading…'));
  $app.replaceChildren(h('header.top', h('div.brand', me.brand?.logo ? h('img', { src: me.brand.logo, alt: name }) : name), h('nav.main', { 'aria-label': 'Main' }, PAGES().map(([k, t]) => h('a', { href: '#', 'aria-current': state.page === k ? 'page' : null, onclick: (e) => { e.preventDefault(); Object.assign(state, { page: k, id: null }); draw(); } }, t))), cfg.demo && h('span.pill.warn', 'Demo data')), main);
  try { const c = await (state.id ? migration : { migrations: home, course, site, company }[state.page])(v); if (v === view) main.replaceChildren(...[c].flat().filter(Boolean)); } catch (e) { if (v === view) main.replaceChildren(h('p.msg.bad', e.message), h('div', h('button', { onclick: draw }, 'Try again'))); }
}
const open = (id, tab = 'source') => { Object.assign(state, { page: 'migrations', id, tab }); draw(); };

// ---- list ----
async function home() {
  const [list, locs] = await Promise.all([api('GET', '/migrations'), me.company && !me.location ? api('GET', '/locations') : []]);
  let source = null, loc = me.location || '';
  const go = h('button.primary', { disabled: true, onclick: act(async () => { const { id } = await api('POST', '/migrations', { source, locationId: loc }); open(id); }) }, 'Start migration');
  const ready = () => { go.disabled = !source || (!loc && me.company); };
  const picks = h('div.sources', Object.entries(me.sources).map(([k, s]) => h('button', { 'aria-pressed': 'false', onclick: (e) => { source = k; for (const b of picks.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); ready(); } }, s.name, h('small', s.kind === 'api' ? 'Connects directly' : 'Upload exports'))));
  return [h('div', h('h1', 'Move a business into your CRM'), h('p.soft', 'Check the old data, map it, test on a few records, then move everything.')),
    h('section.card', h('h2', 'Where are you moving from?'), picks, locs.length > 0 && field('Move into', select('', [['', 'Choose an account'], ...locs.map((l) => [l.id, l.name])], (x) => { loc = x; ready(); })), h('div', go)),
    h('section.card', h('h2', 'Your migrations'), !list.length ? h('p.soft', 'None yet. Choose a source above to start the first one.') : h('div.scroll', h('table', h('thead', h('tr', ['From', 'Into', 'Status', 'Started', ''].map((t) => h('th', t)))), h('tbody', list.map((m) => h('tr', h('td', h('strong', me.sources[m.source].name), m.account && h('div.small.soft', m.account)), h('td', m.locationName || 'This account'), h('td', pill(m.status)), h('td', when(m.createdAt)), h('td.r', h('button', { onclick: () => open(m.id, ['new', 'draft'].includes(m.status) ? 'source' : 'import') }, 'Open'))))))))];
}

// ---- one migration ----
const TABS = [['source', 'Source'], ['health', 'Data health'], ['map', 'Mapping'], ['import', 'Import'], ['auto', 'Automations'], ['report', 'Report']];
async function migration(v) {
  const m = await api('GET', `/migrations/${state.id}`), s = me.sources[m.source];
  if (!m.schema) state.tab = 'source';
  const body = await { source: tabSource, health: tabHealth, map: tabMap, import: tabImport, auto: tabAuto, report: tabReport }[state.tab](m, v);
  return [h('div.row.between', h('div', h('h1', `${s.name} to ${m.locationName || 'your account'}`), m.account && h('p.soft', m.account)), pill(m.status)),
    h('nav.steps', { role: 'tablist' }, TABS.map(([k, t]) => h('button', { role: 'tab', 'aria-selected': String(state.tab === k), disabled: k !== 'source' && !m.schema, onclick: () => { state.tab = k; draw(); } }, t))), ...[body].flat()];
}
const busy = (m) => ['running', 'rolling_back'].includes(m.status);

async function tabSource(m) {
  const s = me.sources[m.source], P = `/migrations/${m.id}`, inputs = {};
  const connect = h('button.primary', { onclick: act(async () => { await api('POST', `${P}/connect`, Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]))); toast('Connected.'); state.tab = 'health'; draw(); }) }, s.kind === 'files' ? 'Read files' : m.connected ? 'Save new details' : 'Connect');
  const out = [];
  if (s.kind === 'files') {
    const kinds = m.source === 'skool' ? [['contacts', 'Members']] : [['contacts', 'Contacts'], ['companies', 'Companies'], ['deals', 'Deals'], ['notes', 'Notes'], ['tasks', 'Tasks']];
    out.push(h('section.card', h('h2', m.source === 'skool' ? 'Upload your Skool member export' : 'Upload your exports'), h('p.soft', s.hint), h('div.grid2', kinds.map(([k, label]) => { const note = h('small', m.files?.[k] ? `${m.files[k].name}: ${n(m.files[k].rows)} rows` : 'No file yet'); return h('label.f', label, h('input', { type: 'file', accept: '.csv,text/csv,.tsv', disabled: busy(m), onchange: async (e) => { const f = e.target.files[0]; if (!f) return; try { note.textContent = 'Reading…'; await upload(P, k, f, note); connect.disabled = false; } catch (x) { note.textContent = x.message; } } }), note); })),
      h('div.row', connect, cfg.demo && h('button', { onclick: () => save('sample-members.csv', 'FirstName,LastName,Email,JoinedDate,Tier,LTV\nAda,Byrne,ada@mail.example,2026-01-04,Premium,588\nBo,Lin,bo@mail.example,2026-02-11,Free,0\nCy,Moreau,cy@mail.example,2026-03-20,Premium,392\n', 'text/csv') }, 'Get a sample file'))));
    if (m.source === 'skool') out.push(h('section.card', h('h2', 'Your Skool classroom'), h('p.soft', 'Paste your course outline into the Course builder. It creates the modules and lessons as drafts, with your video links.'), h('div', h('button', { onclick: () => { Object.assign(state, { page: 'course', id: null }); draw(); } }, 'Open the Course builder'))));
  } else out.push(h('section.card', h('h2', `Connect ${s.name}`), h('div.stack', s.fields.map((f) => field(f.label, (inputs[f.key] = h('input', { type: f.secret ? 'password' : 'text', autocomplete: 'off', placeholder: m.connected ? 'Saved. Enter a new one to replace it.' : cfg.demo ? 'Anything works in the demo' : '' })), f.hint))), h('p.small.soft', 'Keys are encrypted and used only to read your data. Nothing in the old CRM is changed.'), h('div', connect)));
  if (m.schema) out.push(h('section.card', h('div.row.between', h('h2', 'What we found'), h('button', { onclick: act(async () => { await api('POST', `${P}/refresh`); toast('Refreshed. Your mapping was kept.'); draw(); }), disabled: busy(m) }, 'Refresh')), h('div.scroll', h('table', h('thead', h('tr', h('th', 'Object'), h('th.r', 'Records'), h('th.r', 'Fields'))), h('tbody', m.schema.objects.map((o) => h('tr', h('td', o.label), h('td.r', n(o.count)), h('td.r', o.fields.length || '')))))), h('p.soft', `${m.schema.pipelines.length} pipelines, ${m.schema.owners.length} owners, ${m.schema.automations.length} automations.`), m.schema.notes.length > 0 && h('div.msg', h('ul', m.schema.notes.map((x) => h('li', x))))));
  out.push(h('div', h('button.danger', { disabled: busy(m), onclick: act(async () => { if (!confirm('Delete this migration? Imported records stay in your CRM, but you can no longer undo or sync them.')) return; await api('DELETE', P); state.id = null; draw(); }) }, 'Delete this migration')));
  return out;
}
async function upload(P, object, file, note) {
  if (file.size > 100e6) throw new Error('Files can be up to 100 MB. Split this one.');
  const { headers, rows } = parseCsv(await file.text()); if (!rows.length) throw new Error('That file has no rows.');
  if (rows.length > 500000) throw new Error('Files can hold up to 500,000 rows. Split this one.');
  for (let i = 0; i < rows.length; i += 500) { await api('POST', `${P}/upload`, { object, headers, rows: rows.slice(i, i + 500), part: i / 500, last: i + 500 >= rows.length, name: file.name }); note.textContent = `Uploading: ${n(Math.min(i + 500, rows.length))} of ${n(rows.length)} rows`; }
  note.textContent = `${file.name}: ${n(rows.length)} rows ready. Press "Read files".`;
}

const run = (m, mode, extra) => act(async () => { await api('POST', `/migrations/${m.id}/run`, { mode, ...extra }); draw(); });
/** Keeps a run moving while this page is open. The server's schedule does the same when it is closed. */
function drive(m, v, paint) {
  let live = true; const alive = () => live && v === view;
  (async () => { while (alive()) { try { const r = await api('POST', `/migrations/${m.id}/tick`); if (!r.worked) await new Promise((r2) => setTimeout(r2, 3000)); if (!busy(r)) break; } catch { await new Promise((r) => setTimeout(r, 5000)); } } })();
  (async () => { while (alive()) { await new Promise((r) => setTimeout(r, 1500)); if (!alive()) return; try { const s = await api('GET', `/migrations/${m.id}/status`); if (!alive()) return; if (!busy(s)) { live = false; draw(); return; } paint(s); } catch { /* try again on the next round */ } } })();
}
function lanes(m, s) {
  const list = s.run.steps, name = me.sources[m.source].name;
  if (s.run.mode === 'rollback') return h('div.stack', h('div.track', h('i', { style: { width: `${s.run.total ? ((s.run.removed || 0) / s.run.total) * 100 : 0}%` } })), h('p.num', `${n(s.run.removed || 0)} of ${n(s.run.total)} records removed`));
  return h('div', h('div.ends', h('span', name), h('span', s.run.mode === 'scan' ? 'Checked' : m.locationName || 'Your CRM')), h('div.lanes', list.map((x) => {
    const total = s.run.mode === 'scan' && x.total ? Math.min(x.total, 5000) : s.run.mode === 'sync' || s.run.mode === 'retry' ? null : x.total, pct = x.done ? 100 : total ? Math.min(99, (x.read / total) * 100) : 0, moving = !x.done && x.read > 0 && !total && busy(s);
    const parts = s.run.mode === 'scan' ? [`${n(x.read)} read`] : [x.created && `${n(x.created)} new`, x.updated && `${n(x.updated)} matched`, x.unchanged && `${n(x.unchanged)} unchanged`, x.skipped && `${n(x.skipped)} skipped`, x.failed && `${n(x.failed)} failed`].filter(Boolean);
    return h('div.lane', h('strong', x.label), h(`div.track${moving ? '.wait' : ''}`, { role: 'progressbar', 'aria-label': x.label, 'aria-valuenow': Math.round(pct) }, h('i', { style: moving ? {} : { width: `${pct}%` } })), h('span.small.soft.num', parts.join(', ') || (x.done ? 'Nothing to move' : 'Waiting')));
  })));
}
function progress(m, v) {
  const box = h('div'), note = h('p.soft'); const paint = (s) => { box.replaceChildren(lanes(m, s)); note.textContent = s.control === 'pause' ? 'Pausing after the current batch…' : !s.run.setup ? 'Creating fields and pipelines…' : 'Keep this page open for the fastest import. If you leave, it carries on in the background at a slower pace.'; };
  paint(m); if (busy(m)) drive(m, v, paint);
  const T = { scan: 'Checking your data', test: 'Test import', full: 'Full import', sync: 'Syncing changes', retry: 'Retrying failed records', rollback: 'Undoing the import' };
  return h('section.card', h('div.row.between', h('h2', T[m.run.mode]), busy(m) && h('button', { onclick: act(async () => { await api('POST', `/migrations/${m.id}/pause`); toast('Pausing after the current batch.'); }) }, 'Pause'), m.status === 'paused' && h('button.primary', { onclick: act(async () => { await api('POST', `/migrations/${m.id}/resume`); draw(); }) }, 'Resume')), m.run.error && h('p.msg.bad', `Stopped: ${m.run.error} Nothing is lost. Fix the cause, then press Resume.`), box, busy(m) && note);
}

function bars(rows, fmt) { const max = Math.max(1, ...rows.map((r) => r.v)); return h('div.bars', rows.map((r) => h('div.bar', { title: `${r.label}: ${fmt(r)}` }, h('span', r.label), h('span.plot', h('i', { style: { width: `${(r.v / max) * 100}%` } })), h('span.num.small', fmt(r))))); }
async function tabHealth(m, v) {
  if (busy(m) && m.run.mode === 'scan') return progress(m, v);
  const x = m.health, start = h(`button${x ? '' : '.primary'}`, { disabled: busy(m), onclick: run(m, 'scan') }, x ? 'Check again' : 'Check my data');
  if (!x) return [m.run?.mode === 'scan' && m.status === 'paused' && progress(m, v), h('section.card', h('h2', 'Know what you are moving'), h('p.soft', 'Finds duplicates, bad emails, opt-outs, empty fields and deals without contacts. It only reads, and covers up to 5,000 records of each type.'), h('div', start))];
  const people = x.objects.filter((o) => m.schema.objects.find((y) => y.key === o.key)?.role === 'contacts'), empty = x.objects.reduce((a, o) => a + o.empty, 0), top = Math.max(1, ...x.months.map((y) => y[1]));
  return [h('section.card', h('div.row.between', h('h2', 'Data health'), start), h('div.figs', x.score !== null && h('div.fig', h('b', `${x.score}%`), h('span', 'of contacts are clean')), h('div.fig', h('b', n(people.reduce((a, o) => a + (o.total ?? o.scanned), 0))), h('span', 'contacts to move')), h('div.fig', h('b', n(empty)), h('span', 'fields are always empty')), h('div.fig', h('b', x.minutes < 90 ? `${x.minutes} min` : `${Math.round(x.minutes / 60)} hours`), h('span', 'estimated import time')))),
    h('section.card', h('h2', 'What to know before you import'), !x.issues.length ? h('p', 'No problems found.') : h('div.scroll', h('table', h('tbody', x.issues.map((i) => h('tr', h('td', h(`span.pill${{ high: '.bad', low: '.warn', info: '' }[i.severity]}`, { high: 'Fix', low: 'Check', info: 'Note' }[i.severity])), h('td', i.text), h('td.r', n(i.n)), h('td.r', i.pct === null ? '' : `${i.pct}%`))))))),
    x.stages.length > 0 && h('section.card', h('h2', 'Deal value by stage'), bars(x.stages.map((s) => ({ label: s.stage, v: s.value, c: s.count })), (r) => `${money(r.v)} (${n(r.c)} deals)`)),
    x.months.length > 1 && h('section.card', h('h2', 'Contacts created per month'), h('div.cols', { role: 'img', 'aria-label': `Contacts created per month, from ${x.months[0][0]} to ${x.months.at(-1)[0]}` }, x.months.map(([k, c]) => h('div', { title: `${k}: ${n(c)} contacts` }, h('i', { style: { height: `${(c / top) * 100}%` } })))), h('div.row.between.small.soft', h('span', x.months[0][0]), h('span', `Peak: ${n(top)} in a month`), h('span', x.months.at(-1)[0]))),
    h('section.card', h('h2', 'How full each field is'), x.objects.filter((o) => o.fields.length).map((o) => h('details', h('summary', `${o.label} (${o.fields.length} fields, ${o.empty} empty)`), bars(o.fields.slice(0, 60).map((f) => ({ label: f.label, v: f.pct })), (r) => `${r.v}% filled`)))),
    h('div', h('button.primary', { onclick: () => { state.tab = 'map'; draw(); } }, 'Continue to mapping'))];
}

async function tabMap(m) {
  const plan = structuredClone(m.plan), P = `/migrations/${m.id}`, locked = busy(m), T = m.target; let dirty = false;
  const touch = () => { dirty = true; bar.querySelector('span').textContent = 'You have unsaved changes.'; };
  const where = { contacts: 'Contacts', companies: 'Companies', opportunities: 'Opportunities', object: 'Custom object', notes: 'Notes', tasks: 'Tasks' };
  const objs = m.schema.objects.map((o) => {
    const holder = h('div'); const p = plan.objects[o.key];
    const paint = () => {
      const model = { contacts: 'contact', opportunities: 'opportunity' }[p.target];
      const choices = [['skip', 'Do not import'], ...(p.target === 'companies' ? [] : [['new', p.target === 'object' ? 'Import this field' : 'Create a new field']]), ...me.targets[p.target].map((t) => [`std:${t.key}`, t.label]), ...T.fields.filter((f) => f.model === model).map((f) => [`cf:${f.id}`, `${f.name} (custom field)`])];
      const used = p.fields.filter((f) => f.to !== 'skip').length;
      holder.replaceChildren(h('section.card', h('div.row.between', h('label.check', h('input', { type: 'checkbox', checked: p.enabled, disabled: locked, onchange: (e) => { p.enabled = e.target.checked; touch(); paint(); } }), h('span', o.label, h('small', `${o.count === null ? '' : `${n(o.count)} records, `}goes to ${where[p.target]}`))), o.flexible && p.enabled && select(p.target, ['contacts', 'companies', 'opportunities', 'object'].map((t) => [t, where[t]]), async (t) => { try { p.fields = await api('POST', `${P}/suggest`, { object: o.key, target: t }); p.target = t; touch(); paint(); } catch (e) { toast(e.message); } }, `What ${o.label} becomes`)),
        p.enabled && o.fields.length > 0 && h('details', { open: used > 0 && used < 16 }, h('summary', `${used} of ${o.fields.length} fields mapped`), h('div.scroll', h('table', h('thead', h('tr', h('th', 'Old field'), h('th', 'Goes to'), h('th', 'Why we suggest this'))), h('tbody', o.fields.map((f) => { const x = p.fields.find((y) => y.from === f.key), why = h('td.small.soft', x.why); return h('tr', h('td', f.label, h('div.small.soft', f.type)), h('td', h('select', { disabled: locked, 'aria-label': `${f.label} goes to`, onchange: (e) => { x.to = e.target.value; x.why = 'Chosen by you'; why.textContent = x.why; touch(); } }, choices.map(([a, b]) => opt(a, b, x.to)))), why); })))))));
    };
    paint(); return holder;
  });
  const pipes = m.schema.pipelines.length > 0 && h('section.card', h('h2', 'Pipelines and stages'), m.schema.pipelines.map((p) => { const c = plan.pipelines[p.id], box = h('div.stack'); const paint = () => { const t = T.pipelines.find((x) => x.id === c.to); box.replaceChildren(field(p.name, select(c.to, [['new', 'Create this pipeline'], ['skip', 'Do not import its deals'], ...T.pipelines.map((x) => [x.id, `Use "${x.name}"`])], (x) => { c.to = x; touch(); paint(); })), t ? h('div.grid2', p.stages.map((s) => field(s.name, select(c.stages[s.id] || '', [['', `First stage (${t.stages[0]?.name})`], ...t.stages.map((x) => [x.id, x.name])], (x) => { c.stages[s.id] = x; touch(); })))) : h('p.small.soft', p.stages.map((s) => s.name).join(' → '))); }; paint(); return box; }));
  const owners = m.schema.owners.length > 0 && h('section.card', h('h2', 'Owners'), h('p.soft', 'People are matched by email. Records of anyone left unassigned come in without an owner.'), h('div.grid2', m.schema.owners.map((o) => field(o.name, select(plan.owners[o.id] || '', [['', 'Leave unassigned'], ...T.users.map((u) => [u.id, u.name])], (x) => { plan.owners[o.id] = x; touch(); })))));
  const O = plan.options, options = h('section.card', h('h2', 'Import options'), h('div.grid2', field('Tag every contact with', h('input', { value: O.tag, maxLength: 60, oninput: (e) => { O.tag = e.target.value; touch(); } }), 'Use it to start a workflow or build a smart list.'), field('If a contact already exists', select(O.existing, [['update', 'Update it with the old CRM data'], ['keep', 'Keep it, only add the tag and links']], (x) => { O.existing = x; touch(); }), 'Contacts are matched by email or phone.'), field('Dates like 03/04/2026 mean', select(O.dateOrder, [['mdy', 'March 4 (US)'], ['dmy', '3 April (most other countries)']], (x) => { O.dateOrder = x; touch(); })), field('Default country code', h('input', { value: O.country, maxLength: 2, placeholder: T.country || 'US', oninput: (e) => { O.country = e.target.value; touch(); } }), 'Two letters. Used for phone numbers without a country code.')));
  const result = h('div'); const show = (r) => result.replaceChildren(...[r.problems.length > 0 && h('div.msg.bad', h('ul', r.problems.map((x) => h('li', x)))), r.warnings.length > 0 && h('div.msg.warn', h('ul', r.warnings.map((x) => h('li', x))))].filter(Boolean));
  show(await api('GET', `${P}/check`));
  const bar = h('section.card', result, h('div.row', h('button.primary', { disabled: locked, onclick: act(async () => { const r = await api('PUT', `${P}/plan`, plan); show(r); dirty = false; if (!r.problems.length) { toast('Mapping saved.'); state.tab = 'import'; draw(); } }) }, 'Save and continue'), h('span.soft', '')));
  return [h('p.soft', 'We matched what we could. Check each list, because this decides where everything lands.'), ...objs, pipes, owners, options, bar].filter(Boolean);
}

async function tabImport(m, v) {
  const P = `/migrations/${m.id}`, file = me.sources[m.source].kind === 'files', idle = !busy(m), tested = (m.history || []).some((x) => x.mode === 'test'), full = !!m.lastFull, out = [];
  const [check, errs] = await Promise.all([api('GET', `${P}/check`), api('GET', `${P}/errors`)]);
  if (check.problems.length) out.push(h('div.msg.bad', h('ul', check.problems.map((x) => h('li', x)))));
  if (m.run && (busy(m) || m.status === 'paused' || m.run.mode !== 'scan')) out.push(progress(m, v));
  if (m.log?.length) out.push(h('div.msg.warn', h('ul', m.log.slice(-8).map((x) => h('li', x)))));
  if (idle && m.status !== 'paused') {
    if (m.needsPayment) out.push(h('section.card', h('h2', 'Pay to unlock the full import'), h('p.soft', `The data check and the test import are free. The full move costs ${new Intl.NumberFormat(undefined, { style: 'currency', currency: me.currency }).format(me.price)}, paid once.`), h('div.row', h('button.primary', { onclick: act(async () => { const tab = cfg.demo ? null : window.open('', '_blank'); try { const r = await api('POST', `${P}/checkout`); if (r.paid) { tab?.close(); return draw(); } if (tab) tab.location = r.url; else location.href = r.url; } catch (e) { tab?.close(); throw e; } }) }, 'Pay now'), h('button', { onclick: act(async () => { const r = await api('POST', `${P}/checkout/verify`); toast(r.paid ? 'Payment received.' : 'No payment found yet. Try again in a moment.'); if (r.paid) draw(); }) }, 'I have paid'))));
    const blocked = check.problems.length > 0;
    out.push(h('section.card', h('h2', full ? 'Next steps' : 'Start small, then move everything'), h('p.soft', full ? 'Running the full import again is safe. It only touches records that are new or changed.' : 'The test moves up to 50 records of each type. Look at them in your CRM before you run the full import. Deals and notes whose contact is not in the test are left for the full run.'), h('div.row', !full && h(`button${tested ? '' : '.primary'}`, { disabled: blocked, onclick: run(m, 'test') }, tested ? 'Test again' : 'Run test import'), h(`button${tested && !full ? '.primary' : ''}`, { disabled: blocked || m.needsPayment, onclick: run(m, 'full') }, full ? 'Run full import again' : 'Run full import'), full && !file && h('button.primary', { onclick: run(m, 'sync') }, 'Sync changes now'))));
    if (full && !file) { const hrs = h('select', { 'aria-label': 'How often' }, opt('1', 'every hour', String(m.sync?.hours)), opt('6', 'every 6 hours', String(m.sync?.hours)), opt('24', 'once a day', String(m.sync?.hours || 24))); out.push(h('section.card', h('h2', 'Keep both CRMs in step until switch-over'), h('p.soft', 'New and changed records in the old CRM are copied over on a schedule. The old CRM wins if both sides changed, so turn this off on switch-over day. Deletions are not copied.'), h('div.row', h('div', hrs), h(`button${m.sync?.enabled ? '' : '.primary'}`, { onclick: act(async () => { await api('POST', `${P}/sync`, { enabled: !m.sync?.enabled, hours: Number(hrs.value) }); draw(); }) }, m.sync?.enabled ? 'Turn off sync' : 'Turn on sync'), m.sync?.enabled && h('span.soft', `Next: ${when(m.sync.nextAt)}`)))); }
  }
  const failed = errs.filter((e) => e.level === 'error'), unknown = failed.filter((e) => e.unknown);
  if (errs.length) out.push(h('section.card', h('div.row.between', h('h2', 'Records that need attention'), h('div.row', failed.length > unknown.length && idle && full && h('button', { onclick: run(m, 'retry') }, 'Retry failed'), h('button', { onclick: act(async () => { const r = await fetch(`/api${P}/errors.csv`, { headers: { Authorization: `Bearer ${token}` } }); if (!r.ok) throw new Error('The list could not be downloaded.'); save('migration-issues.csv', await r.text(), 'text/csv'); }) }, 'Download list'))),
    unknown.length > 0 && h('div.msg.warn', h('p', `${unknown.length} records may or may not exist, because the CRM stopped answering while they were being created. Look for them first, so you do not get doubles.`), h('button.link', { onclick: act(async () => { await api('POST', `${P}/errors/recheck`); toast('They will be tried again on the next run.'); draw(); }) }, 'I checked, and they are missing. Allow another try.')),
    h('div.scroll', h('table', h('thead', h('tr', ['Record', 'Type', 'What happened'].map((t) => h('th', t)))), h('tbody', errs.slice(0, 50).map((e) => h('tr', h('td', e.label), h('td', e.objectLabel), h('td', h(`span.pill${{ error: '.bad', warn: '.warn' }[e.level] || ''}`, { error: 'Failed', warn: 'Imported', skipped: 'Skipped' }[e.level]), ' ', e.message)))))), errs.length > 50 && h('p.soft', 'Showing the first 50. Download the list to see them all.')));
  if (idle && m.setupDone && m.status !== 'rolled_back') { const word = h('input', { placeholder: 'Type UNDO', 'aria-label': 'Type UNDO to confirm', style: { maxWidth: '150px' } }); out.push(h('section.card', h('details', h('summary', 'Undo this import'), h('div.stack', h('p', 'Deletes the contacts, companies, deals, notes, tasks and custom records this migration created, including anything your team has added to those contacts since. Records that already existed stay, with the changes the import made to them. New fields and pipelines also stay.'), h('div.row', word, h('button.danger', { onclick: act(async () => { await api('POST', `${P}/run`, { mode: 'rollback', confirm: word.value.trim() }); draw(); }) }, 'Delete imported records')))))); }
  return out;
}

async function tabAuto(m) {
  const { found, built } = await api('GET', `/migrations/${m.id}/automations`); let pick = null;
  const name = h('input', { maxLength: 120, placeholder: 'New lead follow-up' }), text = h('textarea', { placeholder: 'SMS: Hi {{contact.first_name}}, thanks for getting in touch!\nWait 2 days\nTag: followed-up\nCreate a task to call them' }), out = h('div');
  const send = (preview) => act(async () => { const r = await api('POST', `/migrations/${m.id}/automations`, { name: name.value, text: text.value, preview }); if (!preview) { toast('Draft workflow created.'); return draw(); } out.replaceChildren(h('div.stack', h('p', r.actions.length ? `Built for you: ${r.actions.join(' → ')}` : 'No steps can be built automatically yet.'), r.todo.length > 0 && h('div.msg.warn', h('p', 'You add these by hand:'), h('ul', r.todo.map((x) => h('li', x)))))); });
  return [h('p.soft', 'CRMs do not let automations be copied across, so we rebuild them as drafts. Nothing is published until you check it and switch it on.'),
    found.length > 0 && h('section.card', h('h2', 'Found in your old CRM'), h('div.scroll', h('table', h('tbody', found.map((a) => h('tr', h('td', h('strong', a.name)), h('td', h('span.pill', a.active ? 'On' : 'Off')), h('td.r', h('button', { onclick: () => { name.value = a.name; text.value = a.text; out.replaceChildren(); text.scrollIntoView({ block: 'center' }); text.focus(); } }, 'Rebuild')))))))),
    h('section.card', h('h2', 'Build a workflow'), field('Name', name), field('Steps, one per line', text, 'These become real steps: "Wait 2 days", "SMS: …", "Tag: …", "Webhook: https://…". Anything else is listed for you to add.'), h('div.row', h('button.primary', { onclick: send(false) }, 'Create draft workflow'), h('button', { onclick: send(true) }, 'Preview')), out),
    built.length > 0 && h('section.card', h('h2', 'Drafts created'), built.map((w) => h('details', h('summary', w.name), h('ul', ['Check the trigger. It is set to "Contact created" as a placeholder.', ...w.todo, ...w.warnings].map((x) => h('li', x))))))].filter(Boolean);
}

async function tabReport(m) {
  const r = await api('GET', `/migrations/${m.id}/report`); if (!m.history?.some((x) => x.mode !== 'scan')) return h('section.card', h('h2', 'Nothing to report yet'), h('p.soft', 'Run an import and the proof appears here: what was in the old CRM, what arrived, and what did not.'));
  const sum = (k) => r.rows.reduce((a, x) => a + (x[k] || 0), 0), good = r.checks.every((c) => c.found === c.expected);
  return [h('section.card', h('div.figs', h('div.fig', h('b', n(sum('moved'))), h('span', 'records in the new CRM')), h('div.fig', h('b', money(r.stages.reduce((a, s) => a + s.value, 0))), h('span', 'deal value moved')), h('div.fig', h('b', n(sum('skipped'))), h('span', 'skipped')), h('div.fig', h('b', n(sum('failed'))), h('span', 'failed')))),
    h('section.card', h('h2', 'Old CRM compared with new'), h('div.scroll', h('table', h('thead', h('tr', h('th', 'Object'), ['In old CRM', 'Moved', 'Skipped', 'Failed', 'Not yet moved'].map((t) => h('th.r', t)))), h('tbody', r.rows.map((x) => h('tr', h('td', x.label), [x.total, x.moved, x.skipped, x.failed, x.missing].map((y) => h('td.r', n(y)))))))), h('p.small.soft', 'Counts for the old CRM were taken at the last refresh. Duplicate contacts count as moved, because they are merged into one.')),
    r.checks.length > 0 && h('section.card', h('h2', 'Live check against your CRM'), h('p.soft', good ? 'Every total matches.' : 'Some totals differ. New records can take a minute to show up in search, and edits made since the import also change these numbers.'), h('div.scroll', h('table', h('thead', h('tr', h('th', 'Check'), h('th.r', 'We sent'), h('th.r', 'CRM has'), h('th.r', 'Result'))), h('tbody', r.checks.map((c) => h('tr', h('td', c.label), h('td.r', n(c.expected)), h('td.r', n(c.found)), h('td.r', h(`span.pill${c.found === c.expected ? '' : '.warn'}`, c.found === c.expected ? 'Match' : c.found === null ? 'Not available' : 'Different')))))))),
    r.stages.length > 0 && h('section.card', h('h2', 'Deal value moved, by stage'), bars(r.stages.map((s) => ({ label: s.stage, v: s.value, c: s.count })), (x) => `${money(x.v)} (${n(x.c)} deals)`)),
    h('section.card', h('h2', 'History'), h('div.scroll', h('table', h('thead', h('tr', ['Run', 'Finished', 'Time taken'].map((t) => h('th', t)), ['New', 'Matched', 'Failed'].map((t) => h('th.r', t)))), h('tbody', [...m.history].reverse().map((x) => { const sec = Math.round((Date.parse(x.at) - Date.parse(x.startedAt)) / 1000); return h('tr', h('td', { scan: 'Data check', test: 'Test', full: 'Full import', sync: 'Sync', retry: 'Retry', rollback: 'Undo' }[x.mode]), h('td', when(x.at)), h('td', sec < 90 ? `${sec} s` : `${Math.round(sec / 60)} min`), [x.created, x.updated, x.failed].map((y) => h('td.r', n(y)))); })))))].filter(Boolean);
}

// ---- tools ----
async function picker() { if (!me.company || me.location) return { el: null, get: () => me.location }; const l = await api('GET', '/locations'); let v = ''; return { el: field('Create it in', select('', [['', 'Choose an account'], ...l.map((x) => [x.id, x.name])], (x) => (v = x))), get: () => v }; }
async function course() {
  const p = await picker(), title = h('input', { maxLength: 150, placeholder: 'Client Accelerator' }), text = h('textarea.code', { rows: 14, placeholder: '# Module 1: Getting started\n## Welcome | https://www.loom.com/share/abc123\nWatch this first.\n\n## Set your goals\nWrite down three goals.\n\n# Module 2: First clients\n## Your offer | https://youtu.be/abc123' }), out = h('div'); let id = null;
  text.addEventListener('input', () => { id = null; }); title.addEventListener('input', () => { id = null; });
  return [h('div', h('h1', 'Course builder'), h('p.soft', 'Rebuild a Skool classroom, or any other course, from a simple outline.')), h('section.card', p.el, field('Course name', title), field('Outline', text, 'Start modules with # and lessons with ##. Put a video link after a | character. Lines below a lesson become its text. Only copy content you own.'), h('div.row', h('button.primary', { onclick: act(async () => { let r; do { r = await api('POST', '/tools/course', { id, title: title.value, outline: text.value, locationId: p.get() }); id = r.id; out.replaceChildren(h('p.msg', r.done ? `Done. ${r.lessons} lessons were created as drafts. Check them, then publish.` : `${r.lessons} of ${r.total} lessons created…`)); } while (!r.done); id = null; }) }, 'Create course'), h('button', { onclick: act(async () => { const r = await api('POST', '/tools/course', { preview: true, outline: text.value }); out.replaceChildren(...r.modules.map((m) => h('div', h('h3', m.title), h('ul', m.lessons.map((l) => h('li', l.title, l.link && h('span.soft', ' (video)'))))))); }) }, 'Preview')), out)];
}
async function site() {
  const url = h('input', { type: 'url', placeholder: 'https://example.com' }), own = h('input', { type: 'checkbox' }), out = h('div.stack');
  const load = async (u) => {
    const r = await api('POST', '/tools/site', { url: u, owner: own.checked }), code = h('textarea.code', { value: r.code, readOnly: true, 'aria-label': 'Page code' }); url.value = r.url;
    const copy = (t) => act(async () => { try { await navigator.clipboard.writeText(t); toast('Copied.'); } catch { code.select(); toast('Press Ctrl+C or Cmd+C to copy.'); } });
    out.replaceChildren(h('section.card', h('div.row.between', h('h2', r.title || 'Untitled page'), h('button.primary', { onclick: copy(r.code) }, 'Copy page code')), r.words < 40 && h('p.msg.warn', 'Very little text was found. This site is probably built in the browser, so it cannot be read this way.'), h('div.scroll', h('table', h('tbody', [['Page path', r.slug], ['Page title', r.title], ['Search description', r.description || 'None'], ['Words', n(r.words)], ['Images', n(r.images.length)]].map(([a, b]) => h('tr', h('th', a), h('td', b)))))),
      h('ol', ['In your CRM, open Sites and add a blank page.', 'Set the path, title and description from the table above.', 'Add a "Code" element, paste the page code and save.', 'Upload the images to your media library and swap the links, so the page keeps working when the old site closes.', 'Set up a redirect if the page address changes.'].map((t) => h('li', t))),
      h('iframe.preview', { sandbox: '', srcdoc: r.code, title: 'Preview' }), code, r.images.length > 0 && h('details', h('summary', `Images (${r.images.length})`), h('ul', r.images.map((i) => h('li', h('a', { href: i.src, target: '_blank', rel: 'noopener' }, i.alt || i.src))))),
      r.forms.length > 0 && h('div.msg.warn', h('p', 'Forms cannot be copied. Rebuild these in your CRM:'), h('ul', r.forms.map((f) => h('li', f.map((x) => x.name).join(', ')))))),
    r.links.length > 0 && h('section.card', h('h2', 'Other pages on this site'), h('div.scroll', h('table', h('tbody', r.links.slice(0, 40).map((l) => h('tr', h('td', decodeURI(new URL(l).pathname)), h('td.r', h('button', { onclick: act(async () => { await load(l); scrollTo(0, 0); }) }, 'Get this page')))))))) || '');
  };
  return [h('div', h('h1', 'Website mover'), h('p.soft', 'Your CRM does not let apps create website pages, so this turns an existing page into clean code you can paste in.')), h('section.card', field('Page address', url), h('label.check', own, h('span', 'I own this website or have permission to copy it')), h('div', h('button.primary', { onclick: act(() => load(url.value)) }, 'Get page'))), out];
}
async function company() {
  const a = await api('GET', '/company'), b = a.brand, name = h('input', { value: b.name || '', maxLength: 60, placeholder: cfg.appName }), logo = h('input', { type: 'url', value: b.logo || '', placeholder: 'https://…/logo.png' }), color = h('input', { type: 'color', value: b.color || '#0b6b5d' }), price = h('input', { type: 'number', min: 0, step: 'any', value: a.price }), cur = h('input', { value: a.currency, maxLength: 3 }), key = h('input', { type: 'password', autocomplete: 'off', placeholder: a.stripe ? 'Saved. Enter a new one to replace it.' : 'rk_live_…' });
  const put = (x) => act(async () => { await api('PUT', '/company', { brand: { name: name.value, logo: logo.value, color: color.value }, price: price.value, currency: cur.value, stripeKey: key.value, ...x }); me = await api('GET', '/me'); theme(); toast('Saved.'); draw(); });
  return [h('h1', 'Company settings'), h('section.card', h('h2', 'Your brand'), h('div.grid2', field('App name', name), field('Logo address', logo), field('Colour', color))), h('section.card', h('h2', 'Sell migrations to your clients'), h('p.soft', 'Clients can check their data and run a test for free, then pay you to unlock the full import. The money goes straight to your Stripe account. Migrations you run yourself are never charged.'), h('div.grid2', field('Price per migration', price, 'Set 0 to make it free.'), field('Currency', cur), field('Stripe key', key, 'Use a restricted key with write access to Checkout Sessions.')), a.stripe && h('div', h('button.danger', { onclick: put({ removeStripe: true, price: 0 }) }, 'Remove Stripe key'))), h('div', h('button.primary', { onclick: put({}) }, 'Save'))];
}
boot().catch((e) => $app.replaceChildren(h('main.note', h('h1', 'The app could not open'), h('p', e.message))));

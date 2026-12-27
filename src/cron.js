import { getStore } from './store.js';
import { ACTIVE, start, tick } from './engine/runner.js';
import { config } from './config.js';

/** Continue unfinished runs and start due syncs, so migrations keep going with the browser closed. */
export async function runDue(budget = config.tickMs + 10000) {
  const store = await getStore(), end = Date.now() + budget; let worked = 0, synced = 0;
  for (const m of await store.find('migrations', { 'sync.enabled': true, 'sync.nextAt': { lt: Date.now() }, status: 'done' }, { limit: 20 })) {
    await store.patch('migrations', m._id, { 'sync.nextAt': Date.now() + m.sync.hours * 3600e3 });
    try { await start(m, 'sync', { since: m.lastFull }); synced++; } catch (e) { console.error('sync did not start', m._id, e.message); }
  }
  const list = await store.find('migrations', { status: { in: ACTIVE } }, { limit: 20 });
  for (const [i, m] of list.entries()) { const left = end - Date.now(); if (left < 3000) break; if (await tick(m._id, Math.floor(left / (list.length - i)))) worked++; }
  return { worked, synced };
}

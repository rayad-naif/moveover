import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { request } from '../src/http.js';

// People see "company" and "account". The platform's name and its own words for them never appear.
const BANNED = /high\s?level|\bghl\b|agenc(y|ies)|sub-?\s?accounts?/i;
const read = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => `${dir}/${f}`).filter((f) => fs.statSync(f).isFile());

test('the front end never uses the platform name, "agency" or "sub-account"', () => {
  for (const f of [...read('public'), ...read('src/pages')]) {
    // Setting names such as config.ghl.installUrl stay on the server.
    const text = fs.readFileSync(f, 'utf8').replace(/config\.ghl\.\w+/g, ''); assert.equal(text.match(BANNED)?.[0], undefined, f);
  }
  for (const f of read('src').filter((x) => x.endsWith('.js'))) for (const m of fs.readFileSync(f, 'utf8').matchAll(/new UserError\((['"`])(.*?)\1/g)) assert.doesNotMatch(m[2], BANNED, f);
});

test('platform error messages are reworded, other CRMs keep theirs', async (t) => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'HighLevel: this sub-account is not part of an agency. GoHighLevel agencies and SubAccounts only, see GHL' }), { status: 400 });
  await assert.rejects(request('https://x.test', { label: 'CRM' }), (e) => { assert.doesNotMatch(e.message, BANNED); assert.match(e.message, /this account is not part of a company/); assert.match(e.body.message, /HighLevel/); return true; });
  await assert.rejects(request('https://x.test', { label: 'HubSpot' }), /HighLevel/);
});

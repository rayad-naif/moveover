import express from 'express';
import fs from 'node:fs';
import { config } from '../config.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const file = (name) => fs.readFileSync(new URL(`./${name}.html`, import.meta.url), 'utf8');
const mail = config.supportEmail && `<a href="mailto:${esc(config.supportEmail)}">${esc(config.supportEmail)}</a>`;
// Values are escaped here, so the pages can use them as they are.
const values = {
  app: esc(config.appName), crm: esc(config.crmName),
  owner: esc(config.legalName || `the publisher of ${config.appName}`), Owner: esc(config.legalName || `The publisher of ${config.appName}`),
  support: mail || 'the support address on the app’s marketplace listing',
  law: config.legalCountry ? `These terms follow the laws of ${esc(config.legalCountry)}.` : 'These terms follow the laws of the place where the publisher is established.',
  install: config.demo ? '<a class="cta" href="/app">Open the demo</a>' : config.ghl.installUrl ? `<a class="cta" href="/oauth/start">Install for your agency</a>` : '<a class="cta" href="/docs#install">How to install</a>',
};
const LIST = {
  '/': ['home', `${config.appName}: move any CRM into ${config.crmName}`, 'Move contacts, deals, pipelines, notes and tasks from HubSpot, Salesforce, Pipedrive, monday.com, Skool or CSV, with a test run, a proof report and an undo.'],
  '/docs': ['docs', `Guide: ${config.appName}`, 'How to install the app, connect each CRM, map fields, run an import and charge clients.'],
  '/privacy': ['privacy', `Privacy policy: ${config.appName}`, 'What the app reads, stores and deletes.'],
  '/terms': ['terms', `Terms of service: ${config.appName}`, 'The rules for using the app.'],
};
const nav = (at) => [['/docs', 'Guide'], ['/privacy', 'Privacy'], ['/terms', 'Terms']].map(([u, t]) => `<a href="${u}"${u === at ? ' aria-current="page"' : ''}>${t}</a>`).join('');
const layout = (url, title, about, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="description" content="${esc(about)}"><link rel="canonical" href="${esc(config.appUrl + url)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(about)}"><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/site.css"></head>
<body><a class="skip" href="#main">Skip to content</a><header><a class="name" href="/">${values.app}</a><nav aria-label="Main">${nav(url)}</nav></header>
<main id="main">${body}</main>
<footer><p>${values.app} is an independent app. It is not affiliated with or endorsed by ${/^your crm$/i.test(config.crmName) ? '' : `${values.crm}, `}HubSpot, Salesforce, Pipedrive, monday.com, Skool or Stripe. Their names belong to their owners.</p><p>Support: ${values.support}</p></footer></body></html>`;

export const pages = express.Router();
for (const [url, [name, title, about]] of Object.entries(LIST)) {
  const html = layout(url, title, about, file(name).replace(/\{\{(\w+)\}\}/g, (_, k) => { if (!(k in values)) throw new Error(`Unknown value ${k} in ${name}.html`); return values[k]; }));
  pages.get(url, (_q, s) => s.set('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400').type('html').send(html));
}

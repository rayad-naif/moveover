# MoveOver

A CRM Marketplace app that moves a business from HubSpot, Salesforce, Pipedrive, monday.com, Skool or CSV files into a CRM account. Agencies install it once, use it for every client, and can charge clients through their own Stripe.

## Try it

```bash
npm install
```

```bash
npm run demo
```

Open http://localhost:3000/app. The demo simulates both CRMs, so no accounts are needed. Use `/app?as=client` to see what a client sees.

## What it does

| Part | Details |
| --- | --- |
| Data health | Duplicates, bad emails and phones, opt-outs, empty fields, deal value by stage, estimated time. Read-only, up to 5,000 records per type |
| Mapping | Suggests a place for every field, pipeline, stage and owner. The user approves it |
| Import | Test run (50 per type), full run, pause, resume, retry failed, undo |
| Sync | Copies new and changed records hourly, every 6 hours or daily until switch-over |
| Report | Old against new, live totals from the CRM, deal value by stage, history, CSV of issues |
| Automations | Rebuilds simple steps as draft workflows and lists the rest |
| Course builder | Turns an outline into draft modules and lessons |
| Website mover | Turns a public page into clean code to paste in |
| Company settings | Name, logo, colour, price per migration, own Stripe key |

## What moves

| Source | Connects with | Moves | Does not move |
| --- | --- | --- | --- |
| HubSpot | Service key | Contacts, companies, deals, custom objects, notes, tasks, workflow outlines | Emails, calls, files, sites, forms |
| Salesforce | External Client App, client credentials flow | Contacts, leads, accounts, opportunities, custom objects, classic notes, tasks, Flow names | Files, enhanced notes, email history |
| Pipedrive | API token | People, organizations, deals (archived too), notes, activities | Automations (no API), files, emails |
| monday.com | API token | Boards as contacts, companies, deals or custom objects; updates as notes | Automations (no API), files, mirror and formula columns |
| Skool | Member CSV export | Members and their answers, tier and so on. Classroom through the Course builder | Posts, comments, points, payment methods (no API or export) |
| CSV | Upload | Contacts, companies, deals, notes, tasks | |

The CRM has no API to create websites, funnels, forms or surveys. Company custom fields are not created.

## Set up

### 1. Database

Create a MongoDB Atlas cluster, add a database user, and allow access from anywhere (`0.0.0.0/0`), because Vercel has no fixed address. Copy the connection string.

### 2. Vercel

Import this repository, then add the variables from `.env.example`, which says where each value comes from. The app deploys without them and stays up. `APP_URL/health` lists what is missing. Redeploy after changing a variable.

Vercel's free plan does not allow commercial use, so move to Pro before you sell.

### 3. Marketplace app

In the developer portal, create an app with **Sub-account** as the target user, installable by agencies and sub-accounts, then fill in:

| Setting | Value |
| --- | --- |
| Redirect URL | `APP_URL/oauth/callback` |
| Webhook URL | `APP_URL/webhooks/crm` |
| Custom page (left menu) | `APP_URL/app` |
| Website, documentation | `APP_URL/`, `APP_URL/docs` |
| Privacy policy, terms | `APP_URL/privacy`, `APP_URL/terms` |
| Client Keys | Add one, copy to `GHL_CLIENT_ID` and `GHL_CLIENT_SECRET` |
| Shared Secret (SSO key) | Generate, copy to `GHL_SHARED_SECRET` |
| Install link | Show, copy to `GHL_INSTALL_URL` |

Scopes, each used by the app:

```
oauth.readonly oauth.write locations.readonly users.readonly
contacts.readonly contacts.write notes.readonly notes.write
businesses.readonly businesses.write
opportunities.readonly opportunities.write pipelines.create
locations/customFields.readonly locations/customFields.write
objects/schema.readonly objects/schema.write objects/record.readonly objects/record.write
associations.readonly associations.write associations/relation.write
workflows.readonly workflows.write courses.write
```

### 4. Background runs

Add `APP_URL` and `CRON_SECRET` as GitHub repository secrets for the included timer. On Vercel Pro, use a Vercel schedule instead: the steps are in `.github/workflows/background.yml`.

### 5. Legal pages

`/privacy` and `/terms` describe what this code does, using your `LEGAL_NAME`, `LEGAL_COUNTRY` and `SUPPORT_EMAIL`. Have a lawyer review them before you sell.

## API versions

Checked against each vendor's published documentation on 29 December 2026.

| Service | Version | Notes |
| --- | --- | --- |
| CRM | `Version: v4` | Webhook keys are fetched by key ID, as documented since 17 December 2026 |
| HubSpot | `2026-09` | Workflows are still read from `/automation/v4` |
| Salesforce | Newest the org offers | Read from `/services/data`. Uses an External Client App. Tasks use `queryAll`, so archived ones are included |
| Pipedrive | v2 | Notes and users exist only in v1. Archived deals come from `/deals/archived` |
| monday.com | `2026-10` | |
| Skool | No API | Member CSV export |

The workflow API is in limited availability. An account without it gets a clear message, and the steps stay on the to-do list.

## How it stays safe

- Every created record is written to an ID map, so runs can repeat without duplicates. Unchanged records are skipped by hash.
- If the CRM stops answering during a create, the record is flagged for a person to check and never retried silently.
- Existing contacts keep their tags. Email, call and SMS opt-outs are carried over as Do Not Disturb.
- Undo removes only records the app created. Changes made to records that already existed are not reversed.
- Source keys, tokens and Stripe keys are encrypted with AES-256-GCM. Failed records are kept encrypted so they can be retried.
- Installs that start on the home page use a random, single-use `state` tied to the browser. Marketplace installs arrive without one, which is safe because the callback signs nobody in.
- Webhooks must be signed, name this app's ID, and be newer than the current install.
- Uploaded CSV rows stay in the database until the migration is deleted or the app is uninstalled.

## Code map

`src/sources` reads the old CRMs, `src/engine` maps, imports and reports, `src/tools` holds workflows, courses and sites, `src/ghl.js` is the only file that talks to the new CRM, `src/demo.js` simulates it, and `src/pages` holds the public pages. `npm test` runs everything offline.

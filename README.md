# MoveOver

A CRM Marketplace app that moves a business from HubSpot, Salesforce, Pipedrive, monday.com, Skool or CSV files into a CRM account. Agencies install it once, use it for every client, and can charge clients through their own Stripe.

## Try it

```bash
npm install
```

```bash
npm run demo
```

Open http://localhost:3000. The demo simulates both CRMs, so no accounts are needed. Add `?as=client` to see what a client sees.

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
| Agency | Name, logo, colour, price per migration, own Stripe key |

## What moves

| Source | Connects with | Moves | Does not move |
| --- | --- | --- | --- |
| HubSpot | Private app token | Contacts, companies, deals, custom objects, notes, tasks, workflow outlines | Emails, calls, files, sites, forms |
| Salesforce | External Client App, client credentials flow | Contacts, leads, accounts, opportunities, custom objects, classic notes, tasks, Flow names | Files, enhanced notes, email history |
| Pipedrive | API token | People, organizations, deals, notes, activities | Automations (no API), files, emails |
| monday.com | API token | Boards as contacts, companies, deals or custom objects; updates as notes | Automations (no API), files, mirror and formula columns |
| Skool | Member CSV export | Members and their answers, tier and so on. Classroom through the Course builder | Posts, comments, points, payment methods (no API or export) |
| CSV | Upload | Contacts, companies, deals, notes, tasks | |

The CRM has no API to create websites, funnels, forms or surveys. Company custom fields are not created.

## Set up

1. **Database.** Create a MongoDB Atlas cluster and copy the connection string.
2. **Marketplace app.** Create an app that agencies can install, with sub-account access.
   - Redirect URL: `APP_URL/oauth/callback`
   - Webhook URL: `APP_URL/webhooks/crm`
   - Custom page: `APP_URL/`
   - Generate a Shared Secret under Advanced Settings, Auth
   - Scopes: `oauth.readonly oauth.write locations.readonly users.readonly contacts.readonly contacts.write businesses.readonly businesses.write opportunities.readonly opportunities.write pipelines.create locations/customFields.readonly locations/customFields.write objects/schema.readonly objects/schema.write objects/record.readonly objects/record.write associations.readonly associations.write associations/relation.write workflows.readonly workflows.write courses.write`
3. **Deploy.** Import the repository in Vercel and add the variables from `.env.example`. Vercel's free plan does not allow commercial use, so move to Pro before selling.
4. **Background runs.** Add the `APP_URL` and `CRON_SECRET` repository secrets for the included GitHub workflow, or use a Vercel Pro schedule.
5. **Workflows.** Each account must turn on the workflow API under Settings, Labs before drafts can be created.

## How it stays safe

- Every created record is written to an ID map, so runs can repeat without duplicates. Unchanged records are skipped by hash.
- If the CRM stops answering during a create, the record is flagged for a person to check and never retried silently.
- Existing contacts keep their tags. Email, call and SMS opt-outs are carried over as Do Not Disturb.
- Undo removes only records the app created. Changes made to records that already existed are not reversed.
- Source keys, tokens and Stripe keys are encrypted with AES-256-GCM. Failed records are kept encrypted so they can be retried.
- Uploaded CSV rows stay in the database until the migration is deleted or the app is uninstalled.

## Code map

`src/sources` reads the old CRMs, `src/engine` maps, imports and reports, `src/tools` holds workflows, courses and sites, `src/ghl.js` is the only file that talks to the new CRM, and `src/demo.js` simulates it. `npm test` runs everything offline.

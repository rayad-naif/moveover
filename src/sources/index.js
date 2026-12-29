import * as hubspot from './hubspot.js';
import * as pipedrive from './pipedrive.js';
import * as salesforce from './salesforce.js';
import * as monday from './monday.js';
import * as files from './files.js';
import { config } from '../config.js';
import { UserError } from '../http.js';

/**
 * Every source implements:
 *   connect(creds)                                  -> { account }
 *   discover(creds)                                 -> { objects, owners, pipelines, automations, notes }
 *   page(creds, object, { cursor, fields, limit, since, relations }) -> { records, next }
 *
 * A record is { id, fields, updatedAt, createdAt, owner, contacts:[id], companies:[id], deals:[id], pipeline, stage, status }.
 */
export const catalog = {
  hubspot: { name: 'HubSpot', kind: 'api', fields: [{ key: 'token', label: 'Service key', secret: true, hint: 'HubSpot: Development, Keys, Service keys, Create service key. Give it read access to contacts, companies, deals, owners, custom objects and automation. A private app token you already have also works.' }] },
  salesforce: { name: 'Salesforce', kind: 'api', fields: [
    { key: 'domain', label: 'My Domain URL', hint: 'Looks like https://yourcompany.my.salesforce.com' },
    { key: 'clientId', label: 'Consumer key', secret: true }, { key: 'clientSecret', label: 'Consumer secret', secret: true, hint: 'In Setup, create an External Client App with the Client Credentials flow on, a Run As user who can see every record, and the "api" scope.' }] },
  pipedrive: { name: 'Pipedrive', kind: 'api', fields: [{ key: 'token', label: 'API token', secret: true, hint: 'Pipedrive: Personal preferences, API. Use an admin user so every record is visible.' }] },
  monday: { name: 'monday.com', kind: 'api', fields: [{ key: 'token', label: 'Personal API token', secret: true, hint: 'monday: your avatar, Developers, My access tokens.' }] },
  skool: { name: 'Skool', kind: 'files', fields: [], hint: 'Skool has no public API. As a group admin, open Members and use Export CSV, then upload that file here. Rebuild your classroom with the Course builder.' },
  csv: { name: 'CSV files (any CRM)', kind: 'files', fields: [], hint: 'Works with exports from Zoho, Keap, ActiveCampaign, Close, Airtable, Google Sheets and others.' },
};
const adapters = { hubspot, pipedrive, salesforce, monday, skool: files, csv: files };

export async function sourceFor(migration, creds) {
  if (config.demo && catalog[migration.source]?.kind === 'api') return (await import('../demo.js')).demoSource(migration.source);
  const a = adapters[migration.source];
  if (!a) throw new UserError('Unknown source');
  const c = { ...creds, migrationId: migration._id, source: migration.source };
  return { connect: () => a.connect(c), discover: () => a.discover(c), page: (o, q) => a.page(c, o, q) };
}

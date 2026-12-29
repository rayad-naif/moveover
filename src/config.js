const env = process.env;
const demo = env.DEMO_MODE === '1';
export const config = {
  demo,
  prod: env.NODE_ENV === 'production' || !!env.VERCEL,
  port: Number(env.PORT || 3000),
  appName: env.APP_NAME || 'MoveOver',
  // On Vercel the production address is known, so APP_URL is only needed for a custom domain.
  appUrl: (env.APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${env.PORT || 3000}`)).trim().replace(/\/+$/, ''),
  supportEmail: env.SUPPORT_EMAIL || '',
  // Shown on the public pages. Use "your CRM" for a white-label listing, which may not name the platform.
  crmName: env.CRM_NAME || 'HighLevel',
  legalName: env.LEGAL_NAME || '',
  legalCountry: env.LEGAL_COUNTRY || '',
  mongoUri: env.MONGODB_URI || '',
  encryptionKey: env.ENCRYPTION_KEY || (demo ? 'a'.repeat(64) : ''),
  sessionSecret: env.SESSION_SECRET || (demo ? 'demo-session-secret-demo-session-secret' : ''),
  cronSecret: env.CRON_SECRET || '',
  ghl: {
    // Trimmed, because a pasted space or line break would make every sign-in fail.
    clientId: (env.GHL_CLIENT_ID || '').trim(),
    appId: (env.GHL_CLIENT_ID || '').trim().split('-')[0], // a client ID is the app ID, a dash and a suffix
    clientSecret: (env.GHL_CLIENT_SECRET || '').trim(),
    sharedSecret: (env.GHL_SHARED_SECRET || '').trim(),
    api: 'https://services.leadconnectorhq.com',
    installUrl: (env.GHL_INSTALL_URL || '').trim(),
  },
  // How long one serverless call may keep migrating before it hands over to the next one.
  tickMs: Number(env.TICK_MS || 35000),
};

/** Names of the settings that are missing or malformed. Never their values. */
export function configProblems() {
  if (config.demo) return [];
  const missing = [];
  if (!/^[0-9a-f]{64}$/i.test(config.encryptionKey)) missing.push('ENCRYPTION_KEY (64 hex characters)');
  if (config.sessionSecret.length < 32) missing.push('SESSION_SECRET (32+ characters)');
  if (!config.mongoUri) missing.push('MONGODB_URI');
  for (const [k, v] of [['GHL_CLIENT_ID', config.ghl.clientId], ['GHL_CLIENT_SECRET', config.ghl.clientSecret], ['GHL_SHARED_SECRET', config.ghl.sharedSecret]]) if (!v) missing.push(k);
  return missing;
}
/** Settings the app runs without, but that should be filled in before anyone installs it. */
export const configAdvice = () => [['GHL_INSTALL_URL', config.ghl.installUrl], ['CRON_SECRET', config.cronSecret], ['SUPPORT_EMAIL', config.supportEmail], ['LEGAL_NAME', config.legalName], ['LEGAL_COUNTRY', config.legalCountry]].filter(([, v]) => !v).map(([k]) => k);

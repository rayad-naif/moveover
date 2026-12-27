const env = process.env;
const demo = env.DEMO_MODE === '1';
export const config = {
  demo,
  prod: env.NODE_ENV === 'production' || !!env.VERCEL,
  port: Number(env.PORT || 3000),
  appName: env.APP_NAME || 'MoveOver',
  appUrl: (env.APP_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
  supportEmail: env.SUPPORT_EMAIL || '',
  mongoUri: env.MONGODB_URI || '',
  encryptionKey: env.ENCRYPTION_KEY || (demo ? 'a'.repeat(64) : ''),
  sessionSecret: env.SESSION_SECRET || (demo ? 'demo-session-secret-demo-session-secret' : ''),
  cronSecret: env.CRON_SECRET || '',
  ghl: {
    clientId: env.GHL_CLIENT_ID || '',
    clientSecret: env.GHL_CLIENT_SECRET || '',
    sharedSecret: env.GHL_SHARED_SECRET || '',
    api: 'https://services.leadconnectorhq.com',
    installUrl: env.GHL_INSTALL_URL || '',
  },
  // How long one serverless call may keep migrating before it hands over to the next one.
  tickMs: Number(env.TICK_MS || 35000),
};

export function assertConfig() {
  if (config.demo) return;
  const missing = [];
  if (!/^[0-9a-f]{64}$/i.test(config.encryptionKey)) missing.push('ENCRYPTION_KEY (64 hex characters)');
  if (config.sessionSecret.length < 32) missing.push('SESSION_SECRET (32+ characters)');
  if (!config.mongoUri) missing.push('MONGODB_URI');
  for (const [k, v] of [['GHL_CLIENT_ID', config.ghl.clientId], ['GHL_CLIENT_SECRET', config.ghl.clientSecret], ['GHL_SHARED_SECRET', config.ghl.sharedSecret]]) if (!v) missing.push(k);
  if (missing.length) throw new Error('Missing or invalid environment variables: ' + missing.join(', '));
}

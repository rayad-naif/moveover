import crypto from 'node:crypto';
import { config } from './config.js';

const key = () => Buffer.from(config.encryptionKey, 'hex');

export function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(text) {
  const b = Buffer.from(text, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

const mac = (s) => crypto.createHmac('sha256', config.sessionSecret).update(s).digest('base64url');
export function signSession(data, hours = 8) {
  const body = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + hours * 3600e3 })).toString('base64url');
  return `${body}.${mac(body)}`;
}
export function readSession(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !safeEqual(sig, mac(body))) return null;
  const s = JSON.parse(Buffer.from(body, 'base64url').toString());
  return s.exp > Date.now() ? s : null;
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The CRM encrypts its SSO payload in the OpenSSL / CryptoJS "Salted__" format. */
export function decryptSso(payload, secret) {
  const raw = Buffer.from(payload, 'base64');
  if (raw.subarray(0, 8).toString() !== 'Salted__') throw new Error('Unexpected SSO payload');
  const salt = raw.subarray(8, 16);
  let out = Buffer.alloc(0), prev = Buffer.alloc(0);
  while (out.length < 48) {
    prev = crypto.createHash('md5').update(Buffer.concat([prev, Buffer.from(secret), salt])).digest();
    out = Buffer.concat([out, prev]);
  }
  const d = crypto.createDecipheriv('aes-256-cbc', out.subarray(0, 32), out.subarray(32, 48));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString('utf8'));
}

const GHL_ED25519 = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=\n-----END PUBLIC KEY-----';
export function verifyWebhook(rawBody, signature) {
  try { return !!signature && crypto.verify(null, rawBody, GHL_ED25519, Buffer.from(signature, 'base64')); } catch { return false; }
}
export const hash = (v) => crypto.createHash('sha1').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('base64url').slice(0, 16);
export const newId = () => crypto.randomBytes(12).toString('hex');

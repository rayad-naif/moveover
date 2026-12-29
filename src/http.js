export class ApiError extends Error {
  constructor(message, { status = 0, body = null, unknown = false } = {}) { super(message); this.status = status; this.body = body; this.unknown = unknown; }
}
export class UserError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const messageOf = (b, status) => {
  // The CRM's v4 errors look like { error: { code, message, details: { messages, errors } } }.
  const v4 = b?.error && typeof b.error === 'object' ? b.error : null, d = v4?.details;
  const m = v4 ? [v4.message, ...(d?.messages || []), ...(Array.isArray(d?.errors) ? d.errors.map((x) => x?.message || x) : [])].filter((x, i, a) => typeof x === 'string' && a.indexOf(x) === i)
    : b?.message ?? b?.error_description ?? b?.error ?? b?.errors?.[0]?.message ?? b?.[0]?.message;
  return (Array.isArray(m) ? m.join('; ') : typeof m === 'string' ? m : `HTTP ${status}`).slice(0, 400);
};

/** The platform's own errors use its brand and its words for accounts. The app says "company" and "account" everywhere. */
const plain = (m) => m.replace(/\b(go\s?)?high\s?level\b|\bGHL\b/gi, 'the CRM').replace(/\bsub[-\s]?account/gi, 'account').replace(/\bagencies\b/gi, 'companies').replace(/\ban agency\b/gi, 'a company').replace(/\bagency\b/gi, 'company');

/**
 * JSON request with a timeout, 429 back-off, and retries only where repeating is safe.
 * `idempotent: false` marks creates: after a timeout or 5xx we cannot know whether the record was made,
 * so the error is flagged `unknown` and never retried automatically.
 */
export async function request(url, { method = 'GET', headers = {}, json, form, idempotent = method !== 'POST', timeout = 25000, retries = 4, label = 'API' } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res, body;
    try {
      res = await fetch(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { Accept: 'application/json', ...(json !== undefined && { 'Content-Type': 'application/json' }), ...headers },
        body: json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined,
      });
      const text = await res.text();
      try { body = text ? JSON.parse(text) : {}; } catch { body = { message: text.replace(/<[^>]+>/g, ' ').trim().slice(0, 200) }; }
    } catch (e) {
      if (idempotent && attempt < retries) { await sleep(400 * 2 ** attempt); continue; }
      throw new ApiError(`${label} did not answer (${e.cause?.code || e.name})`, { unknown: !idempotent });
    }
    if (res.ok) return body;
    if (res.status === 429 && attempt < retries) {
      const after = Number(res.headers.get('retry-after')) || Number(res.headers.get('x-ratelimit-interval-milliseconds')) / 1000 || 2 ** attempt;
      await sleep(Math.min(after, 12) * 1000); continue;
    }
    if (res.status >= 500 && idempotent && attempt < retries) { await sleep(400 * 2 ** attempt); continue; }
    throw new ApiError(`${label}: ${label === 'CRM' ? plain(messageOf(body, res.status)) : messageOf(body, res.status)}`, { status: res.status, body, unknown: res.status >= 500 && !idempotent });
  }
}

/** Run fn over items with limited concurrency, keeping order. After a failure no new item starts, and running ones finish first. */
export async function pool(items, size, fn) {
  const out = new Array(items.length); let i = 0, failed = false, error;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (!failed && i < items.length) { const n = i++; try { out[n] = await fn(items[n], n); } catch (e) { if (!failed) { failed = true; error = e; } } }
  }));
  if (failed) throw error;
  return out;
}

import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { UserError } from '../http.js';

const PRIVATE = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(a, p);
/** Only global unicast addresses. IPv6 forms that can wrap an IPv4 address (mapped, NAT64, 6to4, Teredo) are refused. */
export function isPublic(ip) {
  if (net.isIPv4(ip)) return !PRIVATE.check(ip);
  const s = ip.toLowerCase();
  return net.isIPv6(ip) && /^[23]/.test(s) && !/^(2001:0?:|2001::|2001:0*db8:|2002:)/.test(s);
}

/** Fetch a public page. The address is checked and then connected to directly, so DNS cannot change in between. */
export async function fetchPage(input, hops = 0) {
  let u; try { u = new URL(input); } catch { throw new UserError('Enter a full address, such as https://example.com'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) throw new UserError('Only normal public website addresses are supported.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true }).catch(() => { throw new UserError('That website could not be found.'); });
  if (!found.length || !found.every((a) => isPublic(a.address))) throw new UserError('That address is not a public website.');
  const { address, family } = found[0];
  const r = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, { timeout: 12000, agent: false, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SiteMover/1.0)', Accept: 'text/html' }, lookup: (_h, o, cb) => (o?.all ? cb(null, [{ address, family }]) : cb(null, address, family)) }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); resolve({ to: new URL(res.headers.location, u).href }); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new UserError(`The website answered with status ${res.statusCode}.`)); return; }
      if (!/html/i.test(res.headers['content-type'] || '')) { res.resume(); reject(new UserError('That address is not a web page.')); return; }
      const parts = []; let size = 0;
      res.on('data', (d) => { size += d.length; if (size > 1.5e6) { req.destroy(); reject(new UserError('That page is too large (over 1.5 MB).')); } else parts.push(d); });
      res.on('end', () => resolve({ html: Buffer.concat(parts).toString('utf8') })); res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new UserError('The website took too long to answer.')), 15000);
    req.on('timeout', () => req.destroy(new UserError('The website took too long to answer.')));
    req.on('error', (e) => reject(e instanceof UserError ? e : new UserError('The website could not be opened.'))); req.on('close', () => clearTimeout(timer));
  });
  if (!r.to) return { url: u.href, html: r.html };
  if (hops >= 4) throw new UserError('That website redirects too many times.');
  return fetchPage(r.to, hops + 1);
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => (n < 0x110000 ? String.fromCodePoint(n) : ''));
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const strip = (s) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, n) => { const m = tag.match(new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? decode(m[1] ?? m[2] ?? m[3]) : ''; };

/** Pull the real content out of a page and rebuild it as clean HTML made only from tags we write ourselves. */
export function rebuild(url, html) {
  const abs = (h) => { try { const x = new URL(h, url); return ['http:', 'https:', 'mailto:', 'tel:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
  const title = strip(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const metaTag = (n) => attr((html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${n}["'][^>]*>`, 'i')) || [''])[0], 'content');
  const description = metaTag('description'), color = (metaTag('theme-color').match(/^#[0-9a-f]{3,8}$/i) || [])[0];
  const body = (html.match(/<body[\s\S]*<\/body>/i)?.[0] || html).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, '');
  const links = [...new Set([...body.matchAll(/<a\b[^>]*>/gi)].map((m) => abs(attr(m[0], 'href'))).filter((h) => h?.startsWith('http')).map((h) => h.split('#')[0]))].filter((h) => new URL(h).hostname === new URL(url).hostname && !/\.(pdf|jpe?g|png|gif|webp|zip|mp4)$/i.test(h)).slice(0, 100);
  const forms = [...body.matchAll(/<form\b[\s\S]*?<\/form>/gi)].map((m) => [...m[0].matchAll(/<(input|select|textarea)\b[^>]*>/gi)].map((f) => ({ name: attr(f[0], 'placeholder') || attr(f[0], 'aria-label') || attr(f[0], 'name'), type: attr(f[0], 'type') || f[1].toLowerCase() })).filter((f) => f.name && !['hidden', 'submit', 'button'].includes(f.type))).filter((f) => f.length);
  const main = body.replace(/<(nav|header|footer|form)\b[\s\S]*?<\/\1>/gi, '');
  const images = [], blocks = []; let last = '';
  for (const m of main.matchAll(/<(h[1-6]|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>|<img\b[^>]*>|<a\b[^>]*class=["'][^"']*(?:btn|button)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)) {
    if (/^<img/i.test(m[0])) { const s = abs(attr(m[0], 'src') || attr(m[0], 'data-src')); if (s?.startsWith('http') && !images.some((i) => i.src === s)) { const i = { src: s, alt: attr(m[0], 'alt') }; images.push(i); blocks.push({ t: 'img', ...i }); } continue; }
    if (/^<a/i.test(m[0])) { const s = strip(m[0]), h = abs(attr(m[0], 'href')); if (s && h) blocks.push({ t: 'btn', s, h }); continue; }
    const s = strip(m[2]); if (!s || s === last) continue; last = s; blocks.push({ t: m[1].toLowerCase(), s });
  }
  let out = '', list = false;
  const inner = () => { for (const b of blocks.slice(0, 400)) { if (list && b.t !== 'li') { out += '</ul>\n'; list = false; } if (b.t === 'li') { if (!list) { out += '<ul>\n'; list = true; } out += `<li>${esc(b.s)}</li>\n`; } else if (b.t === 'img') out += `<img src="${esc(b.src)}" alt="${esc(b.alt)}" loading="lazy">\n`; else if (b.t === 'btn') out += `<p><a class="btn" href="${esc(b.h)}">${esc(b.s)}</a></p>\n`; else out += `<${b.t}>${esc(b.s)}</${b.t}>\n`; } if (list) out += '</ul>\n'; };
  inner();
  const code = `<style>.moved{max-width:960px;margin:0 auto;padding:48px 20px;font:17px/1.65 system-ui,sans-serif;color:#1c2230}.moved h1{font-size:clamp(32px,5vw,52px);line-height:1.1}.moved h2{font-size:30px;line-height:1.2;margin-top:48px}.moved img{max-width:100%;height:auto;border-radius:10px;margin:16px 0}.moved .btn{display:inline-block;padding:13px 24px;border-radius:8px;background:${color || '#1f4fd8'};color:#fff;text-decoration:none;font-weight:600}</style>\n<div class="moved">\n${out}</div>`;
  return { url, title, description, slug: new URL(url).pathname.replace(/^\/|\/$/g, '') || 'home', words: blocks.reduce((n, b) => n + (b.s ? b.s.split(' ').length : 0), 0), images, forms, links, code };
}

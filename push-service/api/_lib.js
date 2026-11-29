// The Price of Pace push service. It keeps the phones that asked for alerts, and when the recorder publishes a newly
// logged signal it sends each of them a push. It trusts nothing a caller says: what a signal is comes only from the
// ledger on the public data branch, read at the commit GitHub itself reports as that branch's head.
import crypto from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { put, get, list, del } from '@vercel/blob';

export const REPO = process.env.DATA_REPO || 'priceofpace1/cold-stretch-live';
export const SITE = 'https://priceofpace.com';
export const FRESH_SEC = 150;      // a signal older than this is not pushed: a late alert is worse than none
export const MARGIN = 5;           // the rule's price test: the model's chance must clear the price's break-even by this many points
const ORIGINS = new Set([SITE, 'https://www.priceofpace.com', 'http://localhost:8765']);
// Push services a browser can hand us. A subscription pointing anywhere else is refused, so this service cannot be
// made to post to an address of a caller's choosing.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^push\.api\.engagement\.samsung\.com$/];
const ACCESS = { access: 'private' };

export function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.has(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'content-type'); res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}

export function validSubscription(s) {
  try {
    if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 1000 || !s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') return false;
    if (s.keys.p256dh.length > 200 || s.keys.auth.length > 100) return false;
    const u = new URL(s.endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}
export const subPath = (endpoint) => `subs/${crypto.createHash('sha256').update(endpoint).digest('hex')}.json`;

async function readJSON(pathname) {
  const r = await get(pathname, { ...ACCESS, useCache: false });
  if (!r || !r.stream) return null;
  return JSON.parse(await new Response(r.stream).text());
}
export async function saveSub(sub, prefs = {}) {
  const body = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: Math.floor(Date.now() / 1000), prefs });
  await put(subPath(sub.endpoint), body, { ...ACCESS, addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
}
export async function loadSub(endpoint) { try { return await readJSON(subPath(endpoint)); } catch { return null; } }
export async function dropSub(endpoint) { try { await del(subPath(endpoint)); } catch { /* already gone */ } }
export async function allSubPaths() {
  const out = []; let cursor;
  do { const page = await list({ prefix: 'subs/', limit: 1000, cursor }); out.push(...page.blobs.map((b) => b.pathname)); cursor = page.hasMore ? page.cursor : undefined; } while (cursor);
  return out;
}

// The signing keys are made by the service itself the first time it runs and kept in its own private store, so the
// private half never exists anywhere else. The public half is what a phone subscribes with.
let keys = null;
export async function vapid() {
  if (keys) return keys;
  let k = null;
  try { k = await readJSON('keys/vapid.json'); } catch { k = null; }
  if (!k) {
    const made = generateVAPIDKeys();
    try { await put('keys/vapid.json', JSON.stringify(made), { ...ACCESS, addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json' }); k = made; }
    catch { k = await readJSON('keys/vapid.json'); } // another instance made them first
  }
  if (!k || !k.publicKey || !k.privateKey) throw new Error('no signing keys');
  keys = k;
  return keys;
}
/** Sends one payload to one subscription. Returns 'sent', 'gone' (the phone dropped it, so we do too) or 'failed'. */
export async function sendOne(sub, payload) {
  const k = await vapid();
  try { await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 180, urgency: 'high', vapidDetails: { subject: SITE, publicKey: k.publicKey, privateKey: k.privateKey } }); return 'sent'; }
  catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) { await dropSub(sub.endpoint); return 'gone'; } console.error('push failed', e && e.statusCode, e && String(e.body || e.message).slice(0, 200)); return 'failed'; }
}
export async function sendAll(payload) {
  const paths = await allSubPaths(), tally = { sent: 0, gone: 0, failed: 0 };
  for (let i = 0; i < paths.length; i += 25) {
    const batch = await Promise.all(paths.slice(i, i + 25).map(async (p) => { try { const s = await readJSON(p); return s ? await sendOne(s, payload) : 'failed'; } catch { return 'failed'; } }));
    for (const r of batch) tally[r] += 1;
  }
  return tally;
}

/* ---------- what a signal says ---------- */
const odds = (p) => `${p > 0 ? '+' : '−'}${Math.abs(Math.round(p))}`;
/** The American price whose break-even is `pct` percent: the worst price at which the rule's test still passes. */
export function capOdds(pct) {
  const p = pct / 100;
  if (!(p > 0.01 && p < 0.99)) return null;
  return odds(p >= 0.5 ? -(100 * p) / (1 - p) : (100 * (1 - p)) / p);
}
export function clockOf(t) {
  if (t == null) return '';
  const half = t < 20 ? '1H' : t < 40 ? '2H' : 'OT';
  if (t >= 40) return half;
  const s = Math.round(((t < 20 ? 20 : 40) - t) * 60);
  return `${half} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** A ledger row as a notification: the call and price in the title, where the game stands and how far the price can slip in the body. */
export function payloadOf(row) {
  const quoted = row.price != null && row.priced !== 'assumed', cap = row.chance != null ? capOdds(row.chance - MARGIN) : null;
  const bits = [`${clockOf(row.t)}${row.score ? `, ${String(row.score).replace('-', '–')}` : ''}.`, `Fair ${Number(row.fair).toFixed(1)}, ${Math.abs(row.dev).toFixed(1)} deviations from the sportsbook.`];
  if (cap && quoted) bits.push(`At ${row.line} the rule passes to ${cap}.`);
  return { title: `${row.side} ${row.line}${quoted ? ` at ${odds(row.price)}` : ''}: ${row.matchup}`, body: bits.join(' '), url: `#/game/${row.date}/${row.game}/total`, tag: `${row.date}|${row.id}` };
}
/** The rows worth pushing now: game totals logged within the last few minutes, still open, on a healthy feed. */
export function freshSignals(ledger, nowSec) {
  return (Array.isArray(ledger) ? ledger : []).filter((s) => s && s.mkt === 'total' && !s.fault && s.result === 'Pending' && typeof s.ts === 'number' && nowSec - s.ts <= FRESH_SEC && nowSec - s.ts >= -30);
}
export const markerOf = (row) => `sent/${row.date}/${String(row.id).replace(/[^A-Za-z0-9]+/g, '-')}-${row.ts}`;
/** Claims a signal for sending. Only the first caller gets true, so two wake-ups at once cannot send it twice. */
export async function claim(row) {
  try { await put(markerOf(row), String(Math.floor(Date.now() / 1000)), { ...ACCESS, addRandomSuffix: false, allowOverwrite: false, contentType: 'text/plain' }); return true; }
  catch { return false; }
}

/* ---------- the public record, read at its real head ---------- */
export async function headSha(fetchImpl = fetch) {
  const r = await fetchImpl(`https://github.com/${REPO}.git/info/refs?service=git-upload-pack`, { headers: { 'user-agent': 'git/2.43.0' }, cache: 'no-store' });
  if (!r.ok) throw new Error(`refs ${r.status}`);
  const m = /([0-9a-f]{40}) refs\/heads\/data\b/.exec(await r.text());
  if (!m) throw new Error('no data branch');
  return m[1];
}
export async function ledgerAt(sha, fetchImpl = fetch) {
  const r = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/${sha}/ledger.json`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`ledger ${r.status}`);
  return r.json();
}

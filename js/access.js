// The front door. The site is in private preview: a reader gets in with a personal code, or on a phone that already
// receives its push alerts. A newcomer leaves an email address and is sent a code if approved.
//
// This is a door, not a vault. The site is static and its record is public by design, so the lock is here to keep the
// preview to invited readers, not to protect a secret. Codes are checked against their hashes; no code is in the site.

const KEY = 'csl.access', SALT = 'pop-access-v1:';

/** A code as typed, reduced to what is compared: letters and digits, upper case. Spaces, dashes and case do not matter. */
export const normalize = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export async function hashCode(code) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SALT + normalize(code)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** The list entry a code belongs to, or null. `codes` is the site's list of { id, h }. */
export async function findCode(code, codes) {
  if (normalize(code).length < 10) return null;
  const h = await hashCode(code);
  return (codes || []).find((c) => c.h === h) || null;
}
export const remembered = (store) => { try { return (store && store.getItem(KEY)) || ''; } catch { return ''; } };
export const remember = (store, v) => { try { store.setItem(KEY, v); } catch { /* asked again next visit */ } };
export const forget = (store) => { try { store.removeItem(KEY); } catch { /* nothing kept */ } };
export const validEmail = (a) => typeof a === 'string' && a.length <= 200 && /^[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}$/i.test(a.trim());

/**
 * Whether this reader is let in, and how: 'open' (the door is off), 'code' (a code in the link or remembered from
 * before) or 'device' (a phone with push alerts on). A remembered code is checked again on every visit, so taking a
 * code off the list shuts its holder out the next time they open the site.
 */
export async function admit({ on, codes, store, search = '', devicePush = null, cookie = null }) {
  if (!on) return { in: true, how: 'open' };
  const linked = new URLSearchParams(search).get('code');
  if (linked) { let hit = null; try { hit = await findCode(linked, codes); } catch { hit = null; } if (hit) { remember(store, normalize(linked)); return { in: true, how: 'code', id: hit.id, linked: true }; } }
  // Two memories: the browser's storage, and a cookie, which some systems carry over when a site becomes an app.
  let kept = remembered(store);
  if (!kept && cookie) { try { kept = normalize(cookie()); } catch { kept = ''; } if (kept) remember(store, kept); }
  if (kept && kept !== 'device') {
    // A code that could not be checked at all (a browser with no hashing, say) is kept for the next visit, not thrown away.
    let hit; try { hit = await findCode(kept, codes); } catch { return { in: false, linked: !!linked, unchecked: true }; }
    if (hit) return { in: true, how: 'code', id: hit.id };
    forget(store);
  }
  if (devicePush) { let ok = false; try { ok = await devicePush(); } catch { ok = false; } if (ok) { remember(store, 'device'); return { in: true, how: 'device' }; } }
  if (kept === 'device') forget(store);
  return { in: false, linked: !!linked };
}

const te = new TextEncoder(), INFO = 'pop-inbox-v1';
const fromB64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64 = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/**
 * Seals a message so that only the holder of the alert key's private half can read it: a one-time key agreement on
 * the same curve, then AES-GCM. The site has no server, so what a reader sends is left on a public relay; sealed,
 * the relay and anyone watching it see only that something was sent. push/inbox.py opens it.
 */
export async function seal(msg, key) {
  const pub = await crypto.subtle.importKey('raw', fromB64(key), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, eph.privateKey, 256);
  const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: ephRaw, info: te.encode(INFO) }, await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: te.encode(INFO) }, aes, te.encode(JSON.stringify(msg))));
  const out = new Uint8Array(ephRaw.length + 12 + ct.length); out.set(ephRaw); out.set(nonce, ephRaw.length); out.set(ct, ephRaw.length + 12);
  return `v1.${toB64(out)}`;
}
/** The relays a message may be left on, in the order they are tried. */
export const relaysOf = (pipe) => (pipe && pipe.relay && pipe.topic ? [pipe.relay, ...(Array.isArray(pipe.also) ? pipe.also : [])].filter((r) => /^https:\/\/[a-z0-9.-]+$/.test(r)) : []);
/**
 * Leaves one sealed message for the inbox. `pipe` is { relay, topic, also } from the site's settings. Each relay is
 * given a few seconds; the first to take the message ends it, so it is left once. True if one took it.
 */
export async function leave(pipe, key, msg, fetchImpl = fetch, wait = 8000) {
  const relays = relaysOf(pipe);
  if (!relays.length || !key) return false;
  let body; try { body = await seal({ ...msg, at: Date.now() }, key); } catch { return false; }
  for (const relay of relays) {
    const stop = typeof AbortController === 'function' ? new AbortController() : null, timer = stop ? setTimeout(() => stop.abort(), wait) : null;
    try { if ((await fetchImpl(`${relay}/${pipe.topic}`, { method: 'POST', body, signal: stop ? stop.signal : undefined })).ok) return true; } catch { /* the next relay */ } finally { if (timer) clearTimeout(timer); }
  }
  return false;
}
/** An access request: the address, sealed, for the owner to review. */
export const requestAccess = (pipe, key, email, fetchImpl = fetch) => (validEmail(email) ? leave(pipe, key, { t: 'request', email: email.trim() }, fetchImpl) : Promise.resolve(false));
/** Adds this phone to the alert list: its push subscription and the reader's access code, sealed. */
export const enrol = (pipe, key, code, sub, fetchImpl = fetch) => {
  const j = sub && typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  if (!j || !j.endpoint || !j.keys || normalize(code).length < 10) return Promise.resolve(false);
  return leave(pipe, key, { t: 'enroll', code: normalize(code), sub: { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } } }, fetchImpl);
};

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
export async function admit({ on, codes, store, search = '', devicePush = null }) {
  if (!on) return { in: true, how: 'open' };
  const linked = new URLSearchParams(search).get('code');
  if (linked) { let hit = null; try { hit = await findCode(linked, codes); } catch { hit = null; } if (hit) { remember(store, normalize(linked)); return { in: true, how: 'code', id: hit.id, linked: true }; } }
  const kept = remembered(store);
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

/** Sends an access request to the address the site is configured with. Resolves true when it was accepted. */
export async function requestAccess(url, email, fetchImpl = fetch) {
  if (!url || !validEmail(email)) return false;
  try {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email: email.trim(), _subject: 'The Price of Pace: access request', message: `Access request for The Price of Pace from ${email.trim()}.`, _template: 'table', _captcha: 'false' }) });
    if (!r.ok) return false;
    // The relay answers 200 even when it refuses, and says which in the body.
    let said = null; try { said = await r.json(); } catch { said = null; }
    return !said || said.success === true || said.success === 'true';
  } catch { return false; }
}

/** The relay's address for a first, activating submission, or '' if the address would not make a safe one. */
export const setupAction = (email) => (validEmail(email) && !/[\/?#%&]/.test(email) ? `https://formsubmit.co/${email.trim()}` : '');

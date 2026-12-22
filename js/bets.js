// My bets: what this reader took, kept in this browser and nowhere else. Pure functions; js/app.js draws them.
const KEY = 'csl.bets', MAX = 500;

/**
 * A price as typed: American odds ("-115", "+105", "−115") or what a contract cost in cents ("57", "57¢", "57c", "$0.57").
 * Returns { kind: 'odds' | 'cents', v } or null. A bare number under 100 is cents, since no American price is.
 */
export function parsePrice(text) {
  const s = String(text == null ? '' : text).trim().replace(/[−–]/g, '-').replace(/\s+/g, '').toLowerCase();
  const dollars = /^\$(0?\.\d{1,3})$/.exec(s);
  if (dollars) { const v = 100 * Number(dollars[1]); return v >= 1 && v <= 99 ? { kind: 'cents', v: Math.round(v * 10) / 10 } : null; }
  const m = /^([+-]?)(\d{1,5}(?:\.\d)?)(¢|c)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[2]);
  if (m[3] || (!m[1] && n < 100)) return !m[1] && n >= 1 && n <= 99 ? { kind: 'cents', v: n } : null;
  return n >= 100 && n <= 10000 ? { kind: 'odds', v: m[1] === '-' ? -Math.round(n) : Math.round(n) } : null;
}
export const priceText = (p) => (!p ? '' : p.kind === 'cents' ? `${p.v}¢` : `${p.v > 0 ? '+' : '−'}${Math.abs(p.v)}`);
/** What one unit risked at that price wins, before any fee. */
export const winOf = (p) => (p.kind === 'cents' ? (100 - p.v) / p.v : p.v > 0 ? p.v / 100 : 100 / -p.v);
export function resultOf(bet, final = bet.final) {
  if (final == null) return 'Open';
  return final === bet.line ? 'Push' : final > bet.line ? 'Won' : 'Lost';
}
export function unitsOf(bet) { const r = resultOf(bet); return r === 'Won' ? winOf(bet.price) : r === 'Lost' ? -1 : 0; }

const good = (b) => b && typeof b === 'object' && /^\d{8}$/.test(b.date) && /^\d+$/.test(String(b.game)) && Number.isFinite(b.line) && b.price && ['odds', 'cents'].includes(b.price.kind) && Number.isFinite(b.price.v) && typeof b.matchup === 'string';
export const betKey = (b) => `${b.date}|${b.game}`;
/** The saved list, oldest first. Anything unreadable is left out rather than shown wrong. */
export function loadBets(store) { try { const x = JSON.parse(store.getItem(KEY) || '[]'); return Array.isArray(x) ? x.filter(good) : []; } catch { return []; } }
/** Keeps the list. False when the browser would not store it, so the page can say so. */
export function saveBets(store, bets) { try { store.setItem(KEY, JSON.stringify(bets.slice(-MAX))); return true; } catch { return false; } }
/** One bet a game: taking it again replaces the line and price. */
export function putBet(bets, bet) { const k = betKey(bet); return [...bets.filter((b) => betKey(b) !== k), bet].sort((a, b) => a.at - b.at); }
export const dropBet = (bets, key) => bets.filter((b) => betKey(b) !== key);
/** Fills in finals from a lookup of `date|game` to the combined final. Returns the same list when nothing is new. */
export function settleBets(bets, finals) {
  let changed = false;
  const out = bets.map((b) => { const f = finals.get(betKey(b)); if (b.final != null || f == null) return b; changed = true; return { ...b, final: f }; });
  return changed ? out : bets;
}
export function betStats(bets) {
  const done = bets.filter((b) => b.final != null), n = (r) => done.filter((b) => resultOf(b) === r).length;
  return { n: bets.length, open: bets.length - done.length, won: n('Won'), lost: n('Lost'), pushed: n('Push'), units: done.reduce((a, b) => a + unitsOf(b), 0) };
}

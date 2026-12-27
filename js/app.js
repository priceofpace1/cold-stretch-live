// The Price of Pace: state, polling, routing and rendering.
// Every local file is requested with the same ?v= release number, so a browser or CDN can never pair one release's
// page with another's scripts. Bump it everywhere on release; tests/release.test.mjs fails if the numbers disagree.

import { shownDev, createModel, RULES, RULE_HISTORY, clockLabel, isClockGlitch, breakEven, signalNow, lastedSec, recordOf } from './model.js?v=62';
import { urls, getJSON, parseEvent, parseOdds, parseStats, wholeBox } from './espn.js?v=62';
import { SOUNDS, WIN_SOUND, LOSS_SOUND, loadPrefs, savePrefs, fresh, settledSince, audio, audioReady, play, buzz, canNotify, notifyState, askNotify, worker, notify, keepAwake, canStayAwake, pushState, pushOn, pushOff, isIOS, isInstalled } from './alerts.js?v=62';
import { marketChart, recordChart, sparkline, fmt } from './charts.js?v=62';
import { SITE, dataBase, safeLink, safeMail, coinbaseOn } from './site.js?v=62';
import { admit, findCode, normalize, remember, remembered, validEmail, requestAccess, enrol, hashCode, newCode, findGrant, approve, readTicket } from './access.js?v=62';
import { fetchTotals, fetchTitles, matchGame, priceLadder, bestOn, nearest, entryOf, quoteWords, fmtC } from './coinbase.js?v=62';
import { parsePrice, priceText, resultOf, loadBets, saveBets, putBet, dropBet, settleBets, betStats, betKey } from './bets.js?v=62';
import { overviewHead, alertChance, chanceText, edge, behindWords, mss, confirmChecks, blockWords, whyNot, proofWords, windowsOf, signalWords, lastedWords, betWords, ruleLine, RULE_BRIEF, nearer, canSignal, moveStats } from './words.js?v=62';
import { cardModel, drawCard } from './card.js?v=62';

const { f1, signed } = fmt;
const $ = (s) => document.querySelector(s);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const POLL_MS = 20000;
const RECORDED_EVERY = 9; // polls between reloads of the recorder's files
// Recorded tracks live on the repo's `data` branch. js/site.js says where; ?data=<url> overrides, for local work.
const DATA = dataBase();

// ESPN files a late tip under the Eastern date it started on, so a slate rolls over at 5 AM Eastern.
const slateOf = (ms) => new Date(ms - 10 * 36e5).toISOString().slice(0, 10).replace(/-/g, '');
const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
const shiftDay = (d, n) => new Date(toUTC(d) + n * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
const monthDay = (d) => new Date(toUTC(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** The rule a slate was judged under: the newest one that had started by then. Null for a slate from before the record. */
const ruleFor = (date) => RULE_HISTORY.filter((r) => r.since <= date).pop() || null;
/** One line under the signals saying what the rule is, with a way to the full account. */
function renderRuleLine(el, date) {
  const now = RULE_HISTORY[RULE_HISTORY.length - 1], r = ruleFor(date) || RULE_HISTORY.find((v) => v.version === '2026-12-06.1'), y = S.yardDay && S.yardDay.total ? S.yardDay.total : null;
  const text = ruleLine({ version: r.version, since: monthDay(r.since), current: r === now && !!ruleFor(date), before: !ruleFor(date), dev: y, today: date === today() });
  const a = document.createElement('a'); a.href = '#/about'; a.textContent = 'The rule in full';
  el.replaceChildren(document.createTextNode(`${text} `), a);
  el.hidden = !text;
}
const dayLabel = (d) => new Date(toUTC(d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const timeLabel = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const today = () => slateOf(Date.now());

const S = {
  view: 'board', date: today(), sel: null, pick: null, auto: null, ahead: null, market: 'total', filter: 'all', sort: { key: 'near', dir: -1 }, sparkW: 0, cursor: -1, rec: { range: 'all' },
  games: new Map(), recorded: new Map(), recordedAt: null, ledger: [], tier: null, moves: null, index: [],
  model: null, scoresAt: 0, error: null, polls: 0, busy: false, memo: new Map(), yardDay: null, ladder: [],
  allLedger: false, allNext: false, // show the whole ledger, every game still to tip
  led: { result: 'all', market: 'total' }, // the ledger's filters
};
const isToday = () => S.date === today();
/** Whether the slate in view is judged by the rule now: the number that counts fouls and possessions, its edge in points. */
const newRule = () => S.date >= RULES.methodSince;
const POINTS = Object.freeze({ total: 1, team: 1 });
/** The edge a signal needed on the slate in view, in points. The rules before December 28 asked for two deviations of that day. */
const needed = () => (newRule() ? RULES.buyDev : 2 * ((S.yardDay && S.yardDay.total) || 1.3));

/* ---------- where this reader bets: the venue the bet button opens (js/site.js lists them; the browser remembers) ---------- */
const VENUES = SITE.venues || {};
const venueKeys = Object.keys(VENUES).filter((k) => VENUES[k] && VENUES[k].name && (k === 'book' || coinbaseOn())); // a prediction market is offered only where its prices are switched on
const VENUE = { key: (() => {
  const q = new URLSearchParams(location.search).get('venue');
  try { if (q && venueKeys.includes(q)) localStorage.setItem('csl.venue', q); const saved = localStorage.getItem('csl.venue'); if (venueKeys.includes(saved)) return saved; } catch { if (q && venueKeys.includes(q)) return q; }
  return venueKeys[0] || null;
})() };
const marketVenue = () => VENUE.key && VENUE.key !== 'book'; // a prediction market, priced from the public contract ladder

/* ---------- Coinbase prices (off unless switched on; see js/site.js) ---------- */
const CB = {
  on: coinbaseOn(), cfg: SITE.coinbase || {}, ladders: new Map(), titles: null, titlesAt: 0, at: 0, error: null,
  alerts: (() => { try { return localStorage.getItem('csl.alerts') === '1'; } catch { return false; } })(),
  fired: new Set((() => { try { return JSON.parse(sessionStorage.getItem('csl.fired') || '[]'); } catch { return []; } })()),
};
async function loadCoinbase() {
  if (!CB.on || !isToday() || ![...S.games.values()].some((g) => g.state === 'in')) return;
  try {
    if (!CB.titles || Date.now() - CB.titlesAt > 30 * 60000) { CB.titles = await fetchTitles(getJSON); CB.titlesAt = Date.now(); }
    CB.ladders = await fetchTotals(getJSON, Date.now(), CB.titles);
    CB.at = Date.now(); CB.error = null;
  } catch (err) { CB.error = err.message || 'error'; }
}
/** A live game's Coinbase ladder priced against the model now: the strike nearest the sportsbook, the best on each side, and an entry if the rule holds. */
function cbQuote(g, st) {
  if (!CB.on || !CB.at || g.state !== 'in' || !st || !st.fresh || !S.model) return null;
  const key = `${g.id}:cb`;
  if (S.memo.has(key)) return S.memo.get(key);
  const ladder = matchGame(CB.ladders, S.date, { away: g.away.names || [g.away.name], home: g.home.names || [g.home.name] });
  let out = null;
  const m = st.markets.total;
  if (ladder && m && m.fair != null) {
    const overAt = (line) => 1 - S.model.cdf((line - m.fair) / m.sd);
    const priced = priceLadder(ladder, overAt, CB.cfg.fee);
    out = { ladder, priced, near: m.line == null ? null : nearest(priced, m.line), Over: bestOn(priced, 'Over'), Under: bestOn(priced, 'Under'),
      entry: entryOf(m, st.eligible, priced, { dev: CB.cfg.dev, margin: CB.cfg.margin }) };
  }
  S.memo.set(key, out);
  return out;
}

/* ---------- storage: this browser's own readings survive a reload ---------- */
const store = {
  key: (d) => `csl.readings.${d}`,
  load(d) { try { return JSON.parse(localStorage.getItem(this.key(d)) || '{}'); } catch { return {}; } },
  save() {
    try {
      const out = {};
      // Saved without the repeats: a reading that only repeats the one before it is dropped, which keeps a day's games
      // well inside the browser's allowance. A reloaded page starts its averages afresh in any case.
      const changed = (rows) => rows.filter((r, i) => i === 0 || r.slice(1).join() !== rows[i - 1].slice(1).join());
      for (const g of S.games.values()) if (g.r.length) out[g.id] = changed(g.r).slice(-400);
      localStorage.setItem(this.key(S.date), JSON.stringify(out));
      const keep = new Set([0, -1, -2].map((n) => this.key(shiftDay(today(), n))));
      for (let i = localStorage.length - 1; i >= 0; i -= 1) { const k = localStorage.key(i); if (k && k.startsWith('csl.readings.') && !keep.has(k)) localStorage.removeItem(k); }
    } catch { /* private mode or full: the page works without it */ }
  },
};

/* ---------- data ---------- */
async function loadBoard() {
  const date = S.date;
  const d = await getJSON(urls.board(date));
  if (date !== S.date) return;
  const saved = S.games.size ? null : store.load(date);
  const seen = new Set();
  for (const e of d.events || []) {
    const n = parseEvent(e);
    if (!n) continue;
    const g = S.games.get(n.id) || { r: (saved && saved[n.id]) || [], x: [], pre: null, live: null };
    Object.assign(g, n);
    if (!g.pre && n.boardPre) g.pre = n.boardPre;
    S.games.set(n.id, g);
    seen.add(n.id);
  }
  for (const k of [...S.games.keys()]) if (!seen.has(k)) S.games.delete(k);
  S.scoresAt = Date.now();
  S.error = null;
}

async function loadOdds(g) {
  const o = parseOdds(await getJSON(urls.odds(g.id), { retries: 0 }), VENUES.book ? VENUES.book.hosts || [] : []);
  if (o.pre) g.pre = o.pre;
  if (g.state !== 'in') return;
  g.live = o.live ? { ...o.live, at: Date.now() } : null;
  if (g.period > 2) return; // overtime: the model stops at 40 minutes
  const reading = [Math.round(Date.now() / 1000), Number(g.minute.toFixed(2)), g.away.pts, g.home.pts,
    o.live ? o.live.total : null, o.live ? o.live.spread : null, o.live ? o.live.over : null, o.live ? o.live.under : null];
  const last = g.r[g.r.length - 1];
  if (isClockGlitch(last, reading)) return;
  // Every poll is kept, changed or not: a stretch with no readings then always means the line was not being read.
  if (!last || reading[0] - last[0] >= 18) g.r.push(reading);
}

/**
 * A live game's box score, which the number is read from: shot attempts, free throws, offensive rebounds, turnovers and
 * fouls for both teams. Asked for once a minute in the first half of a game that can signal, and now and then after it so
 * there is still a number to show. The recorder reads the same figures; this keeps the page as quick as the phones.
 */
async function loadBox(g) {
  const pre = preOf(g), now = Date.now() / 1000, first = g.period <= 1, every = first || g.id === S.sel || g.id === S.auto ? 60 : 240;
  if (g.state !== 'in' || g.period > 2 || !g.live || !pre || Math.abs(pre[1]) >= RULES.blowoutSpread || !(g.minute >= 1.5) || !g.away.id || !g.home.id || now - (g.boxAt || 0) < every - 8) return;
  g.boxAt = now;
  const [a, h] = await Promise.all([g.away.id, g.home.id].map((t) => getJSON(urls.stats(g.id, t), { retries: 0 }).then(parseStats)));
  if (a && h) { g.x.push([Math.round(now), Number(g.minute.toFixed(2)), ...a, ...h]); if (g.x.length > 90) g.x.shift(); } else g.boxAt = now - every + 20;
}
/** The recorder's complete box readings and this page's, oldest first. */
const boxesOf = (g) => ((S.recorded.get(g.id) || {}).x || []).concat(g.x || []).filter(wholeBox).sort((a, b) => a[0] - b[0]);
/** How a game's readings are judged: on the number the rule reads, or on the older fair number for slates from before it. */
const judged = (g) => (newRule() ? { yard: POINTS, box: boxesOf(g) } : { yard: POINTS });

async function inBatches(items, size, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) { const it = queue.shift(); try { await fn(it); } catch { /* one game failing must not stop the rest */ } }
  }));
}

/** The recorder's files, all asked for at once. One that cannot be read leaves what was read before; changing the day clears the day's own. */
async function loadRecorded() {
  const minute = Math.floor(Date.now() / 60000), date = S.date, get = (f) => getJSON(`${DATA}${f}?_=${minute}`, { retries: 0 }).catch(() => null);
  const [d, ledger, tier, moves, index, ladder] = await Promise.all([`tracks/${date}.json`, 'ledger.json', 'tier.json', 'moves.json', 'index.json', 'ladder.json'].map(get));
  if (date !== S.date) return; // the reader has moved to another day; that day's own pass fills this in
  if (d) {
    S.recorded = new Map((d.games || []).map((g) => [String(g.id), g]));
    S.recordedAt = d.updated || null;
    S.yardDay = d.yardstick && d.yardstick.unit === 'points' && d.yardstick.total && d.yardstick.team ? d.yardstick : null;
  }
  if (ledger) { S.ledger = oversOnly(ledger); S.ledgerOk = true; }
  if (tier) S.tier = tier; // before the first alert there is no file
  if (moves) S.moves = moves;
  if (index) S.index = index;
  if (ladder) S.ladder = oversLadder(ladder);
}

const preOf = (g) => g.pre || (S.recorded.get(g.id) || {}).pre || null;

/** The recorder's readings and this browser's, merged on time, with clock glitches dropped. */
function readingsOf(g) {
  const rec = (S.recorded.get(g.id) || {}).r || [];
  // A reading at the end of regulation is either stale or already the overtime line: neither is a read on a 40-minute total.
  const all = rec.concat(g.r).filter((r) => r[4] != null && r[5] != null && r[1] < 40).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of all) { const last = out[out.length - 1]; if (!last || (r[0] - last[0] >= 20 && !isClockGlitch(last, r))) out.push(r); }
  return out;
}

/** Where a live game stands right now: the model's view, and whether a buy has held for two readings. */
/**
 * The same readings with the ones that carry no line put back in their place. A reading without a line cannot be judged,
 * but it still says where the clock was, and the stalled-feed test needs the clock's whole history.
 */
function readingsAll(g) {
  const rec = (S.recorded.get(g.id) || {}).r || [], lined = readingsOf(g);
  const bare = rec.concat(g.r).filter((r) => (r[4] == null || r[5] == null) && r[1] < 40);
  return bare.length ? lined.concat(bare).sort((a, b) => a[0] - b[0]) : lined;
}

/** A game's readings judged on the rolling average. For a live game with a fresh line, the last row is "now". */
function tracked(g) {
  const key = `${g.id}:track`;
  if (S.memo.has(key)) return S.memo.get(key);
  const pre = preOf(g);
  let out = [];
  if (pre && S.model) {
    const rows = readingsAll(g), last = rows[rows.length - 1], fresh = g.state === 'in' && g.live && Date.now() - g.live.at < RULES.staleMs;
    const now = Math.floor(Date.now() / 1000);
    if (fresh && g.live.total != null && g.live.spread != null && (!last || now - last[0] >= 20)) rows.push([now, g.minute, g.away.pts, g.home.pts, g.live.total, g.live.spread, g.live.over, g.live.under]);
    out = S.model.track(pre, rows.filter((r) => r[1] < 40), judged(g));
  }
  S.memo.set(key, out);
  return out;
}

/** Where a game stands right now: each market against the three-minute average, and the strongest read among them. */
function standing(g) {
  const pre = preOf(g);
  if (!pre || !S.model) return null;
  const fresh = g.state === 'in' && !!g.live && Date.now() - g.live.at < RULES.staleMs;
  const rows = fresh ? tracked(g) : [], row = rows[rows.length - 1];
  const j = row && Math.abs(row.t - g.minute) < 1.5 ? row : S.model.judge(pre, g.minute, g.away.pts, g.home.pts, null, null, { yard: POINTS });
  let best = null;
  for (const k of MARKETS) {
    const m = j.markets[k], weight = m.signal === 'buy' ? 3 : m.signal === 'lean' ? 1 : 0;
    if (weight && (!best || weight > best.weight || (weight === best.weight && Math.abs(m.avgDev) > Math.abs(best.avgDev)))) best = { ...m, key: k, weight };
  }
  return { ...j, pre, fresh, best, stalled: !!(j === row && row.stalled), blind: !!(j === row && row.blind) };
}

/* ---------- routing ---------- */
const VIEWS = ['board', 'markets', 'signals', 'game', 'record', 'about'], day8 = (a) => /^\d{8}$/.test(a || '');
function route() {
  const [view, a, b, c] = location.hash.replace(/^#\/?/, '').split('/');
  if (view === 'game') return { view: 'game', date: day8(a) ? a : S.date, sel: b || S.sel, market: MARKETS.includes(c) ? c : 'total' };
  if (view === 'record' || view === 'about') return { view, date: S.date };
  if (view === 'signals') return { view, date: today() };
  // The Overview is always today. A dated address, such as the one in an end-of-slate notice, opens that day in Markets.
  if (view === 'markets' || (day8(a) && a !== today())) return { view: 'markets', date: day8(a) ? a : today() };
  return { view: 'board', date: today() };
}
function go(hash) { if (location.hash === hash) applyRoute(); else location.hash = hash; }
const marketsHash = (d) => (d === today() ? '#/markets' : `#/markets/${d}`);
const gameHash = (id, market = 'total', date = S.date) => `#/game/${date}/${id}/${market}`;

async function applyRoute() {
  const r = route(), dateChanged = r.date !== S.date, same = r.view === S.view;
  if (r.view !== 'board' && r.view !== 'game') S.pick = null; // a pick lasts while the reader stays with the market in view
  Object.assign(S, { view: r.view, date: r.date, sel: r.sel || (r.view === 'game' ? S.sel : null), market: r.market || S.market });
  if (dateChanged) { S.games.clear(); S.recorded = new Map(); S.recordedAt = null; S.yardDay = null; S.cursor = -1; S.scoresAt = 0; S.allNext = false; }
  for (const b of document.querySelectorAll('.nav button')) b.toggleAttribute('aria-current', false);
  const cur = $(`.nav button[data-view="${S.view === 'game' ? (isToday() ? 'board' : 'markets') : S.view}"]`); if (cur) cur.setAttribute('aria-current', 'page');
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== S.view;
  render();
  if (!same || S.view === 'game') window.scrollTo(0, 0);
  if (dateChanged || !S.games.size) await refresh(true);
  if (S.view === 'game') openSelected();
}

/** A game opened from a link or an alert: its lines are read at once rather than on the next pass. */
async function openSelected() {
  const g = S.games.get(S.sel);
  if (!g || (g.pre && !(g.state === 'in' && isToday()))) return;
  await loadOdds(g).catch(() => {}); if (newRule()) await loadBox(g).catch(() => {});
  if (S.view === 'game' && S.sel === g.id) render();
}

/* ---------- board ---------- */
/** Book against fair at every reading of a game: each reading's gap, and the three-minute average the signal is judged on. */
function series(g, k = 'total') {
  const key = `${g.id}:${k}`;
  if (S.memo.has(key)) return S.memo.get(key);
  const out = tracked(g).map((row) => { const m = row.markets[k]; return { t: row.t, gap: m.edge, dev: m.dev, avgGap: m.avgEdge, avg: m.avgDev, sigma: m.sigma, book: m.line, fair: m.fair, over: m.over, off: row.lopsided, num: row.num || null }; });
  S.memo.set(key, out);
  return out;
}

/**
 * A market's readings up to the minute signals stop. Past it the fair number means little (fouling, the clock, and a book
 * that starts pricing overtime in a tied game), so the small charts and their summaries end there.
 */
const inWindow = (g, k = 'total') => series(g, k).filter((p) => p.t <= RULES.measureTo);

/** True when no signal can fire in this game at all: the pregame spread is past the limit. */
const wideSpread = (g) => { const pre = preOf(g); return !!pre && Math.abs(pre[1]) >= RULES.blowoutSpread; };

/** A signal from the recorder's ledger, in the shape the pages draw. */
const fromLedger = (s) => ({ market: s.mkt, side: s.side, at: s.ts, minute: s.t, score: s.score, line: s.line, fair: s.fair, edge: s.edge, dev: s.edge, fouls: s.fouls, pace: s.pace,
  chance: s.chance / 100, price: s.price, priced: s.priced === 'Assumed' ? 'assumed' : s.priced, final: s.final, result: s.result, fault: !!s.fault });

/**
 * A game's signals. On a past slate they are the game-total signals the recorder logged that day: the record does not
 * change when the rule does, and every phone shows the same list. Today's are worked out here from the readings, so they show at once.
 */
function signalsOf(g) {
  const key = `${g.id}:signals`;
  if (S.memo.has(key)) return S.memo.get(key);
  const pre = preOf(g);
  const logged = () => S.ledger.filter((s) => s.date === S.date && String(s.game) === String(g.id) && MARKETS.includes(s.mkt)).sort((a, b) => a.ts - b.ts).map(fromLedger);
  const mine = () => (pre && S.model && Math.abs(pre[1]) < RULES.blowoutSpread ? S.model.signalsFor(pre, readingsAll(g), g.state === 'post' ? { away: g.away.pts, home: g.home.pts } : null, judged(g)) : []);
  let out;
  if (!isToday()) out = S.ledger.length ? logged() : mine();
  else if (!S.ledgerOk) out = mine(); // the record could not be read: show this page's own read, unmarked
  else {
    // Today the recorder's ledger is the record, as it is for every past slate. This page also judges the readings it has,
    // which run a few minutes ahead of the recorder's saved file and are polled at other moments, so it can see a signal
    // first, or see one the recorder never logs. Such a signal is shown, marked `own`, and is not counted.
    const fin = g.state === 'post' ? g.away.pts + g.home.pts : null;
    const rec = logged().map((s) => (s.result === 'Pending' && fin != null && s.market === 'total'
      ? { ...s, final: fin, result: fin === s.line ? 'Push' : (fin > s.line) === (s.side === 'Over') ? 'Won' : 'Lost' } : s)); // the final is known here before the recorder saves it
    const own = mine().filter((m) => !rec.some((s) => s.market === m.market && s.side === m.side)).map((m) => ({ ...m, own: true }));
    out = [...rec, ...own].sort((a, b) => a.at - b.at);
  }
  out = out.filter((s) => !isUnder(s)); // overs only: an under is neither shown nor counted
  S.memo.set(key, out);
  return out;
}
const OWN_LATE_SEC = 600; // the recorder saves about every five minutes; a signal it has not logged by now it will not log
/** What to say of a signal only this page has seen. Empty for one in the record. */
const ownNote = (s) => (!s.own ? '' : Date.now() / 1000 - s.at < OWN_LATE_SEC ? 'Not in the public record yet.' : 'Seen on this page only. The recorder did not log it.');
const clockText = (g) => (g.state === 'post' ? 'Final' : g.detail.replace(' - ', ' ').replace('Halftime', 'Half'));

/** The edge a game stands at, in points: the three-minute average, or while a page just opened is still gathering one, the settling figure from shownDev. On a finished game, the last average. */
function devNow(g) {
  if (g.state !== 'in') { const s = series(g); for (let i = s.length - 1; i >= 0; i -= 1) if (s[i].avg != null) return s[i].avg; return null; }
  return shownDev(tracked(g), Date.now() / 1000, WATCH_OLD_SEC);
}
/** A game's side of fair right now, and how long its gap has stood past the mark: the run, or null. */
const standRun = (g, dev) => (g.state === 'in' && dev != null ? runOf(g, dev > 0 ? 'Over' : 'Under') : null);
const clockOf = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
/** Whether a signal in this game stands right now. */
const signalOn = (g) => g.state === 'in' && signalsOf(g).some((x) => x.market === 'total' && onNow(g, x));

/** Where the total lands if scoring keeps the rate it has had so far: the points on the board over the share of a game's scoring that has usually come by this minute. null before minute 4, when it swings too far to read. */
function paceOf(g) {
  if (!g || g.state !== 'in' || !(g.minute >= 4) || !S.model) return null;
  const share = S.model.share(g.minute);
  return share > 0 ? (g.away.pts + g.home.pts) / share : null;
}

/**
 * The board's order: closest to a signal first. A standing signal leads; then the games a signal can fire in; then the
 * ones it cannot (outside the window, a wide spread or lead); each from the biggest edge down, under
 * its own heading. Edges keep their sign: overs only, so a line well above the number is as far from a signal as
 * a game can be. A paused line or score feed is a matter of a minute or
 * two and the row says so; the game keeps its place, or the one closest to a signal would drop to the bottom and back.
 */
function nearnessOf(g) {
  const st = standing(g);
  return { on: signalOn(g), callable: !!(st && st.eligible), dev: devNow(g) };
}
const byNearness = (list) => list.map((g) => ({ g, n: nearnessOf(g) })).sort((a, b) => nearer(a.n, b.n)).map((x) => x.g);

/** Which games each filter keeps. Eligible: a signal could fire there now, or could have on a finished slate. Signals: one was logged. */
const FILTERS = {
  all: () => true,
  eligible: (g) => (g.state === 'in' ? !!(standing(g) || {}).eligible : !wideSpread(g) && series(g).some((p) => !p.off && p.t >= RULES.firstMinute && p.t < RULES.lastMinute)),
  signals: (g) => signalsOf(g).some((x) => x.market === 'total' && !x.fault),
};

/** The rows of Markets, in order: live games with a line, closest to a signal first, then finished games whose line was recorded. */
function standGames() {
  const all = [...S.games.values()];
  const live = byNearness(all.filter((g) => g.state === 'in' && preOf(g)));
  // Finished games: the ones that fired a signal first, then by how far below fair the book ever got.
  const peak = (g) => Math.max(-9, ...series(g).filter((p) => !p.off && p.avg != null).map((p) => p.avg));
  const done = all.filter((g) => g.state === 'post' && series(g).length).sort((a, b) => signalsOf(b).length - signalsOf(a).length || peak(b) - peak(a));
  return live.concat(done);
}
/** The board's rows under the filter in force: closest to a signal first. */
const SORTS = {
  game: (g) => g.away.name.toLowerCase(), clock: (g) => (g.state === 'in' ? g.minute : null),
  pre: (g) => { const p = preOf(g); return p ? p[0] : null; }, pace: (g) => { const p = preOf(g), x = paceOf(g); return p && x != null ? x - p[0] : null; },
  book: (g) => { const s = series(g); return s.length ? s[s.length - 1].book : null; }, fair: (g) => { const s = series(g); return s.length ? s[s.length - 1].fair : null; },
  gap: (g) => { const s = series(g); return s.length ? s[s.length - 1].gap : null; }, dev: (g) => devNow(g),
  held: (g) => { const r = standRun(g, devNow(g)); return r ? r.sec : null; },
};
function boardRows() {
  const rows = standGames().filter(FILTERS[S.filter] || FILTERS.all), val = SORTS[S.sort.key];
  if (!val) return rows; // closest to a signal, which is the order they come in
  const cmp = (a, b) => { const x = val(a), y = val(b); if (x == null || y == null) return (x == null) - (y == null); return (x < y ? -1 : x > y ? 1 : 0) * S.sort.dir; };
  // live games stay above finished ones whatever the column, since only they can be acted on
  return rows.filter((g) => g.state === 'in').sort(cmp).concat(rows.filter((g) => g.state !== 'in').sort(cmp));
}

function schedRow(g, right) {
  const b = h('button'); b.type = 'button';
  const who = `${g.away.rank ? g.away.rank + ' ' : ''}${g.away.name} at ${g.home.rank ? g.home.rank + ' ' : ''}${g.home.name}`;
  b.append(h('span', 'when', g.state === 'pre' ? timeLabel(g.start) : 'Final'), h('span', 'who', who), h('span', 'what', right));
  b.addEventListener('click', () => go(gameHash(g.id, 'total')));
  return b;
}

/**
 * What can be acted on right now: the games whose signal stands, furthest out first; the live game closest to a signal
 * that is not one; and the games on watch, within a point of it.
 */
function standout(all) {
  const on = [], rest = [];
  if (isToday()) for (const g of all) {
    if (g.state !== 'in') continue;
    const name = `${g.away.name} at ${g.home.name}`, sig = signalsOf(g).find((x) => x.market === 'total' && onNow(g, x));
    if (sig) { const run = runOf(g, sig.side), q = signalNow(sig, nowRow(g)); const hot = isAlert(sig, g); on.push({ id: g.id, side: sig.side, alert: hot, sid: `${g.id}|total|${sig.side}|${sig.at}${hot ? '|alert' : ''}`, name, dev: run.dev, min: Math.floor(run.sec / 60), call: `${sig.side} ${f1(q.line)}`, price: q.quoted ? `${q.price > 0 ? '+' : '−'}${Math.abs(Math.round(q.price))}` : '', slip: slipWords(g, sig, q), where: `${clockText(g)}, ${g.away.pts}–${g.home.pts}` }); continue; }
    const st = standing(g), dev = devNow(g);
    if (st && st.fresh && st.eligible && !st.stalled && dev != null && dev > 0) rest.push({ id: g.id, name, dev, side: 'over' });
  }
  on.sort((a, b) => b.dev - a.dev); rest.sort((a, b) => b.dev - a.dev);
  return { on, near: rest[0] || null, close: rest.filter((x) => x.dev >= RULES.leanDev) };
}

const payOf = (s) => (s.result === 'Won' ? (s.price > 0 ? s.price / 100 : 100 / -s.price) : s.result === 'Lost' ? -1 : 0);
/** The signals the record counts: game totals scored live, none logged on a stalled feed. */
// Unders were dropped on December 5, 2026: the site calls overs only. The rows the recorder had logged stay in its file
// and in the public change log; nothing here shows or counts them. `S.unders` holds their tally for the one sentence
// on the Method page that says so.
const isUnder = (s) => s.side === 'Under';
function oversOnly(rows) {
  const all = Array.isArray(rows) ? rows : [], gone = all.filter((s) => isUnder(s) && (s.mkt || '') === 'total' && !s.fault && s.date >= RULES.liveSince);
  S.unders = { won: gone.filter((s) => s.result === 'Won').length, lost: gone.filter((s) => s.result === 'Lost').length };
  return all.filter((s) => !isUnder(s));
}
// The research rows that are overs by construction. The others mix both sides and wait for the recorder to rerun them.
// A ladder file made before the recorder dropped unders still carries rows that mix both sides: from such a file only these are shown.
const OVER_RULES = new Set(['signal-overs', 'over-strong', 'cold-over', 'cold-over-lopsided']);
function oversLadder(rows) {
  const all = Array.isArray(rows) ? rows : [];
  if (!all.some((r) => r.rule === 'signal-unders')) return all; // made since: every row is overs only
  return all.filter((r) => OVER_RULES.has(r.rule)).map((r) => (r.rule === 'signal-overs' ? { ...r, rule: 'signal' } : r));
}
const counted = () => S.ledger.filter((s) => s.date >= RULES.liveSince && !s.fault && ((s.mkt || '') === 'total' || s.market === 'Game total'));
/**
 * The figures of a set of graded signals, one unit risked on each at the price quoted: net units, return per unit,
 * win rate, the average break-even of the prices taken, and the maximum drawdown from the highest running balance.
 */
function statsOf(rows) {
  const settled = rows.filter((s) => s.result === 'Won' || s.result === 'Lost').sort((a, b) => a.ts - b.ts);
  let bal = 0, peak = 0, dd = 0, won = 0, be = 0;
  for (const s of settled) { bal += payOf(s); peak = Math.max(peak, bal); dd = Math.min(dd, bal - peak); if (s.result === 'Won') won += 1; be += s.price > 0 ? 100 / (s.price + 100) : -s.price / (100 - s.price); }
  const n = settled.length;
  return { n, won, lost: n - won, units: bal, ret: n ? bal / n : 0, win: n ? won / n : 0, be: n ? be / n : 0, dd };
}
const pct1 = (v) => `${(100 * v).toFixed(1)}%`;
/** The graded signals in order, as the steps of the record chart. */
const recordSteps = (rows) => { let all = 0; return rows.filter((s) => s.result === 'Won' || s.result === 'Lost' || s.result === 'Push').sort((a, b) => a.ts - b.ts).map((s) => { all += payOf(s); return { all, date: s.date, rule: s.rule, result: s.result, pay: payOf(s), text: `${monthDay(s.date)}, ${s.matchup}: ${s.side} ${f1(s.line)}${s.price == null ? '' : ` at ${s.price > 0 ? '+' : '−'}${Math.abs(Math.round(s.price))}`}, ${s.result.toLowerCase()}` }; }); };
const ruleMarks = (steps) => steps.map((x, i) => ({ i, rule: x.rule })).filter((x, k) => k > 0 && x.rule !== steps[x.i - 1].rule);
/** Draws the record chart into `host` and wires its readout: the signal under the pointer, or the standing explanation. */
function drawRecord(host, read, steps, rest, tall) {
  recordChart(host, steps, { h: tall || null, dayLabel: monthDay, marks: ruleMarks(steps), onPick: (x, i) => { read.textContent = x ? `${x.text}, ${x.pay >= 0 ? '+' : '−'}${Math.abs(x.pay).toFixed(2)}. Running balance ${signed(x.all)} after ${plural(i, 'signal')}.` : rest; } });
  read.textContent = rest;
}
const sinceLabel = () => new Date(toUTC(RULES.liveSince)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

const MARKETS = RULES.markets; // the markets that can signal, and so the only ones the pages follow
const LEDGER_SHOWN = 20, UNITS_FROM = 10; // the units chart waits for ten settled signals
const WATCH_OLD_SEC = 600; // a page just opened takes a reading up to ten minutes old
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The latest reading of a live game with a fresh line, or null. An open signal is checked against it. */
function nowRow(g) {
  if (g.state !== 'in' || g.period > 2 || !g.live || Date.now() - g.live.at >= RULES.staleMs) return null;
  const rows = tracked(g), row = rows[rows.length - 1];
  return row && Math.abs(row.t - g.minute) < 1.5 ? row : null;
}

// From December 11 to 27, 2026 a phone was alerted only at a higher bar than the rule's, and the signals that were sent carry
// a tag. From December 28 every signal goes to phones. The recorder keeps what it sent, and the test, in tier.json.
const ALERT_RUNGS = [-1, 0, 1];
const alertTag = () => { const tag = h('span', 'tag', 'Alert sent'); tag.title = 'This one went to phones. Until December 27 not every signal did'; return tag; };
const tierRows = () => (S.tier && Array.isArray(S.tier.rows) ? S.tier.rows : []);
const isAlert = (s, g) => s.side === 'Over' && tierRows().some((r) => r.date === (s.date || S.date) && String(r.game) === String(g ? g.id : s.game));
/** What the over is worth in cents at the line showing and the totals around it, from the fair value now. */
function worthWords(m, line) {
  const rungs = ALERT_RUNGS.map((d) => [line + d, S.model.worth(m, line + d)]).filter(([, c]) => c != null && c >= 1 && c <= 99);
  return rungs.length ? `Contracts, before fees: ${rungs.map(([l, c]) => `${c}¢ at ${f1(l)}`).join(', ')}.` : '';
}
const openFirst = (a, b) => (a.s.result === 'Pending' ? 0 : 1) - (b.s.result === 'Pending' ? 0 : 1) || b.s.at - a.s.at;

const MONTHS3 = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/**
 * The game's page on Coinbase. The address is the exchange's event code: its series, the slate's date and the two team
 * codes, away then home. The codes used are the scoreboard's, and nothing is read from the exchange, so a school the
 * exchange codes differently gets a link to a page that is not found. null where the setting is off or a code is missing.
 */
function coinbaseGame(g, date = S.date) {
  const v = VENUES.coinbase, d = String(date || '');
  if (!v || !v.game || !v.event || !v.series || !g || !g.away || !g.home || !g.away.abbr || !g.home.abbr || !/^\d{8}$/.test(d)) return null;
  const code = `${v.series}-${d.slice(2, 4)}${MONTHS3[+d.slice(4, 6) - 1]}${d.slice(6, 8)}${g.away.abbr}${g.home.abbr}`.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return safeLink(v.event.replace('{event}', encodeURIComponent(code))) || null;
}
/**
 * The way to a bet at a prediction market that is priced from its own ladder: the best contract on the signal's side when
 * one clears its price and fees, and otherwise a plain link to the game's market. Drawn only once those prices are
 * switched on in js/site.js; until then the panel links to the game's page and the sportsbook's slip.
 */
function betRow(g, s) {
  const v = VENUES[VENUE.key];
  if (!v) return null;
  const row = h('div', 'bet-row'), link = (label, href, primary) => { const a = h('a', primary ? 'bet is-go' : 'bet', label); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };
  if (VENUE.key === 'book') {
    const side = s.side === 'Over' ? 'over' : 'under', href = g.live && g.live.links ? g.live.links[side] : null, now = nowRow(g);
    const state = signalNow(s, now), price = g.live ? g.live[side] : null, cb = coinbaseGame(g);
    if (href && state.state === 'on' && now && price != null && now.markets.total.line === g.live.total) {
      const w = betWords({ key: 'book', name: v.name }, s.side, { line: g.live.total, price, goodTo: S.model.goodTo(now.markets.total, s.side, price) });
      row.append(link(w.label, href, true), h('span', 'note', w.note));
    }
    if (cb && g.state === 'in') row.append(link('Open this game on Coinbase', cb, false));
    return row.childElementCount ? row : null;
  }
  if (!v.event) return null;
  const q = cbQuote(g, standing(g));
  if (!q) { row.append(h('span', 'note', CB.error ? `Could not read ${v.name} prices (${CB.error}).` : CB.at ? `No ${v.name} market found for this game.` : `Loading ${v.name} prices.`)); return row; }
  const href = safeLink(v.event.replace('{event}', encodeURIComponent(String(q.ladder.event).toLowerCase()))), best = q[s.side];
  if (!href) return null;
  if (best && best.edge >= (CB.cfg.margin || 0.05)) row.append(link(betWords({ key: VENUE.key, name: v.name }, s.side, best).label, href, true));
  else row.append(link(`Open this game on ${v.name}`, href, false), h('span', 'note', best ? 'No contract on this side clears its price and fees right now.' : 'No price on this side right now.'));
  return row;
}

/** The choice of venue, drawn wherever a `.venue-seg` waits for it. */
function renderVenue() {
  for (const seg of document.querySelectorAll('.venue-seg')) {
    if (!seg.childElementCount) for (const k of venueKeys) { const b = h('button', '', VENUES[k].name); b.type = 'button'; b.dataset.v = k; b.addEventListener('click', () => setVenue(k)); seg.append(b); }
    for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.v === VENUE.key));
    seg.closest('.venue').hidden = venueKeys.length < 2;
  }
}
function setVenue(k) {
  VENUE.key = k;
  try { localStorage.setItem('csl.venue', k); } catch { /* the choice lasts for this visit */ }
  CB.on = coinbaseOn();
  render();
  if (CB.on && !CB.at) refresh(true); // the contract prices have not been read yet
}

// A signal is logged, and put forward as a bet, once its gap has held: the three-minute average RULES.buyDev points out, on one
// side, at every reading for RULES.holdSec seconds (js/model.js). The board counts the same run for itself, to say how long
// a gap has stood and to stop showing one whose gap has since slipped as a bet to make.
const HOLD_SEC = RULES.holdSec, HOLD_SLACK = RULES.holdSlackSec, RUN_BREAK = RULES.runBreakSec, RUN_OLD_SEC = 300;
/**
 * How long the three-minute average has stood at the mark on one side without a break, up to the newest reading,
 * and where it stands: { sec, dev }, or null when it is not there now. The newest readings of a page just opened have no
 * average yet; they are passed over as long as the last one that has is recent, since the quote showing is tested apart.
 */
function runOf(g, side) {
  const key = `${g.id}:run:${side}`;
  if (S.memo.has(key)) return S.memo.get(key);
  const track = tracked(g), devOf = (r) => (r.markets && r.markets.total ? r.markets.total.avgDev : null);
  let out = null;
  if (track.length) {
    const end = track[track.length - 1].ts;
    let i = track.length - 1, start = null, last = null, dev = null;
    while (i >= 0 && devOf(track[i]) == null && end - track[i].ts <= RUN_OLD_SEC) i -= 1;
    for (; i >= 0; i -= 1) {
      const r = track[i], d = devOf(r);
      if (r.blind) continue; // no box score to read it from: passed over, as the rule does
      if (d == null || !r.eligible || (last == null ? end - r.ts > RUN_OLD_SEC : last - r.ts > RUN_BREAK)) break;
      if (!(side === 'Over' ? d >= RULES.buyDev : d <= -RULES.buyDev)) break;
      if (dev == null) dev = Math.abs(d);
      start = last = r.ts;
    }
    if (start != null) out = { sec: end - start, dev };
  }
  S.memo.set(key, out);
  return out;
}
const heldNow = (g, side) => { const run = runOf(g, side); return !!run && run.sec >= HOLD_SEC - HOLD_SLACK; };

/** Whether an open signal is a bet now: its gap has held, and it still passes on the quote showing. Only such a signal asks anything of the reader. */
const onNow = (g, s) => s.result === 'Pending' && !s.fault && g.state === 'in' && isToday() && signalNow(s, nowRow(g)).state === 'on' && heldNow(g, s.side);

/**
 * The worst American price at which the rule's price test still passes, given the model's chance: the price whose
 * break-even sits the rule's margin below that chance. It describes the rule, not a promise about the bet.
 */
function priceCap(chance) {
  const p = chance - RULES.margin;
  if (!(p > 0.01 && p < 0.99)) return '';
  const a = p >= 0.5 ? -(100 * p) / (1 - p) : (100 * (1 - p)) / p;
  return `${a > 0 ? '+' : '−'}${Math.abs(Math.round(a))}`;
}
/** How far a standing signal can slip before the rule stops passing: in price at the line showing, and in line at the price showing. */
function slipWords(g, s, now) {
  if (!now.quoted || now.chance == null) return '';
  const cap = priceCap(now.chance), room = S.model.goodTo(nowRow(g).markets.total, s.side, now.price);
  if (!cap) return '';
  return ` At ${f1(now.line)} the rule passes to ${cap}${room != null && room !== now.line ? `; at this price, to ${f1(room)}` : ''}.`;
}

/* ---------- my bets: what this reader took, kept in this browser ---------- */
const betStore = (() => { try { return localStorage; } catch { return null; } })();
let MY = betStore ? loadBets(betStore) : [], betNote = '';
const keepBets = (list) => { MY = list; const ok = !!betStore && saveBets(betStore, list); betNote = ok ? '' : ' This browser would not store it, so it lasts only until the page closes.'; return ok; };
/** The over on this game as it can be had now, or as the signal was logged: what "I took it" fills in. */
function betDefault(g) {
  const s = signalsOf(g).filter((x) => x.market === 'total' && !x.fault).pop();
  if (!s) return null;
  const live = g.state === 'in' && g.live && g.live.total != null && g.live.over != null && Date.now() - g.live.at < RULES.staleMs;
  return { line: live ? g.live.total : s.line, odds: live ? g.live.over : s.price };
}
function takeBet(g, line, price) {
  const d = betDefault(g), old = MY.find((b) => betKey(b) === `${S.date}|${g.id}`), p = price || (d && d.odds != null ? { kind: 'odds', v: Math.round(d.odds) } : null), l = line == null ? d && d.line : line;
  if (!p || l == null) return false;
  keepBets(putBet(MY, { date: S.date, game: String(g.id), matchup: `${g.away.name} at ${g.home.name}`, line: l, price: p, at: old ? old.at : Math.round(Date.now() / 1000) }));
  return true;
}
/** Under a game's signal: one tap records the over at the quote showing; Edit corrects the line or price. */
function renderMyBet(g) {
  const mine = MY.find((b) => betKey(b) === `${S.date}|${g.id}`), d = betDefault(g), over = g.state === 'post', box = $('#my-bet'), take = $('#bet-take');
  if (box.dataset.game !== `${S.date}|${g.id}`) { box.dataset.game = `${S.date}|${g.id}`; $('#bet-form').hidden = true; }
  take.hidden = !!mine || !d || over; // a finished game takes no new entries: a list written with the result in view is worth nothing
  take.title = d && !take.hidden ? `Over ${f1(d.line)}${d.odds == null ? '' : ` at ${priceText({ kind: 'odds', v: Math.round(d.odds) })}`}` : '';
  $('#tp-act').hidden = take.hidden && $('#tp-go').hidden;
  box.hidden = !mine && $('#bet-form').hidden;
  $('#bet-edit').hidden = !mine || over; $('#bet-drop').hidden = !mine;
  const r = mine ? resultOf(mine) : ''; $('#bet-say').textContent = mine ? `You took over ${f1(mine.line)} at ${priceText(mine.price)}${r === 'Open' ? '' : `, ${r === 'Push' ? 'pushed' : r.toLowerCase()}`}.${betNote}` : '';
}
/** Where the sportsbook's line stood ten minutes after a signal, as a sentence, from the readings in hand. */
function lineAfter(g, s) {
  if (s.market !== 'total' || s.side !== 'Over') return '';
  const r = readingsOf(g).find((x) => x[0] - s.at >= 600 && x[0] - s.at <= 690);
  if (!r) return '';
  const d = r[4] - s.line;
  return `Ten minutes later the line was ${f1(r[4])}, ${d === 0 ? 'unchanged' : `${f1(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'}`}.`;
}
/* ---------- drawing: figures that change in place ---------- */
/** Writes a figure into its element. A live figure that has changed brightens for a moment; one drawn for the first time does not. */
function put(el, text) {
  const v = text == null || text === '' ? '–' : String(text), was = el.textContent;
  if (was === v) return;
  el.textContent = v;
  if (was === '' || was === '–' || v === '–') return;
  el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick');
}
/** A strip of figures: [{ label, value, sub, tone }]. The elements are kept from pass to pass, so only what changed is touched. */
function renderStats(host, items) {
  const key = items.map((x) => x.label).join('|');
  if (host.dataset.key !== key) { host.dataset.key = key; host.replaceChildren(...items.map((x) => { const d = h('div'); d.append(h('dt', '', x.label), h('dd', '', ''), h('dd', 'sub', '')); return d; })); }
  items.forEach((x, i) => { const d = host.children[i]; put(d.children[1], x.value); d.children[1].dataset.tone = x.tone || ''; d.children[2].textContent = x.sub || ''; d.children[2].hidden = !x.sub; });
}
const american = (p) => (p == null ? '–' : `${p > 0 ? '+' : '−'}${Math.abs(Math.round(p))}`);
const gameName = (g) => `${g.away.name} at ${g.home.name}`;
const scoreOf = (g) => `${g.away.pts}–${g.home.pts}`;
const toneOf = (v) => (v == null ? '' : v >= RULES.buyDev ? 'fair' : v < 0 ? 'neg' : '');
const units1 = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}u`;

/**
 * What stops a live game from signalling, if anything: a key into words.js blockWords. The lasting reasons come first, so
 * a game with a wide spread says so rather than reporting a line that has blinked out.
 */
function blockOf(g, st) {
  if (!st) return 'noline';
  if (Math.abs(st.pre[1]) >= RULES.blowoutSpread) return 'spread';
  if (g.minute >= RULES.lastMinute) return 'late';
  if (Math.abs(g.away.pts - g.home.pts) >= RULES.blowoutLead) return 'lead';
  if (g.minute < RULES.firstMinute) return 'early';
  if (!st.fresh || st.markets.total.line == null) return 'dark';
  return st.stalled ? 'stalled' : st.blind && devNow(g) == null ? 'nobox' : '';
}
/** One game's figures, worked out once a pass and read by every place that shows them. */
function factsOf(g) {
  const key = `${g.id}:facts`;
  if (S.memo.has(key)) return S.memo.get(key);
  const live = g.state === 'in' && isToday(), s = series(g), st = live ? standing(g) : null, dev = devNow(g), sigs = signalsOf(g).filter((x) => x.market === 'total' && !x.fault);
  const on = live ? sigs.find((x) => onNow(g, x)) || null : null, block = live ? blockOf(g, st) : '';
  const out = { live, st, dev, on, block, sig: on || sigs[sigs.length - 1] || null, now: s[s.length - 1] || null, pre: preOf(g), pace: paceOf(g), run: standRun(g, dev), chance: live && !block && !on ? alertChance(dev, g.minute) : null };
  S.memo.set(key, out);
  return out;
}
/** How a live game stands, in the few words under its name. */
function rowWords(g, f) {
  if (f.on) return 'signal on';
  if (f.block) return blockWords(f.block, RULES)[0];
  if (f.sig && f.sig.result === 'Pending') return 'signal logged';
  return f.dev == null ? 'measuring' : `${chanceText(f.chance)} chance`;
}

/* ---------- the market in view ---------- */
const NARROW = () => window.innerWidth <= 760;
/**
 * Which game the panel shows. On a game's own page, that game. On the Overview, the one the reader picked, for as long as
 * it is live; otherwise the one closest to a signal. It holds still unless another game has clearly passed it, so the
 * chart does not change under a reader every time two games trade places.
 */
function focusGame() {
  if (S.view === 'game') return S.games.get(S.sel) || null;
  const all = [...S.games.values()], live = isToday() ? byNearness(all.filter((g) => g.state === 'in' && preOf(g))) : [], picked = S.pick ? S.games.get(S.pick) : null;
  if (picked && (picked.state === 'in' || !live.length)) return picked;
  S.pick = null;
  if (live.length) {
    const lead = live[0], held = live.find((g) => g.id === S.auto), a = nearnessOf(lead), b = held ? nearnessOf(held) : null;
    const keep = held && a.on === b.on && canSignal(a) === canSignal(b) && (a.dev == null || (b.dev != null && a.dev - b.dev < 0.4));
    S.auto = keep ? held.id : lead.id;
    return keep ? held : lead;
  }
  const last = all.filter((g) => g.state === 'post').flatMap((g) => signalsOf(g).filter((x) => x.market === 'total' && !x.fault).map((x) => ({ g, at: x.at }))).sort((a, b) => b.at - a.at)[0];
  return last ? last.g : null;
}

const kvRow = (label, value) => { const d = h('div'); d.append(h('dt', '', label), h('dd', '', value)); return d; };
/** A definition list whose rows keep their elements, so a changed figure can say so. */
function renderKv(host, rows) {
  const key = rows.map((r) => r[0]).join('|');
  if (host.dataset.key !== key) { host.dataset.key = key; host.replaceChildren(...rows.map(([a]) => kvRow(a, ''))); }
  rows.forEach(([, v], i) => put(host.children[i].lastChild, v));
}

function renderPanel(g) {
  const box = $('#mp'), f = factsOf(g), post = g.state === 'post', pre = g.state === 'pre';
  box.hidden = false;
  if (box.dataset.id !== `${S.date}|${g.id}`) { box.dataset.id = `${S.date}|${g.id}`; box.dataset.chart = ''; for (const e of box.querySelectorAll('.tick')) e.classList.remove('tick'); for (const e of box.querySelectorAll('[data-v]')) e.textContent = ''; $('#tp-kv').dataset.key = ''; $('#mp-read').textContent = ''; }
  $('#mp-name').textContent = gameName(g);
  $('#mp-score').textContent = pre ? `${isToday() ? 'Today' : dayLabel(S.date)}, ${timeLabel(g.start)}` : `${scoreOf(g)}, ${clockText(g)}`;
  // A finished game is read at the last reading inside the signal window: past it the model's number means little.
  const inside = post ? inWindow(g) : null, now = post ? inside[inside.length - 1] || null : f.now, dev = post ? (now ? now.avg : null) : f.dev;
  const shown = dev != null ? dev : now ? now.gap : null, num = (now && now.num) || null; // the averaged edge, or the gap on this reading until there is an average
  put($('#mp-gap'), edge(shown)); $('#mp-gap-box').dataset.tone = shown == null ? '' : shown < 0 ? 'neg' : 'fair'; $('#mp-gap-u').hidden = shown == null;
  $('#mp-gap-l').textContent = dev != null ? 'Edge, 3-minute average' : 'Model vs. market';
  put($('#f-market'), now ? f1(now.book) : '–'); put($('#f-model'), now ? f1(now.fair) : '–'); put($('#f-fouls'), num ? num.fouls : '–');
  put($('#f-dev'), edge(dev)); put($('#f-pre'), f.pre ? f1(f.pre[0]) : '–');
  $('#f-pace-l').textContent = post ? 'Final' : 'On pace'; put($('#f-pace'), post ? g.away.pts + g.home.pts : f.pace == null ? '–' : Math.round(f.pace));
  renderMarketChart(g, f, box);
  renderTrade(g, f);
  renderChecks(g, f);
  renderBehind(num, post);
}

function renderMarketChart(g, f, box) {
  const host = $('#mp-chart'), rows = tracked(g).filter((r) => r.markets.total.line != null && r.markets.total.fair != null && (g.state !== 'post' || r.t <= RULES.measureTo)).map((r) => ({ ts: r.ts, t: r.t, away: r.away, home: r.home, line: r.markets.total.line, fair: r.markets.total.fair, dev: r.markets.total.avgDev }));
  const wide = !NARROW(), tall = wide ? Math.max(210, Math.min(400, window.innerHeight - 640)) : 176, last = rows[rows.length - 1];
  const key = `${rows.length}|${last ? last.ts : 0}|${f.sig ? f.sig.at : ''}|${g.state}|${host.clientWidth}|${tall}`;
  $('#mp-key').hidden = rows.length < 2;
  if (box.dataset.chart === key) return;
  box.dataset.chart = key;
  if (rows.length < 2) {
    host.replaceChildren(h('p', 'empty', g.state === 'pre' ? 'The chart starts with the first live line, a minute or two after the tip.' : !f.pre ? 'The sportsbook posted no pregame total, so there is nothing to measure this game against.' : g.state === 'post' ? 'No live line was recorded for this game.' : 'Waiting for the first live lines.'));
    return;
  }
  const read = $('#mp-read');
  marketChart(host, {
    rows, buy: needed(), signals: signalsOf(g).filter((x) => x.market === 'total' && !x.fault).map((x) => ({ ts: x.at, line: x.line })), final: g.state === 'post' ? g.away.pts + g.home.pts : null,
    h: tall, hd: wide ? 104 : 78, timeLabel: (t) => timeLabel(t * 1000).replace(/\s?[AP]M$/i, ''), label: `${gameName(g)}: market total and model projection since the tip`,
    onRead: (r) => { read.textContent = r ? `${clockLabel(r.t)}, ${r.away}–${r.home}   ${f1(r.line)} / ${f1(r.fair)}   ${edge(r.dev)}` : ''; $('#mp-key').classList.toggle('is-read', !!r); },
  });
}

/** When a signal was logged, for as long as the seconds matter, then as a time of day. */
function whenWords(at) {
  const age = Math.max(0, Date.now() / 1000 - at);
  return age < 90 ? `${Math.round(age)} sec ago` : age < 3600 ? `${Math.floor(age / 60)} min ago` : `at ${timeLabel(at * 1000)}`;
}

/** What to do about this market: the signal and its limits while one stands, how it stands once it has slipped or settled, or what it still needs. */
function renderTrade(g, f) {
  const s = f.sig, open = !!s && s.result === 'Pending', q = open && f.live ? signalNow(s, nowRow(g)) : null, row = f.live ? nowRow(g) : null, box = $('#mp-trade');
  const price = row && row.quote && row.quote[0] != null ? american(row.quote[0]) : '–';
  let head = '', when = '', say = '', note = '', kv = [], state = 'off';
  $('#tp-when').dataset.at = '';
  if (f.on) {
    const m = row.markets.total, room = S.model.goodTo(m, 'Over', q.price), cents = S.model.worth(m, q.line);
    state = 'on'; head = `Over ${f1(q.line)} at ${american(q.price)}`; when = `Confirmed ${whenWords(s.at)}`; $('#tp-when').dataset.at = s.at;
    kv = [['Highest line', f1(room == null ? q.line : room)], ['Worst price', priceCap(q.chance) || '–'], ['Contract up to', cents == null ? '–' : `${cents}¢`]];
    note = `${q.line !== s.line || (s.price != null && Math.round(s.price) !== Math.round(q.price)) ? `Logged at ${f1(s.line)}, ${american(s.price)}. ` : ''}${worthWords(m, q.line)}`;
  } else if (open && f.live) {
    const w = signalWords(q, { lastMinute: RULES.lastMinute, lead: RULES.blowoutLead }), lasted = q.state === 'gone' ? lastedSec(s, tracked(g)) : null;
    state = 'was'; head = `Over ${f1(s.line)}, logged`; when = whenWords(s.at).replace(/^at /, ''); $('#tp-when').dataset.at = s.at; $('#tp-when').dataset.plain = '1';
    say = q.state === 'none' ? 'Paused. The sportsbook is not quoting this total right now; this resumes by itself when it does.' : q.state === 'on' ? `The edge has slipped back under ${RULES.buyDev.toFixed(1)} points, so this is no longer a signal to act on.` : `${w.text}${lasted == null ? '' : ` ${lastedWords(lasted)}`}.`;
    kv = [['Logged at', `${f1(s.line)}, ${american(s.price)}`], ['Market now', row ? f1(row.markets.total.line) : '–'], ['Price now', price]];
  } else if (f.live) {
    const checks = liveChecks(g, f), n = checks.filter((c) => c.ok).length;
    head = f.block ? 'No signal here' : 'No signal yet';
    say = f.block ? blockWords(f.block, RULES)[1] : whyNot({ dev: f.dev, held: f.run ? f.run.sec : null }, RULES);
    kv = [['Signal in 10 min', f.block ? '–' : chanceText(f.chance)], ['Price now', price], ['Checks', `${n} of ${checks.length}`]];
  } else if (g.state === 'post') {
    const path = inWindow(g).filter((p) => p.avg != null), peak = path.length ? Math.max(...path.map((p) => p.avg)) : null, total = g.away.pts + g.home.pts;
    if (s) { state = s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : 'off'; head = `Over ${f1(s.line)}, ${s.result === 'Pending' ? 'waiting on the final' : s.result.toLowerCase()}`; when = s.result === 'Pending' ? '' : `${signed(payOf(s)).replace(/\.0$/, '.0')}u`;
      say = `Logged at ${clockLabel(s.minute)} with the score ${String(s.score).replace('-', '–')}, at ${american(s.price)}. ${lineAfter(g, s)}`; kv = [['Final total', String(total)], ['Model then', f1(s.fair)], ['Peak edge', edge(peak)]]; }
    else { head = 'No signal'; when = peak == null ? '' : `Peak ${edge(peak)}`; say = wideSpread(g) ? blockWords('spread', RULES)[1] : peak == null ? '' : peak < needed() ? `The edge never reached the ${needed().toFixed(1)} points a signal needed.` : 'It passed the threshold, but not for two minutes at a price that left room.'; kv = [['Final total', String(total)], ['Pregame', f.pre ? f1(f.pre[0]) : '–'], ['Peak edge', edge(peak)]]; }
  } else {
    const t = Date.parse(g.start), at = (n) => timeLabel(t + n * 60000);
    head = `Tips at ${timeLabel(g.start)}`; say = f.pre && wideSpread(g) ? blockWords('spread', RULES)[1] : `First-half signals usually come between ${at(6)} and ${at(47)}.`;
    kv = f.pre ? [['Pregame total', f1(f.pre[0])], ['Spread', `${f.pre[1] <= 0 ? g.home.abbr : g.away.abbr} −${f1(Math.abs(f.pre[1]))}`]] : [];
  }
  if (s && s.own) note = `${ownNote(s)} ${note}`.trim();
  box.dataset.state = state;
  $('#tp-h').textContent = head; $('#tp-when').textContent = when; if (state !== 'was') delete $('#tp-when').dataset.plain;
  $('#tp-tag').hidden = newRule() || !(s && isAlert(s, g));
  $('#tp-say').textContent = say; $('#tp-say').hidden = !say;
  renderKv($('#tp-kv'), kv); $('#tp-kv').hidden = !kv.length;
  $('#tp-note').textContent = note; $('#tp-note').hidden = !note;
  renderGo(g, f, row);
  renderMyBet(g);
}

/** Where to act. The game's own page on Coinbase first; the sportsbook's slip, already filled in, beside it. */
function renderGo(g, f, row) {
  const go1 = $('#tp-go'), alt = $('#tp-alt'), cb = f.live ? coinbaseGame(g) : null, slip = f.on && g.live && g.live.links ? g.live.links.over : null, m = f.on && row && row.markets.total.line === g.live.total;
  const market = VENUE.key && VENUE.key !== 'book' && f.on ? betRow(g, f.on) : null; // a prediction market priced from its own ladder, once that is switched on
  $('#tp-ladder').replaceChildren(...(market ? [market] : []));
  go1.hidden = !cb && !(slip && m); alt.hidden = true;
  if (go1.hidden) return;
  go1.href = cb || slip; go1.textContent = cb ? 'Open on Coinbase' : `Bet over ${f1(g.live.total)}`;
  go1.classList.toggle('is-go', !!f.on);
  if (!cb || !f.on) return;
  alt.hidden = false; alt.replaceChildren();
  if (slip && m) { const a = h('a', '', 'Sportsbook slip'); a.href = slip; a.target = '_blank'; a.rel = 'noopener'; alt.append(a, '. '); }
  alt.append('The Coinbase link misses if it codes a school differently.');
}

/** The rule's six tests on a live game as it stands. */
function liveChecks(g, f) {
  const row = nowRow(g), price = row && row.quote ? row.quote[0] : null, m = row ? row.markets.total : null;
  return confirmChecks({ dev: f.dev, held: f.run ? f.run.sec : null, minute: g.minute, spread: f.pre ? f.pre[1] : null, lead: g.away.pts - g.home.pts, chance: m ? m.over : null, need: price == null ? null : breakEven(price) + RULES.margin }, RULES);
}
const OK_MARK = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const NO_MARK = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
function renderChecks(g, f) {
  const s = f.sig, then = !f.live && s, box = $('#mp-conf');
  box.hidden = !f.live && !(then && newRule()); // a signal from an earlier version was judged on other tests
  if (box.hidden) return;
  // A finished game shows the tests as they stood when its signal was logged.
  const [a, b] = then ? String(s.score).split(/[-–]/).map(Number) : [0, 0];
  const list = then ? confirmChecks({ dev: s.dev, held: RULES.holdSec, minute: s.minute, spread: f.pre ? f.pre[1] : null, lead: a - b, chance: s.chance, need: s.price == null ? null : breakEven(s.price) + RULES.margin }, RULES) : liveChecks(g, f);
  $('#cf-n').textContent = `${list.filter((c) => c.ok).length} of ${list.length}${then ? ', as logged' : ''}`;
  const host = $('#cf-rows');
  if (host.childElementCount !== list.length) host.replaceChildren(...list.map(() => { const li = h('li'); li.append(h('span', 'ck'), h('span', 'ck-t'), h('span', 'ck-v'), h('span', 'sr')); return li; }));
  list.forEach((c, i) => { const li = host.children[i]; if (li.dataset.ok !== String(c.ok)) { li.dataset.ok = String(c.ok); li.children[0].innerHTML = c.ok ? OK_MARK : NO_MARK; li.children[3].textContent = c.ok ? 'passes' : 'does not pass'; } li.children[1].textContent = c.text; put(li.children[2], c.value); });
  const t = S.tier && S.tier.test;
  $('#cf-note').textContent = s || then ? '' : t && t.paused ? 'Phone alerts are paused.' : 'When all six pass, it goes to phones.';
}

/** The method now: its own signals only, from the date it began. This is the one record the pages lead with; every earlier version is on the Performance page. */
const recordNow = () => counted().filter((x) => x.date >= RULES.methodSince);
const METHOD_SINCE = () => `Since ${monthDay(RULES.methodSince)}`;
const testSub = (x) => (x.n < RULES.testOf ? `${x.n} of ${RULES.testOf} graded` : plural(x.n, 'signal'));
/** The figures of a set of signals, with one standard error on the units: how far luck alone moves a balance over that many bets. */
function gradeOf(rows) {
  const x = statsOf(rows), pays = rows.filter((s) => s.result === 'Won' || s.result === 'Lost').map(payOf), m = x.n ? x.units / x.n : 0;
  const sd = x.n > 1 ? Math.sqrt(pays.reduce((t, v) => t + (v - m) ** 2, 0) / (x.n - 1)) : 0;
  return { ...x, se: sd * Math.sqrt(x.n) };
}
/** What the number in view is made of: the fouls and the pace against what is usual by this minute, and the score against pregame pace. */
function renderBehind(num, post) {
  const box = $('#mp-behind'); box.hidden = !num;
  if (!num) return;
  $('#bh-when').textContent = post ? 'At the last reading' : 'Against the usual by now';
  renderKv($('#bh-kv'), [['Fouls', `${num.fouls}, usual ${Math.round(num.usualFouls)}`], ['Possessions', `${edge(num.pace)}`], ['Score', `${edge(num.score)}`]]);
  $('#bh-say').textContent = behindWords(num);
}

/** A signal standing in a game other than the one in view: one line under the header, on every page. */
function renderElsewhere(out) {
  const el = $('#elsewhere'), here = S.view === 'board' || S.view === 'game' ? (focusGame() || {}).id : null, x = out.on.find((o) => o.id !== here);
  // The lists on a wide Overview, on today's Markets and on Signals already lead with it.
  el.hidden = !x || S.view === 'signals' || (S.view === 'markets' && isToday()) || (S.view === 'board' && window.innerWidth >= 1100);
  if (el.hidden) return;
  el.dataset.id = x.id;
  const more = out.on.filter((o) => o.id !== here).length - 1;
  el.replaceChildren(h('b', '', `${x.call}${x.price ? ` at ${x.price}` : ''}`), h('span', '', `${x.name}${more ? `, and ${more} more` : ''}`), h('span', 'el-go', 'Open'));
}

/* ---------- Overview ---------- */
const SCAN = new Map(); // game id -> its row, kept from pass to pass so a row can be updated under the finger
function scanRow(g) {
  let r = SCAN.get(g.id);
  if (!r) {
    const b = h('button', 'scan-row'); b.type = 'button'; b.dataset.id = g.id;
    const who = h('span', 'c-who'), nm = h('span', 'c-nm'), sb = h('span', 'c-sb'); who.append(nm, sb);
    const cells = { ck: h('span', 'c-ck'), mk: h('span', 'c-n'), md: h('span', 'c-n c-md'), dv: h('span', 'c-n c-dv'), ch: h('span', 'c-n c-ch') };
    b.append(who, cells.ck, cells.mk, cells.md, cells.dv, cells.ch);
    b.addEventListener('click', () => pick(g.id));
    r = { b, nm, sb, ...cells }; SCAN.set(g.id, r);
  }
  const f = factsOf(g), off = !!f.block && !f.on;
  r.nm.textContent = gameName(g); r.sb.textContent = `${clockText(g)}, ${rowWords(g, f)}`; r.ck.textContent = clockText(g);
  put(r.mk, f.now ? f1(f.now.book) : '–'); put(r.md, f.now ? f1(f.now.fair) : '–'); put(r.dv, edge(f.dev)); r.dv.dataset.tone = off ? '' : toneOf(f.dev);
  r.ch.textContent = f.on ? 'On' : off ? '–' : chanceText(f.chance); r.ch.dataset.tone = f.on || (f.chance || 0) >= 0.08 ? 'fair' : '';
  r.b.classList.toggle('is-off', off); r.b.classList.toggle('is-on', !!f.on);
  return r.b;
}
/** Shows a game in the panel. On a phone the panel is above the list, so the page goes to it. */
function pick(id) {
  S.pick = id; renderBoard();
  const top = $('#ov-slot').getBoundingClientRect().top;
  if (NARROW() && top < 0) window.scrollTo({ top: window.scrollY + top - 52, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
const groupRow = (text, right) => { const d = h('div', 'grp'); d.append(h('h3', '', text), h('span', '', right || '')); return d; };

function renderScanner(live, focus) {
  const facts = new Map(live.map((g) => [g.id, factsOf(g)])), on = live.filter((g) => facts.get(g.id).on), can = live.filter((g) => !facts.get(g.id).on && canSignal(nearnessOf(g))), rest = live.filter((g) => !on.includes(g) && !can.includes(g));
  $('#scan-block').hidden = !live.length;
  if (!live.length) { $('#scan-rows').replaceChildren(); return; }
  const out = rest.slice(0, 5), list = [...on, ...can, ...out], shown = NARROW() ? list.slice(0, Math.max(8, on.length)) : list, rows = [], add = (set, head, right) => { const s = set.filter((g) => shown.includes(g)); if (s.length) rows.push(groupRow(head, right), ...s.map(scanRow)); };
  add(on, on.length === 1 ? 'Signal' : 'Signals', on.length === 1 ? `Confirmed ${whenWords(facts.get(on[0].id).on.at)}` : ''); add(can, 'Closest to a signal', `${can.length} eligible`); add(out, 'Out of range', rest.length > out.length ? `${rest.length}, all in Markets` : '');
  const host = $('#scan-rows'), now = [...host.children];
  if (now.length !== rows.length || rows.some((r, i) => (r.classList.contains('grp') ? !now[i].classList.contains('grp') || now[i].textContent !== r.textContent : r !== now[i]))) { const at = document.activeElement; host.replaceChildren(...rows); if (at && at !== document.activeElement && host.contains(at)) at.focus({ preventScroll: true }); }
  for (const [id, r] of SCAN) { if (!S.games.has(id)) SCAN.delete(id); else if (focus && id === focus.id) r.b.setAttribute('aria-current', 'true'); else r.b.removeAttribute('aria-current'); }
  $('#scan-all').textContent = `All ${plural(live.length, 'market')}`;
}

/** The games still to come: while games are live, the next two or three start times; otherwise the whole of the next slate. */
function renderSoon(live, today0) {
  const left = today0.filter((g) => g.state === 'pre'), ahead = left.some(preOf) || !(S.ahead && S.ahead.games.length) ? left : [], next = ahead.length ? { date: S.date, games: ahead } : S.ahead, box = $('#soon');
  box.hidden = !next || !next.games.length;
  if (box.hidden) return;
  const own = ahead.length > 0, G = windowsOf(next.games.map((g) => ({ start: g.start, name: gameName(g) }))), short = live && own, shown = short ? G.slice(0, NARROW() ? 2 : 4) : G.slice(0, 12);
  $('#soon-h').textContent = short ? 'Coming up' : own ? 'Next to tip' : `Next slate, ${dayLabel(next.date)}`;
  const priced = next.games.filter((g) => preOf(g) || g.boardPre).length;
  $('#soon-sub').textContent = short ? 'First-half window' : `${plural(next.games.length, 'game')}${priced && priced < next.games.length ? `, ${priced} with a line so far` : ''}`;
  const t = (ms) => timeLabel(ms).replace(/\s?[AP]M$/i, '');
  $('#soon-rows').replaceChildren(...shown.map((w) => {
    const row = h('div', 'soon-row'), names = w.games.map((x) => x.name), what = short && names.length > 3 ? plural(names.length, 'game') : names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
    row.append(h('span', 'num', short ? `${t(w.from)}–${t(w.to)}` : timeLabel(w.at)), h('span', '', what)); return row;
  }));
  const a = $('#soon-all'); a.textContent = short ? `All ${plural(ahead.length, 'game')} still to tip` : 'Open this slate in Markets'; a.href = own ? '#/markets' : `#/markets/${next.date}`;
}

/** With nothing live: what the method looks for, where its test stands, and what the last slate did. */
function renderQuiet() {
  const now = gradeOf(recordNow()), rows = counted();
  $('#mt-n').textContent = `${now.n} of ${RULES.testOf} graded`; $('#mt-meter').firstElementChild.style.width = `${Math.min(100, (100 * now.n) / RULES.testOf)}%`;
  $('#mt-say').textContent = now.n ? `${now.won}–${now.lost}, ${units1(now.units)} since ${monthDay(RULES.methodSince)}. ${proofWords(now.units, now.se)}` : `Its record starts at zero on ${monthDay(RULES.methodSince)}. If the first ${RULES.testOf} finish under break-even, alerts stop.`;
  const last = rows.length ? rows.reduce((a, s) => (s.date > a ? s.date : a), '') : '', day = rows.filter((s) => s.date === last).sort((a, b) => b.ts - a.ts), x = statsOf(day);
  $('#last-block').hidden = !day.length;
  if (!day.length) return;
  $('#last-h').textContent = `Last signals, ${dayLabel(last)}`; $('#last-sum').textContent = last < RULES.methodSince ? 'Earlier version' : x.n ? `${x.won}–${x.lost}, ${units1(x.units)}` : '';
  $('#last-rows').replaceChildren(...day.slice(0, 8).map(ledgerLine));
}
/** A signal from the record as one line of a log. */
function ledgerLine(s) {
  return logLine({ result: s.result, fault: s.fault, call: `Over ${f1(s.line)} at ${american(s.price)}`, alert: s.date < RULES.methodSince && isAlert(s), game: s.matchup, where: clockLabel(s.t), end: s.final == null ? 'waiting on the final' : `Final ${s.final}`, go: gameHash(s.game, 'total', s.date) });
}
function logLine(x) {
  const b = h('button', 'log-row'); b.type = 'button';
  const call = h('span', 'call', x.call), who = h('span', 'who');
  if (x.alert) call.append(' ', alertTag());
  who.append(call, h('span', 'game', `${x.game}${x.where ? `, ${x.where}` : ''}`));
  const res = h('span', 'res', x.fault ? 'Not counted' : x.result === 'Pending' ? 'Open' : x.result); res.dataset.r = x.fault ? '' : x.result;
  b.append(who, h('span', 'end', x.end || ''), res);
  b.addEventListener('click', () => go(x.go));
  return b;
}

function renderBoard() {
  const all = [...S.games.values()], live = byNearness(all.filter((g) => g.state === 'in' && preOf(g))), out = standout(all), g = focusGame(), ahead = all.filter((x) => x.state === 'pre').sort((a, b) => new Date(a.start) - new Date(b.start));
  const facts = live.map(factsOf), can = live.filter((x) => !factsOf(x).block), x = gradeOf(recordNow());
  const top = live.filter((q) => !factsOf(q).block && factsOf(q).dev != null)[0] || null, windows = windowsOf(ahead.map((q) => ({ start: q.start, name: '' })));
  const mine = { label: 'This method', value: `${x.won}–${x.lost}`, sub: testSub(x) };
  const lined = ahead.filter(preOf), next = lined.length || (ahead.length && !(S.ahead && S.ahead.games.length)) ? { date: S.date, games: ahead } : S.ahead && S.ahead.games.length ? S.ahead : null, first = next ? next.games.reduce((a, q) => (new Date(q.start) < new Date(a.start) ? q : a)) : null;
  $('#ov').classList.toggle('is-live', live.length > 0);
  renderStats($('#ov-stats'), !S.scoresAt && !S.error ? [{ label: 'Live markets', value: '–' }, { label: 'Signals', value: '–' }, { label: 'Biggest edge', value: '–' }] : live.length ? [
    { label: 'Live markets', value: live.length, sub: `${can.length} eligible` }, { label: 'Signals', value: out.on.length, tone: out.on.length ? 'fair' : '', sub: '' },
    { label: 'Biggest edge', value: top ? edge(factsOf(top).dev) : '–', sub: top ? `pts, ${top.away.name}` : '', tone: top ? toneOf(factsOf(top).dev) : '' },
    { label: 'Next window', value: windows.length ? timeLabel(windows[0].from).replace(/\s?[AP]M$/i, '') : '–', sub: windows.length ? plural(windows[0].games.length, 'game') : 'none left today' },
  ] : [
    { label: 'Next tip', value: first ? timeLabel(first.start) : '–', sub: next && next.date !== S.date ? dayLabel(next.date) : first ? 'Today' : '' },
    { label: next && next.date !== S.date ? 'Next slate' : 'Still to tip', value: next ? next.games.length : '–', sub: next ? 'games' : '' }, mine,
  ]);
  const near = out.near, when = first ? `${next.date !== S.date ? `${dayLabel(next.date)}, ` : ''}${timeLabel(first.start)}` : '';
  $('#lead-head').textContent = overviewHead({ loaded: !!S.scoresAt, live: live.length, on: out.on, near, ahead: next ? { n: next.games.length, when } : null });
  $('#ov-slot').hidden = !g; $('#ov-quiet').hidden = live.length > 0 || (!S.scoresAt && !S.error); // shown first: the chart is drawn to the width it is given
  if (g) { const slot = $('#ov-slot'), mp = $('#mp'); if (mp.parentElement !== slot) { slot.append(mp); mp.dataset.chart = ''; } renderPanel(g); }
  const dark = isToday() && !live.length ? all.filter((q) => q.state === 'in').length : 0; // games on, none of them with a line to measure
  const down = S.error && !S.scoresAt;
  const bare = !dark && !live.length && isToday() && ahead.length && !lined.length && next && next.date !== S.date ? ahead.length : 0; // games to come today, none of them priced
  $('#ov-note').hidden = !dark && !down && !bare; $('#ov-note').textContent = bare ? `${bare === 1 ? 'Today’s one game has' : `None of today’s ${bare} games has`} ${bare === 1 ? 'no' : 'a'} sportsbook line, so nothing can signal. The next slate is ${dayLabel(next.date)}.` : down ? 'The scoreboard is not responding, so no market can be shown. This page tries again every 20 seconds.' : `${plural(dark, 'game')} in progress, ${dark === 1 ? 'with no sportsbook line' : 'none with a sportsbook line'}, so there is nothing to measure yet.`;
  renderScanner(live, g);
  renderSoon(live.length > 0, all);
  if (!$('#ov-quiet').hidden) renderQuiet();
}

/** With nothing live or still to tip today, finds the next date with games, so the Overview can say when to come back. */
async function loadAhead() {
  if (!isToday() || [...S.games.values()].some((g) => (g.state === 'pre' || g.state === 'in') && preOf(g)) || (S.ahead && Date.now() - S.ahead.at < 3 * 36e5)) return;
  for (let n = 1; n <= 8; n += 1) {
    const date = shiftDay(today(), n), d = await getJSON(urls.board(date), { retries: 0 }), games = (d.events || []).map(parseEvent).filter(Boolean);
    if (games.length) { S.ahead = { date, games, at: Date.now() }; return; }
  }
  S.ahead = { date: '', games: [], at: Date.now() };
}

/* ---------- Markets ---------- */
/** How a game stands, for the last column: what is left to do for a live one, what came of a finished one. */
function statusOf(g, f) {
  if (g.state === 'post') {
    if (f.sig) return [`Over ${f1(f.sig.line)}, ${f.sig.result === 'Pending' ? 'open' : f.sig.result.toLowerCase()}`, f.sig.result === 'Won' ? 'fair' : f.sig.result === 'Lost' ? 'neg' : ''];
    const path = inWindow(g).filter((p) => p.avg != null); return [path.length ? `Peak ${edge(Math.max(...path.map((p) => p.avg)))}` : '–', ''];
  }
  if (f.on) return ['Signal on', 'fair'];
  if (f.block) return [blockWords(f.block, RULES)[0].replace(/^./, (c) => c.toUpperCase()), ''];
  if (f.sig && f.sig.result === 'Pending') return [`Over ${f1(f.sig.line)}, logged`, ''];
  if (f.dev == null) return ['Measuring', ''];
  return [f.dev >= RULES.buyDev ? (f.run ? `Held ${mss(f.run.sec)} of ${mss(RULES.holdSec)}` : `Past ${RULES.buyDev.toFixed(1)}`) : `${chanceText(f.chance)} chance`, f.chance >= 0.1 ? 'fair' : ''];
}
function marketRow(g, i) {
  const f = factsOf(g), a = h('a', `mk-row${g.state === 'post' ? ' is-final' : ''}${f.block && !f.on ? ' is-off' : ''}${i === S.cursor ? ' is-cursor' : ''}`), n = (v, cls = '', tone = '') => { const c = h('span', `c-n ${cls}`, v); if (tone) c.dataset.tone = tone; return c; };
  a.href = gameHash(g.id, 'total'); a.dataset.id = g.id;
  const post = g.state === 'post', now = post ? inWindow(g).slice(-1)[0] || f.now : f.now, dev = post ? (now ? now.avg : null) : f.dev, [text, tone] = statusOf(g, f), who = h('span', 'c-who'), st = h('span', 'c-st', text); st.dataset.tone = tone;
  who.append(h('span', 'c-nm', gameName(g)), h('span', 'c-sb', `${clockText(g)}, ${post ? `${scoreOf(g)}, ` : ''}${post ? text.replace(/^P/, 'p').replace(/^O/, 'o') : rowWords(g, f)}`));
  const path = series(g).filter((p) => p.avg != null), trend = h('span', 'c-trend');
  if (S.sparkW) trend.append(sparkline(path.map((p) => ({ t: p.t, v: p.avg })), { w: S.sparkW, ht: 24, threshold: needed(), from: 0, to: 40, label: `${gameName(g)}: edge since the tip`, marks: signalsOf(g).filter((x) => x.market === 'total' && !x.fault).map((x) => x.minute) }));
  a.append(who, h('span', 'c-ck', clockText(g)), n(scoreOf(g), 'c-score'), n(f.pre ? f1(f.pre[0]) : '–', 'c-pre'), n(post ? '–' : f.pace == null ? '–' : String(Math.round(f.pace)), 'c-pace'), n(now ? f1(now.book) : '–', 'c-mk'), n(now ? f1(now.fair) : '–', 'c-md'), n(now ? signed(now.gap) : '–', 'c-gap'),
    n(edge(dev), 'c-dv', f.block && !f.on ? '' : toneOf(dev)), n(f.run ? mss(f.run.sec) : '–', 'c-held'), trend, st);
  return a;
}
function renderMarkets() {
  $('#day').textContent = isToday() ? `Today, ${monthDay(S.date)}` : dayLabel(S.date);
  $('#today').hidden = isToday();
  const all = [...S.games.values()], every = standGames(), rows = boardRows(), live = rows.filter((g) => g.state === 'in');
  for (const b of document.querySelectorAll('#filter button')) { const k = b.dataset.filter; b.setAttribute('aria-pressed', String(k === S.filter)); b.textContent = `${k === 'all' ? 'All' : k === 'eligible' ? 'Eligible' : 'Signals'} ${every.filter(FILTERS[k]).length}`; }
  $('#filter').hidden = !every.length;
  for (const b of document.querySelectorAll('#stand-head .th')) { const k = b.dataset.sort; if (k === S.sort.key && k !== 'near') b.setAttribute('aria-sort', S.sort.dir > 0 ? 'ascending' : 'descending'); else b.removeAttribute('aria-sort'); b.classList.toggle('is-sort', k === S.sort.key); }
  $('#stand').hidden = !rows.length; $('#board-empty').hidden = rows.length > 0;
  const tw = document.querySelector('#stand-head .c-trend').clientWidth; S.sparkW = tw > 40 ? tw : 0;
  const els = rows.map(marketRow), out = []; let was = null;
  // In the page's own order the rows come in groups; under a column's order they are one list.
  els.forEach((el, i) => { const g = rows[i], k = S.sort.key !== 'near' || !live.length ? '' : g.state !== 'in' ? 'done' : factsOf(g).on ? 'on' : canSignal(nearnessOf(g)) ? 'can' : 'off'; if (k !== was && k) out.push(groupRow({ on: 'Signals', can: 'Closest to a signal', off: 'Out of range', done: 'Finished' }[k], String(rows.filter((x, j) => (x.state !== 'in' ? 'done' : factsOf(x).on ? 'on' : canSignal(nearnessOf(x)) ? 'can' : 'off') === k).length))); was = k; out.push(el); });
  $('#stand-rows').replaceChildren(...out);
  const next = all.filter((g) => g.state === 'pre').sort((a, b) => new Date(a.start) - new Date(b.start)), unlined = all.filter((g) => g.state === 'in' && !preOf(g)).length, shown = S.allNext ? next : next.slice(0, rows.length ? 12 : 40);
  $('#board-empty').textContent = !S.scoresAt ? (S.error ? 'The scoreboard is not responding. Trying again every 20 seconds.' : 'Loading the scoreboard.') : every.length ? (S.filter === 'signals' ? 'No signal has been logged on this slate.' : 'No game is inside the signal window right now.') : !all.length ? 'No games on this date.' : next.length ? 'Nothing live. Markets appear here at the tip.' : 'No live lines were recorded on this date.';
  $('#board-empty').hidden = rows.length > 0 || (next.length > 0 && !every.length);
  $('#board-unlined').hidden = !unlined || S.filter !== 'all'; $('#board-unlined').textContent = `${unlined} more in progress with no sportsbook line, so nothing to measure.`;
  $('#next').hidden = !next.length; $('#next-sub').textContent = plural(next.length, 'game');
  $('#next-rows').replaceChildren(...shown.map((g) => schedRow(g, g.pre ? `${f1(g.pre[0])}, ${g.pre[1] <= 0 ? g.home.abbr : g.away.abbr} −${f1(Math.abs(g.pre[1]))}` : 'No line yet')));
  $('#next-more').hidden = shown.length === next.length; $('#next-more').textContent = `Show all ${next.length} games`;
  const done = all.filter((g) => g.state === 'post' && !series(g).length);
  $('#final-rows').replaceChildren(...done.map((g) => schedRow(g, scoreOf(g)))); $('#finals-sum').textContent = `${plural(done.length, 'finished game')} with no line recorded`; $('#finals').hidden = !done.length;
}

/* ---------- a game's own page ---------- */
function renderGame() {
  const g = S.games.get(S.sel);
  $('#back').href = isToday() ? '#/board' : `#/markets/${S.date}`; $('#back').textContent = isToday() ? '‹ Overview' : `‹ ${dayLabel(S.date)}`;
  $('#game-none').hidden = !!g; $('#game-more').hidden = !g; $('#game-slot').hidden = !g;
  if (!g) { $('#game-none').textContent = S.sel && !S.scoresAt ? (S.error ? 'The scoreboard is not responding. Trying again every 20 seconds.' : 'Loading the game.') : 'Pick a game from Markets.'; return; }
  $('#game-h').textContent = gameName(g);
  const slot = $('#game-slot'), mp = $('#mp'); if (mp.parentElement !== slot) { slot.append(mp); mp.dataset.chart = ''; }
  renderPanel(g);
  const st = g.state === 'in' ? standing(g) : null, signals = signalsOf(g);
  $('#card-share').hidden = !(g.state === 'post' && signals.some((s) => s.market === 'total' && !s.fault && !s.own && (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push')));
  if (S.cardFor !== g.id) { S.cardFor = g.id; $('#card-note').textContent = ''; }
  renderBookLink(g, st); renderCoinbase(g, st);
  $('#sig-block').hidden = !signals.length || g.state !== 'post'; // while a game is on, the panel says all of this
  $('#sig-rows').replaceChildren(...signals.map((s) => {
    const tr = document.createElement('tr');
    for (const [v, c] of [[s.market === 'total' ? 'Game total' : `${g[s.market].name} team total`], [s.side], [clockLabel(s.minute)], [s.score], [f1(s.line), 'r'], [f1(s.fair), 'r'], [edge(s.edge), 'r'], [`${Math.round(s.chance * 100)}%`, 'r'], [s.final == null ? '' : s.final, 'r'], [s.fault ? `${s.result}, not counted` : s.result, s.fault ? '' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : '']]) tr.append(h('td', c || '', v));
    forPhone(tr, [0, 4, 8, 9], `${s.side}, ${clockLabel(s.minute)}`);
    return tr;
  }));
  renderRuleLine($('#game-rule'), S.date);
}

/* ---------- Signals ---------- */
/** A signal on today's slate as one line: the call, and how it stands or ended. */
function logRow(g, s) {
  const open = s.result === 'Pending', live = open && g.state === 'in' && isToday();
  let how = s.final == null ? 'waiting on the final' : `Final ${s.final}`;
  if (live) { const now = signalNow(s, nowRow(g)); how = onNow(g, s) ? 'on now' : now.state === 'none' ? 'no live line' : now.state === 'off' ? (now.why === 'late' ? 'past halftime' : now.why === 'stalled' ? 'feed stalled' : 'lead too big') : now.state === 'gone' ? 'edge gone' : 'slipped back'; }
  return logLine({ result: s.result, fault: s.fault, call: `Over ${f1(s.line)}${s.price == null || s.priced === 'assumed' ? '' : ` at ${american(s.price)}`}`, alert: !newRule() && isAlert(s, g) && !s.fault, game: gameName(g), where: `${clockLabel(s.minute)}${s.own ? ', this page only' : ''}`, end: how, go: gameHash(g.id, 'total') });
}
function renderSignals() {
  const all = [...S.games.values()], rows = all.flatMap((g) => signalsOf(g).map((s) => ({ g, s }))).sort(openFirst), real = rows.filter(({ s }) => !s.fault && !s.own).map(({ s }) => ({ ...s, ts: s.at }));
  const past = counted(), lastDay = past.reduce((a, s) => (s.date > a ? s.date : a), ''), useLast = !rows.length && lastDay, day = useLast ? past.filter((s) => s.date === lastDay).sort((a, b) => b.ts - a.ts) : [];
  const d = statsOf(useLast ? day : real), open = useLast ? 0 : real.filter((s) => s.result === 'Pending').length, on = rows.filter(({ g, s }) => onNow(g, s)).length, x = gradeOf(recordNow()), mine = betStats(MY);
  renderStats($('#sg-stats'), [{ label: 'Standing now', value: on, tone: on ? 'fair' : '' }, { label: useLast ? 'Last slate' : 'Today', value: d.n ? `${d.won}–${d.lost}` : real.length || '–', sub: useLast ? units1(d.units) : open ? (d.n ? `${open} open` : 'open') : d.n ? units1(d.units) : 'none logged' },
    { label: 'This method', value: `${x.won}–${x.lost}`, sub: x.n ? units1(x.units) : testSub(x) }, { label: 'My bets', value: mine.won + mine.lost ? `${mine.won}–${mine.lost}` : '–', sub: mine.won + mine.lost ? units1(mine.units) : MY.length ? `${MY.length} open` : 'none marked' }]);
  $('#settled-h').textContent = useLast ? `Last signals, ${dayLabel(lastDay)}` : 'Today'; $('#settled-sum').textContent = useLast ? 'None yet today' : rows.length ? plural(rows.length, 'signal') : '';
  $('#settled').replaceChildren(...(useLast ? day.map(ledgerLine) : rows.map(({ g, s }) => logRow(g, s)))); $('#settled-none').hidden = rows.length > 0 || !!useLast; $('#settled-none').textContent = S.scoresAt ? 'No signal has been logged today.' : S.error ? 'The scoreboard is not responding, so today’s signals cannot be shown.' : 'Loading.';
  $('#test-n').textContent = `${x.n} of ${RULES.testOf} graded`; $('#test-meter').hidden = false; $('#test-meter').firstElementChild.style.width = `${Math.min(100, (100 * x.n) / RULES.testOf)}%`;
  $('#n-strong').textContent = `Every signal goes to phones, and nothing else does: about three a slate, and none on some. ${x.n ? `${x.won} won, ${x.lost} lost, ${units1(x.units)} so far. ` : ''}If the first ${RULES.testOf} finish under break-even, alerts stop.`;
  renderBets(); renderLedger();
}
/** The reader's own record, beside what the same signals did as logged. */
function renderBets() {
  const finals = new Map(S.ledger.filter((x) => x.final != null && x.mkt === 'total').map((x) => [`${x.date}|${x.game}`, x.final])), settled = settleBets(MY, finals);
  if (settled !== MY) keepBets(settled);
  $('#bets-block').hidden = !MY.length;
  if (!MY.length) return;
  const st = betStats(MY), keys = new Set(MY.filter((b) => b.final != null).map(betKey)), site = statsOf(counted().filter((x) => keys.has(`${x.date}|${x.game}`)));
  $('#b-sum').textContent = st.won + st.lost ? `${st.won}–${st.lost}, ${units1(st.units)} before fees${site.won + site.lost ? `. As logged: ${site.won}–${site.lost}, ${units1(site.units)}` : ''}` : 'None settled yet';
  $('#b-rows').replaceChildren(...[...MY].reverse().slice(0, 40).map((b) => { const r = resultOf(b); return logLine({ result: r === 'Open' ? 'Pending' : r, call: `Over ${f1(b.line)} at ${priceText(b.price)}`, game: b.matchup, where: monthDay(b.date), end: b.final == null ? '' : `Final ${b.final}`, go: gameHash(b.game, 'total', b.date) }); }));
}
const isTotal = (s) => (s.mkt || '') === 'total' || s.market === 'Game total';
function renderLedger() {
  const L = S.ledger.slice().sort((a, b) => b.ts - a.ts);
  // Every signal as it was logged, for anyone who wants to check the arithmetic themselves.
  const cols = ['date', 'logged_utc', 'game_id', 'matchup', 'market', 'side', 'line', 'price', 'model', 'edge_points', 'stated_chance_pct', 'game_minute', 'score_when_logged', 'rule', 'scored', 'result', 'final_total', 'units', 'counted_in_record'];
  const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [...L].sort((a, b) => a.ts - b.ts).map((s) => [s.date, new Date(s.ts * 1000).toISOString(), s.game, s.matchup, s.mkt, s.side, s.line, s.price, s.fair, s.edge, s.chance, s.t == null ? '' : Number(s.t).toFixed(1), s.score, s.rule || '', s.date >= RULES.liveSince ? 'live' : 'after the fact',
    s.result, s.final, s.result === 'Won' || s.result === 'Lost' ? payOf(s).toFixed(2) : '', s.date >= RULES.liveSince && isTotal(s) && !s.fault ? 'yes' : s.fault ? 'no: stalled score feed' : isTotal(s) ? 'no: before the record began' : 'no: team totals were dropped'].map(cell).join(','));
  $('#ledger-csv').href = `data:text/csv;charset=utf-8,${encodeURIComponent([cols.join(','), ...lines].join('\n'))}`;
  const settledNow = (s) => s.result === 'Won' || s.result === 'Lost' || s.result === 'Push';
  const F = L.filter((s) => (S.led.result === 'all' || (S.led.result === 'open' ? !settledNow(s) : s.result === S.led.result)) && (S.led.market === 'all' || (S.led.market === 'total') === isTotal(s)));
  for (const [id, k] of [['led-result', 'result'], ['led-market', 'market']]) for (const b of document.querySelectorAll(`#${id} button`)) b.setAttribute('aria-pressed', String(b.dataset.v === S.led[k]));
  const C = F.filter((s) => !s.fault), fw = C.filter((s) => s.result === 'Won').length, fl = C.filter((s) => s.result === 'Lost').length, fp = C.filter((s) => s.result === 'Push').length, fo = C.length - fw - fl - fp;
  $('#ledger-count').textContent = F.length ? `Every version, ${C.length}: ${fw} won, ${fl} lost${fp ? `, ${fp} pushed` : ''}${fo ? `, ${fo} open` : ''}${F.length > C.length ? `, ${F.length - C.length} not counted` : ''}` : '';
  const shown = S.allLedger ? F : F.slice(0, LEDGER_SHOWN);
  $('#ledger-more').hidden = shown.length === F.length; $('#ledger-more').textContent = `Show all ${F.length} signals`;
  $('#ledger-rows').replaceChildren(...shown.map((s) => {
    const tr = document.createElement('tr'); tr.tabIndex = 0;
    const price = `${american(s.price)}${s.priced === 'Assumed' ? ' est.' : ''}`;
    for (const [v, c] of [[monthDay(s.date)], [s.matchup], [s.market], [s.date < RULES.methodSince && isAlert(s) ? `${s.side}, alert sent` : s.side], [clockLabel(s.t)], [s.score], [f1(s.line), 'r'], [price, 'r'], [f1(s.fair), 'r'], [edge(s.edge), 'r'], [`${s.chance}%`, 'r'], [s.final == null ? '' : s.final, 'r'], [s.fault ? `${s.result}, not counted` : s.result, s.fault ? '' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : '']]) tr.append(h('td', c || '', v));
    forPhone(tr, [1, 6, 11, 12], `${s.market}, ${s.side.toLowerCase()}, ${monthDay(s.date)}`);
    const open = () => go(gameHash(s.game, s.mkt, s.date));
    tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    return tr;
  }));
  $('#ledger-none').textContent = L.length ? 'No signal matches that choice.' : 'No signals logged yet.';
  $('#ledger-none').hidden = F.length > 0; $('#ledger-sheet').hidden = !F.length; document.querySelector('.filters').hidden = !L.length;
}

/* ---------- Performance ---------- */
/** The triggers set side by side: each rule in the recorder's comparison file, split at halftime where the split says something. */
const TRIGGERS_SINCE = '20261126'; // the first slate with box scores, so every row below is the same games
const TRIGGERS = [['edge', '4 to 20', '3.5 points, first half: in use'], ['edge-later', '20 to 34', '3.5 points, half or later'], ['signal-2.5', '4 to 20', 'Old alerts (2.5σ), first half'], ['signal-2.5', '20 to 34', 'Old alerts (2.5σ), later'], ['signal', '4 to 20', 'Old signals (2.0σ), first half'], ['signal', '20 to 34', 'Old signals (2.0σ), later']];
/** Units per bet and one standard error of it, from a count of wins and losses and the units they came to. */
function perBet(w, l, u) {
  const n = w + l; if (!n) return null;
  const m = u / n, a = w ? (u + l) / w : 0;
  return { m, se: n > 1 ? Math.sqrt((w * (a - m) ** 2 + l * (-1 - m) ** 2) / (n - 1) / n) : 0 };
}
function renderTriggers() {
  const L = S.ladder.filter((r) => r.rule && r.date >= TRIGGERS_SINCE), sum = (rows, k) => rows.reduce((t, r) => t + (r[k] || 0), 0), two = (v) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;
  const rows = TRIGGERS.map(([rule, stage, label]) => { const R = L.filter((r) => r.rule === rule && r.stage === stage), w = sum(R, 'won'), l = sum(R, 'lost'); return { label, w, l, b: perBet(w, l, sum(R, 'units')), days: R }; }).filter((x) => x.b);
  $('#sep-block').hidden = !rows.length;
  if (!rows.length) return;
  const days = [...new Set(L.filter((r) => r.n > 0).map((r) => r.date))].sort();
  $('#sep-n').textContent = `Same ${days.length} slates`;
  $('#sep-rows').replaceChildren(...rows.map((x) => {
    const tr = document.createElement('tr'), per = h('td', 'r'), v = h('b', '', two(x.b.m)); v.dataset.tone = x.b.m > x.b.se ? 'fair' : ''; per.append(v, h('span', 'se', ` ±${x.b.se.toFixed(2)}`));
    tr.append(h('td', '', x.label), h('td', 'r', x.w + x.l), h('td', 'r', `${x.w}–${x.l}`), h('td', 'r', `${Math.round((100 * x.w) / (x.w + x.l))}%`), per);
    return tr;
  }));
  $('#sep-note').textContent = `Every slate with a recorded box score, ${monthDay(days[0])} to ${monthDay(days[days.length - 1])}, one bet a game at the price quoted. σ was the older measure. The rules were partly chosen on these slates, so this flatters them; the record above is the test. ± is one standard error.`;
}
/** What the model said against what happened: the stated chance of each settled signal, in bands. */
/** The method on seasons it was not built from (evidence.json, made once and shipped with the site). */
function renderPast() {
  const e = S.evidence, box = $('#past-block'); box.hidden = !e;
  if (!e || box.dataset.on) return;
  box.dataset.on = '1';
  const n = e.seasons.reduce((t, x) => t + x[1], 0), w = e.seasons.reduce((t, x) => t + x[2], 0), at = (v) => Math.max(0, Math.min(100, ((v - 45) / 30) * 100));
  $('#past-n').textContent = `${n.toLocaleString('en-US')} simulated bets`;
  $('#past-rows').replaceChildren(...e.seasons.map(([label, bets, won]) => {
    const v = (100 * won) / bets, row = h('div', 'said-row'), bar = h('span', 'said-bar'), gap = h('i', 'sb-g'), a = h('i', 'k-said'), b = h('i', 'k-won');
    gap.style.left = `${Math.min(at(e.break_even), at(v))}%`; gap.style.width = `${Math.abs(at(v) - at(e.break_even))}%`; a.style.left = `${at(e.break_even)}%`; b.style.left = `${at(v)}%`; bar.append(gap, a, b);
    bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `${Math.round(v)}% won; ${e.break_even}% breaks even`);
    row.append(h('span', '', label.replace('20', '').replace(/^(\d\d)-/, '20$1–')), bar, h('span', 'c-n', `${Math.round(v)}%`), h('span', 'c-n se', `n ${bets}`)); return row;
  }));
  $('#past-note').textContent = `${((100 * w) / n).toFixed(1)}% won, against ${e.break_even}% to break even at −115. Each season was tested with a number fitted without it. No one kept live lines from those years, so the line is a stand-in that prices each situation the way this season’s sportsbook does. Read it as an upper guide.`;
  const y = e.season; $('#past-now').textContent = `This season’s real lines, replayed to ${monthDay(y.through)}: ${y.won}–${y.lost}, ${units1(y.units)} ±${Math.round(y.se)}, about ${(((y.won + y.lost) / y.slates)).toFixed(1)} a slate. A minute late: ${y.late[0]}–${y.late[1]}. The line moved ${edge(y.line)} points toward the bet in ten minutes. None of this is in the record above.`;
}
function renderSaid() {
  const judged = recordNow().filter((s) => (s.result === 'Won' || s.result === 'Lost') && s.chance != null), won = (r) => (100 * r.filter((s) => s.result === 'Won').length) / r.length, said = (r) => r.reduce((a, s) => a + s.chance, 0) / r.length;
  const bands = [[0, 58, 'Under 58%'], [58, 60, '58 to 60%'], [60, 62, '60 to 62%'], [62, 65, '62 to 65%'], [65, 101, '65% or more']].map(([lo, hi, label]) => ({ label, r: judged.filter((s) => s.chance >= lo && s.chance < hi) })).filter((x) => x.r.length);
  $('#said-block').hidden = judged.length < 20; // fewer than that says nothing
  if (judged.length < 20) return;
  const at = (v) => Math.max(0, Math.min(100, ((v - 35) / 40) * 100));
  $('#said-rows').replaceChildren(...bands.map(({ label, r }) => {
    const a = said(r), b = won(r), row = h('div', 'said-row'), bar = h('span', 'said-bar'), gap = h('i', 'sb-g'), s = h('i', 'k-said'), w = h('i', 'k-won');
    gap.style.left = `${Math.min(at(a), at(b))}%`; gap.style.width = `${Math.abs(at(a) - at(b))}%`; s.style.left = `${at(a)}%`; w.style.left = `${at(b)}%`; bar.append(gap, s, w);
    bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `The model said ${Math.round(a)}% on average; ${Math.round(b)}% won`);
    row.append(h('span', '', label), bar, h('span', 'c-n', `${Math.round(b)}%`), h('span', 'c-n se', `n ${r.length}`)); return row;
  }));
  const d = said(judged) - won(judged);
  $('#said-note').textContent = `Every graded signal of this method. ${Math.abs(d) < 1.5 ? 'What the model said and what happened are close.' : `The model runs about ${Math.round(Math.abs(d))} points too ${d > 0 ? 'confident' : 'cautious'}.`}`;
}
/** Whether the sportsbook's own line came toward the model after a signal, whatever the final score did. */
function renderMoves() {
  const mine = moveStats((S.moves && S.moves.rows) || [], RULES.methodSince), from = mine ? RULES.methodSince : RULES.oversSince, x = mine || moveStats((S.moves && S.moves.rows) || [], from), one = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
  $('#moves-block').hidden = !x;
  if (!x) return;
  $('#m-avg').textContent = `${one(x.all.avg)} pts ±${x.all.se.toFixed(1)}`; $('#m-up').textContent = `${x.up}–${x.down}`; $('#m-late').textContent = x.late ? `${one(x.late.avg)} pts` : '–';
  $('#m-note').textContent = `${x.all.n} signals since ${monthDay(from)}${mine ? '' : ', under the earlier versions; this method’s own come once it has twenty'}. If a total really is too low, the sportsbook should raise it, whatever the final score does. In games with almost no gap the line moved −0.1 over the same ten minutes.${x.first && x.later ? ` First-half signals ${one(x.first.avg)}, later ones ${one(x.later.avg)}.` : ''}`;
}
const RANGES = [['all', () => `Every version since ${monthDay(RULES.liveSince)}`], ['now', () => 'This method']];

function renderRecord() {
  const fold = $('#rule-block'); if (!fold.dataset.on) { fold.dataset.on = '1'; fold.addEventListener('toggle', () => { if (fold.open) renderRecord(); }); } // the chart inside is drawn to its width, which it has only once open
  const L = S.ledger.slice().sort((a, b) => b.ts - a.ts);
  // Signals scored as they happened are the record, each under the rule in force that day. Slates from before the
  // record began are scored under the current rule after the fact, and are shown apart. The record is game totals, the
  // one market with a posted line and price; team totals, logged until November 21 at an estimated price, are history.
  const liveAll = L.filter((s) => s.date >= RULES.liveSince), faults = liveAll.filter((s) => isTotal(s) && s.fault), live = liveAll.filter((s) => isTotal(s) && !s.fault), retired = liveAll.filter((s) => !isTotal(s)), back = L.filter((s) => s.date < RULES.liveSince);
  const grade = (final, line, side) => (final === line ? 'Push' : (final > line) === (side === 'Over') ? 'Won' : 'Lost');
  const done = live.filter((s) => (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push') && s.final != null), since = sinceLabel(), x = gradeOf(recordNow());
  renderStats($('#pf-stats'), [{ label: 'Record', value: `${x.won}–${x.lost}`, sub: METHOD_SINCE().toLowerCase().replace(/ [a-z]/, (c) => c.toUpperCase()) }, { label: 'Graded', value: x.n, sub: `of ${RULES.testOf}` }, { label: 'Net', value: x.n ? units1(x.units) : '–', sub: x.n ? `±${Math.round(x.se)}u` : 'none yet' },
    ...(x.n ? [{ label: 'Win rate', value: pct1(x.win), sub: `${pct1(x.be)} to break even` }] : [])]);
  $('#pf-say').textContent = x.n ? proofWords(x.units, x.se) : `Nothing graded yet. The record starts at zero because the method changed, and the results that led to the change do not count toward it. If the first ${RULES.testOf} finish under break-even, alerts stop.`;
  { const log = safeLink(SITE.ledgerLog); $('#rec-proof').hidden = !log; if (log) $('#rec-proof-link').href = log; }

  const cut = S.rec.range === 'now' ? RULES.methodSince : S.rec.range === 'all' ? RULES.liveSince : slateOf(Date.now() - Number(S.rec.range) * 864e5), pick0 = live.filter((s) => s.date >= cut), sel = gradeOf(pick0), steps = recordSteps(pick0);
  const tabs = $('#rec-range');
  if (!tabs.childElementCount) for (const [v, text] of RANGES) { const b = h('button', '', text()); b.type = 'button'; b.dataset.v = v; b.addEventListener('click', () => { S.rec.range = v; renderRecord(); }); tabs.append(b); }
  for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.v === S.rec.range));
  $('#units-block').hidden = live.length < UNITS_FROM;
  if (steps.length) drawRecord($('#units'), $('#units-read'), steps, `One unit risked on each signal at the price quoted.${ruleMarks(steps).length ? ' Upright lines mark a change of rule.' : ''} Point at the line, or tap it, for a signal.`); else { $('#units').replaceChildren(h('p', 'empty', 'No graded signal in these dates.')); $('#units-read').textContent = ''; }
  $('#units-sum').textContent = sel.n ? `${sel.won}–${sel.lost}, ${units1(sel.units)} ±${Math.round(sel.se)}u over ${plural(sel.n, 'signal')}. ${proofWords(sel.units, sel.se)}` : '';

  renderPast(); renderTriggers(); renderSaid(); renderMoves();

  // The record is only as good as the line a reader can actually get: the same signals and prices, with every line moved against the bet.
  const atShift = (d) => done.reduce((a, s) => { const r = grade(s.final, s.line + (s.side === 'Over' ? d : -d), s.side); return { w: a.w + (r === 'Won'), l: a.l + (r === 'Lost'), u: a.u + payOf({ ...s, result: r }) }; }, { w: 0, l: 0, u: 0 });
  $('#line-block').hidden = done.length < UNITS_FROM;
  if (done.length >= UNITS_FROM) $('#line-figs').replaceChildren(...[['At the line logged', 0], ['Half a point worse', 0.5], ['One point worse', 1], ['Two points worse', 2]].map(([label, d]) => { const s = atShift(d); return kvRow(label, `${s.w}–${s.l}, ${units1(s.u)}`); }));
  // Signals logged on a stalled score feed, before the rule stopped judging such readings, are kept and shown but not counted.
  const n0 = (r, k) => r.filter((s) => s.result === k).length;
  $('#r-faults').hidden = !faults.length;
  $('#r-faults').textContent = faults.length ? `${plural(faults.length, 'signal')} logged while the score feed was stalled ${faults.length === 1 ? 'is' : 'are'} left out of every figure (${n0(faults, 'Won')} won, ${n0(faults, 'Lost')} lost), and marked not counted in the list under Signals.` : '';
  // What a late bettor would have got: the same signals at the line and price showing 30, 60 and 120 seconds on.
  const lateRow = (label, wait) => {
    const rows = wait ? done.filter((s) => s.later && s.later[wait]) : done;
    const bets = wait ? rows.filter((s) => s.later[wait][2] != null).map((s) => ({ price: s.later[wait][2], result: grade(s.final, s.later[wait][1], s.side) })) : rows;
    const w = n0(bets, 'Won'), l = n0(bets, 'Lost'), still = wait ? rows.filter((s) => s.later[wait][3]).length : null, tr = document.createElement('tr');
    for (const [v, c] of [[label], [rows.length, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [still == null || !rows.length ? '' : `${Math.round((100 * still) / rows.length)}%`, 'r'], [w + l ? signed(bets.reduce((u, b) => u + payOf(b), 0)) : '–', 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  const timed = done.some((s) => s.later);
  $('#late-block').hidden = !timed;
  if (timed) $('#late-rows').replaceChildren(lateRow('At the signal', null), lateRow('30 seconds later', '30'), lateRow('A minute later', '60'), lateRow('Two minutes later', '120'));
  const splitRow = (label, rows) => {
    const w = n0(rows, 'Won'), l = n0(rows, 'Lost'), tr = document.createElement('tr'), pending = rows.filter((s) => s.result !== 'Won' && s.result !== 'Lost' && s.result !== 'Push').length;
    for (const [v, c] of [[label], [rows.length, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [w + l ? `${Math.round((100 * w) / (w + l))}%` : '–', 'r'], [w + l ? signed(rows.reduce((u, s) => u + payOf(s), 0)) : '–', 'r'], [pending || '', 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  // Each rule's own record: a reader should be able to see which rule earned what.
  const byRule = RULE_HISTORY.map((r, i) => {
    const next = RULE_HISTORY[i + 1], rows = live.filter((s) => s.rule === r.version), span = next ? `${monthDay(r.since)} to ${monthDay(shiftDay(next.since, -1))}` : `Since ${monthDay(r.since)}, the rule now`;
    const tr = splitRow(span, rows);
    tr.firstChild.append(h('span', 'desc', (RULE_BRIEF[r.version] || r.version).replace(/^./, (c) => c.toUpperCase())));
    if (!next) tr.className = 'is-now';
    return tr;
  });
  if (live.length) { const tr = splitRow(`Every rule since ${since}`, live); tr.className = 'is-sum'; byRule.push(tr); }
  $('#rule-rows').replaceChildren(...byRule); $('#rule-block').hidden = !live.length;
  const groups = [['Game totals at the quoted price, scored live', live], ['Team totals at an estimated price, scored live until November 21 and since dropped', retired], ['Game totals, scored after the fact', back.filter(isTotal)], ['Team totals, scored after the fact', back.filter((s) => !isTotal(s))]].filter(([, rows]) => rows.length);
  $('#split-rows').replaceChildren(...groups.map(([label, rows]) => splitRow(label, rows))); $('#split-block').hidden = !groups.length;
  $('#split-note').textContent = `The record is overs on the game total, settled at the price the sportsbook was quoting. Team totals were implied from the live total and spread and priced at an estimated −115; they were dropped on November 22 and are kept here as history, outside the figures above. Signals have been scored live since ${since}, each under the rule in force that day.${back.length ? ' Slates before that are scored under the current rule after the fact: they show what it would have done, and are not a test of it.' : ''}`;
  $('#days-rows').replaceChildren(...S.index.slice().reverse().map((d) => {
    const tr = document.createElement('tr'); tr.tabIndex = 0;
    for (const [v, c] of [[dayLabel(d.date)], [d.games, 'r'], [d.total_readings == null ? d.readings : d.total_readings, 'r'], [d.gap_abs == null ? '–' : d.gap_abs.toFixed(1), 'r'], [d.dev_low == null ? '–' : `${d.dev_low.toFixed(1)}%`, 'r'], [d.dev_high == null ? '–' : `${d.dev_high.toFixed(1)}%`, 'r']]) tr.append(h('td', c || '', v));
    const open = () => go(marketsHash(d.date));
    tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    return tr;
  }));
  $('#days-none').hidden = S.index.length > 0; $('#days-sheet').hidden = !S.index.length;
  const ladderRow = (label, rows) => {
    const sum = (f) => rows.reduce((t, r) => t + (r[f] || 0), 0), n = sum('n'), w = sum('won'), l = sum('lost'), tr = document.createElement('tr');
    for (const [v, c] of [[label], [n, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [w + l ? `${Math.round((100 * w) / (w + l))}%` : '–', 'r'], [w + l ? signed(sum('units')) : '–', 'r'], [sum('open') || '', 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  const ladder = S.ladder.filter((r) => r.rule), have = (rule) => ladder.some((r) => r.rule === rule);
  $('#ladder-rows').replaceChildren(...Object.entries(RULE_LABELS).filter(([rule]) => have(rule)).map(([rule, label]) => ladderRow(label, ladder.filter((r) => r.rule === rule && r.stage === 'all'))));
  $('#ladder-none').hidden = ladder.length > 0; $('#ladder-sheet').hidden = !ladder.length;
  const ideas = Object.entries(IDEA_LABELS).filter(([rule]) => have(rule));
  $('#idea-rows').replaceChildren(...ideas.map(([rule, label]) => ladderRow(label, ladder.filter((r) => r.rule === rule && r.stage === 'all'))));
  $('#ideas-block').hidden = ideas.length < 2; // the baseline alone is not a comparison
  $('#stage-rows').replaceChildren(...['4 to 20', '20 to 34', '34 to 38'].map((stage) => ladderRow(`Minutes ${stage}`, ladder.filter((r) => r.rule === 'signal' && r.stage === stage))));
  $('#stage-block').hidden = !ladder.length;
}

const RULE_LABELS = {
  edge: `${RULES.buyDev} points over the line, held ${RULES.holdSec / 60} minutes, first half: the rule now`,
  'edge-later': 'The same, let on to minute 34',
  'edge-3': 'The same at 3 points',
  'edge-4': 'The same at 4 points',
  'edge-no-price': 'The same without the price test',
  signal: 'The rule until December 27: 2 deviations, held 2 minutes',
  'signal-2.5': 'The alerts until December 27: 2.5 deviations, held 2 minutes',
  'avg3-1.5': 'Three-minute average at 1.5',
  'avg3-2.5': 'Three-minute average at 2.5',
  'avg3-3': 'Three-minute average at 3',
  'avg2-2': 'Two-minute average at 2',
  'avg5-2': 'Five-minute average at 2',
  'one-2': 'A single reading at 2',
  'one-3': 'A single reading at 3',
  'one-2-after-1.5': 'A single reading at 2, after 1.5 a minute earlier',
  lopsided: 'The older rule where it is switched off: wide spreads and big leads',
};
// The signal with one thing changed. Tracked beside the record so a change to the rule is made on results.
const IDEA_LABELS = {
  signal: 'The older rule as it stood',
  'signal-totals': 'Game totals only',
  'signal-teams': 'Team totals at estimated prices, dropped on November 22',
  'signal-to-38': 'Carrying on to minute 38, the rule until November 22',
  'signal-unguarded': 'Judging readings on a stalled score feed too, the rule until November 25',
  'signal-at-once': 'Logged the moment the gap appears, the rule until November 25',
  'signal-2.25': 'Needing 2.25 deviations',
  'signal-hold-3': 'Held three minutes, not two',
  'signal-hold-clock': 'Hold counted on the game clock: two minutes of play',
  'signal-hold-live': 'Two-minute hold with at least a minute of play in it',
  'signal-hold-poss': 'Two-minute hold with four possessions in it',
  'signal-hold-unbroken': 'Hold restarted by any 45-second hole in the live line',
  'signal-no-price': 'Without the price test',
  'signal-fresh-line': 'Skipping a sportsbook total that has stood two minutes while six points were scored',
  'signal-repeat': 'Firing again after the gap closes',
  'over-strong': 'Logged at 2.5 deviations or more',
  'cold-over': 'Cold-stretch overs: scoring well behind pace',
  'cold-over-lopsided': 'Cold-stretch overs in lopsided games',
};
/* ---------- about, and how the site pays for itself (js/site.js; every slot is off until it is filled in) ---------- */
const BOOK = safeLink(SITE.book.url) && SITE.book.name ? { name: SITE.book.name, url: safeLink(SITE.book.url) } : null;
const LIST = safeLink(SITE.newsletter.action);
const SUPPORT = safeLink(SITE.support.url);

/** A referral link, labelled as paid at the place it is clicked. */
function bookLink(host, lead, text) {
  const a = h('a', '', text);
  a.href = BOOK.url; a.target = '_blank'; a.rel = 'sponsored noopener';
  host.replaceChildren(document.createTextNode(lead), a, document.createTextNode(' (paid link)'));
  host.hidden = false;
}
function renderBookLink(g, st) {
  const el = $('#book-link');
  if (!BOOK || !g || g.state !== 'in' || !st || !st.fresh) { el.hidden = true; return; }
  bookLink(el, '', `Open this game at ${BOOK.name}`);
}

/** The game's Coinbase ladder: five strikes around the fair number, each side's price against the model's chance. */
function renderCoinbase(g, st) {
  const block = $('#cb-block');
  if (!CB.on || !g || g.state !== 'in') { block.hidden = true; return; }
  block.hidden = false;
  const q = cbQuote(g, st), note = $('#cb-note'), body = $('#cb-rows');
  $('#cb-alerts').textContent = CB.alerts ? 'Alerts on in this browser' : 'Alert me in this browser';
  $('#cb-alerts').setAttribute('aria-pressed', String(CB.alerts));
  if (CB.error) { note.textContent = `Could not read Coinbase prices (${CB.error}).`; body.replaceChildren(); return; }
  if (!CB.at) { note.textContent = 'Loading Coinbase prices.'; body.replaceChildren(); return; }
  if (!q) { note.textContent = st && st.fresh ? 'No Coinbase total found for this game.' : 'Coinbase prices show while the sportsbook line is fresh.'; body.replaceChildren(); return; }
  const fair = st.markets.total.fair;
  const rows = q.priced.slice().sort((a, b) => Math.abs(a.line - fair) - Math.abs(b.line - fair)).slice(0, 5).sort((a, b) => a.line - b.line);
  const cell = (side) => {
    const td = h('td');
    if (!side) { td.textContent = '–'; return td; }
    td.append(h('span', '', fmtC.cents(side.price)), h('span', `cb-edge ${side.edge >= (CB.cfg.margin || 0.05) ? 'is-on' : side.edge < 0 ? 'quiet' : ''}`, ` ${fmtC.signedCents(side.edge)}`));
    return td;
  };
  body.replaceChildren(...rows.map((r) => {
    const tr = h('tr'); tr.append(h('th', '', r.line.toFixed(1)), cell(r.over), h('td', 'quiet', `${Math.round(r.pOver * 100)}%`), cell(r.under));
    return tr;
  }));
  const e = q.entry, ago = Math.round((Date.now() - CB.at) / 1000);
  note.textContent = e ? `Entry: ${quoteWords(e.side, e)}.` : `No entry on Coinbase right now. Prices ${ago}s old; fees estimated.`;
  note.className = e ? `cb-note ${e.side === 'Over' ? 'is-over' : 'is-under'}` : 'cb-note';
}

/** Entries across the slate: one browser notification per game and side, while this page is open. */
function cbAlert() {
  if (!CB.on || !isToday()) return;
  const live = [];
  for (const g of S.games.values()) {
    if (g.state !== 'in') continue;
    const q = cbQuote(g, standing(g));
    if (q && q.entry) live.push({ g, e: q.entry });
  }
  for (const { g, e } of live) {
    const key = `${S.date}:${g.id}:${e.side}`;
    if (CB.fired.has(key)) continue;
    CB.fired.add(key);
    try { sessionStorage.setItem('csl.fired', JSON.stringify([...CB.fired])); } catch { /* fires again after a reload */ }
    if (CB.alerts && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(`${g.away.name} at ${g.home.name}: ${e.side.toLowerCase()} ${e.line.toFixed(1)}`, { body: `${quoteWords(e.side, e)}. ${clockLabel(g.minute)}, ${g.away.pts}-${g.home.pts}.`, tag: key });
      n.onclick = () => { window.focus(); go(gameHash(g.id, 'total')); };
    }
  }
}
async function toggleAlerts() {
  if (!CB.alerts && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    const p = await Notification.requestPermission().catch(() => 'denied');
    if (p !== 'granted') { $('#cb-note').textContent = 'This browser did not allow notifications, so alerts stay off.'; return; }
  }
  CB.alerts = !CB.alerts;
  try { localStorage.setItem('csl.alerts', CB.alerts ? '1' : '0'); } catch { /* not remembered */ }
  renderGame();
}

function setupSite() {
  document.title = SITE.name;
  $('#wordmark').textContent = SITE.short || SITE.name;
  const links = $('#foot-links'), source = safeLink(SITE.source);
  if (source) { const a = h('a', '', 'Source, model and recorded data'); a.href = source; links.append(a); }
  if (SUPPORT) { const a = h('a', '', SITE.support.label || 'Support the site'); a.href = SUPPORT; a.target = '_blank'; a.rel = 'noopener'; links.append(a); }
  if (LIST) {
    $('#signup-form').action = LIST;
    $('#signup-email').name = SITE.newsletter.field || 'email';
    $('#signup-pitch').textContent = SITE.newsletter.pitch;
    $('#signup').hidden = false;
  }
  if (/^[a-f0-9]{16,64}$/i.test(SITE.analytics)) { // Cloudflare Web Analytics: counts visits, sets no cookie
    const s = document.createElement('script');
    s.defer = true; s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.setAttribute('data-cf-beacon', JSON.stringify({ token: SITE.analytics }));
    document.head.append(s);
  }
}

/** The sentence that says unders were dropped, with what they had done. Filled in again once the ledger has arrived. */
function undersNote() {
  const u = S.unders || { won: 0, lost: 0 }, n = u.won + u.lost;
  return `Unders were dropped on December 5, 2026, and the rule itself stopped calling them the next day. The record counts overs only, from its first day.${n ? ` The ${n} unders logged before then, ${u.won} won and ${u.lost} lost, are not shown here; they remain in the public change log.` : ' The unders logged before then are not shown here; they remain in the public change log.'}`;
}
function renderAbout() {
  const host = $('#about');
  if (host.childElementCount) { const un = $('#about-unders'); if (un) un.textContent = undersNote(); return; }
  const undersEl = h('span', '', undersNote()); undersEl.id = 'about-unders';
  const p = (...parts) => { const e = h('p'); e.append(...parts.map((x) => (typeof x === 'string' ? document.createTextNode(x) : x))); return e; };
  const link = (text, href, out) => { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener'; } return a; };
  const row = (title, ...paras) => { const r = h('div', 'about-row'), body = h('div'); body.append(...paras); r.append(h('h2', '', title), body); return r; };
  const counted = /^[a-f0-9]{16,64}$/i.test(SITE.analytics), mail = safeMail(SITE.contact);
  const longDay = (d) => new Date(toUTC(d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const rows = h('div', 'about-rows');
  rows.append(
    row('The model',
      p('Market, on every page, is the sportsbook’s live total. Model is where that total should be: the score, plus pregame pace for the time left, corrected for how the game is being played and called. It reads possessions, fouls, free throws, turnovers and offensive rebounds as well as the score, the pregame total and spread, and the clock.'),
      p('It was fitted on 34,803 Division I games with closing lines, 2018–19 to December 2025. Nothing from this season went into it.'),
      p('It knows nothing about injuries or who is on the floor.')),
    row('Why fouls and pace',
      p('A live total follows the score closely and these two things hardly at all. In every one of the 19 seasons from 2007–08, each extra foul by minute 12 has been worth about half a point over the rest of the game, because fouls bring free throws and a tightly called game stays that way. This season the live line has moved by about a tenth of a point for it.'),
      p('Pace lasts and shooting fades. A lead over pregame pace that comes from extra possessions holds up better than one that comes from hot shooting.'),
      p('The site began from another idea, that a cold stretch comes back and the over is worth a look while the sportsbook prices it to continue. The games did not support it, and it is not used.')),
    row('What counts as a signal',
      p(`Edge is the model less the market, in points. One reading is mostly timing, since a basket moves the model before the sportsbook reprices, so the edge is averaged over three minutes.`),
      p(`An over is a signal when its edge has stood at ${RULES.buyDev} points or more for ${RULES.holdSec / 60} minutes in the first half, from minute ${RULES.firstMinute}, at a price the model’s chance beats by ${Math.round(RULES.margin * 100)} points on the quote showing then. Every signal goes to phones, and nothing else does. Signals are off when the pregame spread is ${RULES.blowoutSpread} or more or the lead is ${RULES.blowoutLead} or more, and whenever the box score is more than three minutes old.`),
      p('The first half only, because after it the same edge has paid less.'),
      p(`Why points: in the first half an ordinary edge runs about 1.9 points either way at every minute, so ${RULES.buyDev} points is the same distance from ordinary throughout, and it says directly which line to take. Cutoffs in percent, in win chance and in deviations were tried on the past seasons and did no better.`),
      p('The chance beside a live game is how often a game at that edge went on to signal within ten minutes. It says how close a signal is, not how likely the over is to win.')),
    row('How it was tested',
      p('On eight past seasons, each scored by a number fitted without it, overs 3.5 points or more clear won 58.9% of 2,782 and beat break-even every year. No one kept live lines from those years, so the line was a stand-in that prices each situation the way this season’s sportsbook does. That makes it an upper guide.'),
      p('On this season’s real lines, 37 slates to December 23, the rule went 67–33 when replayed, and 66–33 for a bet placed a minute late. The cutoff was chosen with some of these results in view.'),
      p(`Neither counts toward the record, which starts from nothing on ${longDay(RULES.methodSince)}. Its first ${RULES.testOf} graded signals are the test: if they finish under break-even at the prices quoted, alerts stop.`)),
    row('The record',
      p('ESPN drops the live line at the final whistle, so a recorder saves it every 30 seconds while games are on, and the record is made from those readings. Every signal is logged when it fires and settled on the final score, wins and losses alike. Nothing is deleted afterwards, with the one exception given below: unders, dropped on December 5. A signal logged while the score feed was stalled stays in the ledger, marked, and is left out of the figures; the mark is applied by a fixed rule, not by hand. Signals are on the game total and settled at the sportsbook’s live price. Team totals were tracked until November 21 at an estimated price and then dropped; the ones already logged stay on the Performance page, counted apart.'),
      p(`The record is short. Signals have been scored live since ${longDay(RULES.liveSince)}, and a few weeks of results prove very little. `, link('See the record', '#/record'), '.')),
    row('How the rule has changed',
      p(`The method is improved as evidence comes in, and each version keeps its own record, so a change never borrows from the results before it. The rule before this one was due a review at 150 graded signals and was replaced at 139. It still runs in the background, and the Performance page sets the two side by side.`),
      p(undersEl),
      p('The rule changes only for a reason given here, and between slates; the one time it was installed during a slate is noted in its entry below. Signals already logged stay in the record under the rule of their day.'),
      ...RULE_HISTORY.map((x) => p(`${longDay(x.since)}. ${x.change}`))),
    row('What this is not',
      p('It is not betting advice, and it does not predict that any bet will win. The sportsbook line is one book’s number as ESPN publishes it, and yours may show something else. The feeds behind the site are public and can lag, change or stop.')),
    row('Keep it a game',
      p('Betting is for adults of legal age where they live. Decide what you can afford to lose before the games start, and stop when you reach it.'),
      p('If it has stopped being fun, call or text 1-800-GAMBLER at any hour, or visit the ', link('National Council on Problem Gambling', 'https://www.ncpgambling.org/', true), '.')),
    row('Privacy',
      p(`There are no accounts and no advertising trackers. Your browser keeps its own copy of the lines it has seen, on your device, so a reload does not lose them, and the bets you mark with “I took it”, which are never sent anywhere. ${counted ? 'Visits are counted without cookies and without anything that identifies you.' : 'Visits are not counted.'}`),
      p(`Scores, lines and the record are fetched straight from ESPN and GitHub, which see your connection the way any site you visit does.${LIST ? ' If you join the email list, your address is held by the mailing service and used for that list only.' : ''}`)),
    row('How the site is paid for',
      p(BOOK ? `Links to ${BOOK.name} are paid referrals: the site receives a flat fee when a new customer opens an account through one. It is never paid a share of anyone’s losses, and no sportsbook sees or shapes the model, the signals or the record.` : 'The site carries no advertising and no paid links.'),
      p('The bet button under an open signal opens the sportsbook or market you choose, at the bet it names. The site is not paid for those links and does not know whether you bet.'),
      ...(SUPPORT ? [p('Readers who find it useful can chip in through the support link at the foot of the page. It buys nothing extra: everything here stays open to everyone.')] : [])),
  );
  if (mail) rows.append(row('Contact', p('Questions and corrections: ', link(mail, `mailto:${mail}`), '.')));
  host.append(
    h('h1', 'headline', 'A second number for every live total.'),
    h('p', 'standfirst', 'During a game the sportsbook posts a total and keeps moving it. This site works out its own from the score, the pace and the fouls, sets the two side by side, and logs a signal when the market sits well below it for two minutes. Then it keeps score on itself.'),
    rows,
  );
}

/* ---------- wide tables on a phone: keep the columns that answer "what, at what line, how did it end", fold the rest into a second line ---------- */
function forPhone(tr, keep, sub) {
  [...tr.children].forEach((cell, i) => { if (!keep.includes(i)) cell.classList.add('m-hide'); });
  tr.children[keep[0]].classList.add('m-first');
  tr.children[keep[0]].append(h('span', 'm-sub', sub));
}
for (const [id, keep] of [['ledger-rows', [1, 6, 11, 12]], ['sig-rows', [0, 4, 8, 9]]]) {
  const table = document.getElementById(id).closest('table');
  table.classList.add('is-phone');
  [...table.querySelectorAll('thead th')].forEach((th, i) => { if (!keep.includes(i)) th.classList.add('m-hide'); else if (i === keep[0]) th.classList.add('m-first'); });
}
// A first visit gets three lines on how to read the site. Dismissed once, it stays away on this device.
const seenPrimer = () => { try { return localStorage.getItem('csl.primer') === '1'; } catch { return false; } };
$('#primer').hidden = seenPrimer();
$('#primer-ok').addEventListener('click', () => { $('#primer').hidden = true; try { localStorage.setItem('csl.primer', '1'); } catch { /* private mode: it will show again next visit */ } });
$('#next-more').addEventListener('click', () => { S.allNext = true; render(); });
$('#ledger-more').addEventListener('click', () => { S.allLedger = true; render(); });
for (const [id, k] of [['led-result', 'result'], ['led-market', 'market']]) for (const b of document.querySelectorAll(`#${id} button`)) b.addEventListener('click', () => { S.led[k] = b.dataset.v; S.allLedger = false; renderLedger(); });

/* ---------- sharing: the phone's share sheet where there is one, the clipboard where there is not ---------- */
function shareWords(kind) {
  const g = kind === 'game' ? S.games.get(S.sel) : null;
  if (g) return `${g.away.name} at ${g.home.name}: the sportsbook’s live total against a fair number.`;
  if (kind === 'record') return 'Every signal logged and settled, wins and losses alike.';
  return 'Every live college basketball total, measured against a fair number.';
}
for (const b of document.querySelectorAll('[data-share]')) {
  b.addEventListener('click', async () => {
    const data = { title: SITE.name, text: shareWords(b.dataset.share), url: location.href }, label = b.textContent;
    try {
      if (navigator.share) { await navigator.share(data); return; }
      await navigator.clipboard.writeText(data.url);
      b.textContent = 'Link copied';
      setTimeout(() => { b.textContent = label; }, 1800);
    } catch { /* the share sheet was closed, or the clipboard is not available */ }
  });
}

/**
 * A finished game's signals as a picture: the call, where it was logged, the result and the two numbers through the game.
 * The phone's share sheet takes the picture where it can; elsewhere it is saved as a file.
 */
const cardFor = (g) => cardModel({ site: SITE.name, host: location.host, day: dayLabel(S.date), away: g.away.name, home: g.home.name, awayPts: g.away.pts, homePts: g.home.pts,
  signals: signalsOf(g).filter((s) => s.market === 'total' && !s.fault && !s.own), points: inWindow(g), record: recordOf(S.ledger, RULES.liveSince), sinceLabel: sinceLabel(), clockLabel }); // the lines end where signals stop, as every chart on the site does
async function shareCard() {
  const g = S.games.get(S.sel), note = $('#card-note'), m = g ? cardFor(g) : null;
  if (!m) return;
  try { await Promise.all([document.fonts.load('400 50px "Geist"'), document.fonts.load('600 50px "Geist"'), document.fonts.load('500 30px "Geist Mono"')]); } catch { /* the fallback faces will do */ }
  const canvas = document.createElement('canvas');
  drawCard(canvas, m);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) { note.textContent = 'The picture could not be made on this device.'; return; }
  const file = new File([blob], `${SITE.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${S.date}-${g.id}.png`, { type: 'image/png' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: SITE.name, text: m.alt }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; /* the share sheet was closed */ }
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  note.textContent = 'Saved as a picture.';
}
$('#share-card').addEventListener('click', shareCard);
window.cslCard = (canvas) => { const g = S.games.get(S.sel), m = g ? cardFor(g) : null; if (m) drawCard(canvas, m); return m; }; // for checking the picture from outside the page

/* ---------- loop ---------- */
/** The dot and the time at the top: whether anything is live, and how fresh the scores are. The seconds beside a signal move with it. */
function renderPulse() {
  const p = $('#pulse'), all = [...S.games.values()], live = isToday() && all.some((g) => g.state === 'in');
  const say = (state, text) => { p.dataset.state = state; if (p.textContent !== text) p.textContent = text; };
  for (const e of document.querySelectorAll('#tp-when[data-at]')) if (e.dataset.at) { const w = whenWords(Number(e.dataset.at)); e.textContent = e.dataset.plain ? w.replace(/^at /, '') : `Confirmed ${w}`; }
  if (S.error) { say('down', 'Scores not responding'); return; }
  if (!S.scoresAt) { say('', 'Loading'); return; }
  const age = (Date.now() - S.scoresAt) / 1000, mins = S.recordedAt ? (Date.now() / 1000 - S.recordedAt) / 60 : null;
  p.title = `Scores read ${Math.round(age)} seconds ago${live && mins != null ? `; the recorder last saved ${Math.round(mins)} min ago` : ''}`;
  // The recorder runs only while games are on. Late, with games live, it is worth saying so.
  if (live) say(age > 90 || (mins != null && mins > 12) ? 'late' : 'live', age > 90 ? `Scores ${Math.round(age / 60)} min old` : mins != null && mins > 12 ? `Recorder ${Math.round(mins)} min behind` : `Live, ${timeLabel(S.scoresAt).replace(/\s?[AP]M$/i, '')}`);
  else say('', isToday() ? 'No live games' : dayLabel(S.date));
}
/** The browser tab carries the number of signals that can be bet now, so a tab left in the background still says when one fires. */
function renderTitle() {
  const on = standout([...S.games.values()]).on;
  const title = on.length ? `(${on.length}) ${on[0].call}, ${on[0].name} – ${SITE.name}` : SITE.name;
  if (document.title !== title) document.title = title;
}
/* ---------- alerts in this browser ---------- */
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const AL = {
  prefs: loadPrefs((() => { try { return localStorage; } catch { return null; } })(), COARSE), open: false, results: null,
  seen: (() => { try { return new Set(JSON.parse(sessionStorage.getItem('csl.alerted') || '[]')); } catch { return new Set(); } })(),
};
const keepPrefs = () => { try { savePrefs(localStorage, AL.prefs); } catch { /* not remembered */ } };

/**
 * Looks for news since the last pass: a signal that has just come to stand, or one that has just settled. Each signal
 * alerts once in a browser session, so reloading the page does not sound it again, and nothing that had already settled
 * when the page opened is announced. Runs whether or not alerts are on, so turning them on mid-game does not replay the day.
 */
function checkAlerts() {
  if (!isToday() || !S.scoresAt) return;
  const games = [...S.games.values()], on = standout(games).on;
  const settled = games.flatMap((g) => signalsOf(g).filter((x) => x.market === 'total' && !x.fault).map((x) => ({ key: `${g.id}|${x.side}|${x.at}`, result: x.result, alert: isAlert(x, g), id: g.id, text: `${x.side} ${f1(x.line)}, ${g.away.name} at ${g.home.name}`, final: g.away.pts + g.home.pts })));
  // A sound here, like a push to a phone, is for the alert tier alone. Its rows come from the recorder's file, so this page hears of one a few minutes after the phones do.
  const fresh0 = fresh(AL.seen, on), news = fresh0.filter((x) => x.alert), done = settledSince(AL.results, settled.filter((x) => x.alert));
  AL.results = new Map(settled.map((x) => [x.key, x.result]));
  if (fresh0.length) { for (const x of fresh0) AL.seen.add(x.sid); try { sessionStorage.setItem('csl.alerted', JSON.stringify([...AL.seen].slice(-200))); } catch { /* not remembered */ } }
  if (!AL.prefs.on) return;
  if (news.length) {
    play(AL.prefs.sound); buzz();
    for (const x of news) notify(`${x.call}${x.price ? ` at ${x.price}` : ''}: ${x.name}`, `${x.where}. The model is ${x.dev.toFixed(1)} points over the line and has been for ${plural(x.min, 'minute')}.${x.slip}`, gameHash(x.id, 'total'), `${S.date}|${x.id}|total|${x.side}`);
  } else if (done.length && AL.prefs.results) {
    const won = done.filter((x) => x.result === 'Won').length;
    play(won ? WIN_SOUND : LOSS_SOUND);
    for (const x of done) notify(`${x.result}: ${x.text}`, `Final total ${x.final}.`, gameHash(x.id, 'total'), x.key);
  }
}

/**
 * Push to a locked phone. The alert itself is sent by the recorder's workflow to the phones on its list. A phone joins
 * the list by itself: turning push on leaves the phone's subscription and the reader's access code, sealed, for the
 * inbox workflow (push/inbox.py), which adds the phone and sends it one alert to say so. On an iPhone push only
 * exists for a site opened from the Home Screen, so there it is two steps, and the strip at the top of the page
 * walks through them.
 */
const PIPE = (SITE.access && SITE.access.pipe) || null;
const PUSH = { key: (SITE.push && SITE.push.key) || '', now: null, why: '', busy: false, note: '', open: false };
const myCode = () => { const c = remembered((() => { try { return localStorage; } catch { return null; } })()); return c && c !== 'device' ? c : ''; };
const prettyCode = (n) => (n.length === 16 ? `${n.slice(0, 4)}-${n.slice(4, 8)}-${n.slice(8, 12)}-${n.slice(12)}` : n);
const HERE = COARSE || isIOS() ? 'this phone' : 'this computer';
/** Adds this phone to the alert list, once. 'sent', 'known' (already added), 'manual' (no code on this device), 'none' or 'failed'. */
async function enrolHere() {
  const code = myCode();
  if (!code) return 'manual';
  try {
    const r = await navigator.serviceWorker.getRegistration(), sub = r ? await r.pushManager.getSubscription() : null;
    if (!sub) return 'none';
    const mark = sub.endpoint.slice(-32);
    if (localStorage.getItem('csl.push-sent') === mark) return 'known';
    const ok = await enrol(PIPE, PUSH.key, code, sub);
    if (ok) localStorage.setItem('csl.push-sent', mark);
    return ok ? 'sent' : 'failed';
  } catch { return 'failed'; }
}
const enrolled = () => { try { return !!localStorage.getItem('csl.push-sent'); } catch { return false; } };
/**
 * While the Home Screen steps are open on an iPhone, the reader's code rides in the address, because the app made by
 * Add to Home Screen starts at the address it was added from and keeps its own memory; otherwise the app would open
 * at the door. The manifest without a start address is what lets the address through. Closed, both are put back.
 */
function carryCode(on) {
  const code = myCode(), link = document.querySelector('link[rel="manifest"]');
  try {
    const u = new URL(location.href), carry = on && !!code && isIOS() && !isInstalled();
    if (carry) u.searchParams.set('code', prettyCode(code)); else u.searchParams.delete('code');
    if (link) link.setAttribute('href', carry ? 'manifest-ios.webmanifest' : 'manifest.webmanifest');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch { /* the app will ask for the code once */ }
}
async function refreshPush() { PUSH.now = await pushState(PUSH.key); renderPush(); renderAlerts(); }
/** Whether push to this device is switched on. */
const pushed = () => !!PUSH.now && PUSH.now.state === 'on';
async function turnPushOn() {
  PUSH.busy = true; PUSH.why = ''; PUSH.note = ''; renderPush();
  const r = await pushOn(PUSH.key);
  PUSH.why = r.why || ''; PUSH.now = r.state === 'on' ? r : await pushState(PUSH.key);
  if (PUSH.now.state === 'on') { const e = await enrolHere(); PUSH.note = e === 'known' ? 'sent' : e; }
  PUSH.busy = false; renderPush();
}
const PUSH_NOTE = {
  sent: () => `Alerts are on. A test alert arrives on ${HERE} within a minute or so, and every alert after that.`,
  failed: () => `Notifications are allowed, but ${HERE} could not be added to the list just now. It tries again each time you open the site.`,
};
function renderPush() {
  const box = $('#push-box'), st = PUSH.now ? PUSH.now.state : 'off', show = !!PUSH.key && st !== 'off' && st !== 'unsupported';
  renderNudge();
  box.hidden = !show;
  if (!show) return;
  const manual = st === 'on' && !myCode() && !enrolled() && new URLSearchParams(location.search).get('push') === 'code'; // enrolment by hand, kept as a way in
  const words = {
    install: 'On an iPhone, alerts come from the app on your Home Screen. Two steps:',
    blocked: `Notifications are blocked for The Price of Pace in the settings of ${HERE}. Allow them there, then come back.`,
    ready: `One tap, then allow notifications. ${HERE.replace(/^./, (c) => c.toUpperCase())} gets every signal: the call, the price, why, and how far it can slip. About three a slate.`,
    on: manual ? 'Push is switched on here. Copy this phone’s code and send it in, so the phone is added to the list.' : `Push is on for ${HERE}.`,
  };
  $('#push-status').textContent = PUSH.why || (PUSH_NOTE[PUSH.note] ? PUSH_NOTE[PUSH.note]() : '') || words[st] || '';
  $('#push-h').textContent = `Push to ${HERE}${COARSE ? ', even when it is locked' : ''}`;
  $('#push-steps').hidden = st !== 'install';
  $('#push-on').hidden = st !== 'ready'; $('#push-on').disabled = PUSH.busy;
  $('#push-copy').hidden = !manual; $('#push-off').hidden = st !== 'on';
  $('#push-code').hidden = !manual; $('#push-code').value = manual ? PUSH.now.code : '';
}
/** The strip under the header: the one or two steps to live alerts, for a reader who has not taken them. */
function renderNudge() {
  const el = $('#nudge'), st = PUSH.now ? PUSH.now.state : 'off';
  let off = false; try { off = localStorage.getItem('csl.nudge') === 'no'; } catch { off = false; }
  const note = PUSH_NOTE[PUSH.note] ? PUSH_NOTE[PUSH.note]() : '';
  const mode = !PUSH.key || !PIPE ? '' : note ? 'note' : PUSH.why ? 'why' : off ? '' : st === 'install' ? 'install' : st === 'ready' && (myCode() || isInstalled()) ? 'ready' : st === 'blocked' && isInstalled() ? 'blocked' : '';
  el.hidden = !mode;
  if (!mode) return;
  const lead = `Get an alert on ${HERE} the moment a signal is confirmed, even with the screen locked.`;
  $('#nudge-say').textContent = mode === 'note' ? note : mode === 'why' ? PUSH.why : mode === 'blocked' ? `Notifications are blocked for The Price of Pace in the settings of ${HERE}. Allow them there, then come back.` : mode === 'install' && PUSH.open ? 'Two steps, about twenty seconds:' : lead;
  $('#nudge-steps').hidden = !(mode === 'install' && PUSH.open);
  $('#nudge-hint').hidden = !(mode === 'install' && PUSH.open && PUSH.copied);
  const go = $('#nudge-go'), no = $('#nudge-no');
  go.hidden = mode === 'blocked' || mode === 'why'; go.disabled = PUSH.busy;
  go.textContent = mode === 'note' ? 'OK' : mode === 'install' ? (PUSH.open ? 'Done' : 'Set up alerts') : PUSH.busy ? 'Turning on' : 'Turn on alerts';
  no.hidden = mode === 'note' || (mode === 'install' && PUSH.open);
  el.dataset.mode = mode;
}
$('#nudge-go').addEventListener('click', async () => {
  const mode = $('#nudge').dataset.mode;
  if (mode === 'note') { PUSH.note = ''; renderPush(); return; }
  if (mode === 'install') {
    PUSH.open = !PUSH.open; carryCode(PUSH.open);
    if (PUSH.open && myCode()) { try { await navigator.clipboard.writeText(prettyCode(myCode())); PUSH.copied = true; } catch { PUSH.copied = false; } }
    renderNudge(); return;
  }
  await turnPushOn();
});
$('#nudge-no').addEventListener('click', () => { try { localStorage.setItem('csl.nudge', 'no'); } catch { /* it comes back next visit */ } PUSH.why = ''; renderNudge(); });
$('#push-on').addEventListener('click', turnPushOn);
$('#push-off').addEventListener('click', async () => { await pushOff(); try { localStorage.removeItem('csl.push-sent'); } catch { /* nothing kept */ } PUSH.why = ''; PUSH.note = ''; await refreshPush(); });
$('#push-copy').addEventListener('click', async () => {
  const code = $('#push-code'), btn = $('#push-copy');
  try { await navigator.clipboard.writeText(code.value); } catch { code.focus(); code.select(); try { document.execCommand('copy'); } catch { /* the reader can copy it by hand */ } }
  btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy this phone’s code'; }, 2000);
});

/** The alerts button and its panel. */
function renderAlerts() {
  const btn = $('#alerts-btn'), p = AL.prefs;
  const any = p.on || pushed(); // the bell is lit when this device is told of a signal by either way
  btn.setAttribute('aria-label', any ? 'Alerts are on' : 'Alerts are off'); btn.title = any ? 'Alerts are on' : 'Alerts are off';
  btn.setAttribute('aria-pressed', String(any)); btn.setAttribute('aria-expanded', String(AL.open));
  $('#alerts-off').textContent = p.on ? 'Turn off here' : 'Turn on here';
  $('#alerts-panel').hidden = !AL.open;
  if (!AL.open) return;
  const host = $('#alerts-sounds');
  if (!host.childElementCount) for (const [k, name] of Object.entries(SOUNDS)) { const b = h('button', '', name); b.type = 'button'; b.dataset.v = k; b.addEventListener('click', () => { AL.prefs.sound = k; keepPrefs(); play(k); renderAlerts(); }); host.append(b); }
  for (const b of host.children) b.setAttribute('aria-pressed', String(b.dataset.v === p.sound));
  $('#alerts-results').checked = p.results; $('#alerts-awake').checked = p.awake;
  $('#alerts-awake-row').hidden = !canStayAwake();
  const note = notifyState(), sound = audioReady() ? `A new signal plays the ${SOUNDS[p.sound].toLowerCase()}` : 'Sound is waiting for one tap anywhere on the page, which is how browsers allow it';
  $('#alerts-status').textContent = !p.on ? 'Off.' : `On. ${sound}${navigator.vibrate && COARSE ? ', buzzes the phone' : ''}${note === 'granted' ? ' and posts a notification you can tap to open the game.' : note === 'denied' ? '. Notifications are blocked for this site in the browser’s settings, so there is no banner.' : note === 'unsupported' ? '. This browser does not offer notifications to a page in a tab.' : '.'}`;
  const ios = isIOS();
  renderPush();
  $('#alerts-phone').textContent = `A browser only runs this page while it is open, so the alert works with the page in front${COARSE ? ' and the screen awake, and not with the phone locked' : ' or in a background tab'}.${ios && note === 'unsupported' ? ' For alerts on a locked iPhone, add the site to the Home Screen (Share, then Add to Home Screen), open it from there and tap Alerts.' : ''}`;
}

async function alertsOn() {
  AL.prefs.on = true; AL.open = true; keepPrefs();
  audio(); // made inside the tap, which is what lets it sound later
  renderAlerts();
  await askNotify(); worker(); keepAwake(AL.prefs.awake);
  play(AL.prefs.sound);
  renderAlerts();
}
$('#alerts-btn').addEventListener('click', () => { refreshPush(); if (!AL.prefs.on && !pushed()) alertsOn(); else { AL.open = !AL.open; audio(); renderAlerts(); } });
$('#alerts-open').addEventListener('click', () => { refreshPush(); if (!AL.prefs.on && !pushed()) alertsOn(); else { AL.open = true; audio(); renderAlerts(); } window.scrollTo({ top: 0 }); });
$('#alerts-done').addEventListener('click', () => { AL.open = false; renderAlerts(); });
$('#alerts-off').addEventListener('click', () => { if (!AL.prefs.on) { alertsOn(); return; } AL.prefs.on = false; AL.open = false; keepPrefs(); keepAwake(false); renderAlerts(); });
$('#alerts-results').addEventListener('change', (e) => { AL.prefs.results = e.target.checked; keepPrefs(); });
$('#alerts-awake').addEventListener('change', (e) => { AL.prefs.awake = e.target.checked; keepPrefs(); keepAwake(AL.prefs.on && AL.prefs.awake); });
$('#alerts-win').addEventListener('click', () => play(WIN_SOUND));
$('#alerts-loss').addEventListener('click', () => play(LOSS_SOUND));
$('#alerts-test').addEventListener('click', async () => { if (!AL.prefs.on) await alertsOn(); else { play(AL.prefs.sound); buzz(); } notify('Test alert: Over 148.5 at −110', 'This is what a signal looks like. Tapping one opens the game.', `#/board/${today()}`, 'test'); renderAlerts(); });
if (AL.prefs.on) {
  // remembered from an earlier visit: the sound needs one touch on this page before the browser lets it play
  const arm = () => { audio(); setTimeout(renderAlerts, 300); };
  window.addEventListener('pointerdown', arm, { once: true }); window.addEventListener('keydown', arm, { once: true });
  worker(); keepAwake(AL.prefs.awake);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && AL.prefs.on && AL.prefs.awake) keepAwake(true); });
if (typeof navigator !== 'undefined' && navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && typeof e.data.go === 'string' && e.data.go.startsWith('#/')) go(e.data.go); });

const DRAW = { board: () => renderBoard(), markets: () => renderMarkets(), signals: () => renderSignals(), game: () => renderGame(), record: () => renderRecord(), about: () => renderAbout() };
function render() {
  S.memo.clear();
  DRAW[S.view]();
  renderElsewhere(standout([...S.games.values()]));
  renderPulse(); cbAlert(); renderTitle();
  try { checkAlerts(); renderAlerts(); } catch (e) { console.warn('alerts', e); }
}

async function refresh(force) {
  if (S.busy && !force) return;
  S.busy = true;
  try {
    // The recorder's files do not depend on ESPN, so the record still loads when the scoreboard does not.
    let failed = null;
    const files = force || S.polls % RECORDED_EVERY === 0 ? loadRecorded() : null; // asked for beside the scoreboard, not after it
    try {
      await loadBoard();
      if (isToday()) await inBatches([...S.games.values()].filter((g) => g.state === 'in'), 6, loadOdds);
      if (isToday() && newRule()) await inBatches([...S.games.values()].filter((g) => g.state === 'in'), 6, loadBox);
      await loadCoinbase();
    } catch (err) { failed = err; }
    await files;
    if (failed) throw failed;
    await loadAhead().catch(() => {});
    S.polls += 1;
    if (S.polls % 3 === 0) store.save();
  } catch (err) { S.error = err.message || 'error'; }
  S.busy = false;
  render();
}

/* ---------- wiring ---------- */
for (const b of document.querySelectorAll('.nav button')) b.addEventListener('click', () => go(b.dataset.view === 'markets' ? (S.view === 'markets' ? '#/markets' : marketsHash(S.date)) : `#/${b.dataset.view}`));
$('#wordmark').addEventListener('click', () => { S.pick = null; });
$('#prev').addEventListener('click', () => go(marketsHash(shiftDay(S.date, -1))));
$('#next-day').addEventListener('click', () => go(marketsHash(shiftDay(S.date, 1))));
$('#today').addEventListener('click', () => go('#/markets'));
$('#elsewhere').addEventListener('click', () => { const id = $('#elsewhere').dataset.id; if (S.view === 'board') pick(id); else go(gameHash(id, 'total', today())); });
$('#cf-h').addEventListener('click', () => { const open = $('#mp-conf').classList.toggle('is-open'); $('#cf-h').setAttribute('aria-expanded', String(open)); });
$('#bet-take').addEventListener('click', () => { const g = focusGame(); if (g && !takeBet(g)) { $('#bet-form').hidden = false; $('#bet-line').value = (betDefault(g) || {}).line || ''; } render(); });
$('#bet-edit').addEventListener('click', () => {
  const g = focusGame(), mine = g && MY.find((b) => betKey(b) === `${S.date}|${g.id}`), form = $('#bet-form');
  form.hidden = !form.hidden; if (form.hidden || !mine) return;
  $('#bet-line').value = f1(mine.line); $('#bet-price').value = priceText(mine.price); $('#bet-help').textContent = 'American odds such as −115, or cents such as 57¢.';
});
$('#bet-drop').addEventListener('click', () => { const g = focusGame(); if (g) keepBets(dropBet(MY, `${S.date}|${g.id}`)); $('#bet-form').hidden = true; render(); });
$('#bet-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const g = focusGame(), line = Number($('#bet-line').value.trim()), price = parsePrice($('#bet-price').value);
  if (!g || !(line >= 60 && line <= 300) || !price) { $('#bet-help').textContent = !price ? 'That price could not be read. Use odds such as −115, or cents such as 57¢.' : 'The line should be a game total, such as 141.5.'; return; }
  takeBet(g, line, price); $('#bet-form').hidden = true; render();
});
for (const b of document.querySelectorAll('#stand-head .th')) b.addEventListener('click', () => { const k = b.dataset.sort; S.sort = k === 'near' ? { key: 'near', dir: -1 } : S.sort.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: k === 'game' ? 1 : -1 }; S.cursor = -1; renderMarkets(); });
for (const b of document.querySelectorAll('#filter button')) b.addEventListener('click', () => { S.filter = b.dataset.filter; S.cursor = -1; renderMarkets(); });
$('#cb-alerts').addEventListener('click', toggleAlerts);
window.addEventListener('hashchange', applyRoute);
let resizeTimer = 0, drawnAt = window.innerWidth;
window.addEventListener('resize', () => { if (!window.cslBooted) return; clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (window.innerWidth === drawnAt) return; drawnAt = window.innerWidth; DRAW[S.view](); }, 120); }); // a phone's address bar sliding away changes only the height, and redraws nothing
document.addEventListener('visibilitychange', () => { if (!window.cslBooted) return; if (document.hidden) store.save(); else refresh(); });
document.addEventListener('keydown', (e) => {
  if (!window.cslBooted || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const down = e.key === 'j' || e.key === 'ArrowDown', up = e.key === 'k' || e.key === 'ArrowUp';
  if (S.view === 'board' && (down || up)) {
    const ids = [...document.querySelectorAll('#scan-rows .scan-row')].map((r) => r.dataset.id), at = ids.indexOf((focusGame() || {}).id), to = ids[Math.max(0, Math.min(ids.length - 1, at + (down ? 1 : -1)))];
    if (to) { pick(to); e.preventDefault(); }
  } else if (S.view === 'markets') {
    const rows = boardRows();
    if (down || up) { S.cursor = Math.max(0, Math.min(rows.length - 1, S.cursor + (down ? 1 : -1))); renderMarkets(); const c = $('.mk-row.is-cursor'); if (c) c.scrollIntoView({ block: 'nearest' }); e.preventDefault(); }
    else if (e.key === 'Enter' && rows[S.cursor] && e.target === document.body) go(gameHash(rows[S.cursor].id));
    else if (e.key === '[') go(marketsHash(shiftDay(S.date, -1)));
    else if (e.key === ']') go(marketsHash(shiftDay(S.date, 1)));
    else if (e.key === 't') go('#/markets');
    else if (e.key === 's') { S.filter = S.filter === 'signals' ? 'all' : 'signals'; renderMarkets(); }
  } else if (S.view === 'game' && (e.key === 'Escape' || e.key === 'b')) go(isToday() ? '#/board' : marketsHash(S.date));
});

/* ---------- the front door ---------- */
const COOKIE = 'pop_access';
const cookieCode = () => { const m = document.cookie.match(/(?:^|;\s*)pop_access=([A-Za-z0-9]+)/); return m ? m[1] : ''; };
const keepCookie = (code) => { try { document.cookie = `${COOKIE}=${code}; Max-Age=31536000; Path=/; Secure; SameSite=Lax`; } catch { /* storage alone remembers */ } };
const STORE = (() => { try { return localStorage; } catch { return null; } })();
/** A request this device has made and is waiting on: { at, code }, the code being the one it made for itself. */
const pendingAsk = () => { try { const v = (STORE && STORE.getItem('csl.asked')) || ''; const p = v.startsWith('{') ? JSON.parse(v) : null; return p && p.code && p.at ? p : null; } catch { return null; } };
/** Whether a code that is not on the site's own list has been approved. `list` says whether to read the lasting list too. */
const grantedHere = (code, list = true, wait = 6000) => findGrant({ code, key: PUSH.key, pipe: PIPE, store: STORE, revoked: SITE.access.revoked, wait,
  listUrl: list && SITE.access.grants ? `${SITE.access.grants}?_=${Math.floor(Date.now() / 60000)}` : '' });
// The public record uses the same scope and payouts as the pages inside. Only settled
// decisions enter this view. Never expose a current signal in a chart or row.
function gateRecord() {
  const period = $('#gate-period'), method = $('#gate-method'), plot = $('#gate-plot');
  const status = $('#gate-status'), retry = $('#gate-retry'), more = $('#gate-more');
  const prev = $('#gate-prev'), next = $('#gate-next'), list = $('#gate-recent-rows');
  const dateText = d => monthDay(d) + ', ' + d.slice(0, 4);
  const price = p => p == null ? '–' : (p > 0 ? '+' : '−') + Math.abs(Math.round(p));
  const quote = r => r.side + ' ' + f1(r.line) + ' at ' + price(r.price);
  const time = ts => new Date(ts * 1000).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  });
  let all = [], rows = [], steps = [], selected = -1, expanded = false, width = 0;
  $('#gate-scope').textContent = 'since ' + dateText(RULES.liveSince);
  $('#gate-method-link').onclick = () => {
    method.open = true;
    method.querySelector('summary').focus();
    method.scrollIntoView({ block: 'start' });
  };
  for (const [i, rule] of RULE_HISTORY.entries()) {
    const end = RULE_HISTORY[i + 1];
    const range = monthDay(rule.since) + (end ? ' – ' + monthDay(shiftDay(end.since, -1)) : ' onward');
    period.add(new Option(end ? range : 'Current method', rule.version));
    const p = h('p');
    p.append(h('strong', '', dateText(rule.since) + ', version ' + rule.version), h('br'), RULE_BRIEF[rule.version] || rule.change);
    $('#gate-rules').append(p);
  }
  function breakdown(r) {
    const dl = h('dl', 'gate-info');
    const pair = (label, value) => {
      const div = h('div');
      div.append(h('dt', '', label), h('dd', '', value));
      dl.append(div);
    };
    pair('Market at signal', quote(r));
    if (r.fair != null) pair('Model total', f1(r.fair) + ' (' + signed(r.fair - r.line) + ' pts)');
    if (r.chance != null && r.price) {
      const be = r.price > 0 ? 100 / (100 + r.price) : -r.price / (100 - r.price);
      pair('Model / break-even', r.chance + '% / ' + pct1(be));
    }
    pair('Final total', r.final + ', ' + String(r.result).toLowerCase() + ' (' + signed(payOf(r)) + 'u)');
    pair('Rule version', r.rule || '–');
    return dl;
  }
  function inspect(i) {
    if (i === selected || !rows[i]) return;
    selected = i;
    const r = rows[i];
    const active = document.activeElement;
    prev.disabled = i === 0;
    next.disabled = i === rows.length - 1;
    if (active === prev && prev.disabled && !next.disabled) next.focus({ preventScroll: true });
    if (active === next && next.disabled && !prev.disabled) prev.focus({ preventScroll: true });
    $('#gate-position').textContent = 'Signal ' + (i + 1) + ' of ' + rows.length;
    $('#gate-pick').replaceChildren(h('h3', '', r.matchup),
      h('p', 'gate-note', time(r.ts) + ', ' + clockLabel(r.t) + (r.score ? ', ' + r.score : '')),
      breakdown(r), h('p', 'gate-note', 'Running balance ' + signed(steps[i].all) + ' units'));
  }
  function chart() {
    if (!plot.clientWidth || !steps.length || width === plot.clientWidth) return;
    width = plot.clientWidth;
    recordChart(plot, steps, { dayLabel: monthDay, marks: ruleMarks(steps),
      onPick: (step, n) => { if (step) inspect(n - 1); } });
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(chart) : null;
  if (observer) observer.observe(plot);
  function showRows() {
    more.hidden = rows.length <= 5;
    more.textContent = expanded ? 'Show latest five' : 'View all ' + rows.length;
    more.setAttribute('aria-expanded', String(expanded));
    $('#gate-list-title').textContent = expanded ? 'All graded signals' : 'Recent signals';
    const latest = rows.slice(expanded ? 0 : -5).reverse();
    list.replaceChildren(...latest.map(r => {
      const item = h('details'), summary = h('summary');
      summary.append(h('span', 'gr-date', monthDay(r.date)), h('span', 'gr-game', r.matchup),
        h('span', 'gr-call', quote(r)), h('span', 'gr-final', 'Final ' + r.final), h('span', `gr-result ${r.result === 'Won' ? 'won' : 'lost'}`, r.result));
      item.append(summary, h('p', 'gate-note', 'Logged ' + time(r.ts) + ', ' + clockLabel(r.t) + (r.score ? ', ' + r.score : '')), breakdown(r));
      return item;
    }));
  }
  function update() {
    const rule = RULE_HISTORY.find(r => r.version === period.value);
    $('#gate-scope').textContent = rule ? 'rule ' + rule.version : 'since ' + dateText(RULES.liveSince);
    rows = period.value ? all.filter(r => r.rule === period.value) : all;
    const x = statsOf(rows);
    $('#gate-rec').textContent = x.won + '–' + x.lost;
    $('#gate-rate').textContent = x.n ? pct1(x.win) : '–';
    $('#gate-units').textContent = signed(x.units);
    $('#gate-n').textContent = String(x.n);
    $('#gate-history').hidden = !x.n;
    if (!x.n) { status.textContent = rule && rule.version === RULE_HISTORY[RULE_HISTORY.length - 1].version ? `This method began ${dateText(rule.since)} and has no graded signal yet. Earlier versions are in the list above.` : 'No wins or losses recorded for this period.'; return; }
    status.textContent = 'Return ' + signed(100 * x.ret) + '%, break-even ' + pct1(x.be) +
      '. Latest graded call logged ' + time(rows.at(-1).ts) + '.';
    steps = recordSteps(rows);
    expanded = false; selected = -1; width = 0;
    inspect(rows.length - 1);
    showRows();
    chart();
  }
  async function load() {
    retry.disabled = true;
    status.textContent = 'Loading the record…';
    $('#gate-figs').setAttribute('aria-busy', 'true');
    try {
      const data = await getJSON(DATA + 'ledger.json', { retries: 0 });
      if ($('#gate').hidden) return;
      if (!Array.isArray(data)) throw new Error('Invalid record');
      S.ledger = oversOnly(data);
      all = counted().filter(r => r.result === 'Won' || r.result === 'Lost').sort((a, b) => a.ts - b.ts);
      if (all.length < UNITS_FROM) {
        status.textContent = 'The record will appear after ' + UNITS_FROM + ' graded signals.';
        retry.hidden = true;
        return;
      }
      period.disabled = false; if (!period.dataset.set) { period.value = RULE_HISTORY[RULE_HISTORY.length - 1].version; period.dataset.set = '1'; }
      retry.hidden = true;
      update();
    } catch {
      status.textContent = 'The record could not load. You can still request access.';
      retry.hidden = false;
    } finally {
      retry.disabled = false;
      $('#gate-figs').setAttribute('aria-busy', 'false');
    }
  }
  prev.onclick = () => inspect(selected - 1);
  next.onclick = () => inspect(selected + 1);
  more.onclick = () => { expanded = !expanded; showRows(); };
  period.onchange = update;
  retry.onclick = load;
  load();
  return () => observer?.disconnect();
}

/**
 * Shows the door and waits to be let through. It draws the graded record so a newcomer can see
 * what is behind it, and takes an email address as a request for access: the device makes itself a code, sends the
 * address and the code's hash, sealed, to the owner (see js/access.js), and then watches for the owner's approval,
 * at which the door opens by itself. A code typed in the box opens it too.
 */
function showGate(door) {
  const gate = $('#gate'), ask = $('#gate-ask'), say = $('#gate-ask-say'), waitBox = $('#gate-wait'), can = !!(PIPE && PIPE.topic && PUSH.key);
  let open = null, timer = null, looks = 0;
  const letIn = (code) => { clearInterval(timer); remember(localStorage, normalize(code)); try { localStorage.removeItem('csl.asked'); } catch { /* it is only a note */ } open({ how: 'grant' }); };
  const look = async () => { const p = pendingAsk(); if (!p || document.hidden) return; looks += 1; if (await grantedHere(p.code, looks % 4 === 1)) letIn(p.code); };
  const draw = (form) => {
    const p = pendingAsk(), waiting = !!p && !form;
    ask.hidden = !can || waiting; waitBox.hidden = !waiting;
    say.textContent = !can ? 'Access is by invitation for now. If someone sent you here, ask them for a code.' : '';
    if (waiting) {
      const old = Date.now() - p.at > 6 * 3600000;
      $('#gate-wait-head').textContent = old ? `Request sent ${new Date(p.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.` : 'Request sent.';
      $('#gate-wait-say').textContent = 'The site opens here when you’re approved. You can close this tab and return in the same browser.';
    }
  };
  gate.hidden = false; draw(false);
  $('#gate-code-say').textContent = door.linked ? 'The code in that link is not on the list.' : isInstalled() ? 'First time in the app? Enter your code once more here. The app keeps its own memory.' : '';
  $('#gate-invite').open = !can || !!door.linked || isInstalled();
  const stopRecord = gateRecord();
  for (const [input, message] of [[$('#gate-email'), say], [$('#gate-code'), $('#gate-code-say')]]) {
    input.addEventListener('input', () => {
      if (!input.hasAttribute('aria-invalid')) return;
      input.removeAttribute('aria-invalid');
      message.textContent = '';
    });
  }
  $('#gate-again').addEventListener('click', () => { draw(true); $('#gate-email').focus(); });
  ask.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#gate-email').value.trim(), btn = ask.querySelector('button');
    if ($('#gate-hp').value) { say.textContent = 'Request sent.'; return; } // a field no person fills in
    if (!validEmail(email)) {
      $('#gate-email').setAttribute('aria-invalid', 'true');
      say.textContent = email ? 'Enter a valid email address, such as you@example.com.' : 'Enter your email address to continue.';
      $('#gate-email').focus();
      return;
    }
    btn.disabled = true; say.textContent = 'Sending.';
    // The code is made here and never leaves this device; only its hash goes with the request.
    const code = (pendingAsk() || {}).code || normalize(newCode()); let h = ''; try { h = await hashCode(code); } catch { h = ''; }
    const ok = await requestAccess(PIPE, PUSH.key, email, h);
    btn.disabled = false;
    if (!ok) { say.textContent = 'That did not go through. Try again in a minute.'; return; }
    $('#gate-email').value = '';
    try { localStorage.setItem('csl.asked', JSON.stringify({ at: Date.now(), code })); } catch { /* the request is sent; this device will have to ask again */ }
    draw(false); looks = 0;
    if (!ask.hidden) say.textContent = 'Request sent. This browser could not save your request. Ask the site owner for an invitation code.';
  });
  return new Promise((resolve) => {
    open = result => { stopRecord(); resolve(result); };
    timer = setInterval(look, 12000); look();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
    $('#gate-code-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('#gate-code').value; let hit = null;
      try { hit = await findCode(code, SITE.access.codes); } catch { $('#gate-code-say').textContent = 'This browser could not check the code. Open https://priceofpace.com in a current browser.'; return; }
      if (!hit && normalize(code).length >= 10 && await grantedHere(code)) hit = { how: 'grant' };
      if (!hit) { $('#gate-code').setAttribute('aria-invalid', 'true'); $('#gate-code-say').textContent = normalize(code).length ? 'That code is not on the list. Check it against the message it came in.' : 'Type the code you were sent.'; $('#gate-code').focus(); return; }
      clearInterval(timer); remember(localStorage, normalize(code)); open(hit);
    });
  });
}

/* ---------- the owner's sheet: access requests, approved or declined with one tap ---------- */
// A request reaches the owner's phone as a push that carries a ticket. The tap brings the ticket here in the address;
// the worker also keeps it (sw.js), so it is here on opening the app whatever the tap did. Approving sends the ticket
// back, sealed; the inbox checks it wrote the ticket itself, so nobody else can approve anything.
const ASKS = new Map();
const addAsk = (t, key = '') => { const d = readTicket(t); if (!d) return; const a = ASKS.get(t) || { e: d.e, state: 'new', key: '' }; if (key) a.key = key; ASKS.set(t, a); };
const dropStash = async (a) => { if (!a.key) return; try { await (await caches.open('pop-asks')).delete(a.key); } catch { /* it ages out */ } };
function takeAskFromHash() {
  const m = location.hash.match(/^#\/approve\/([A-Za-z0-9_.-]{20,1200})$/);
  if (!m) return;
  addAsk(m[1]); try { history.replaceState(null, '', `${location.pathname}${location.search}#/board`); } catch { /* the address stays */ }
  renderAsks();
}
async function gatherAsks() {
  try {
    const c = await caches.open('pop-asks');
    for (const req of await c.keys()) { const d = await (await c.match(req)).json().catch(() => null); if (d && d.t && Date.now() - d.at < 14 * 86400000) addAsk(d.t, req.url); else c.delete(req); }
  } catch { /* no stash on this device */ }
  renderAsks();
}
function renderAsks() {
  const host = $('#asks'); if (!host) return;
  host.replaceChildren(); host.hidden = !ASKS.size;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  for (const [t, a] of ASKS) {
    const row = el('div', 'ask'), main = el('div', 'ask-main'), act = el('p', 'ask-act');
    main.append(el('p', 'ask-k', a.state === 'done' ? 'Approved' : 'Access request'), el('p', 'ask-who', a.e));
    if (a.state === 'done') {
      const note = el('p', 'ask-note', 'Their page opens by itself on the device they asked from, usually within a minute. ');
      const mail = el('a', '', 'Email them a link for their other devices'); mail.href = a.mail; note.append(mail); main.append(note);
      const done = el('button', 'key', 'Done'); done.type = 'button'; done.addEventListener('click', () => { ASKS.delete(t); renderAsks(); }); act.append(done);
    } else {
      if (a.state === 'failed') main.append(el('p', 'ask-note', 'That did not go through. Try again.'));
      const yes = el('button', 'key is-primary', a.state === 'sending' ? 'Approving' : 'Approve'), no = el('button', 'key', 'Decline');
      yes.type = 'button'; no.type = 'button'; yes.disabled = no.disabled = a.state === 'sending';
      yes.addEventListener('click', async () => {
        a.state = 'sending'; renderAsks();
        // A second code, made here, for a link the owner can send on: it lets the reader in on their other devices.
        const code2 = newCode(); let h2 = ''; try { h2 = await hashCode(code2); } catch { h2 = ''; }
        const ok = await approve(PIPE, PUSH.key, t, h2);
        if (ok) {
          const link = `${location.origin}${location.pathname}?code=${code2}`;
          a.mail = `mailto:${encodeURIComponent(a.e).replace(/%40/g, '@')}?subject=${encodeURIComponent('Your access to The Price of Pace')}&body=${encodeURIComponent(`You are approved.\n\nThe page you asked from opens by itself. To get in on another device, open this link there. It is personal to you:\n${link}\n\nFor live alerts on an iPhone: open the link in Safari, tap Share, then "Add to Home Screen", open The Price of Pace from the Home Screen and tap "Turn on alerts".`)}`;
          a.state = 'done'; dropStash(a);
        } else a.state = 'failed';
        renderAsks();
      });
      no.addEventListener('click', () => { dropStash(a); ASKS.delete(t); renderAsks(); });
      act.append(yes, no);
    }
    row.append(main, act); host.append(row);
  }
}
window.addEventListener('hashchange', takeAskFromHash);

/* ---------- staying current: an app left open in the background picks up a new release when it is looked at again ---------- */
const OWN_VERSION = Number((import.meta.url.match(/[?&]v=(\d+)/) || [])[1]) || 0;
let versionLooked = 0;
async function checkVersion() {
  if (!OWN_VERSION || Date.now() - versionLooked < 300000) return;
  versionLooked = Date.now();
  try {
    const live = Number(((await (await fetch(`index.html?_=${Date.now()}`, { cache: 'no-store' })).text()).match(/js\/app\.js\?v=(\d+)/) || [])[1]) || 0;
    let tried = 0; try { tried = Number(sessionStorage.getItem('csl.reloaded')) || 0; } catch { tried = 0; }
    if (live > OWN_VERSION && tried !== live) { try { sessionStorage.setItem('csl.reloaded', String(live)); } catch { /* at worst it reloads once more */ } location.reload(); }
  } catch { /* offline: the next look */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && window.cslBooted) checkVersion(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && window.cslBooted) gatherAsks(); });

(async () => {
  // Private preview: a personal code, or a phone that already gets push alerts, and nothing loads before that.
  const gated = document.documentElement.dataset.gate === 'on';
  const door = await admit({ on: gated, codes: SITE.access.codes, store: (() => { try { return localStorage; } catch { return null; } })(), search: location.search,
    devicePush: async () => (await pushState(PUSH.key)).state === 'on', cookie: cookieCode, granted: (code) => grantedHere(code) });
  if (door.linked) { try { const u = new URL(location.href); u.searchParams.delete('code'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch { /* the link stays as it is */ } }
  if (!door.in) await showGate(door);
  if (myCode()) keepCookie(myCode());
  document.documentElement.classList.remove('gated'); $('#gate').hidden = true;
  getJSON('evidence.json?v=62').then((e) => { S.evidence = e; if (S.view === 'record') renderPast(); }).catch(() => {}); // the page does without it
  try { S.model = createModel(await getJSON('model.json?v=62')); } catch { $('#pulse').textContent = 'Could not load the model file.'; return; }
  window.cslBooted = true;
  setupSite();
  takeAskFromHash();
  await applyRoute();
  gatherAsks();
  if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
  setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  setInterval(renderPulse, 5000);
  // Live alerts: where this device stands, and a phone that turned push on but was not yet added tries again.
  refreshPush().then(async () => { if (PUSH.now && PUSH.now.state === 'on' && !enrolled() && myCode()) { const e = await enrolHere(); if (e === 'sent') { PUSH.note = 'sent'; renderPush(); } } }).catch(() => {});
})();

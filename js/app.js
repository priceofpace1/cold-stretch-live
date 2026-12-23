// The Price of Pace: state, polling, routing and rendering.
// Every local file is requested with the same ?v= release number, so a browser or CDN can never pair one release's
// page with another's scripts. Bump it everywhere on release; tests/release.test.mjs fails if the numbers disagree.

import { shownDev, createModel, RULES, RULE_HISTORY, clockLabel, isClockGlitch, gapStats, signalNow, lastedSec, recordOf } from './model.js?v=60';
import { urls, getJSON, parseEvent, parseOdds, parseSummary } from './espn.js?v=60';
import { SOUNDS, WIN_SOUND, LOSS_SOUND, loadPrefs, savePrefs, fresh, settledSince, audio, audioReady, play, buzz, canNotify, notifyState, askNotify, worker, notify, keepAwake, canStayAwake, pushState, pushOn, pushOff, isIOS, isInstalled } from './alerts.js?v=60';
import { rangePlot, histogram, trendPanel, gameChart, recordChart, sparkline, fmt } from './charts.js?v=60';
import { SITE, dataBase, safeLink, safeMail, coinbaseOn } from './site.js?v=60';
import { admit, findCode, normalize, remember, remembered, validEmail, requestAccess, enrol, hashCode, newCode, findGrant, approve, readTicket } from './access.js?v=60';
import { fetchTotals, fetchTitles, matchGame, priceLadder, bestOn, nearest, entryOf, quoteWords, fmtC } from './coinbase.js?v=60';
import { parsePrice, priceText, resultOf, loadBets, saveBets, putBet, dropBet, settleBets, betStats, betKey } from './bets.js?v=60';
import { boardWords, signalWords, agoWords, lastedWords, watchWords, betWords, ruleLine, RULE_BRIEF, nearer, canSignal, moveStats } from './words.js?v=60';
import { cardModel, drawCard } from './card.js?v=60';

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
  const now = RULE_HISTORY[RULE_HISTORY.length - 1], r = ruleFor(date) || now, y = S.yardDay && S.yardDay.total ? S.yardDay.total : null;
  const text = ruleLine({ version: r.version, since: monthDay(r.since), current: r === now && !!ruleFor(date), before: !ruleFor(date), dev: y });
  const a = document.createElement('a'); a.href = '#/about'; a.textContent = 'The rule in full';
  el.replaceChildren(document.createTextNode(`${text} `), a);
  el.hidden = !text;
}
const dayLabel = (d) => new Date(toUTC(d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const timeLabel = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const today = () => slateOf(Date.now());

const S = {
  view: 'board', date: today(), sel: null, market: 'total', only: false, filter: 'all', sort: { key: 'near', dir: -1 }, sparkW: 150, cursor: -1, eqKey: null, rec: { rule: 'all', range: 'all' },
  games: new Map(), recorded: new Map(), recordedAt: null, ledger: [], tier: null, moves: null, index: [],
  model: null, scoresAt: 0, error: null, polls: 0, busy: false, memo: new Map(), histKey: null, yardDay: null, ladder: [],
  mode: (() => { try { return localStorage.getItem('csl.mode') === 'trend' ? 'trend' : 'table'; } catch { return 'table'; } })(), // the table is the board; the charts are a second view of it
  allDone: false, allRows: false, allFeed: false, allLedger: false, allNext: false, // show every finished game's chart, every signal in the feed, the whole ledger, every game still to tip
  led: { result: 'all', market: 'total' }, // the ledger's filters
};
const isToday = () => S.date === today();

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
    const g = S.games.get(n.id) || { r: (saved && saved[n.id]) || [], timeline: null, timelineAt: 0, pre: null, live: null };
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

async function inBatches(items, size, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) { const it = queue.shift(); try { await fn(it); } catch { /* one game failing must not stop the rest */ } }
  }));
}

async function loadRecorded() {
  const minute = Math.floor(Date.now() / 60000);
  try {
    const d = await getJSON(`${DATA}tracks/${S.date}.json?_=${minute}`, { retries: 0 });
    S.recorded = new Map((d.games || []).map((g) => [String(g.id), g]));
    S.recordedAt = d.updated || null;
    S.yardDay = d.yardstick && d.yardstick.unit === 'points' && d.yardstick.total && d.yardstick.team ? d.yardstick : null;
  } catch { S.recorded = new Map(); S.recordedAt = null; S.yardDay = null; }
  try { S.ledger = oversOnly(await getJSON(`${DATA}ledger.json?_=${minute}`, { retries: 0 })); S.ledgerOk = true; } catch { S.ledger = []; S.ledgerOk = false; }
  try { S.tier = await getJSON(`${DATA}tier.json?_=${minute}`, { retries: 0 }); } catch { /* keeps the last one read; before the first alert there is no file */ }
  try { S.moves = await getJSON(`${DATA}moves.json?_=${minute}`, { retries: 0 }); } catch { /* keeps the last one read */ }
  try { S.index = await getJSON(`${DATA}index.json?_=${minute}`, { retries: 0 }); } catch { S.index = []; }
  try { S.ladder = oversLadder(await getJSON(`${DATA}ladder.json?_=${minute}`, { retries: 0 })); } catch { S.ladder = []; }
}

async function loadTimeline(g) {
  const s = parseSummary(await getJSON(urls.summary(g.id)));
  g.timeline = s.timeline;
  g.timelineAt = Date.now();
  if (!g.pre && s.pre) g.pre = s.pre;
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
/** The yardstick this slate is judged with: the one the recorder stored with the day, else the one shipped with the model. */
const yard = () => S.yardDay || S.model.yardstick;
const dev1 = (v) => (v == null || !Number.isFinite(v) ? '–' : signed(v)); // in deviations; the label beside it says so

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
    out = S.model.track(pre, rows.filter((r) => r[1] < 40), { yard: yard() });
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
  const j = row && Math.abs(row.t - g.minute) < 1.5 ? row : S.model.judge(pre, g.minute, g.away.pts, g.home.pts, null, null, { yard: yard() });
  let best = null;
  for (const k of MARKETS) {
    const m = j.markets[k], weight = m.signal === 'buy' ? 3 : m.signal === 'lean' ? 1 : 0;
    if (weight && (!best || weight > best.weight || (weight === best.weight && Math.abs(m.avgDev) > Math.abs(best.avgDev)))) best = { ...m, key: k, weight };
  }
  return { ...j, pre, fresh, best, stalled: !!(j === row && row.stalled) };
}

/** The status column: a signal, or the plain reason there cannot be one. */
function word(g, st) {
  if (g.state === 'post') return [`Total ${g.away.pts + g.home.pts}`, ''];
  if (!st) return ['No pregame line', ''];
  if (!st.fresh) return [g.live ? 'Line is stale' : 'No live line', ''];
  const b = st.best, where = b && b.key !== 'total' ? `, ${g[b.key].abbr}` : '';
  if (b && b.weight === 3 && b.side === 'Over') return [`${b.side}${where}`, 'is-over'];
  if (Math.abs(st.pre[1]) >= RULES.blowoutSpread) return [`Spread over ${RULES.blowoutSpread}`, ''];
  if (g.minute < RULES.firstMinute) return [`Before minute ${RULES.firstMinute}`, ''];
  if (g.minute > RULES.lastMinute) return [`Past minute ${RULES.lastMinute}`, ''];
  if (Math.abs(g.away.pts - g.home.pts) >= RULES.blowoutLead) return [`Lead over ${RULES.blowoutLead}`, ''];
  if (st.stalled) return ['Score feed stalled', ''];
  if (b && b.side === 'Over') return [`Watch, over${where}`, 'is-live'];
  return ['In window', 'is-live'];
}

/* ---------- routing ---------- */
function route() {
  const [view, a, b, c] = location.hash.replace(/^#\/?/, '').split('/');
  if (view === 'game') return { view: 'game', date: /^\d{8}$/.test(a || '') ? a : S.date, sel: b || S.sel, market: MARKETS.includes(c) ? c : 'total' };
  if (view === 'record') return { view: 'record', date: S.date };
  if (view === 'about') return { view: 'about', date: S.date };
  return { view: 'board', date: /^\d{8}$/.test(a || '') ? a : S.view === 'board' ? today() : S.date };
}
function go(hash) { if (location.hash === hash) applyRoute(); else location.hash = hash; }
const boardHash = (d) => (d === today() ? '#/board' : `#/board/${d}`);
const gameHash = (id, market = S.market, date = S.date) => `#/game/${date}/${id}/${market}`;

async function applyRoute() {
  const r = route();
  const dateChanged = r.date !== S.date;
  Object.assign(S, { view: r.view, date: r.date, sel: r.sel || (r.view === 'game' ? S.sel : null), market: r.market || S.market });
  if (dateChanged) { S.games.clear(); S.recorded = new Map(); S.yardDay = null; S.cursor = -1; S.histKey = null; }
  for (const b of document.querySelectorAll('.nav button')) b.toggleAttribute('aria-current', false);
  const cur = $(`.nav button[data-view="${S.view}"]`); if (cur) cur.setAttribute('aria-current', 'page');
  for (const v of ['board', 'game', 'record', 'about']) $(`#view-${v}`).hidden = v !== S.view;
  render();
  if (dateChanged || !S.games.size) await refresh(true);
  if (S.view === 'game') openSelected();
  window.scrollTo(0, 0);
}

async function openSelected() {
  const g = S.games.get(S.sel);
  if (!g) return;
  const jobs = [];
  if (!g.timeline || (g.state === 'in' && Date.now() - g.timelineAt > 60000)) jobs.push(loadTimeline(g));
  if (!g.pre || (g.state === 'in' && isToday())) jobs.push(loadOdds(g));
  if (!jobs.length) return;
  await Promise.all(jobs.map((p) => p.catch(() => {})));
  if (S.view === 'game' && S.sel === g.id) renderGame();
}

/* ---------- board ---------- */
/** Book against fair at every reading of a game: each reading's gap, and the three-minute average the signal is judged on. */
function series(g, k = 'total') {
  const key = `${g.id}:${k}`;
  if (S.memo.has(key)) return S.memo.get(key);
  const out = tracked(g).map((row) => { const m = row.markets[k]; return { t: row.t, gap: m.edge, dev: m.dev, avgGap: m.avgEdge, avg: m.avgDev, sigma: m.sigma, book: m.line, fair: m.fair, over: m.over, off: row.lopsided }; });
  S.memo.set(key, out);
  return out;
}

/**
 * A market's readings up to the minute signals stop. Past it the fair number means little (fouling, the clock, and a book
 * that starts pricing overtime in a tied game), so the small charts and their summaries end there.
 */
const inWindow = (g, k = 'total') => series(g, k).filter((p) => p.t <= RULES.lastMinute);

/** True when no signal can fire in this game at all: the pregame spread is past the limit. */
const wideSpread = (g) => { const pre = preOf(g); return !!pre && Math.abs(pre[1]) >= RULES.blowoutSpread; };

/** What the rule would have logged where it is switched off (a wide spread or a big lead). Shown beside the record, never in it. */
function shadowOf(g) {
  const key = `${g.id}:shadow`;
  if (S.memo.has(key)) return S.memo.get(key);
  const pre = preOf(g);
  const out = pre && S.model ? S.model.signalsFor(pre, readingsAll(g), g.state === 'post' ? { away: g.away.pts, home: g.home.pts } : null, { yard: yard(), lopsided: true }) : [];
  S.memo.set(key, out);
  return out;
}

/** A signal from the recorder's ledger, in the shape the pages draw. */
const fromLedger = (s) => ({ market: s.mkt, side: s.side, at: s.ts, minute: s.t, score: s.score, line: s.line, fair: s.fair, edge: s.edge, dev: s.dev, sigma: s.sigma,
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
  const mine = () => (pre && S.model && Math.abs(pre[1]) < RULES.blowoutSpread ? S.model.signalsFor(pre, readingsAll(g), g.state === 'post' ? { away: g.away.pts, home: g.home.pts } : null, { yard: yard() }) : []);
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

/** What the three-minute average did, in a sentence: how often it went past the signal distance, and how far. */
function excursion(s, g) {
  const a = s.filter((p) => p.avg != null);
  if (!a.length) return s.length ? 'Not yet three minutes of line to average.' : 'No line recorded.';
  const far = a.filter((p) => Math.abs(p.avg) >= RULES.buyDev), out = far.length;
  // what was called in this game and how it came out, ahead of the description of the gap
  const calls = g ? signalsOf(g).filter((s) => s.market === 'total' && !s.own).map((s) => `${s.side.toLowerCase()} ${f1(s.line)}, ${s.fault ? 'not counted' : s.result === 'Pending' ? 'open' : s.result.toLowerCase()}`) : [];
  const called = calls.length ? `${calls.length === 1 ? 'Signal' : 'Signals'}: ${calls.join('; ')}. ` : '';
  const peak = a.reduce((b, p) => (Math.abs(p.avg) > Math.abs(b.avg) ? p : b), a[0]);
  if (g && wideSpread(g)) {
    const spread = `Signals are off in this game: the pregame spread was ${f1(Math.abs(preOf(g)[1]))}, and the rule stops at ${RULES.blowoutSpread}.`;
    return out ? `${spread} The average peaked at ${dev1(peak.avg)} deviations, or ${f1(Math.abs(peak.avgGap))} points.` : spread;
  }
  if (!out) return g && signalsOf(g).length ? `${called}A signal was logged here, under the rule in force that day.`.replace(/^(Signals?: .*\. )A signal was logged here, under/, '$1Logged under') : `Stayed inside ${RULES.buyDev} deviations.`;
  const off = far.filter((p) => p.off).length;
  const lead = off === out ? ` All with the lead at ${RULES.blowoutLead} or more, where signals are off.` : off ? ` ${off} with the lead at ${RULES.blowoutLead} or more, where signals are off.` : '';
  return `${called}Beyond ${RULES.buyDev} deviations on ${out} of ${a.length} readings. Peak ${dev1(peak.avg)}, or ${f1(Math.abs(peak.avgGap))} points.${lead}`;
}

/** One game as a small multiple. Returns the card and a function that draws its chart once the card is in the page. */
function trendCard(g, i) {
  const st = g.state === 'in' ? standing(g) : null, s = inWindow(g), now = s[s.length - 1] || null;
  const [text, cls] = word(g, st);
  const card = h('a', `tp${g.state === 'post' ? ' is-final' : ''}${i === S.cursor ? ' is-cursor' : ''}`);
  card.href = gameHash(g.id, st && st.best ? st.best.key : 'total');
  card.dataset.id = g.id;
  const head = h('span', 'tp-head'), teams = h('span', 'tp-teams'), side = h('span', 'tp-side');
  teams.append(teamLine(g.away, g.home, true), teamLine(g.home, g.away, true));
  side.append(h('span', '', clockText(g)), h('span', `c-status ${cls}`, text));
  head.append(teams, side);
  const plot = h('span', 'tp-plot'), nums = h('span', 'tp-nums');
  const num = (label, value, kind) => { const c = h('span'); c.append(document.createTextNode(`${label} `), h('b', kind, value)); return c; };
  nums.append(num('Book', now ? f1(now.book) : '–', 'book'), num('Fair', now ? f1(now.fair) : '–', 'fair'), num('Gap', now ? signed(now.gap) : '–', 'gap'), num('3-min average', now && now.avg != null ? dev1(now.avg) : '–', 'gap'));
  if (now && now.avg != null) nums.lastChild.append(' deviations');
  card.append(head, plot, nums, h('span', 'tp-say', excursion(s, g)));
  return [card, () => trendPanel(plot, { series: s.map((p) => ({ t: p.t, gap: p.dev, avg: p.avg, off: p.off })), threshold: RULES.buyDev, label: `${g.away.name} at ${g.home.name}`, signals: signalsOf(g).filter((x) => x.market === 'total') })];
}

const clockText = (g) => (g.state === 'post' ? 'Final' : g.detail.replace(' - ', ' ').replace('Halftime', 'Half'));

function teamLine(t, other, played) {
  const row = h('span', `tm${played && t.pts > other.pts ? ' is-ahead' : ''}`), nm = h('span', 'nm');
  nm.append(document.createTextNode(t.name));
  if (t.rank) nm.append(h('span', 'rk', String(t.rank)));
  row.append(nm, h('span', 'pt', played ? t.pts : ''));
  return row;
}

/** The deviation a game stands at: the three-minute average, or while a page just opened is still gathering one, the settling figure from shownDev. On a finished game, the last average. */
function devNow(g) {
  if (g.state !== 'in') { const s = series(g); for (let i = s.length - 1; i >= 0; i -= 1) if (s[i].avg != null) return s[i].avg; return null; }
  return shownDev(tracked(g), Date.now() / 1000, WATCH_OLD_SEC);
}
/** A game's side of fair right now, and how long its gap has stood past the mark: the run, or null. */
const standRun = (g, dev) => (g.state === 'in' && dev != null ? runOf(g, dev > 0 ? 'Over' : 'Under') : null);
const clockOf = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
/** Whether a signal in this game stands right now, which is what turns its row white on black. */
const signalOn = (g) => g.state === 'in' && signalsOf(g).some((x) => x.market === 'total' && onNow(g, x));

/**
 * Where a game stands, as something to act on. Live: the signal if one stands; how long the gap has held against the
 * two minutes it needs; or how far the average is from the mark. Finished: what the signal did, or how far out it got.
 * `frac` is the share of the way there, for the bar under the words; null where no bar belongs.
 */
function standingOf(g, st, dev, on, path) {
  const [text, cls] = word(g, st);
  if (g.state === 'post') {
    const sig = signalsOf(g).filter((x) => x.market === 'total' && !x.fault), last = sig[sig.length - 1];
    if (last) return { text: `${last.side} ${f1(last.line)}, ${last.result === 'Pending' ? 'open' : last.result.toLowerCase()}${sig.length > 1 ? `, ${sig.length} signals` : ''}`, cls: 'is-called', frac: null };
    const peak = path.reduce((m, p) => Math.max(m, p.avg), -Infinity); // the over side only: how close it came to a signal
    return { text: path.length ? `Peak ${signed(peak)}, no signal` : text, cls: '', frac: null };
  }
  if (on) { const sig = signalsOf(g).find((x) => x.market === 'total' && onNow(g, x)); return { text: `Signal: ${sig.side.toLowerCase()} ${f1(signalNow(sig, nowRow(g)).line)}`, cls: 'is-called', frac: 1 }; }
  if (cls !== 'is-live' && !(st && st.best && st.best.weight === 3)) return { text, cls, frac: null }; // outside the window, or no line to measure
  if (dev == null) return { text: 'Measuring', cls: 'is-live', frac: null };
  if (dev < 0) return { text: dev > -0.5 ? 'Level with fair, no call' : 'Book above fair, no call', cls: 'is-live', frac: null }; // overs only; the three-minute average decides, not the latest reading
  const run = standRun(g, dev), side = 'over', need = HOLD_SEC - HOLD_SLACK;
  if (run && run.sec < need) return { text: `Past the mark, held ${clockOf(run.sec)} of ${clockOf(HOLD_SEC)}`, cls: 'is-live is-hot', frac: run.sec / HOLD_SEC };
  if (run) return { text: `Past the mark ${clockOf(run.sec)}`, cls: 'is-live is-hot', frac: 1 };
  if (dev >= RULES.buyDev) return { text: 'At the mark, measuring', cls: 'is-live is-hot', frac: null }; // the page has not yet been open long enough for the full average
  const short = Math.max(0, RULES.buyDev - Math.abs(dev));
  return { text: `${short.toFixed(1)} from the mark`, cls: `is-live${Math.abs(dev) >= RULES.leanDev ? ' is-hot' : ''}`, frac: Math.min(1, Math.abs(dev) / RULES.buyDev) };
}

function standRow(g, i) {
  const st = g.state === 'in' ? standing(g) : null, s = series(g), now = s[s.length - 1] || null;
  const on = signalOn(g), dev = devNow(g);
  const row = h('a', `stand-row${g.state === 'post' ? ' is-final' : ''}${on ? ' is-signal' : ''}${i === S.cursor ? ' is-cursor' : ''}`);
  row.href = gameHash(g.id, st && st.best ? st.best.key : 'total');
  row.dataset.id = g.id;
  const game = h('span', 'c-game'); game.append(teamLine(g.away, g.home, true), teamLine(g.home, g.away, true));
  const path = s.filter((p) => p.avg != null), gaps = path.map((p) => p.avg);
  // The path of the three-minute average since the tip, beside where it stands now and the range it has covered.
  const spark = h('span', 'c-spark');
  spark.append(sparkline(path.map((p) => ({ t: p.t, v: p.avg })), { w: S.sparkW, threshold: RULES.buyDev, from: 0, to: Math.max(40, g.minute || 0), label: `${g.away.name} at ${g.home.name}: the three-minute average since the tip`, marks: signalsOf(g).filter((x) => x.market === 'total' && !x.fault).map((x) => x.minute) }));
  const plot = h('span', 'c-plot');
  plot.append(rangePlot({ gap: dev, lo: gaps.length ? Math.min(...gaps) : null, hi: gaps.length ? Math.max(...gaps) : null, signal: on, threshold: RULES.buyDev, span: 2 * RULES.buyDev, unit: ' deviations' }));
  const nums = h('span', 'c-nums');
  const num = (label, value, kind) => { const c = h('span', `c-num ${kind}`, value); c.dataset.l = label; return c; };
  const book = num('Book', now ? f1(now.book) : '–', 'book'), run = standRun(g, dev), pre = preOf(g), pace = paceOf(g);
  const paceCell = num('At pace', pace != null ? String(Math.round(pace)) : '–', 'pace');
  if (pace != null && pre) paceCell.title = `${Math.abs(Math.round(pace - pre[0]))} ${pace < pre[0] ? 'under' : 'over'} the pregame total if scoring keeps this rate`;
  // The square says how fresh the sportsbook's number is: filled for a live quote, open once it is more than 45 seconds old.
  if (g.state === 'in' && now) { const q = h('i', `q${g.live && Date.now() - g.live.at < QUOTE_LIVE_MS ? '' : ' d'}`); q.title = g.live && Date.now() - g.live.at < QUOTE_LIVE_MS ? 'Live quote' : 'Quote more than 45 seconds old'; book.prepend(q); }
  nums.append(num('Pregame', pre ? f1(pre[0]) : '–', 'pre'), paceCell, book, num('Fair', now ? f1(now.fair) : '–', 'fair'), num('Gap', now ? signed(now.gap) : '–', 'gap'), num('Dev', dev != null ? signed(dev) : '–', 'dev'), num('Held', run ? clockOf(run.sec) : '–', 'held'));
  const where = standingOf(g, st, dev, on, path), status = h('span', `c-status ${where.cls}`, where.text);
  if (where.frac != null) { const bar = h('i', 'prog'), fill = h('b'); fill.style.width = `${Math.round(100 * where.frac)}%`; bar.append(fill); status.append(bar); }
  row.append(game, h('span', 'c-clock', clockText(g)), spark, plot, nums, status);
  return row;
}
/** Where the total lands if scoring keeps the rate it has had so far: the points on the board over the share of a game's scoring that has usually come by this minute. null before minute 4, when it swings too far to read. */
function paceOf(g) {
  if (!g || g.state !== 'in' || !(g.minute >= 4) || !S.model) return null;
  const share = S.model.share(g.minute);
  return share > 0 ? (g.away.pts + g.home.pts) / share : null;
}
const QUOTE_LIVE_MS = 45000;
const HIST_FROM = 300; // readings on today's slate before its distribution is drawn
const PHONE_ROWS = 10; // games listed on a phone before "Show all"

/**
 * The board's order: closest to a signal first. A standing signal leads; then the games a signal can fire in; then the
 * ones it cannot (outside the window, a wide spread or lead); each from the highest deviation down, under
 * its own heading. Deviations keep their sign: overs only, so a book two deviations above fair is as far from a signal as
 * a game can be. A paused line or score feed is a matter of a minute or
 * two and the row says so; the game keeps its place, or the one closest to a signal would drop to the bottom and back.
 */
function nearnessOf(g) {
  const st = standing(g);
  return { on: signalOn(g), callable: !!(st && st.eligible), dev: devNow(g) };
}
/** The heading a row belongs under. */
const HEADS = { can: 'Eligible, closest to a signal first', cannot: 'Not eligible, highest deviation first', done: 'Finished, signals first' };
const headOf = (g) => (g.state !== 'in' ? 'done' : canSignal(nearnessOf(g)) ? 'can' : 'cannot');
/** Rows with a heading where one group ends and the next begins. Only in the board's own order, and only when live games are listed. */
function withHeads(rows, els) {
  if (S.sort.key !== 'near' || !rows.some((g) => g.state === 'in')) return els;
  const out = []; let last = null;
  els.forEach((el, i) => { const k = headOf(rows[i]); if (k !== last) out.push(h('h3', 'stand-group', HEADS[k])); last = k; out.push(el); });
  return out;
}
const byNearness = (list) => list.map((g) => ({ g, n: nearnessOf(g) })).sort((a, b) => nearer(a.n, b.n)).map((x) => x.g);

/** Which games each filter keeps. Eligible: a signal could fire there now, or could have on a finished slate. Signals: one was logged. */
const FILTERS = {
  all: () => true,
  eligible: (g) => (g.state === 'in' ? !!(standing(g) || {}).eligible : !wideSpread(g) && series(g).some((p) => !p.off && p.t >= RULES.firstMinute && p.t <= RULES.lastMinute)),
  signals: (g) => signalsOf(g).some((x) => x.market === 'total' && !x.fault),
};

/** The rows of the board, in order: live games with a line, closest to a signal first, then finished games whose line was recorded. */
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
 * that is not one; and the games on watch, a deviation and a half or more from fair.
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

/** Under the headline: the numbers of the game it names, as one link to that game. Nothing when no live game leads. */
function renderLeadNums(out) {
  const lead = out.on[0] || (out.near && out.near.dev >= 1 ? out.near : null), a = $('#lead-nums'), g = lead && S.games.get(lead.id);
  a.hidden = !g;
  if (!g) return;
  const s = series(g), now = s[s.length - 1], dev = devNow(g), run = standRun(g, dev);
  const cell = (label, value) => { const c = h('span', 'ln'); c.append(h('b', '', value), h('small', '', label)); return c; };
  a.href = gameHash(g.id, 'total');
  a.replaceChildren(cell('Sportsbook now', now ? f1(now.book) : '–'), cell('Fair', now ? f1(now.fair) : '–'), cell('Gap, points', now ? signed(now.gap) : '–'), cell('Deviations', dev == null ? '–' : signed(dev)),
    cell(run ? 'Held past the mark' : 'From the mark', run ? clockOf(run.sec) : dev == null ? '–' : Math.max(0, RULES.buyDev - Math.abs(dev)).toFixed(1)), cell(clockText(g), `${g.away.pts}–${g.home.pts}`), h('span', 'ln-go', 'Open the game'));
}

/**
 * The first two figures of the strip are the ones to act on. With games live: how many signals stand, and how many
 * games are close to one, each naming its leading game and opening it. Before the first tip: when it is. On a finished
 * or past slate: what was logged and how it went.
 */
function renderAction(all, out, ahead, sig) {
  const live = all.some((g) => g.state === 'in') && isToday(), now = $('#fig-now'), close = $('#fig-close');
  const set = (a, label, value, text, href) => { a.textContent = value; a.setAttribute('href', href); label.textContent = text; };
  const more = (n) => (n > 1 ? `, and ${n - 1} more` : ''), board = `#/board/${S.date}`;
  $('#fig-now-cell').classList.toggle('is-on', live && out.on.length > 0);
  $('#fig-now-cell').classList.toggle('is-time', !live && ahead.length > 0 && (isToday() || !all.some((g) => g.state === 'post')));
  $('#fig-close-cell').classList.toggle('is-near', live && out.close.length > 0);
  if (live) {
    set(now, $('#fig-now-l'), String(out.on.length), out.on.length ? `${out.on.length === 1 ? 'Signal' : 'Signals'} now: ${out.on[0].call}, ${out.on[0].name}${more(out.on.length)}` : 'Signals now', out.on.length ? gameHash(out.on[0].id, 'total') : board);
    set(close, $('#fig-close-l'), String(out.close.length), out.close.length ? `Close to a signal: ${out.close[0].name}, ${out.close[0].dev.toFixed(1)} toward the ${out.close[0].side}${more(out.close.length)}` : out.near ? `Close to a signal. Nearest: ${out.near.name}, ${out.near.dev.toFixed(1)}` : 'Close to a signal', out.close.length ? gameHash(out.close[0].id, 'total') : board);
  } else if (ahead.length && (isToday() || !all.some((g) => g.state === 'post'))) {
    set(now, $('#fig-now-l'), timeLabel(ahead[0].start), `Next tip: ${ahead[0].away.name} at ${ahead[0].home.name}`, board);
    set(close, $('#fig-close-l'), String(ahead.length), `${ahead.length === 1 ? 'Game' : 'Games'} still to tip`, board);
  } else {
    const won = sig.filter((x) => x.result === 'Won').length, lost = sig.filter((x) => x.result === 'Lost').length;
    set(now, $('#fig-now-l'), String(sig.length), `${sig.length === 1 ? 'Signal' : 'Signals'} logged on this slate`, board);
    set(close, $('#fig-close-l'), won + lost ? `${won}–${lost}` : '–', 'Won–lost on this slate', board);
  }
}

/** The slate in one finding: how far the book ran from fair, which way it missed, and whether anything held. */
function renderLead(all) {
  const gaps = [], devs = [];
  let signals = 0, measured = 0;
  for (const g of all) {
    const s = series(g).filter((p) => p.t >= RULES.measureFrom && p.t <= RULES.measureTo && !p.off); // only where a signal can fire
    if (!s.length) continue;
    measured += 1;
    for (const p of s) { gaps.push(p.gap); if (p.avg != null) devs.push(p.avg); }
    signals += signalsOf(g).filter((x) => !x.fault && !x.own).length;
  }
  const st = { ...gapStats(devs, RULES.buyDev), abs: gapStats(gaps).abs }, live = all.filter((g) => g.state === 'in').length, ahead = all.filter((g) => g.state === 'pre').sort((a, b) => new Date(a.start) - new Date(b.start));
  // The headline says what there is to act on; js/words.js holds the wording for every state of a slate.
  const sig = all.flatMap((g) => signalsOf(g)).filter((x) => !x.fault && !x.own), count = (r) => sig.filter((x) => x.result === r).length; // a signal logged on a stalled feed, or seen by this page alone, is listed and not counted
  // The record leads the page: what has been logged and graded, in the three figures a newcomer would ask for first.
  const rec = recordOf(S.ledger, RULES.liveSince), graded = rec.won + rec.lost > 0;
  const out = standout(all);
  renderLeadNums(out);
  $('#proof').hidden = !graded && !all.length; $('#record-link').hidden = !graded;
  renderAction(all, out, ahead, sig);
  if (graded) {
    const rows = counted(), tot = statsOf(rows);
    $('#fig-rec').textContent = `${tot.won}–${tot.lost}`;
    $('#fig-units').textContent = signed(tot.units); $('#fig-units-n').textContent = `, ${signed(tot.units)} units`;
    $('#fig-ret').textContent = `${tot.ret >= 0 ? '+' : '−'}${Math.abs(100 * tot.ret).toFixed(1)}%`;
    $('#fig-win').textContent = pct1(tot.win); $('#fig-be').textContent = pct1(tot.be);
    $('#fig-dd').textContent = tot.dd ? `−${Math.abs(tot.dd).toFixed(1)}` : '0.0';
    $('#fig-late').textContent = rec.late.won + rec.late.lost ? `${rec.late.won}–${rec.late.lost}` : '–';
    $('#fig-since').textContent = monthDay(RULES.liveSince);
    $('#proof-note').textContent = 'Every figure counts each signal once, at the sportsbook price quoted when it was logged.';
  }
  $('#proof-note').hidden = !graded;
  renderRuleLine($('#rule-line'), S.date);
  const { head, sub } = boardWords({
    loaded: !!S.scoresAt, today: isToday(), weekday: new Date(toUTC(S.date)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
    games: all.length, live, measured: all.filter((g) => g.state === 'in' && series(g).length).length, ahead: ahead.length, nextTip: ahead.length ? timeLabel(ahead[0].start) : '', anyFinal: all.some((g) => g.state === 'post'),
    readings: st.n, apart: st.abs || 0, firstMinute: RULES.firstMinute, afterFact: S.date < RULES.liveSince, record: graded,
    buy: RULES.buyDev, lean: RULES.leanDev, holdMin: HOLD_SEC / 60, on: out.on, near: out.near,
    signals: { n: sig.length, open: count('Pending'), won: count('Won'), lost: count('Lost'), pushed: count('Push') },
  });
  // While games with a line are live the board leads: one compact strip above it, everything else below.
  $('#view-board').classList.toggle('live-first', isToday() && all.some((g) => g.state === 'in' && series(g).length));
  $('#view-board').classList.toggle('no-lines', !st.n); // before any line is recorded the schedule leads and the empty figures step aside
  $('#lead-head').textContent = head;
  $('#lead-sub').textContent = sub; $('#lead-sub').hidden = !sub;
  // How close the two numbers ran on this slate sits with the distribution it describes.
  $('#hist-panel').hidden = isToday() && st.n < HIST_FROM; // a few dozen readings draw a chart that says nothing
  $('#hist-figs').hidden = !st.n;
  if (st.n) $('#hist-figs').textContent = `Sportsbook and fair ${isToday() ? 'have been' : 'were'} ${st.abs.toFixed(1)} points apart on average. The book sat ${RULES.buyDev} deviations or more below fair on ${st.low.toFixed(1)}% of readings and that far above it on ${st.high.toFixed(1)}%, with ${plural(signals, 'signal')} logged.`;
  const y = yard();
  $('#sigma-note').textContent = `The bold line is the three-minute rolling average of fair minus book, and the signal is judged on it. One deviation is ${y.total.toFixed(1)} points, the usual spread of that average. A signal needs ${RULES.buyDev}, about ${(RULES.buyDev * y.total).toFixed(1)} points, at a price the chance clears.${y.readings ? ` Measured on ${y.readings} readings through ${dayLabel(y.through)}.` : ''} Each small chart ends at minute ${RULES.lastMinute}, where signals stop.`;
  $('#hist-title').textContent = st.n > 1 ? `All ${st.n.toLocaleString('en-US')} readings` : 'All readings';
  $('#hist-note').textContent = st.n ? `The three-minute average at every reading between minute ${RULES.measureFrom} and minute ${RULES.measureTo}, across ${plural(measured, 'game')}. Lopsided spots are left out, because signals are off there.` : 'The distribution fills in as lines are recorded.';
  return devs;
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
function drawRecord(host, read, steps, rest) {
  recordChart(host, steps, { dayLabel: (d) => dayLabel(d).split(', ').pop(), marks: ruleMarks(steps), onPick: (x, i) => { read.textContent = x ? `${x.text}, ${x.pay >= 0 ? '+' : '−'}${Math.abs(x.pay).toFixed(2)}. Running balance ${signed(x.all)} after ${plural(i, 'signal')}.` : rest; } });
  read.textContent = rest;
}
const RECORD_KEY = 'Filled dots won, open dots lost. Solid lines mark a change of rule, dotted lines a new slate. Point at a dot, or tap it, for the signal behind it.';

const sinceLabel = () => new Date(toUTC(RULES.liveSince)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Drawn last, once the layout around it has settled, so the chart is built at the width it will be shown at. */
function renderHistogram(gaps) {
  const host = $('#hist'), key = `${S.date}:${gaps.length}:${host.clientWidth}`;
  if (!gaps.length) { host.replaceChildren(); S.histKey = null; return; }
  if (S.histKey === key) return;
  histogram(host, gaps, { threshold: RULES.buyDev, span: 2 * RULES.buyDev, bin: 0.25 });
  S.histKey = key;
}

const MARKETS = RULES.markets; // the markets that can signal, and so the only ones the pages follow
const DONE_SHOWN = 8, FEED_SHOWN = 6, GAME_FEED_SHOWN = 3, LEDGER_SHOWN = 20, UNITS_FROM = 10; // the units chart waits for ten settled signals
const WATCH_FROM = 1, WATCH_SHOWN = 6, WATCH_OLD_SEC = 600, NEXT_SHOWN = 6; // the watch list starts a deviation out and takes a reading up to ten minutes old
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The latest reading of a live game with a fresh line, or null. An open signal is checked against it. */
function nowRow(g) {
  if (g.state !== 'in' || g.period > 2 || !g.live || Date.now() - g.live.at >= RULES.staleMs) return null;
  const rows = tracked(g), row = rows[rows.length - 1];
  return row && Math.abs(row.t - g.minute) < 1.5 ? row : null;
}

const NEW_SEC = 180; // a signal reads "New" for this long after it fires
// An over logged this many deviations out or more is marked Strong. The larger the gap, the better the overs have done;
// unders show no such grading, so they are never marked. A label and nothing else: it changes no signal. Set on
// December 4, 2026 from the results to that date, so it is judged on what follows (the recorder tracks it as over-strong).
const STRONG_DEV = 2.5;
// The alert tier, from December 11, 2026: a phone is alerted only when the rule's test is met at ALERT_DEV deviations
// (recorder/record.py ALERT_DEV, alert_rows). The recorder keeps those rows and their test in tier.json.
const ALERT_DEV = 2.5, ALERT_RUNGS = [-1, 0, 1, 2];
const alertTag = () => { const tag = h('span', 'tag', 'Alert sent'); tag.title = `The gap reached ${ALERT_DEV} deviations and held: this one went to phones`; return tag; };
const tierRows = () => (S.tier && Array.isArray(S.tier.rows) ? S.tier.rows : []);
const isAlert = (s, g) => s.side === 'Over' && tierRows().some((r) => r.date === (s.date || S.date) && String(r.game) === String(g ? g.id : s.game));
/** What the over is worth in cents at the line showing and the totals around it, from the fair value now. */
function worthWords(m, line) {
  const rungs = ALERT_RUNGS.map((d) => [line + d, S.model.worth(m, line + d)]).filter(([, c]) => c != null && c >= 1 && c <= 99);
  return rungs.length ? ` Worth up to ${rungs.map(([l, c]) => `${c}¢ at ${f1(l)}`).join(', ')}, before fees.` : '';
}
const openFirst = (a, b) => (a.s.result === 'Pending' ? 0 : 1) - (b.s.result === 'Pending' ? 0 : 1) || b.s.at - a.s.at;

/**
 * One signal as a row: its result, what was bought and where, and how it ended. While it is open in a live game the
 * row also says whether the bet can still be made on the line showing now. withGame names the matchup (the board's list).
 */
function signalRow(g, s, withGame) {
  const b = h('button'); b.type = 'button';
  const name = s.market === 'total' ? 'Game total' : `${(s.market === 'away' ? g.away : g.home).name} total`;
  const open = s.result === 'Pending', live = open && g.state === 'in' && isToday(), age = Date.now() / 1000 - s.at;
  const ago = live ? agoWords(age) : '';
  const who = h('span', 'who');
  who.append(h('span', '', `${name}, ${s.side.toLowerCase()} ${f1(s.line)}${s.price == null || s.priced === 'assumed' ? '' : ` at ${s.price > 0 ? '+' : '−'}${Math.abs(Math.round(s.price))}`}`),
    h('span', 'feed-sub', `${withGame ? `${g.away.name} at ${g.home.name}, ` : ''}${clockLabel(s.minute)}${withGame ? '' : `, score ${s.score}`}${ago ? `, ${ago}` : ''}`));
  if (isAlert(s, g) && !s.fault) who.firstChild.append(' ', alertTag());
  if (live) {
    const now = signalNow(s, nowRow(g)), w = signalWords(now, { lastMinute: RULES.lastMinute, lead: RULES.blowoutLead });
    const lasted = now.state === 'gone' ? lastedSec(s, tracked(g)) : null; // how long the bet was there to make
    who.append(h('span', `feed-now${w.on ? ' is-on' : ''}`, lasted == null ? w.text : `${w.text} ${lastedWords(lasted)}`));
  }
  if (s.fault) who.append(h('span', 'feed-now', 'Logged while the score feed was stalled. Not counted in the record.'));
  if (s.own) who.append(h('span', 'feed-now', ownNote(s)));
  { const after = lineAfter(g, s); if (after) who.append(h('span', 'feed-sub', after)); }
  const cb = live && s.market === 'total' ? cbQuote(g, standing(g)) : null;
  if (cb && cb[s.side]) who.append(h('span', `feed-now cb-now${cb[s.side].edge >= (CB.cfg.margin || 0.05) ? ' is-on' : ''}`, quoteWords(s.side, cb[s.side])));
  const res = !open ? s.result : live && age < NEW_SEC ? 'New' : 'Open';
  b.append(h('span', `when ${s.fault || s.own ? '' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : open ? 'is-open' : ''}`, res), who, h('span', 'what', s.final == null ? `fair ${f1(s.fair)}` : `final ${s.final}`));
  b.addEventListener('click', () => go(gameHash(g.id, 'total')));
  const bet = live && s.market === 'total' ? betRow(g, s) : null;
  return bet ? [b, bet] : [b];
}

/**
 * The bet button under an open signal: one tap to the exact bet at the venue this reader has chosen. At the sportsbook it
 * shows only while the signal still passes on the quote showing, with the line and price of that quote and the worst
 * line still worth taking. At a prediction market it names the best contract on the signal's side when one clears its
 * price and fees, and otherwise links to the game's market without a call.
 */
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

// A signal is logged, and put forward as a bet, once its gap has held: the three-minute average two deviations out, on one
// side, at every reading for RULES.holdSec seconds (js/model.js). The board counts the same run for itself, to say how long
// a gap has stood and to keep a signal whose gap has since slipped out of Bet now.
const HOLD_SEC = RULES.holdSec, HOLD_SLACK = RULES.holdSlackSec, RUN_BREAK = RULES.runBreakSec, RUN_OLD_SEC = 300;
/**
 * How long the three-minute average has stood two deviations out on one side without a break, up to the newest reading,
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
 * A signal that can be bet now, as the bet itself: the side, line and price on the quote showing, where the game stands,
 * and where the signal was logged.
 */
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
  const mine = MY.find((b) => betKey(b) === `${S.date}|${g.id}`), d = betDefault(g), over = g.state === 'post', box = $('#my-bet');
  if (box.dataset.game !== `${S.date}|${g.id}`) { box.dataset.game = `${S.date}|${g.id}`; $('#bet-form').hidden = true; }
  box.hidden = !mine && (!d || over); // a finished game takes no new entries: a list written with the result in view is worth nothing
  if (box.hidden) return;
  $('#bet-take').hidden = !!mine; $('#bet-edit').hidden = !mine || over; $('#bet-drop').hidden = !mine;
  if (mine) { const r = resultOf(mine); $('#bet-say').textContent = `You took over ${f1(mine.line)} at ${priceText(mine.price)}${r === 'Open' ? '' : `, ${r === 'Push' ? 'pushed' : r.toLowerCase()}`}.${betNote}`; } else {
    $('#bet-take').textContent = 'I took it'; $('#bet-say').textContent = `Over ${f1(d.line)}${d.odds == null ? '' : ` at ${priceText({ kind: 'odds', v: Math.round(d.odds) })}`}`;
  }
}
/**
 * The second scorecard: whether the sportsbook's own line came toward the signals. The average move ten minutes on, with
 * the range it could be by chance (two standard errors), and the same measured from the line a minute after the signal.
 */
function renderMoves() {
  const x = moveStats((S.moves && S.moves.rows) || [], RULES.oversSince), one = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
  $('#moves-block').hidden = !x;
  if (!x) return;
  $('#m-avg').textContent = `${one(x.all.avg)} pts`; $('#m-up').textContent = `${x.up}–${x.down}`; $('#m-late').textContent = x.late ? `${one(x.late.avg)} pts` : '–';
  $('#m-note').textContent = `Since ${monthDay(RULES.oversSince)}, ${x.all.n} signals. A signal says the sportsbook’s total is too low; if that is right, the sportsbook’s own line should rise, whatever the final score does. The true average is likely between ${one(x.all.avg - 2 * x.all.se)} and ${one(x.all.avg + 2 * x.all.se)}. In games with almost no gap the line moved −0.1 over the same ten minutes (5,837 readings to December 20).${x.first && x.later ? ` First-half signals ${one(x.first.avg)}, later ones ${one(x.later.avg)}.` : ''} A line that rises is not a bet that wins.`;
}
/** Where the sportsbook's line stood ten minutes after a signal, as a sentence, from the readings in hand. */
function lineAfter(g, s) {
  if (s.market !== 'total' || s.side !== 'Over') return '';
  const r = readingsOf(g).find((x) => x[0] - s.at >= 600 && x[0] - s.at <= 690);
  if (!r) return '';
  const d = r[4] - s.line;
  return `Ten minutes later the line was ${f1(r[4])}, ${d === 0 ? 'unchanged' : `${f1(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'}`}.`;
}
/** The reader's own record, beside what the same signals did as logged. */
function renderBets() {
  const finals = new Map(S.ledger.filter((x) => x.final != null && x.mkt === 'total').map((x) => [`${x.date}|${x.game}`, x.final])), settled = settleBets(MY, finals);
  if (settled !== MY) keepBets(settled);
  $('#bets-block').hidden = !MY.length;
  if (!MY.length) return;
  const st = betStats(MY), keys = new Set(MY.filter((b) => b.final != null).map(betKey)), site = statsOf(counted().filter((x) => keys.has(`${x.date}|${x.game}`)));
  $('#b-all').textContent = st.won + st.lost ? `${st.won}–${st.lost}` : '–'; $('#b-units').textContent = st.won + st.lost ? signed(st.units) : '–';
  $('#b-site').textContent = site.won + site.lost ? `${site.won}–${site.lost}, ${signed(site.units)}` : '–';
  $('#b-rows').replaceChildren(...[...MY].reverse().slice(0, 40).map((b) => {
    const r = resultOf(b), e = h('button'); e.type = 'button';
    e.append(h('span', `when ${r === 'Won' ? 'won' : r === 'Lost' ? 'lost' : 'is-open'}`, r), h('span', 'call', `Over ${f1(b.line)} at ${priceText(b.price)}`), h('span', 'game', `${b.matchup}, ${monthDay(b.date)}`), h('span', 'what', b.final == null ? '' : `final ${b.final}`));
    e.addEventListener('click', () => go(gameHash(b.game, 'total', b.date)));
    return e;
  }));
}

function nowSignalRow(g, s) {
  const b = h('button'); b.type = 'button';
  const now = signalNow(s, nowRow(g)), who = h('span', 'who'), run = runOf(g, s.side), odds = (p) => `${p > 0 ? '+' : '−'}${Math.abs(Math.round(p))}`;
  const logged = s.price == null || s.priced === 'assumed' ? '' : ` at ${odds(s.price)}`, latest = h('span', 'latest feed-sub');
  latest.append('Latest quote ', h('b', '', `${s.side} ${f1(now.line)}${now.quoted ? ` at ${odds(now.price)}` : ''}`),
    ` ${clockText(g)}, ${g.away.pts}–${g.home.pts}. Fair ${f1(nowRow(g).markets.total.fair)}. The gap has held ${plural(Math.floor(run.sec / 60), 'minute')} at ${run.dev.toFixed(1)} deviations and still passes the rule.`, h('span', 'slip', slipWords(g, s, now) + (now.line == null ? '' : worthWords(nowRow(g).markets.total, now.line))));
  who.append(h('span', 'as-logged', `Signal as logged, ${timeLabel(s.at * 1000)}`),
    h('span', 'bet-call', `${s.side} ${f1(s.line)}${logged}`),
    h('span', 'feed-sub', `${g.away.name} at ${g.home.name}, at ${clockLabel(s.minute)} of the game. Fair was ${f1(s.fair)}${s.dev == null ? '' : `, ${Math.abs(s.dev).toFixed(1)} deviations away`}.`),
    h('span', 'feed-sub', s.own ? ownNote(s) : 'The record counts this quote and no other.'), latest);
  if (isAlert(s, g)) who.children[1].append(' ', alertTag());
  b.append(who);
  b.addEventListener('click', () => go(gameHash(g.id, 'total')));
  const bet = s.market === 'total' ? betRow(g, s) || h('div', 'bet-row') : null;
  if (bet && !s.own) { const mine = MY.find((x) => betKey(x) === `${S.date}|${g.id}`), t = h('button', 'bet', mine ? `You took ${f1(mine.line)} at ${priceText(mine.price)}` : 'I took it'); t.type = 'button'; t.addEventListener('click', () => { if (!mine) takeBet(g); go(gameHash(g.id, 'total')); }); bet.append(t); }
  return bet ? [b, bet] : [b];
}

/** A signal as one line of the slate's log: result, the call, the game, and how it stands or ended. */
function logRow(g, s) {
  const b = h('button'); b.type = 'button';
  const open = s.result === 'Pending', live = open && g.state === 'in' && isToday();
  let how = s.final == null ? 'waiting on the final' : `final ${s.final}`;
  if (live) {
    const now = signalNow(s, nowRow(g));
    how = now.state === 'gone' ? 'edge gone' : now.state === 'none' ? 'no live line' : now.state === 'off' ? (now.why === 'late' ? `past minute ${RULES.lastMinute}` : now.why === 'stalled' ? 'score feed stalled' : `lead of ${RULES.blowoutLead} or more`) : 'still on';
    if (now.state === 'on') { const run = runOf(g, s.side); how = !run ? 'gap under 2 now' : run.sec < HOLD_SEC - HOLD_SLACK ? `building, ${Math.floor(run.sec / 60)} of ${HOLD_SEC / 60} min` : 'still on'; }
  }
  if (s.own) how = `${how}, this page only`;
  if (s.fault) how = open ? 'stalled feed, not counted' : `${s.result.toLowerCase()}, not counted`; // logged on a stalled score feed, before the rule stopped judging such readings
  const price = s.price == null || s.priced === 'assumed' ? '' : ` at ${s.price > 0 ? '+' : '−'}${Math.abs(Math.round(s.price))}`;
  b.append(h('span', `when ${s.fault ? '' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : open ? 'is-open' : ''}`, open ? 'Open' : s.fault ? 'Stalled' : s.result),
    h('span', 'call', `${s.side} ${f1(s.line)}${price}`), h('span', 'game', `${g.away.name} at ${g.home.name}, ${clockLabel(s.minute)}`), h('span', 'what', how));
  if (isAlert(s, g) && !s.fault) b.children[1].append(' ', alertTag());
  b.addEventListener('click', () => go(gameHash(g.id, 'total')));
  return b;
}

/**
 * The slate's signals. While games are live, the ones that can still be bet stand alone under "Bet now"; every other
 * signal, open or settled, is a line in the log below, so nothing that cannot be acted on takes up the first screen.
 */
function renderFeed(all) {
  const rows = [];
  for (const g of all) for (const s of signalsOf(g)) rows.push({ g, s });
  rows.sort(openFirst);
  const liveDay = isToday() && all.some((g) => g.state === 'in');
  const now = rows.filter(({ g, s }) => onNow(g, s)), rest = rows.filter(({ g, s }) => !onNow(g, s)), waiting = rest.filter((r) => r.s.result === 'Pending').length;
  $('#desk').hidden = !rest.length;
  $('#desk').classList.toggle('is-past', !liveDay); // a finished or coming slate has only its log
  $('#feed-block').hidden = !liveDay || !now.length; $('#watch-block').hidden = true; // the board's table is sorted by closeness to a signal, so it is the watch list // the headline already says when nothing can be bet
  $('#desk').classList.toggle('no-now', liveDay && !now.length);
  $('#feed').hidden = !now.length;
  $('#view-board').classList.toggle('has-signal', liveDay && now.length > 0);
  $('#feed').replaceChildren(...now.flatMap(({ g, s }) => nowSignalRow(g, s)));
  $('#feed-h').textContent = now.length > 1 ? `${now.length} signals standing` : 'Signal standing';
  $('#feed-note').hidden = true;
  $('#feed-note').textContent = `Nothing to bet right now.${waiting ? ` ${waiting === 1 ? 'One open signal is' : `${waiting} open signals are`} past betting and waiting on a result, in the list below.` : ''}`;
  $('#settled-block').hidden = !rest.length;
  if (!rest.length) { $('#settled').replaceChildren(); return; }
  $('#settled-h').textContent = liveDay ? 'Logged today' : 'Signals, newest first'; // the headline carries the count and the record
  const shown = S.allFeed ? rest : rest.slice(0, Math.max(FEED_SHOWN, waiting));
  $('#settled').replaceChildren(...shown.map(({ g, s }) => logRow(g, s)));
  const moreBtn = $('#feed-more');
  moreBtn.hidden = shown.length === rest.length;
  moreBtn.textContent = `Show all ${rest.length} signals`;
}

/**
 * Live games nearest a signal, closest first, so a person has a head start on the ones worth watching. A game whose
 * signal on that side is already open is in the list above; one whose clock has stood still is left out, because its
 * fair number is not following the game.
 */
function renderWatch(all) {
  const rows = [], nowSec = Date.now() / 1000;
  let inPlay = 0, measured = 0;
  if (isToday()) for (const g of all) {
    const st = g.state === 'in' ? standing(g) : null;
    if (!st || !st.fresh || !st.eligible) continue;
    inPlay += 1;
    // The average on the newest reading that has one. A page just opened has the recorder's readings, which run a few
    // minutes behind, so the row says how old its reading is until this page has three minutes of its own.
    const track = tracked(g);
    let ref = null;
    for (let i = track.length - 1; i >= 0 && nowSec - track[i].ts <= WATCH_OLD_SEC; i -= 1) if (track[i].eligible && track[i].markets.total.avgDev != null) { ref = track[i]; break; }
    if (!ref) continue;
    measured += 1;
    const m = ref.markets.total, side = m.avgDev > 0 ? 'Over' : 'Under';
    if (m.avgDev < WATCH_FROM || st.stalled || signalsOf(g).some((s) => s.market === 'total' && s.side === side && onNow(g, s))) continue; // a bet now is in the list beside this one
    rows.push({ g, m, age: nowSec - ref.ts, run: runOf(g, side) });
  }
  rows.sort((a, b) => Math.abs(b.m.avgDev) - Math.abs(a.m.avgDev));
  $('#watch').hidden = !rows.length;
  $('#watch').replaceChildren(...rows.slice(0, WATCH_SHOWN).map(({ g, m, age, run }) => {
    const b = h('button'); b.type = 'button';
    const w = watchWords({ dev: m.avgDev, lean: RULES.leanDev, book: m.line, fair: m.fair, buy: RULES.buyDev, run: run ? run.sec : null, hold: HOLD_SEC - HOLD_SLACK }), tone = m.avgDev > 0 ? 'is-over' : 'is-under';
    const who = h('span', 'who'), what = h('span', 'what'), meter = h('span', 'meter'), fill = h('i', tone);
    who.append(h('span', '', `${g.away.name} at ${g.home.name}, ${clockText(g)}, ${g.away.pts}–${g.home.pts}${age >= 90 ? `, as of ${Math.round(age / 60)} min ago` : ''}`), h('span', `feed-now${w.on ? ' is-on' : ''}`, w.text));
    fill.style.width = `${Math.min(100, Math.round((Math.abs(m.avgDev) / RULES.buyDev) * 100))}%`;
    meter.append(fill); meter.setAttribute('aria-hidden', 'true');
    what.append(meter, document.createTextNode(`of ${RULES.buyDev}`));
    b.append(h('span', `when ${tone}`, signed(m.avgDev)), who, what);
    b.addEventListener('click', () => go(gameHash(g.id, 'total')));
    return b;
  }));
  const held = ` A signal is logged, and moves to Bet now, once its gap has held ${HOLD_SEC / 60} minutes.`;
  $('#watch-note').textContent = (rows.length ? `The three-minute average in deviations, and how far it is toward the ${RULES.buyDev} a signal needs. From ${RULES.leanDev} a game is on watch.`
    : !inPlay ? 'No live game with a line is inside the signal window right now.'
      : !measured ? 'The averages are still forming. They need about three minutes of readings.'
      : `Nothing is within one deviation of a signal across ${plural(measured, 'live game')} with a line in the window.`) + held;
}

function renderBoard() {
  $('#day').textContent = dayLabel(S.date);
  $('#today').hidden = isToday(); // already there
  $('#only').setAttribute('aria-pressed', String(S.only));
  const all = [...S.games.values()], nLive = all.filter((g) => g.state === 'in').length, every = standGames(), rows = boardRows();
  for (const b of document.querySelectorAll('#filter button')) { const k = b.dataset.filter; b.setAttribute('aria-pressed', String(k === S.filter)); b.textContent = `${k === 'all' ? 'All' : k === 'eligible' ? 'Eligible' : 'Signals'} ${every.filter(FILTERS[k]).length}`; }
  $('#filter').hidden = !every.length;
  $('#board-h').textContent = isToday() ? 'Live board' : 'The slate, game by game';
  for (const b of document.querySelectorAll('#stand-head .th')) { const k = b.dataset.sort; if (k === S.sort.key && k !== 'near') b.setAttribute('aria-sort', S.sort.dir > 0 ? 'ascending' : 'descending'); else b.removeAttribute('aria-sort'); b.classList.toggle('is-sort', k === S.sort.key); }

  const gaps = renderLead(all);
  const trend = S.mode === 'trend';
  for (const b of document.querySelectorAll('#mode button')) b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode));
  $('#trend-key').hidden = !trend || !rows.length; $('#table-key').hidden = trend || !rows.length; $('#table-how').hidden = trend || !rows.length;
  $('#wall').hidden = !trend || !rows.length; $('#stand').hidden = trend || !rows.length;
  // A finished slate is sixty charts long. Live games always draw; finished ones show the first few until asked.
  const liveRows = rows.filter((g) => g.state === 'in'), doneRows = rows.filter((g) => g.state !== 'in');
  const shown = trend && !S.allDone ? liveRows.concat(doneRows.slice(0, DONE_SHOWN)) : rows;
  const more = $('#more-games');
  more.hidden = !trend || shown.length === rows.length;
  more.textContent = `Show all ${doneRows.length} finished games`;
  renderFeed(all);
  renderWatch(all);
  if (trend) {
    const cards = shown.map(trendCard);
    $('#wall').replaceChildren(...withHeads(shown, cards.map((c) => c[0])));
    for (const c of cards) c[1]();
    $('#stand-rows').replaceChildren();
  } else {
    const trendHead = document.querySelector('#stand-head > span'); // the row trend is drawn to the width its column has, once the table is showing
    S.sparkW = trendHead && trendHead.clientWidth > 60 ? trendHead.clientWidth : window.innerWidth <= 860 ? 104 : 150;
    // On a phone a slate is many screens of cards. The list is already in order of closeness to a signal, so it shows
    // every game with a signal or near one and enough others to make ten, and the rest on request.
    const narrow = window.innerWidth <= 860, matters = (g) => signalOn(g) || signalsOf(g).some((x) => !x.own) || (g.state === 'in' && (devNow(g) || 0) >= RULES.buyDev / 2);
    const keep = narrow && !S.allRows && S.sort.key === 'near' ? Math.max(PHONE_ROWS, rows.filter(matters).length) : rows.length;
    $('#stand-rows').replaceChildren(...withHeads(rows, rows.slice(0, keep).map(standRow)));
    $('#more-rows').hidden = keep >= rows.length; $('#more-rows').textContent = `Show all ${rows.length} games`;
    $('#wall').replaceChildren();
  }
  const unlined = all.filter((g) => g.state === 'in' && !preOf(g)).length;
  $('#board-unlined').hidden = !unlined || S.filter !== 'all';
  $('#board-unlined').textContent = `${unlined} more in progress with no sportsbook line, so nothing to measure.`;
  const empty = $('#board-empty');
  empty.hidden = rows.length > 0;
  empty.textContent = !S.scoresAt ? 'Loading the scoreboard.' : every.length ? (S.filter === 'signals' ? 'No signal has been logged on this slate. An empty list is a valid result.' : 'No game is inside the signal window right now.') : nLive ? 'Games are in progress, but none has a sportsbook line yet.' : isToday() ? 'No games in progress. The board fills in at tip-off.' : 'No lines were recorded on this date.';
  const next = all.filter((g) => g.state === 'pre').sort((a, b) => new Date(a.start) - new Date(b.start));
  // While games are live the schedule is a reference, so it shows the next few and folds the rest. Before the first tip it is the page.
  const nextShown = S.allNext ? next : next.slice(0, nLive ? NEXT_SHOWN : window.innerWidth <= 760 ? 8 : 18);
  $('#board-h').closest('.block').hidden = !every.length && !nLive && next.length > 0; // before the first tip an empty board says nothing the schedule does not
  $('#next-h').textContent = nLive ? 'Up next' : `Up next: ${next.length} still to tip`;
  $('#next-rows').replaceChildren(...nextShown.map((g) => schedRow(g, g.pre ? `${g.pre[0]}, ${g.pre[1] <= 0 ? g.home.abbr : g.away.abbr} by ${Math.abs(g.pre[1])}` : 'No line')));
  $('#next-more').hidden = nextShown.length === next.length;
  $('#next-more').textContent = `Show all ${next.length} games still to tip`;
  $('#next').hidden = !next.length;
  const done = all.filter((g) => g.state === 'post' && !series(g).length);
  $('#final-rows').replaceChildren(...done.map((g) => schedRow(g, `${g.away.pts}–${g.home.pts}`)));
  $('#finals-sum').textContent = `${done.length} finished game${done.length === 1 ? '' : 's'} with no line recorded`;
  $('#finals').hidden = !done.length;
  renderBookLine();
  renderHistogram(gaps);
  renderEquity();
}

/** The record on the board: every graded signal in order, with each rule's own figures under it. Redrawn only when it changes. */
function renderEquity() {
  const rows = counted(), steps = recordSteps(rows), host = $('#equity');
  $('#equity-block').hidden = steps.length < UNITS_FROM;
  if (steps.length < UNITS_FROM) return;
  const key = `${steps.length}:${steps[steps.length - 1].all.toFixed(3)}:${host.clientWidth}`;
  if (S.eqKey === key) return;
  S.eqKey = key;
  $('#eq-since').textContent = monthDay(RULES.liveSince);
  drawRecord(host, $('#equity-read'), steps, RECORD_KEY);
}

/* ---------- game ---------- */
function sentence(g, st, k, book) {
  const pre = preOf(g);
  if (!pre) return ['The sportsbook posted no line for this game, so there is no pace to measure it against.', ''];
  if (g.state === 'pre') return [`Tips at ${timeLabel(g.start)}. The sportsbook has the total at ${pre[0]} and ${pre[1] <= 0 ? g.home.name : g.away.name} by ${Math.abs(pre[1])}.`, ''];
  const name = k === 'total' ? 'the total' : `${g[k].name}’s team total`;
  if (g.state === 'post') {
    const final = k === 'total' ? g.away.pts + g.home.pts : g[k].pts;
    const preK = k === 'total' ? pre[0] : k === 'away' ? pre[0] / 2 + pre[1] / 2 : pre[0] / 2 - pre[1] / 2;
    return [`Final ${final} against a pregame ${f1(preK)}. ${book.length ? `The live line was recorded ${book.length} times.` : 'The live line was not recorded. ESPN drops it at the final whistle.'}`, ''];
  }
  const m = st.markets[k];
  if (!st.fresh || m.line == null) return ['The sportsbook is not showing a live line right now. No read without a fresh line.', ''];
  const low = (v) => `${f1(Math.abs(v))} ${v >= 0 ? 'low' : 'high'}`;
  const now = `The sportsbook has ${name} at ${f1(m.line)}${k === 'total' ? '' : ' (implied)'}. Fair is ${f1(m.fair)}, so the book is ${low(m.edge)} right now.`;
  if (m.avgDev == null) return [`${now} The three-minute average starts once the line has been followed for three minutes.`, ''];
  const lead = `${now} Over the last three minutes it has averaged ${low(m.avgEdge)}: ${Math.abs(m.avgDev).toFixed(1)} deviations.`;
  if (m.avgDev < 0 && Math.abs(m.avgDev) >= RULES.leanDev) return [`${lead} The site calls overs only, so there is nothing to act on here.`, ''];
  if (m.signal === 'buy') {
    const run = k === 'total' ? runOf(g, m.side) : null, tone = m.side === 'Over' ? 'is-over' : 'is-under';
    if (run && run.sec < HOLD_SEC - HOLD_SLACK) return [`${lead} It has been there ${Math.floor(run.sec / 60)} of the ${HOLD_SEC / 60} minutes a signal needs.`, tone];
    return [`${lead} The ${m.side.toLowerCase()} has a ${Math.round(m.chance * 100)}% chance. Signal: ${m.side.toLowerCase()}.`, tone];
  }
  if (m.signal === 'lean') return [`${lead} On watch: a signal needs ${RULES.buyDev}.`, ''];
  if (!st.eligible) {
    const why = g.minute < RULES.firstMinute ? `before minute ${RULES.firstMinute}` : g.minute > RULES.lastMinute ? `after minute ${RULES.lastMinute}` : Math.abs(st.pre[1]) >= RULES.blowoutSpread ? `on a ${RULES.blowoutSpread}-point spread` : `at a ${RULES.blowoutLead}-point lead`;
    return [`${lead} No signals ${why}.`, ''];
  }
  return [`${lead} That is the usual back and forth.`, ''];
}

function renderGame() {
  const g = S.games.get(S.sel);
  $('#back').href = boardHash(S.date);
  $('#game-none').hidden = !!g;
  $('#game-body').hidden = !g;
  if (!g) { $('#game-none').textContent = S.sel && !S.scoresAt ? 'Loading the game.' : 'Pick a game from the board.'; return; }
  const k = S.market, pre = preOf(g), st = standing(g), book = readingsOf(g);
  const side = (id, t, short) => {
    const tm = h('div', 'tm'); if (t.rank) tm.append(h('span', 'rk', String(t.rank))); tm.append(document.createTextNode(t.name));
    $(id).replaceChildren(tm, h('div', 'beh', short == null || g.state === 'pre' ? '' : short >= 0 ? `${f1(short)} behind pace` : `${f1(-short)} ahead of pace`));
  };
  side('#side-away', g.away, st ? st.fair.awayShort : null);
  side('#side-home', g.home, st ? st.fair.homeShort : null);
  $('#pts-away').textContent = g.state === 'pre' ? '–' : g.away.pts;
  $('#pts-home').textContent = g.state === 'pre' ? '–' : g.home.pts;
  const [c1, c2] = g.state === 'pre' ? [timeLabel(g.start), dayLabel(S.date)] : g.state === 'post' ? ['Final', dayLabel(S.date)] : g.detail.split(' - ');
  $('#clock').replaceChildren(h('b', '', c1), document.createTextNode(c2 || ''));
  for (const b of document.querySelectorAll('#markets button')) b.setAttribute('aria-pressed', String(b.dataset.market === k));
  $('#mk-away').textContent = g.away.name; $('#mk-home').textContent = g.home.name;
  $('#lg-away').textContent = g.away.name; $('#lg-home').textContent = g.home.name;
  const [text, cls] = sentence(g, st, k, book);
  $('#read').textContent = text; $('#read').className = `read ${cls}`;
  // The signals lead the page: what fired, where, and for an open one whether it can still be bet.
  const lead = signalsOf(g).map((s) => ({ g, s })).sort(openFirst);
  const top = lead.slice(0, Math.max(GAME_FEED_SHOWN, lead.filter((x) => x.s.result === 'Pending').length)); // every open one, then the newest
  $('#game-feed').replaceChildren(...top.flatMap(({ s }) => signalRow(g, s, false)));
  $('#game-venue').hidden = venueKeys.length < 2 || !(g.state === 'in' && lead.some(({ s }) => s.result === 'Pending'));
  { const cb = g.state === 'post' ? null : coinbaseGame(g), el = $('#game-cb'); el.hidden = !cb; if (cb) el.firstElementChild.href = cb; }
  if (top.length < lead.length) {
    const more = h('button', 'feed-all', `All ${lead.length} signals in this game, in full`); more.type = 'button';
    more.addEventListener('click', () => $('#sig-block').scrollIntoView({ block: 'start' }));
    $('#game-feed').append(more);
  }
  $('#game-feed').hidden = !lead.length;
  renderMyBet(g);
  renderRuleLine($('#game-rule'), S.date);
  $('#card-share').hidden = !(g.state === 'post' && lead.some(({ s }) => s.market === 'total' && !s.fault && !s.own && (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push')));
  if (S.cardFor !== g.id) { S.cardFor = g.id; $('#card-note').textContent = ''; }
  renderBookLink(g, st);
  renderCoinbase(g, st);

  const m = st ? st.markets[k] : null;
  // A finished game is summed up at the last reading inside the signal window. Past it the book starts pricing overtime
  // in a tied game and the fair number no longer means much.
  const rows = tracked(g), inside = g.state === 'post' ? rows.filter((r) => r.t <= RULES.lastMinute) : rows, lastRec = inside.length ? inside[inside.length - 1].markets[k] : null;
  const shown = g.state === 'in' && m && m.line != null ? m : g.state !== 'pre' ? lastRec : null;
  const preK = pre ? (k === 'total' ? pre[0] : k === 'away' ? pre[0] / 2 + pre[1] / 2 : pre[0] / 2 - pre[1] / 2) : null;
  const lastLine = g.state === 'post' ? `, at minute ${RULES.lastMinute}` : '';
  $('#f-book-l').textContent = (k === 'total' ? 'Sportsbook live' : 'Sportsbook, implied') + lastLine;
  $('#f-fair-l').textContent = g.state === 'post' ? 'Fair, at that reading' : 'Fair';
  $('#f-gap-l').textContent = g.state === 'post' ? 'Fair minus book, at that reading' : 'Fair minus book, now';
  $('#f-book').textContent = shown ? f1(shown.line) : '–';
  $('#f-fair').textContent = g.state === 'pre' ? f1(preK) : g.state === 'post' ? (lastRec ? f1(lastRec.fair) : '–') : m ? f1(m.fair) : '–';
  $('#f-gap').textContent = shown ? signed(shown.edge) : '–';
  $('#f-gap').className = '';
  $('#f-dev').textContent = shown && shown.avgDev != null ? signed(shown.avgDev) : '–';
  $('#f-dev').className = shown && shown.avgDev != null && Math.abs(shown.avgDev) >= RULES.buyDev ? (shown.avgDev > 0 ? 'is-over' : 'is-under') : '';
  $('#f-sigma').textContent = shown ? `Three-minute average, in deviations of ${f1(shown.sigma)} points` : 'Three-minute average, in deviations';
  $('#f-over').textContent = g.state === 'in' && m && m.over != null ? `${Math.round(m.over * 100)}%` : '–';
  $('#f-pre').textContent = f1(preK);
  const paceK = st && g.state === 'in' ? (k === 'total' ? st.fair.paceTotal : k === 'away' ? st.fair.paceAway : st.fair.paceHome) : null;
  $('#f-pace').textContent = f1(paceK);
  for (const id of ['#f-over', '#f-pace']) $(id).parentElement.hidden = g.state !== 'in';

  const host = $('#chart'), scrub = $('#scrub');
  const tl = (g.timeline || [{ t: 0, a: 0, h: 0 }]).filter((p) => p.t <= 40).slice();
  for (const r of g.r) { const last = tl[tl.length - 1]; if (r[1] > last.t && r[1] <= 40 && (r[2] !== last.a || r[3] !== last.h)) tl.push({ t: r[1], a: r[2], h: r[3] }); }
  if (g.state === 'in' && g.minute <= 40 && g.minute > tl[tl.length - 1].t) tl.push({ t: g.minute, a: g.away.pts, h: g.home.pts });
  if (!pre || !S.model || (tl.length < 2 && !book.length)) {
    host.replaceChildren(h('p', 'vacant', !pre ? 'No chart without a pregame line.' : g.state === 'pre' ? 'The chart starts at tip-off.' : 'Loading the play-by-play.'));
    scrub.textContent = ''; $('#mk-wall').replaceChildren(); $('#sig-rows').replaceChildren(); $('#sig-none').hidden = false; $('#sig-sheet').hidden = true; $('#sig-off').hidden = true; $('#shadow-sheet').hidden = true; return;
  }
  const paceKey = k === 'total' ? 'paceTotal' : k === 'away' ? 'paceAway' : 'paceHome';
  const fairPts = [], pacePts = [];
  for (const p of tl) { if (p.t < 2) continue; const f = S.model.fair(pre, p.t, p.a, p.h); fairPts.push({ t: p.t, v: f[k], band: RULES.buyDev * (k === 'total' ? yard().total : yard().team) }); if (f[paceKey] != null && p.t >= 6) pacePts.push({ t: p.t, v: f[paceKey] }); }
  const bookPts = rows.map((row) => ({ t: row.t, v: row.markets[k].line, fair: row.markets[k].fair }));
  const finals = g.state === 'post' ? { away: g.away.pts, home: g.home.pts } : null;
  const signals = signalsOf(g);
  const share = [[0, 0]]; for (let t = 2; t <= 38; t += 1) share.push([t, S.model.share(t)]); share.push([40, 1]);
  const idle = () => { scrub.textContent = 'Drag across the chart to read any minute.'; };
  gameChart(host, {
    pregame: preK, preAway: pre[0] / 2 + pre[1] / 2, preHome: pre[0] / 2 - pre[1] / 2, final: finals ? (k === 'total' ? finals.away + finals.home : finals[k]) : null,
    fair: fairPts, pace: pacePts, book: bookPts, flow: tl, share, signals: signals.filter((s) => s.market === k), awayName: g.away.name, homeName: g.home.name,
    onScrub(p) {
      if (!p) { idle(); return; }
      scrub.replaceChildren(h('b', '', `${clockLabel(p.t)}  ${p.a}-${p.h}`));
      if (p.book != null) scrub.append(h('b', 'v-book', `Book ${f1(p.book)}`));
      if (p.fair != null) scrub.append(h('b', 'v-fair', `Fair ${f1(p.fair)}`));
      if (p.book != null && p.fair != null) scrub.append(h('b', '', `Gap ${signed(p.fair - p.book)}`));
      if (p.pace != null) scrub.append(document.createTextNode(`Pace ${f1(p.pace)}`));
    },
  });
  idle();
  const cards = MARKETS.map((mk) => {
    const sm = inWindow(g, mk), end = sm[sm.length - 1] || null, card = h('button', 'tp'), plot = h('span', 'tp-plot'), nums = h('span', 'tp-nums');
    card.type = 'button'; card.setAttribute('aria-pressed', String(mk === k));
    const title = mk === 'total' ? 'Game total' : `${g[mk].name} team total`;
    const num = (lb, value, kind) => { const c = h('span'); c.append(document.createTextNode(`${lb} `), h('b', kind, value)); return c; };
    nums.append(num(mk === 'total' ? 'Book' : 'Book, implied', end ? f1(end.book) : '–', 'book'), num('Fair', end ? f1(end.fair) : '–', 'fair'), num('Gap', end ? signed(end.gap) : '–', 'gap'));
    nums.append(num('3-min average', end && end.avg != null ? dev1(end.avg) : '–', 'gap'));
    if (end && end.avg != null) nums.lastChild.append(' deviations');
    card.append(h('span', 'tp-title', title), plot, nums, h('span', 'tp-say', excursion(sm, g)));
    card.addEventListener('click', () => go(gameHash(g.id, mk)));
    return [card, () => trendPanel(plot, { series: sm.map((p) => ({ t: p.t, gap: p.dev, avg: p.avg, off: p.off })), threshold: RULES.buyDev, label: title, signals: signals.filter((x) => x.market === mk) })];
  });
  $('#mk-wall').replaceChildren(...cards.map((c) => c[0]));
  for (const c of cards) c[1]();
  const label = (s) => (s.market === 'total' ? 'Game total' : `${g[s.market].name} team total`);
  const sigRow = (s) => {
    const tr = document.createElement('tr');
    for (const [v, c] of [[label(s)], [s.side], [clockLabel(s.minute)], [s.score], [f1(s.line), 'r'], [f1(s.fair), 'r'], [signed(s.dev), 'r'], [`${Math.round(s.chance * 100)}%`, 'r'], [s.final == null ? '' : s.final, 'r'], [s.fault ? `${s.result}, not counted` : s.result, s.fault ? 'quiet' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : '']]) tr.append(h('td', c || '', v));
    forPhone(tr, [0, 4, 8, 9], `${s.side}, ${clockLabel(s.minute)}`);
    return tr;
  };
  $('#sig-rows').replaceChildren(...signals.map(sigRow));
  const wide = wideSpread(g), shadow = shadowOf(g), count = (r) => shadow.filter((s) => s.result === r).length;
  $('#sig-none').textContent = wide ? `None. Signals are off in this game: the pregame spread was ${f1(Math.abs(pre[1]))}, and the rule stops at ${RULES.blowoutSpread}.` : 'None. An empty list is a valid result.';
  $('#sig-none').hidden = signals.length > 0;
  $('#sig-sheet').hidden = !signals.length;
  // What the same rule would have logged where it is switched off. Shown so the choice to leave those spots out can be judged.
  const settled = count('Won') + count('Lost');
  $('#sig-off').textContent = `Had signals been on ${wide ? 'in this game' : `while the lead was ${RULES.blowoutLead} or more`}, the rule would have logged ${shadow.length}${settled ? `: ${count('Won')} won, ${count('Lost')} lost` : ''}. These are kept beside the record, not in it.`;
  $('#sig-off').hidden = !shadow.length;
  $('#shadow-rows').replaceChildren(...shadow.map(sigRow));
  $('#shadow-sheet').hidden = !shadow.length;
}

/* ---------- record ---------- */
const RULE_LABELS = {
  signal: `Three-minute average at ${RULES.buyDev} deviations, held ${RULES.holdSec / 60} minutes: the signal`,
  'avg3-1.5': 'Three-minute average at 1.5',
  'avg3-2.5': 'Three-minute average at 2.5',
  'avg3-3': 'Three-minute average at 3',
  'avg2-2': 'Two-minute average at 2',
  'avg5-2': 'Five-minute average at 2',
  'one-2': 'A single reading at 2',
  'one-3': 'A single reading at 3',
  'one-2-after-1.5': 'A single reading at 2, after 1.5 a minute earlier',
  lopsided: 'The signal where it is switched off: wide spreads and big leads',
};
// The signal with one thing changed. Tracked beside the record so a change to the rule is made on results.
const IDEA_LABELS = {
  signal: 'The signal as it stands',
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
  'over-strong': 'Strong overs: logged 2.5 deviations out or more',
  'cold-over': 'Cold-stretch overs: scoring well behind pace',
  'cold-over-lopsided': 'Cold-stretch overs in lopsided games',
};
function renderRecord() {
  renderBets();
  const L = S.ledger.slice().sort((a, b) => b.ts - a.ts);
  const tally = (rows) => { const w = rows.filter((s) => s.result === 'Won').length, l = rows.filter((s) => s.result === 'Lost').length; return w + l ? `${w}–${l}` : '–'; };
  const pay = (s) => (s.result === 'Won' ? (s.price > 0 ? s.price / 100 : 100 / -s.price) : s.result === 'Lost' ? -1 : 0);
  // Signals scored as they happened are the record, each under the rule in force that day. Slates from before the
  // record began are scored under the current rule after the fact, and are shown apart.
  // The record is game totals, the one market with a posted line and price. Team totals were logged until November 21 at
  // an estimated price; they are kept as history and counted apart.
  const gameTotal = (s) => (s.mkt || '') === 'total' || s.market === 'Game total';
  const liveAll = L.filter((s) => s.date >= RULES.liveSince), faults = liveAll.filter((s) => gameTotal(s) && s.fault), live = liveAll.filter((s) => gameTotal(s) && !s.fault), retired = liveAll.filter((s) => !gameTotal(s)), back = L.filter((s) => s.date < RULES.liveSince);
  const grade = (final, line, side) => (final === line ? 'Push' : (final > line) === (side === 'Over') ? 'Won' : 'Lost');
  const done = live.filter((s) => (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push') && s.final != null);
  const settled = live.filter((s) => s.result === 'Won' || s.result === 'Lost'), units = settled.reduce((u, s) => u + pay(s), 0);
  const won = settled.filter((s) => s.result === 'Won').length, pushed = live.filter((s) => s.result === 'Push').length, open = live.length - settled.length - pushed;
  const since = new Date(toUTC(RULES.liveSince)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }), games = new Set(live.map((s) => s.game)).size;
  $('#rec-head').textContent = live.length ? `${live.length} signal${live.length === 1 ? '' : 's'} in ${games} game${games === 1 ? '' : 's'} since ${since}: ${won} won, ${settled.length - won} lost${pushed ? `, ${pushed} pushed` : ''}${open ? `, ${open} still open` : ''}.`
    : back.length ? `No signal has been scored live under the current rule yet. It took effect on ${since}.` : 'No signal has fired yet.';
  { const log = safeLink(SITE.ledgerLog); $('#rec-proof').hidden = !log; if (log) $('#rec-proof-link').href = log; }
  // The rule that is firing now leads: it is the only stretch of the record no later change has touched. Every rule since
  // the record began follows, as before.
  const nowSince = RULES.oversSince, nowLive = live.filter((s) => s.date >= nowSince), nowSettled = nowLive.filter((s) => s.result === 'Won' || s.result === 'Lost');
  const nowWon = nowSettled.filter((s) => s.result === 'Won').length, nowUnits = nowSettled.reduce((u, s) => u + pay(s), 0), nowDay = new Date(toUTC(nowSince)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const lead = nowSettled.length >= 10 && nowSince > RULES.liveSince;
  $('#now-block').hidden = !lead;
  if (lead) {
    const nowGames = new Set(nowLive.map((s) => s.game)).size, nowOpen = nowLive.filter((s) => s.result === 'Pending').length;
    $('#rec-head').textContent = `${nowLive.length} signals in ${nowGames} games under the rule now: ${nowWon} won, ${nowSettled.length - nowWon} lost${nowOpen ? `, ${nowOpen} still open` : ''}.`;
    $('#now-since').textContent = nowDay; $('#all-h').textContent = `Every rule since ${since}`;
    $('#n-all').textContent = tally(nowLive); $('#n-units').textContent = signed(nowUnits); $('#n-units').className = nowUnits > 0 ? 'is-over' : nowUnits < 0 ? 'is-under' : '';
   
    const t = S.tier && S.tier.test, note = $('#n-strong');
    note.hidden = !t;
    if (t) note.textContent = `Alerts go out only when the gap reaches ${t.deviations} deviations and holds two minutes, about two a slate. That trigger was chosen on December 11 after seeing its results, so it is on test: ${t.graded} of its first ${t.of} alerts are graded${t.graded ? `, ${t.won} won and ${t.lost} lost, ${signed(t.units)} units` : ''}. ${t.paused ? 'They finished under break-even, so alerts are paused.' : `If the ${t.of} finish under break-even, alerts stop.`}`;
  }
  $('#all-sums').hidden = !live.length; $('#all-h').hidden = !lead;
  renderMoves();
  $('#r-all').textContent = tally(live);
  $('#r-units').textContent = settled.length ? signed(units) : '–';
  $('#r-units').className = settled.length && units > 0 ? 'is-over' : settled.length && units < 0 ? 'is-under' : '';
  // By game: each game counts once, by its net units.
  const net = new Map();
  for (const s of live) if (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push') net.set(s.game, (net.get(s.game) || 0) + pay(s));
  const ahead = [...net.values()].filter((u) => u > 0).length, behind = [...net.values()].filter((u) => u < 0).length;
  $('#r-games').textContent = net.size ? `${ahead}–${behind}` : '–';
  // The same bets at the line and price showing a minute after each signal: what someone acting by hand could get.
  $('#r-late').textContent = tally(done.filter((s) => s.later && s.later['60'] && s.later['60'][2] != null).map((s) => ({ result: grade(s.final, s.later['60'][1], s.side) })));
  const level = net.size - ahead - behind;
  $('#r-sides').textContent = level ? `${plural(level, 'game')} level.` : '';
  $('#r-sides').hidden = !level;
  // The record is only as good as the line a reader can actually get. The same signals and prices, with every line moved
  // against the bet: an over's line up, an under's down.
  const atShift = (d) => done.reduce((a, x) => { const r = grade(x.final, x.line + (x.side === 'Over' ? d : -d), x.side); return { w: a.w + (r === 'Won'), l: a.l + (r === 'Lost'), u: a.u + (r === 'Won' ? (x.price > 0 ? x.price / 100 : 100 / -x.price) : r === 'Lost' ? -1 : 0) }; }, { w: 0, l: 0, u: 0 });
  $('#line-block').hidden = done.length < UNITS_FROM;
  if (done.length >= UNITS_FROM) $('#line-figs').replaceChildren(...[['At the line logged', 0], ['Half a point worse', 0.5], ['One point worse', 1], ['Two points worse', 2]].map(([label, d]) => { const x = atShift(d), c = h('div'); c.append(h('dt', '', label), h('dd', '', `${signed(x.u)} units`), h('dd', 'sub', `${x.w}–${x.l}`)); return c; }));
  // The figures a careful reader asks for next: what a unit risked has returned, at what prices, and the maximum drawdown. Each graded signal risks one unit; the return is net units, unrounded, over units risked.
  if (settled.length) {
    const byTime = [...settled].sort((a, b) => a.ts - b.ts); let bal = 0, peak = 0, worst = 0, run = 0, longest = 0;
    for (const s of byTime) { bal += pay(s); peak = Math.max(peak, bal); worst = Math.min(worst, bal - peak); run = s.result === 'Lost' ? run + 1 : 0; longest = Math.max(longest, run); }
    const be = settled.reduce((a, s) => a + (s.price > 0 ? 100 / (s.price + 100) : -s.price / (100 - s.price)), 0) / settled.length; // average break-even of the prices taken
    const avgOdds = be >= 0.5 ? -Math.round((100 * be) / (1 - be)) : Math.round((100 * (1 - be)) / be);
    $('#r-stats').textContent = `Return on each unit risked: ${units >= 0 ? '+' : '−'}${Math.abs((100 * units) / settled.length).toFixed(1)}%. Win rate ${((100 * won) / settled.length).toFixed(1)}% against a break-even of ${(100 * be).toFixed(1)}% at the prices taken (average ${avgOdds > 0 ? '+' : '−'}${Math.abs(avgOdds)}). Maximum drawdown: ${worst ? '−' : ''}${Math.abs(worst).toFixed(1)} units, from the highest running balance to the lowest point after it. Longest losing streak: ${longest}.`;
  }
  $('#r-stats').hidden = !settled.length;
  // Every signal as it was logged, for anyone who wants to check the arithmetic themselves.
  const cols = ['date', 'logged_utc', 'game_id', 'matchup', 'market', 'side', 'line', 'price', 'fair', 'deviations', 'stated_chance_pct', 'game_minute', 'score_when_logged', 'rule', 'scored', 'result', 'final_total', 'units', 'counted_in_record'];
  const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [...L].sort((a, b) => a.ts - b.ts).map((s) => [s.date, new Date(s.ts * 1000).toISOString(), s.game, s.matchup, s.mkt, s.side, s.line, s.price, s.fair, s.dev, s.chance, s.t == null ? '' : Number(s.t).toFixed(1), s.score, s.rule || '', s.date >= RULES.liveSince ? 'live' : 'after the fact',
    s.result, s.final, s.result === 'Won' || s.result === 'Lost' ? pay(s).toFixed(2) : '', s.date >= RULES.liveSince && gameTotal(s) && !s.fault ? 'yes' : s.fault ? 'no: stalled score feed' : gameTotal(s) ? 'no: before the record began' : 'no: team totals were dropped'].map(cell).join(','));
  $('#ledger-csv').href = `data:text/csv;charset=utf-8,${encodeURIComponent([cols.join(','), ...lines].join('\n'))}`;
  // Signals logged on a stalled score feed, before the rule stopped judging such readings, are kept and shown but not counted.
  const fWon = faults.filter((s) => s.result === 'Won').length, fLost = faults.filter((s) => s.result === 'Lost').length, fOpen = faults.filter((s) => s.result === 'Pending').length;
  $('#r-faults').hidden = !faults.length;
  $('#r-faults').textContent = faults.length ? `${plural(faults.length, 'signal')} logged while the score feed was stalled ${faults.length === 1 ? 'is' : 'are'} left out of every figure on this page (${fWon} won, ${fLost} lost${fOpen ? `, ${fOpen} open` : ''}). ${faults.length === 1 ? 'It is' : 'They are'} in the ledger below, marked not counted.` : '';
  // Units signal by signal, in the order they fired.
  const run = live.filter((s) => s.result === 'Won' || s.result === 'Lost' || s.result === 'Push').sort((a, b) => a.ts - b.ts);
  let all = 0;
  const steps = run.map((s) => { all += pay(s); return { all, date: s.date }; });
  $('#units-block').hidden = steps.length < UNITS_FROM;
  if (steps.length >= UNITS_FROM) {
    // The same record under one rule, or over the last week or month. The figures above always cover all of it.
    const rules = $('#rec-rule'), ranges = $('#rec-range'), cut = S.rec.range === 'all' ? '' : slateOf(Date.now() - Number(S.rec.range) * 864e5);
    if (!rules.childElementCount) {
      const tab = (host, key, val, text) => { const b = h('button', '', text); b.type = 'button'; b.dataset.v = val; b.addEventListener('click', () => { S.rec[key] = val; renderRecord(); }); host.append(b); };
      tab(rules, 'rule', 'all', 'All rules');
      RULE_HISTORY.forEach((r, i) => tab(rules, 'rule', r.version, i === RULE_HISTORY.length - 1 ? `Rule now, since ${monthDay(r.since)}` : `Rule of ${monthDay(r.since)}`));
      tab(ranges, 'range', 'all', 'All dates'); tab(ranges, 'range', '7', 'Last 7 days'); tab(ranges, 'range', '30', 'Last 30 days');
    }
    for (const b of rules.children) b.setAttribute('aria-pressed', String(b.dataset.v === S.rec.rule));
    for (const b of ranges.children) b.setAttribute('aria-pressed', String(b.dataset.v === S.rec.range));
    const pick = live.filter((x) => (S.rec.rule === 'all' || x.rule === S.rec.rule) && (!cut || x.date >= cut)), sel = statsOf(pick), shown = recordSteps(pick);
    const sum = sel.n ? `This selection: ${sel.won}–${sel.lost}, ${signed(sel.units)} units over ${plural(sel.n, 'graded signal')}; win rate ${pct1(sel.win)} against a break-even of ${pct1(sel.be)}; maximum drawdown ${sel.dd ? '−' : ''}${Math.abs(sel.dd).toFixed(1)} units.` : 'No graded signal in this selection.';
    $('#units-sum').textContent = sum;
    if (shown.length) drawRecord($('#units'), $('#units-read'), shown, RECORD_KEY); else { $('#units').replaceChildren(); $('#units-read').textContent = ''; }
  }
  // What a late bettor would have got: the same signals at the line and price showing 30, 60 and 120 seconds on.
  const lateRow = (label, wait) => {
    const rows = wait ? done.filter((s) => s.later && s.later[wait]) : done;
    const bets = wait ? rows.filter((s) => s.later[wait][2] != null).map((s) => ({ price: s.later[wait][2], result: grade(s.final, s.later[wait][1], s.side) })) : rows;
    const w = bets.filter((b) => b.result === 'Won').length, l = bets.filter((b) => b.result === 'Lost').length, on = wait ? rows.filter((s) => s.later[wait][3]).length : null;
    const tr = document.createElement('tr');
    for (const [v, c] of [[label], [rows.length, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [on == null || !rows.length ? '' : `${Math.round((100 * on) / rows.length)}%`, 'r'], [w + l ? signed(bets.reduce((u, b) => u + pay(b), 0)) : '–', 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  const timed = done.some((s) => s.later);
  $('#late-block').hidden = !timed;
  if (timed) $('#late-rows').replaceChildren(lateRow('At the signal', null), lateRow('30 seconds later', '30'), lateRow('A minute later', '60'), lateRow('Two minutes later', '120'));
  const splitRow = (label, rows) => {
    const w = rows.filter((s) => s.result === 'Won').length, l = rows.filter((s) => s.result === 'Lost').length, tr = document.createElement('tr');
    const pending = rows.filter((s) => s.result !== 'Won' && s.result !== 'Lost' && s.result !== 'Push').length;
    for (const [v, c] of [[label], [rows.length, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [w + l ? `${Math.round((100 * w) / (w + l))}%` : '–', 'r'], [w + l ? signed(rows.reduce((u, s) => u + pay(s), 0)) : '–', 'r'], [pending || '', 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  // Each rule's own record. The headline figures add these together; a reader should be able to see which rule earned what.
  const byRule = RULE_HISTORY.map((r, i) => {
    const next = RULE_HISTORY[i + 1], rows = live.filter((s) => s.rule === r.version);
    const dayBefore = (d) => new Date(toUTC(d) - 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    const span = next ? `${monthDay(r.since)} to ${monthDay(dayBefore(next.since))}` : `Since ${monthDay(r.since)}, the rule now`;
    const tr = splitRow(`${span}: ${RULE_BRIEF[r.version] || r.version}`, rows);
    if (!next) tr.className = 'is-now';
    return tr;
  });
  const replay = S.ladder.filter((x) => x.rule === 'signal' && x.stage === 'all');
  if (replay.length) {
    const n = replay.reduce((a, x) => a + x.n, 0), w = replay.reduce((a, x) => a + x.won, 0), l = replay.reduce((a, x) => a + x.lost, 0), u = replay.reduce((a, x) => a + x.units, 0), tr = document.createElement('tr');
    for (const [v, c] of [[`The rule now, replayed on all ${replay.length} recorded slates after the fact. A backtest, not part of the record`], [n, 'r'], [w + l ? `${w}–${l}` : '–', 'r'], [w + l ? `${Math.round((100 * w) / (w + l))}%` : '–', 'r'], [w + l ? signed(u) : '–', 'r'], ['', 'r']]) tr.append(h('td', c || '', v));
    tr.className = 'is-aside'; byRule.push(tr);
  }
  $('#rule-rows').replaceChildren(...byRule);
  $('#rule-block').hidden = !live.length;
  const isTotal = (s) => (s.mkt || '') === 'total' || s.market === 'Game total';
  const groups = [['Game totals at the quoted price, scored live', live], ['Team totals at an estimated price, scored live until November 21 and since dropped', retired],
    ['Game totals, scored after the fact', back.filter(isTotal)], ['Team totals, scored after the fact', back.filter((s) => !isTotal(s))]].filter(([, rows]) => rows.length);
  $('#split-rows').replaceChildren(...groups.map(([label, rows]) => splitRow(label, rows)));
  $('#split-block').hidden = !groups.length;
  $('#split-note').textContent = `The record is overs on the game total, settled at the price the sportsbook was quoting. Team totals were implied from the live total and spread and priced at an estimated −115; they were dropped on November 22 and are kept here as history, outside the figures above. Signals have been scored live since ${since}, each under the rule in force that day.${back.length ? ' Slates before that are scored under the current rule after the fact: they show what it would have done, and are not a test of it.' : ''}`;
  $('#days-rows').replaceChildren(...S.index.slice().reverse().map((d) => {
    const tr = document.createElement('tr'); tr.tabIndex = 0;
    for (const [v, c] of [[dayLabel(d.date)], [d.games, 'r'], [d.total_readings == null ? d.readings : d.total_readings, 'r'], [d.gap_abs == null ? '–' : d.gap_abs.toFixed(1), 'r'], [d.dev_low == null ? '–' : `${d.dev_low.toFixed(1)}%`, 'r'], [d.dev_high == null ? '–' : `${d.dev_high.toFixed(1)}%`, 'r']]) tr.append(h('td', c || '', v));
    const open = () => go(boardHash(d.date));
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
  // What the model said against what happened: the stated chance of each settled signal, in bands.
  const judged = S.ledger.filter((s) => gameTotal(s) && (s.result === 'Won' || s.result === 'Lost') && s.chance != null);
  const bands = [[0, 58, 'Below 58%'], [58, 61, '58 to 61%'], [61, 65, '61 to 65%'], [65, 101, '65% and up']].map(([lo, hi, label]) => [label, judged.filter((s) => s.chance >= lo && s.chance < hi)]).filter(([, rows]) => rows.length);
  const saidRow = (label, rows) => {
    const tr = document.createElement('tr'), won = rows.filter((s) => s.result === 'Won').length;
    for (const [v, c] of [[label], [rows.length, 'r'], [`${Math.round(rows.reduce((a, s) => a + s.chance, 0) / rows.length)}%`, 'r'], [`${Math.round(100 * won / rows.length)}%`, 'r']]) tr.append(h('td', c || '', v));
    return tr;
  };
  $('#said-rows').replaceChildren(...bands.map(([label, rows]) => saidRow(label, rows)), ...(judged.length ? [saidRow('Every settled signal', judged)] : []));
  $('#said-block').hidden = judged.length < 20; // fewer than that says nothing
  const ideas = Object.entries(IDEA_LABELS).filter(([rule]) => have(rule));
  $('#idea-rows').replaceChildren(...ideas.map(([rule, label]) => ladderRow(label, ladder.filter((r) => r.rule === rule && r.stage === 'all'))));
  $('#ideas-block').hidden = ideas.length < 2; // the baseline alone is not a comparison
  $('#stage-rows').replaceChildren(...['4 to 20', '20 to 34', '34 to 38'].map((stage) => ladderRow(`Minutes ${stage}`, ladder.filter((r) => r.rule === 'signal' && r.stage === stage))));
  $('#stage-block').hidden = !ladder.length;
  const settledNow = (s) => s.result === 'Won' || s.result === 'Lost' || s.result === 'Push';
  const F = L.filter((s) => (S.led.result === 'all' || (S.led.result === 'open' ? !settledNow(s) : s.result === S.led.result)) && (S.led.market === 'all' || (S.led.market === 'total') === isTotal(s)));
  for (const [id, k] of [['led-result', 'result'], ['led-market', 'market']]) for (const b of document.querySelectorAll(`#${id} button`)) b.setAttribute('aria-pressed', String(b.dataset.v === S.led[k]));
  const C = F.filter((s) => !s.fault), fw = C.filter((s) => s.result === 'Won').length, fl = C.filter((s) => s.result === 'Lost').length, fp = C.filter((s) => s.result === 'Push').length, fo = C.length - fw - fl - fp;
  $('#ledger-count').textContent = F.length ? `${plural(C.length, 'signal')}: ${fw} won, ${fl} lost${fp ? `, ${fp} pushed` : ''}${fo ? `, ${fo} open` : ''}${F.length > C.length ? `, and ${F.length - C.length} not counted` : ''}.` : '';
  $('#ledger-count').hidden = !F.length;
  const ledgerShown = S.allLedger ? F : F.slice(0, LEDGER_SHOWN);
  $('#ledger-more').hidden = ledgerShown.length === F.length;
  $('#ledger-more').textContent = `Show all ${F.length} signals`;
  $('#ledger-rows').replaceChildren(...ledgerShown.map((s) => {
    const tr = document.createElement('tr'); tr.tabIndex = 0;
    const price = `${s.price > 0 ? '+' : ''}${s.price}${s.priced === 'Assumed' ? ' est.' : ''}`;
    for (const [v, c] of [[dayLabel(s.date).split(', ').pop()], [s.matchup], [s.market], [isAlert(s) ? `${s.side}, alert sent` : s.side], [clockLabel(s.t)], [s.score], [f1(s.line), 'r'], [price, 'r'], [f1(s.fair), 'r'], [s.dev == null ? '–' : signed(s.dev), 'r'], [`${s.chance}%`, 'r'], [s.final == null ? '' : s.final, 'r'], [s.fault ? `${s.result}, not counted` : s.result, s.fault ? 'quiet' : s.result === 'Won' ? 'won' : s.result === 'Lost' ? 'lost' : '']]) tr.append(h('td', c || '', v));
    forPhone(tr, [1, 6, 11, 12], `${s.market}, ${s.side.toLowerCase()}, ${dayLabel(s.date).split(', ').pop()}`);
    const open = () => go(gameHash(s.game, s.mkt, s.date));
    tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    return tr;
  }));
  $('#ledger-none').textContent = L.length ? 'No signal matches that choice.' : 'No signals logged yet.';
  $('#ledger-none').hidden = F.length > 0; $('#ledger-sheet').hidden = !F.length;
  document.querySelector('.filters').hidden = !L.length;
}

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
function renderBookLine() {
  const el = $('#book-line');
  if (!BOOK || !isToday()) { el.hidden = true; return; }
  const live = [...S.games.values()].filter((g) => { if (g.state !== 'in') return false; const st = standing(g); return st && st.fresh && st.best && st.best.weight === 3; }).length;
  if (!live) { el.hidden = true; return; }
  bookLink(el, `${live === 1 ? 'One signal is' : `${live} signals are`} live right now. `, `Open ${BOOK.name}`);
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
  const line = $('#cb-line');
  line.hidden = !live.length;
  if (live.length) line.textContent = `Coinbase ${live.length === 1 ? 'entry' : 'entries'} now: ${live.map(({ g, e }) => `${g.away.name} at ${g.home.name}, ${e.side.toLowerCase()} ${e.line.toFixed(1)} at ${fmtC.cents(e.price)}`).join('; ')}.`;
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
  $('#wordmark').textContent = SITE.name;
  $('#tagline').textContent = SITE.tagline;
  const links = $('#foot-links'), source = safeLink(SITE.source);
  if (source) { const a = h('a', '', 'Source, model and recorded data'); a.href = source; links.append(a); }
  if (SUPPORT) { const a = h('a', '', SITE.support.label || 'Support the site'); a.href = SUPPORT; a.target = '_blank'; a.rel = 'noopener'; links.append(a); }
  const alerts = safeLink(SITE.alerts && SITE.alerts.url);
  if (alerts) { const a = $('#alerts-link'); a.href = alerts; a.textContent = SITE.alerts.label || 'Get alerts'; a.hidden = false; }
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
/** The rule now as a sentence: what its signals have done in the live record. */
function sidesNow() {
  const since = RULES.oversSince, rows = counted().filter((x) => x.date >= since && (x.result === 'Won' || x.result === 'Lost'));
  const n = (side, res) => rows.filter((x) => x.side === side && x.result === res).length;
  if (rows.length < 20) return 'The rule now has too few graded signals to say much.';
  return `Since the rule now took effect its signals have won ${n('Over', 'Won')} and lost ${n('Over', 'Lost')}.`;
}
function renderAbout() {
  const host = $('#about');
  // One deviation in points: the yardstick of the newest slate, not the first night's. The page is drawn once, often before
  // the recorder's files have arrived, so this one figure is filled in again on every pass.
  const latest = S.index.length ? S.index[S.index.length - 1].yard_total : null;
  const dev = S.yardDay && S.yardDay.total ? f1(S.yardDay.total) : latest ? f1(latest) : '1.5';
  if (host.childElementCount) { const e = $('#about-dev'); if (e) e.textContent = dev; const sd = $('#about-sides'); if (sd) sd.textContent = sidesNow(); const un = $('#about-unders'); if (un) un.textContent = undersNote(); return; }
  const devEl = h('span', '', dev); devEl.id = 'about-dev';
  // The two sides under the rule now, from the ledger as it stands, so the sentence never goes stale.
  const sidesEl = h('span', '', sidesNow()); sidesEl.id = 'about-sides';
  const undersEl = h('span', '', undersNote()); undersEl.id = 'about-unders';
  const p = (...parts) => { const e = h('p'); e.append(...parts.map((x) => (typeof x === 'string' ? document.createTextNode(x) : x))); return e; };
  const link = (text, href, out) => { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener'; } return a; };
  const row = (title, ...paras) => { const r = h('div', 'about-row'), body = h('div'); body.append(...paras); r.append(h('h2', '', title), body); return r; };
  const counted = /^[a-f0-9]{16,64}$/i.test(SITE.analytics), mail = safeMail(SITE.contact);
  const longDay = (d) => new Date(toUTC(d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const rows = h('div', 'about-rows');
  rows.append(
    row('The fair number',
      p('Fair is the current score plus an estimate of the points still to come. The estimate was fitted on 16,086 Division I games from 2022–23 through December 2025, with a separate fit for every minute of the game. It uses the pregame total and spread, the score and the time left.'),
      p(`Where the pregame spread is ${RULES.blowoutSpread} or more, ${RULES.coast} points come off the favourite’s remaining estimate, all of it until halftime and less as the second half runs down: a heavy favourite’s second half has come in light this season. No signal is logged in those games, so this changes none.`),
      p('It knows nothing about injuries, foul trouble or who is on the floor.')),
    row('What counts as a signal',
      p(`One reading is mostly timing: a basket moves fair before the sportsbook reprices. So the gap is averaged over three minutes and measured in deviations, the usual size of that average on earlier slates, about `, devEl, ' points for a game total.'),
      p(`A signal is logged once the average has stayed ${RULES.buyDev} or more deviations out for ${RULES.holdSec / 60} minutes, between minute ${RULES.firstMinute} and minute ${RULES.lastMinute}, at a price the model’s chance beats by ${Math.round(RULES.margin * 100)} points on the quote showing then. That chance runs high and should not be read as a measured probability: across every recorded game-minute through November 25, where the model gave its side 55 to 65%, the side won 3 to 4 points less often than stated, and at signals the difference has been larger. The test works as a guard against poor prices, not as a measured edge. A gap that has only just appeared is noise more often than not: on the slates recorded through November 24, signals that had held two minutes won 22 of 31, and the ones that had not were close to break-even. Signals are off when the pregame spread is ${RULES.blowoutSpread} or more or the lead is ${RULES.blowoutLead} or more, because the fair number runs high in those games.`)),
    row('What the record is made of',
      p('The site began from one idea: a game that goes cold tends to come back to its pace, so the over is worth a look when the sportsbook prices the cold to continue. That is not where the record has come from. The signals are overs, most of them in games running ahead of their pace, where the sportsbook’s total stayed below the fair number for two minutes or more. Signals in a game running well behind its pace have been few.'),
      p(sidesEl, ` The rule logs a signal at ${RULES.buyDev} deviations. From December 11, 2026 a phone is alerted only when the same test is met at ${ALERT_DEV}: on the 24 slates to December 10 that trigger went 32–13 at about two alerts a slate, where the rule went 63–47 at four or five, and it broke even in December while the rule lost. It was chosen after seeing those results, so it is on test. Its first 30 graded alerts are counted at the prices quoted, on the Record page; if they finish under break-even, alerts stop. An alert also gives what the over is worth in cents at the totals around the line: the model’s chance there less ${Math.round(RULES.margin * 100)} points, before any fee.`),
      p('A fast game is not an edge by itself. Across every recorded game the sportsbook’s live total has been fair whatever the pace, with overs winning about half the time. The signals are the cases where one quote stays behind.')),
    row('What the games have said',
      p('In 16,086 games from 2022 to 2025, a top-50 team six or more points behind its pace at halftime went on to score at 101.6% of its pregame pace. This season, through December 3, 43 such teams scored at 93.5%. A cold stretch coming back is where the site started, not where its record has come from.'),
      p('Possession data is kept for every live game since November 26, and comparison rules are tallied on the Record page but never counted.')),
    row('The record',
      p('Every signal is logged when it fires and settled on the final score, wins and losses alike. Nothing is deleted afterwards, with the one exception given below: unders, dropped on December 5. A signal logged while the score feed was stalled stays in the ledger, marked, and is left out of the figures; the mark is applied by a fixed rule, not by hand. Signals are on the game total and settled at the sportsbook’s live price. Team totals were tracked until November 21 at an estimated price and then dropped; the ones already logged stay on the Record page, counted apart.'),
      p(`The record is short. Signals have been scored live since ${longDay(RULES.liveSince)}, and a few weeks of results prove very little. `, link('See the record', '#/record'), '.')),
    row('How the rule has changed',
      p(`The test for an over is frozen as of ${monthDay(RULES.oversSince)}. It will be reviewed, not automatically changed, when it has 150 graded signals and again on January 10. Other versions of it run on the same readings and are shown on the Record page; none is promoted on past results alone. Any change to which signals qualify gets a new version and its own record.`),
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
    h('p', 'standfirst', 'During a game the sportsbook posts a total and keeps moving it. This site works out its own from the score and the clock, sets the two side by side, and logs a signal when they sit far apart for long enough. Then it keeps score on itself.'),
    rows,
  );
}

/* ---------- wide tables on a phone: keep the columns that answer "what, at what line, how did it end", fold the rest into a second line ---------- */
function forPhone(tr, keep, sub) {
  [...tr.children].forEach((cell, i) => { if (!keep.includes(i)) cell.classList.add('m-hide'); });
  tr.children[keep[0]].classList.add('m-first');
  tr.children[keep[0]].append(h('span', 'm-sub', sub));
}
for (const [id, keep] of [['ledger-rows', [1, 6, 11, 12]], ['sig-rows', [0, 4, 8, 9]], ['shadow-rows', [0, 4, 8, 9]]]) {
  const table = document.getElementById(id).closest('table');
  table.classList.add('is-phone');
  [...table.querySelectorAll('thead th')].forEach((th, i) => { if (!keep.includes(i)) th.classList.add('m-hide'); else if (i === keep[0]) th.classList.add('m-first'); });
}
// A first visit gets three lines on how to read the site. Dismissed once, it stays away on this device.
const seenPrimer = () => { try { return localStorage.getItem('csl.primer') === '1'; } catch { return false; } };
$('#primer').hidden = seenPrimer();
$('#primer-ok').addEventListener('click', () => { $('#primer').hidden = true; try { localStorage.setItem('csl.primer', '1'); } catch { /* private mode: it will show again next visit */ } });
$('#more-games').addEventListener('click', () => { S.allDone = true; render(); });
$('#more-rows').addEventListener('click', () => { S.allRows = true; render(); });
$('#feed-more').addEventListener('click', () => { S.allFeed = true; render(); });
$('#next-more').addEventListener('click', () => { S.allNext = true; render(); });
$('#ledger-more').addEventListener('click', () => { S.allLedger = true; render(); });
for (const [id, k] of [['led-result', 'result'], ['led-market', 'market']]) for (const b of document.querySelectorAll(`#${id} button`)) b.addEventListener('click', () => { S.led[k] = b.dataset.v; S.allLedger = false; renderRecord(); });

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
  try { await Promise.all([document.fonts.load('400 50px "Inria Serif"'), document.fonts.load('700 50px "Inria Serif"'), document.fonts.load('500 30px "IBM Plex Sans"')]); } catch { /* the fallback faces will do */ }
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
function renderPulse() {
  const p = $('#pulse'), live = [...S.games.values()].filter((g) => g.state === 'in').length;
  p.classList.toggle('is-down', !!S.error);
  if (S.error) { p.replaceChildren(h('b', '', 'ESPN is not responding'), document.createTextNode(` (${S.error}). Retrying.`)); return; }
  if (!S.scoresAt) { p.textContent = 'Loading'; return; }
  const age = Math.max(0, Math.round((Date.now() - S.scoresAt) / 1000));
  // The recorder only runs while games are on, so its age means something only then. Late, with games live, it is a warning.
  const mins = S.recordedAt ? Math.max(0, Math.round((Date.now() / 1000 - S.recordedAt) / 60)) : null;
  const rec = mins == null || !isToday() || !live ? '' : mins > 12 ? `, recorder last saved ${mins} min ago` : `, recorder ${mins} min ago`;
  if (isToday()) p.replaceChildren(h('b', '', `${live} live`), document.createTextNode(`, scores ${age}s ago`), h('span', 'wide', rec));
  else p.replaceChildren(h('b', '', dayLabel(S.date)));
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
    for (const x of news) notify(`${x.call}${x.price ? ` at ${x.price}` : ''}: ${x.name}`, `${x.where}. The sportsbook’s total is ${x.dev.toFixed(1)} deviations from fair and has held ${plural(x.min, 'minute')}.${x.slip}`, gameHash(x.id, 'total'), `${S.date}|${x.id}|total|${x.side}`);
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
 * exists for a site opened from the Home Screen, so there it is two steps, and the strip at the top of the board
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
async function refreshPush() { PUSH.now = await pushState(PUSH.key); renderPush(); }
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
    ready: `One tap, then allow notifications. Every signal then reaches ${HERE} as it is logged, with the call, the price and how far the price can slip.`,
    on: manual ? 'Push is switched on here. Copy this phone’s code and send it in, so the phone is added to the list.' : `Push is on for ${HERE}.`,
  };
  $('#push-status').textContent = PUSH.why || (PUSH_NOTE[PUSH.note] ? PUSH_NOTE[PUSH.note]() : '') || words[st] || '';
  $('#push-steps').hidden = st !== 'install';
  $('#push-on').hidden = st !== 'ready'; $('#push-on').disabled = PUSH.busy;
  $('#push-copy').hidden = !manual; $('#push-off').hidden = st !== 'on';
  $('#push-code').hidden = !manual; $('#push-code').value = manual ? PUSH.now.code : '';
}
/** The strip at the top of the board: the one or two steps to live alerts, for a reader who has not taken them. */
function renderNudge() {
  const el = $('#nudge'), st = PUSH.now ? PUSH.now.state : 'off';
  let off = false; try { off = localStorage.getItem('csl.nudge') === 'no'; } catch { off = false; }
  const note = PUSH_NOTE[PUSH.note] ? PUSH_NOTE[PUSH.note]() : '';
  const mode = !PUSH.key || !PIPE ? '' : note ? 'note' : PUSH.why ? 'why' : off ? '' : st === 'install' ? 'install' : st === 'ready' && (myCode() || isInstalled()) ? 'ready' : st === 'blocked' && isInstalled() ? 'blocked' : '';
  el.hidden = !mode;
  if (!mode) return;
  const lead = `Get an alert on ${HERE} the moment a gap reaches ${ALERT_DEV} deviations and holds, even with the screen locked.`;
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
  btn.textContent = p.on ? 'Alerts on' : 'Alerts off';
  btn.setAttribute('aria-pressed', String(p.on)); btn.setAttribute('aria-expanded', String(AL.open));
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
$('#alerts-btn').addEventListener('click', () => { refreshPush(); if (!AL.prefs.on) alertsOn(); else { AL.open = !AL.open; audio(); renderAlerts(); } });
$('#alerts-done').addEventListener('click', () => { AL.open = false; renderAlerts(); });
$('#alerts-off').addEventListener('click', () => { AL.prefs.on = false; AL.open = false; keepPrefs(); keepAwake(false); renderAlerts(); });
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

/**
 * On a phone the Record page's tables and ledger start folded under their headings, so the headline, the chart and the
 * alert test come first. Each heading becomes a button. On a wider screen nothing changes.
 */
const FOLDS = ['line-block', 'rule-block', 'split-block', 'late-block', 'said-block', 'ledger-block'];
function foldRecord() {
  if (!(globalThis.matchMedia && matchMedia('(max-width: 860px)').matches)) return;
  for (const id of FOLDS) {
    const block = $(`#${id}`), head = block && block.querySelector('h2');
    if (!head || head.querySelector('button')) continue;
    const b = h('button', 'fold-h', head.textContent); b.type = 'button'; b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => { const shut = block.classList.toggle('is-shut'); b.setAttribute('aria-expanded', String(!shut)); });
    head.replaceChildren(b); block.classList.add('is-shut');
  }
}
function render() { S.memo.clear(); renderVenue(); renderPulse(); if (S.view === 'board') renderBoard(); if (S.view === 'game') renderGame(); if (S.view === 'record') renderRecord(); if (S.view === 'about') renderAbout(); cbAlert(); renderTitle(); try { checkAlerts(); renderAlerts(); } catch (e) { console.warn('alerts', e); } }

async function refresh(force) {
  if (S.busy && !force) return;
  S.busy = true;
  try {
    // The recorder's files do not depend on ESPN, so the record still loads when the scoreboard does not.
    let failed = null;
    try {
      await loadBoard();
      if (isToday()) await inBatches([...S.games.values()].filter((g) => g.state === 'in'), 6, loadOdds);
      await loadCoinbase();
    } catch (err) { failed = err; }
    if (force || S.polls % RECORDED_EVERY === 0) await loadRecorded();
    if (failed) throw failed;
    const sel = S.games.get(S.sel);
    if (sel && S.view === 'game' && sel.state === 'in' && Date.now() - sel.timelineAt > 90000) await loadTimeline(sel).catch(() => {});
    S.polls += 1;
    if (S.polls % 3 === 0) store.save();
  } catch (err) { S.error = err.message || 'error'; }
  S.busy = false;
  render();
}

/* ---------- wiring ---------- */
for (const b of document.querySelectorAll('.nav button')) b.addEventListener('click', () => go(b.dataset.view === 'board' ? boardHash(S.date) : b.dataset.view === 'record' ? '#/record' : b.dataset.view === 'about' ? '#/about' : S.sel ? gameHash(S.sel) : '#/game'));
for (const b of document.querySelectorAll('#markets button')) b.addEventListener('click', () => go(gameHash(S.sel, b.dataset.market)));
$('#prev').addEventListener('click', () => go(boardHash(shiftDay(S.date, -1))));
$('#next-day').addEventListener('click', () => go(boardHash(shiftDay(S.date, 1))));
$('#today').addEventListener('click', () => go(boardHash(today())));
$('#only').addEventListener('click', () => { S.only = !S.only; renderBoard(); });
$('#bet-take').addEventListener('click', () => { const g = S.games.get(S.sel); if (g && !takeBet(g)) { $('#bet-form').hidden = false; $('#bet-line').value = (betDefault(g) || {}).line || ''; } render(); });
$('#bet-edit').addEventListener('click', () => {
  const mine = MY.find((b) => betKey(b) === `${S.date}|${S.sel}`), form = $('#bet-form');
  form.hidden = !form.hidden; if (form.hidden || !mine) return;
  $('#bet-line').value = f1(mine.line); $('#bet-price').value = priceText(mine.price); $('#bet-help').textContent = 'American odds such as −115, or cents such as 57¢.';
});
$('#bet-drop').addEventListener('click', () => { keepBets(dropBet(MY, `${S.date}|${S.sel}`)); $('#bet-form').hidden = true; render(); });
$('#bet-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const g = S.games.get(S.sel), line = Number($('#bet-line').value.trim()), price = parsePrice($('#bet-price').value);
  if (!g || !(line >= 60 && line <= 300) || !price) { $('#bet-help').textContent = !price ? 'That price could not be read. Use odds such as −115, or cents such as 57¢.' : 'The line should be a game total, such as 141.5.'; return; }
  takeBet(g, line, price); $('#bet-form').hidden = true; render();
});
foldRecord();
for (const b of document.querySelectorAll('#stand-head .th')) b.addEventListener('click', () => { const k = b.dataset.sort; S.sort = k === 'near' ? { key: 'near', dir: -1 } : S.sort.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: k === 'game' ? 1 : -1 }; S.cursor = -1; renderBoard(); });
for (const b of document.querySelectorAll('#filter button')) b.addEventListener('click', () => { S.filter = b.dataset.filter; S.cursor = -1; renderBoard(); });
for (const b of document.querySelectorAll('#mode button')) b.addEventListener('click', () => { S.mode = b.dataset.mode; try { localStorage.setItem('csl.mode', S.mode); } catch { /* the choice just will not persist */ } S.memo.clear(); renderBoard(); });
$('#cb-alerts').addEventListener('click', toggleAlerts);
window.addEventListener('hashchange', applyRoute);
let resizeTimer = 0;
window.addEventListener('resize', () => { if (!window.cslBooted) return; clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (S.view === 'game') renderGame(); if (S.view === 'board') renderBoard(); if (S.view === 'record') renderRecord(); }, 120); });
document.addEventListener('visibilitychange', () => { if (!window.cslBooted) return; if (document.hidden) store.save(); else refresh(); });
document.addEventListener('keydown', (e) => {
  if (!window.cslBooted || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (S.view === 'board') {
    const rows = boardRows();
    if (e.key === 'j' || e.key === 'ArrowDown') { S.cursor = Math.min(rows.length - 1, S.cursor + 1); renderBoard(); e.preventDefault(); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { S.cursor = Math.max(0, S.cursor - 1); renderBoard(); e.preventDefault(); }
    else if (e.key === 'Enter' && rows[S.cursor] && e.target === document.body) go(gameHash(rows[S.cursor].id, 'total', S.date));
    else if (e.key === '[') go(boardHash(shiftDay(S.date, -1)));
    else if (e.key === ']') go(boardHash(shiftDay(S.date, 1)));
    else if (e.key === 't') go(boardHash(today()));
    else if (e.key === 's') { S.filter = S.filter === 'signals' ? 'all' : 'signals'; renderBoard(); }
  } else if (S.view === 'game') {
    if (e.key === 'Escape' || e.key === 'b') go(boardHash(S.date));
  }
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
// The public record uses the same scope and payouts as the board. Only settled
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
    period.add(new Option(range, rule.version));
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
        h('span', 'gr-call', quote(r)), h('span', 'gr-final', 'Final ' + r.final), h('span', 'gr-result', r.result));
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
    if (!x.n) { status.textContent = 'No wins or losses recorded for this period.'; return; }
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
      period.disabled = false;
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
      $('#gate-wait-say').textContent = 'We’ll open the board when you’re approved. You can close this tab and return in the same browser.';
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
  try { S.model = createModel(await getJSON('model.json?v=60')); } catch { $('#pulse').textContent = 'Could not load the model file.'; return; }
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

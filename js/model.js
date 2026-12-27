// Fair-total model. Pure functions, no DOM: the same file runs in the browser and under `node --test`.
// The Python recorder (recorder/record.py) implements the same arithmetic; tests/fixtures/parity.json keeps the two honest.

export const RULES = Object.freeze({
  // The signal is judged on the edge: the model's number less the sportsbook's live total, in points, on a rolling
  // three-minute average and not on a single reading, because a basket moves the number before the book reprices.
  // The number is numberAt() below. In the first half its edge runs about 1.85 points either way at every minute, so a
  // fixed number of points is the same distance from ordinary throughout.
  buyDev: 3.5, // points the average needs for a signal
  leanDev: 2.5, // the watch tier
  boxOldSec: 180, // a box score older than this is not read: such a reading is passed over
  boxLateSec: 900, // after halftime, where nothing can signal, an older one still gives a number to show
  margin: 0.05, // and the chance must beat the price's break-even by this much
  windowSec: 180, // seconds averaged
  carrySec: 60, // the reading just before the window is carried forward if it is no older than this
  // An average exists only when the window itself holds this many readings, reaching back over all but 30 seconds of it.
  // One fresh reading and a stale one carried forward are not a three-minute average.
  minReadings: 3,
  // A signal waits for its gap to hold: the average must stay buyDev points out, on one side, at every judged reading
  // for holdSec seconds (less holdSlackSec, since readings are not exactly 30 seconds apart). A hole of runBreakSec in the
  // readings starts the count again.
  holdSec: 120, holdSlackSec: 15, runBreakSec: 150,
  averageFrom: 2, // readings from this minute on feed the average
  // The score feed is taken as stalled, and nothing is judged, when the game clock has stood this long outside halftime,
  // when this many points have gone up or the sportsbook's total has moved this far while it stood, or when a stretch at
  // one game minute began with no reading in the jumpSec seconds and jumpMin game minutes before it.
  stallSec: 300, stallPts: 4, stallLine: 4, jumpSec: 150, jumpMin: 3,
  // The first slate scored live. Signals logged from then on stand as logged, under the rule of their day (see
  // RULE_HISTORY). Earlier slates were recorded before the record began and are scored after the fact.
  liveSince: '20261119',
  // The sides the rule may call. Unders were dropped on December 6, 2026; the test for an over has not changed since
  // oversSince, so the overs from that date on are read as one record.
  sides: Object.freeze(['Over']),
  oversSince: '20261125',
  // The method now: the first slate it is scored on, and how many graded signals its test runs for. Its record starts at
  // nothing on that date; every earlier version keeps its own, under Earlier versions on the Performance page.
  methodSince: '20261228', testOf: 30,
  markets: Object.freeze(['total']), // a signal fires on the game total alone
  firstMinute: 4, // signals only between these elapsed minutes
  lastMinute: 20, // and before this one: the first half only. Halftime itself reads as minute 20 and is out
  blowoutLead: 15, // no signals at or beyond this lead
  blowoutSpread: 20, // or this pregame spread
  coast: 2, // points taken off a heavy favourite's rest-of-game estimate where the spread is that wide (recorder/record.py COAST)
  staleMs: 100000, // a live line older than this is not acted on
  measureFrom: 4, // the slate summary and the yardstick count readings between these minutes (the recorder uses the same window)
  measureTo: 34,
});

/**
 * Every version of the signal rule, oldest first: the first slate it was scored live on, and what changed.
 * The recorder holds the same list (RULE_STARTS in recorder/record.py); a test keeps the two in step.
 */
export const RULE_HISTORY = Object.freeze([
  { since: '20261119', version: '2026-11-19.2', change: 'A signal must still carry its edge on the quote showing when it fires, not only on the three-minute average.' },
  { since: '20261122', version: '2026-11-22.1', change: 'Signals stop at minute 34, not 38: the model knows nothing of fouling and clock play. An average needs three readings of its own covering two and a half minutes, and the recorder keeps a reading every 30 seconds. Team totals are dropped: their lines were implied from the total and spread, and their price was an estimate.' },
  { since: '20261125', version: '2026-11-25.1', change: 'No signal on a stalled score feed: when the game clock has stood for five minutes, when four points have gone up or the sportsbook total has moved four points while it stood, or when a game is first seen already standing still. Signals logged on such readings before this date are marked and left out of the headline record. A signal now waits for its gap to hold: the three-minute average must stay two deviations out for a further two minutes, and the signal is logged at the line and price showing then. On the slates recorded through November 24, signals that had held two minutes won 22 of 31, and the others were close to break-even. The rule was installed at about 8 PM Central on November 24, during that slate, and no further signal was logged for it.' },
  { since: '20261206', version: '2026-12-06.1', change: 'Unders dropped: the rule calls overs only. The test for an over is unchanged, so the overs logged since November 25 and those logged from this date are read as one record. Unders logged before this date are no longer shown or counted.' },
  { since: '20261228', version: '2026-12-28.1', change: 'A new number, and one threshold for signals and alerts. The model now counts possessions, fouls, free throws, turnovers and offensive rebounds as well as the score. It was fitted on 34,803 games from 2018-19 to December 2025. An over is a signal when that number stands 3.5 points or more above the live total, on its three-minute average, for two minutes in the first half. Replayed on the 37 slates to December 23, that went 67–33. The change was made on past results, before the review planned at 150 signals (139 were graded), so the record starts again from nothing and every earlier one is kept.' },
]);

/**
 * Summary of a set of fair-minus-book gaps: how far apart the two numbers ran, and how often the book
 * was at least `threshold` points low (the over side) or high (the under side). Shares are percentages;
 * `sd` is the sample standard deviation of the gap, the yardstick for how unusual a reading is.
 */
export function gapStats(gaps, threshold = RULES.buyDev) {
  const n = gaps.length;
  if (!n) return { n: 0, abs: null, low: null, high: null, mean: null, sd: null };
  let abs = 0, low = 0, high = 0, sum = 0, squares = 0;
  for (const g of gaps) { abs += Math.abs(g); sum += g; squares += g * g; if (g >= threshold) low += 1; else if (g <= -threshold) high += 1; }
  const mean = sum / n;
  return { n, abs: abs / n, low: (100 * low) / n, high: (100 * high) / n, mean, sd: n > 1 ? Math.sqrt(Math.max(0, squares - n * mean * mean) / (n - 1)) : null };
}

/** The win rate an American price needs to break even: -110 needs 52.4%. */
export function breakEven(price) {
  return price < 0 ? -price / (-price + 100) : 100 / (price + 100);
}

/**
 * Where an open signal stands on the quote showing now. `row` is the game's latest tracked reading (the last row of
 * track()), or null when there is no fresh line. The test is the one a new signal has to pass at the price: the chance
 * on this quote must still beat break-even by the margin. The three-minute average is not asked again, because the
 * question is whether the bet as logged can still be made, not whether it would fire a second time.
 * Returns { state, line, price, quoted, chance, need, moved }. state: 'on', 'gone' (the line or the game has moved),
 * 'off' (the rule would not fire here now: `why` is 'late', 'lopsided' or 'stalled'), or 'none' (no fresh line).
 */
export function signalNow(s, row) {
  const m = row ? row.markets[s.market] : null;
  if (!m || m.line == null || m.over == null) return { state: 'none' };
  if (row.stalled) return { state: 'off', why: 'stalled', line: m.line };
  const quoted = s.market === 'total' && row.quote ? row.quote[s.side === 'Over' ? 0 : 1] : null;
  // A game total showing a line but no price is off the board for the moment: nothing can be bet, so nothing is claimed.
  if (s.market === 'total' && quoted == null) return { state: 'none' };
  const price = quoted == null ? -115 : quoted, chance = s.side === 'Over' ? m.over : 1 - m.over, need = breakEven(price) + RULES.margin;
  const base = { line: m.line, price, quoted: quoted != null, chance, need, moved: m.line !== s.line };
  if (!row.eligible) return { ...base, state: 'off', why: row.t >= RULES.lastMinute ? 'late' : 'lopsided' };
  return { ...base, state: chance >= need ? 'on' : 'gone' };
}

/**
 * How long an open signal stayed bettable: the seconds from the signal to the first later reading on which it no longer
 * passed (signalNow not 'on'). rows are the game's tracked readings. Null while it has passed on every reading since.
 */
export function lastedSec(s, rows) {
  for (const row of rows) if (row.ts > s.at && signalNow(s, row).state !== 'on') return row.ts - s.at;
  return null;
}

/**
 * The public record in three figures: game totals scored live since `since` (a slate date), from the recorder's ledger.
 * units are at the price quoted when each signal fired; `late` is the same bets graded at the line showing a minute on.
 * Signals logged on a stalled score feed (marked `fault` by the recorder) are left out.
 */
export function recordOf(ledger, since) {
  const rows = (ledger || []).filter((s) => s.date >= since && !s.fault && ((s.mkt || '') === 'total' || s.market === 'Game total'));
  const out = { n: rows.length, won: 0, lost: 0, units: 0, late: { won: 0, lost: 0 }, since };
  for (const s of rows) {
    if (s.result === 'Won') { out.won += 1; out.units += s.price > 0 ? s.price / 100 : 100 / -s.price; }
    else if (s.result === 'Lost') { out.lost += 1; out.units -= 1; }
    const l = s.later && s.later['60'];
    if (l && l[2] != null && s.final != null && s.final !== l[1] && (s.result === 'Won' || s.result === 'Lost' || s.result === 'Push')) out.late[(s.final > l[1]) === (s.side === 'Over') ? 'won' : 'lost'] += 1;
  }
  return out;
}

/**
 * Whether a reading was taken on a score feed that had stopped following the game. Four signs, none of them at halftime:
 * the clock has stood longer than an ordinary stoppage; points have gone up while it stood; the sportsbook's total has
 * moved while it stood, so the book is following a game the feed is not showing; or the stretch began with no reading
 * just before it, so the game was first seen, or seen again after a hole, already standing still. Mirrors the recorder.
 */
export function stalledAt(run, ts, t, pts) {
  if (Math.abs(t - 20) < 1e-6 || t >= 40) return false;
  return ts - run.ts >= RULES.stallSec || pts - run.pts >= RULES.stallPts || (run.lo != null && run.hi - run.lo >= RULES.stallLine) || (!run.seen && ts > run.ts);
}

/**
 * The deviation to show and order the board by at `nowSec`, from a game's tracked rows: the three-minute average once
 * there is one. A page just opened has only the recorder's last average, minutes old, until three minutes of its own
 * readings are in; until then this is the mean of that average, counted as one reading, and the page's readings since.
 * For display and order only: a signal needs the full average.
 */
export function shownDev(rows, nowSec, oldSec = 600) {
  const last = rows[rows.length - 1], dev = (r) => r.markets.total;
  if (!last) return null;
  if (dev(last).avgDev != null && nowSec - last.ts <= RULES.windowSec) return dev(last).avgDev;
  let i = rows.length - 1; while (i >= 0 && dev(rows[i]).avgDev == null) i -= 1;
  const old = i >= 0 && nowSec - rows[i].ts <= oldSec ? dev(rows[i]).avgDev : null;
  const own = last.stalled ? [] : rows.slice(i + 1).filter((r) => !r.stalled && nowSec - r.ts <= RULES.windowSec && dev(r).dev != null).map((r) => dev(r).dev);
  const all = old == null ? own : [old, ...own];
  return all.length ? all.reduce((a, b) => a + b, 0) / all.length : null;
}

/** Elapsed game minutes (0-40) from ESPN's period and "MM:SS" clock. Overtime clamps to 40. */
export function elapsed(period, clock) {
  const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(clock || '');
  const left = m ? Number(m[1]) + Number(m[2]) / 60 : (parseFloat(clock) || 0) / 60;
  if (period >= 3) return 40;
  return ((period || 1) - 1) * 20 + (20 - left);
}

/** "2H 12:14" for an elapsed minute. */
export function clockLabel(t) {
  const half = t <= 20 ? 1 : 2;
  const left = Math.max(0, half * 20 - t);
  const sec = Math.round((left % 1) * 60) % 60;
  return `${half}H ${Math.floor(left)}:${String(sec).padStart(2, '0')}`;
}

/**
 * ESPN's clock occasionally jumps (7:30, then 5:07, then 7:01). A game clock cannot run faster than the wall clock,
 * and cannot run backwards, so a reading that does either is dropped.
 * Readings are [unixSeconds, elapsedMinutes, ...].
 */
export function isClockGlitch(prev, next) {
  if (!prev) return false;
  return (next[1] - prev[1]) * 60 > next[0] - prev[0] + 15 || next[1] < prev[1] - 0.05;
}

export function createModel(json) {
  const rows = new Map(json.rows.map((r) => [r.minute, r]));
  const dist = json.cdf;
  const baseYard = json.yardstick; // { total, team }: one deviation of the averaged gap, in points
  const pace = json.pace, usual = new Map(pace ? pace.usual.map((u) => [u[0], u]) : []);

  /** Possessions both teams have usually played by minute t, for this closing total and spread. */
  function usualPoss(t, total, spread) {
    const [m0, m1] = pace.minutes, tt = Math.min(m1, Math.max(m0, t)), lo = Math.min(m1 - 1, Math.floor(tt)), w = tt - lo;
    const at = (m) => { const u = usual.get(m); return u[1] + u[2] * total + u[3] * Math.abs(spread); };
    return at(lo) * (1 - w) + at(lo + 1) * w;
  }

  const foulRow = new Map(pace && pace.fouls ? pace.fouls : []);
  /** Fouls both teams have usually been called for by minute t. */
  const usualFouls = (t) => { const m = Math.min(36, Math.max(2, t)), lo = Math.min(35, Math.floor(m)); return foulRow.size ? foulRow.get(lo) * (1 - (m - lo)) + foulRow.get(lo + 1) * (m - lo) : null; };

  /**
   * The game total as the rule reads it at elapsed minute t: pregame pace for the time left, corrected for the score, the
   * possessions played, fouls, free throws, turnovers and offensive rebounds. x is a complete box reading: [unixSeconds,
   * minute, then away and home: field-goal attempts, free-throw attempts, offensive rebounds, turnovers, fouls].
   * Returns { n, fouls, usualFouls, pace, score }: the number, fouls so far and the usual count, possessions over the usual, points over pregame pace. Null outside the minutes
   * it was fitted on. Mirrors number_at in recorder/record.py.
   */
  function numberAt(pre, t, awayPts, homePts, x) {
    if (!pace || !x || t < pace.minutes[0] || t > pace.minutes[1]) return null;
    const [total, hsp] = pre, v = x.slice(2, 12), ft = v[1] + v[6], orb = v[2] + v[7], to = v[3] + v[8], fo = v[4] + v[9], share = coef(t).share, u = t / 20;
    const norm = usualPoss(x[1], total, hsp), over = v[0] + v[5] - orb + to + 0.475 * ft - norm;
    const q = { s: awayPts + homePts - total * share, pp: over, pre: total, spr: Math.abs(hsp), lead: hsp <= 0 ? homePts - awayPts : awayPts - homePts, al: Math.abs(awayPts - homePts), ft, fo, to, orb };
    let n = awayPts + homePts + total * (1 - share) + pace.intercept + pace.time[0] * u + pace.time[1] * u * u;
    for (const [k, c] of Object.entries(pace.inputs)) n += (c[0] + c[1] * u + c[2] * u * u) * q[k];
    return { n, fouls: Math.round(fo), usualFouls: usualFouls(x[1]), pace: over, score: q.s };
  }

  function coef(t) {
    const tt = Math.min(38, Math.max(2, t));
    const lo = Math.min(37, Math.floor(tt));
    const w = tt - lo;
    const a = rows.get(lo);
    const b = rows.get(lo + 1);
    const out = {};
    for (const k of Object.keys(a)) out[k] = a[k] + (b[k] - a[k]) * w;
    return out;
  }

  // Rest-of-game points for one team, and how far it is behind its pregame pace.
  function rest(c, teamTotal, oppTotal, pts, oppPts) {
    const expected = teamTotal * c.share;
    const short = expected - pts;
    const oppShort = oppTotal * c.share - oppPts;
    const lead = pts - oppPts;
    const r = c.b0 + c.b_erem * (teamTotal - expected) + c.b_short * short + c.b_oshort * oppShort
      + c.b_lead * Math.max(lead, 0) + c.b_trail * Math.max(-lead, 0)
      + c.b_lead12 * Math.max(lead - 12, 0) + c.b_trail12 * Math.max(-lead - 12, 0);
    return [Math.max(0, r), short];
  }

  /** P(standardised residual <= z), from the empirical distribution. */
  function cdf(z) {
    if (z <= dist[0][0]) return dist[0][1];
    const last = dist[dist.length - 1];
    if (z >= last[0]) return last[1];
    let i = 1;
    while (dist[i][0] < z) i += 1;
    const a = dist[i - 1];
    const b = dist[i];
    return a[1] + (b[1] - a[1]) * (z - a[0]) / (b[0] - a[0]);
  }

  /**
   * Fair finals at elapsed minute t.
   * pre = [closing total, home spread] (home spread negative when the home team is favoured).
   */
  function fair(pre, t, awayPts, homePts) {
    const homeTotal = pre[0] / 2 - pre[1] / 2;
    const awayTotal = pre[0] / 2 + pre[1] / 2;
    const c = coef(t);
    const fade = t <= 38 ? 1 : Math.max(0, (40 - t) / 2); // the last two minutes run the estimate down to the score
    const [homeRest, homeShort] = rest(c, homeTotal, awayTotal, homePts, awayPts);
    const [awayRest0, awayShort] = rest(c, awayTotal, homeTotal, awayPts, homePts);
    // A heavy favourite's second half comes in light, so where the line is lopsided its estimate is cut: all of the cut
    // until halftime, then in step with the half remaining. Signals are off in these games, so no signal changes.
    const wide = Math.abs(pre[1]) >= RULES.blowoutSpread, cut = wide ? RULES.coast * Math.max(0, Math.min(1, (40 - t) / 20)) : 0;
    const homeRestC = wide && pre[1] < 0 ? Math.max(0, homeRest - cut) : homeRest, awayRest = wide && pre[1] >= 0 ? Math.max(0, awayRest0 - cut) : awayRest0;
    const away = awayPts + awayRest * fade;
    const home = homePts + homeRestC * fade;
    const pace = (p) => (t >= 4 ? p / c.share : null);
    return {
      away, home, total: away + home,
      awayShort, homeShort,
      paceAway: pace(awayPts), paceHome: pace(homePts), paceTotal: pace(awayPts + homePts),
      sdTeam: c.sd_team, sdTotal: c.sd_total,
      pregame: { total: pre[0], away: awayTotal, home: homeTotal },
    };
  }

  /**
   * One reading against the model. bookTotal and bookSpread are DraftKings' live total and home spread, or null.
   * Returns, per market, the line, the fair number, the edge (fair minus line) in points, `sd` (the model's rest-of-game
   * standard deviation), `sigma` (the points one deviation is worth), `dev` (this reading's edge in deviations) and
   * the chance of the over. Signals are not decided here: they need the rolling average (see track).
   * opts: { yard, lopsided, num }. num: the rule's own number for this reading (numberAt), or null where there is no box
   * score to read it from: the total then has a line and no number.
   */
  function judge(pre, t, awayPts, homePts, bookTotal, bookSpread, opts = {}) {
    const yard = opts.yard || baseYard, num = opts.num;
    const f = fair(pre, t, awayPts, homePts);
    const hasBook = bookTotal != null && bookSpread != null;
    const lines = hasBook ? { total: bookTotal, away: bookTotal / 2 + bookSpread / 2, home: bookTotal / 2 - bookSpread / 2 } : null;
    // Lopsided: a pregame spread or a lead past the limits. Signals are off there, because across three seasons the fair
    // number ran about a point high in games with a 20-point spread. opts.lopsided judges only those readings instead,
    // which is how the "had signals been on" comparison is kept.
    const inWindow = t >= RULES.firstMinute && t < RULES.lastMinute;
    const lopsided = Math.abs(awayPts - homePts) >= RULES.blowoutLead || Math.abs(pre[1]) >= RULES.blowoutSpread;
    const eligible = inWindow && (opts.lopsided ? lopsided : !lopsided);
    const markets = {};
    for (const k of ['total', 'away', 'home']) {
      const m = { fair: k === 'total' && num !== undefined ? (num ? num.n : null) : f[k], line: null, edge: null, dev: null, sd: k === 'total' ? f.sdTotal : f.sdTeam, sigma: k === 'total' ? yard.total : yard.team,
        over: null, side: null, chance: null, price: null, quoted: false, avgEdge: null, avgDev: null, reach: 0, signal: null };
      if (lines) m.line = lines[k];
      if (lines && m.fair != null) {
        m.edge = m.fair - m.line;
        m.dev = m.edge / m.sigma;
        m.over = 1 - cdf((m.line - m.fair) / m.sd);
        m.side = m.edge >= 0 ? 'Over' : 'Under';
        m.chance = m.side === 'Over' ? m.over : 1 - m.over;
      }
      markets[k] = m;
    }
    return { fair: f, markets, eligible, lopsided };
  }

  /**
   * A game's readings, each judged on the rolling average of its gap: the readings of the last `windowSec` seconds plus
   * the one just before them, carried forward. Per market this adds avgEdge (points), avgDev (deviations), the side,
   * chance and price that go with the average, `reach` (avgDev, or 0 when the game is not eligible or the price leaves
   * no room) and the signal: 'buy' at buyDev, 'lean' at leanDev, else null. No average exists until the window holds
   * minReadings readings reaching back over most of it.
   * readings: [[unixSeconds, elapsedMinutes, awayPts, homePts, bookTotal, bookSpread, overPrice, underPrice], ...]
   * opts: { yard, buyDev, windowSec, box }. windowSec 0 judges single readings. box: the game's box readings, complete
   * ones, oldest first; given, the total is judged on numberAt, and a reading with none from the last boxOldSec seconds is
   * marked `blind` and passed over. Left out, it is judged on the older fair number, as slates before the rule were.
   */
  function track(pre, readings, opts = {}) {
    const windowSec = opts.windowSec == null ? RULES.windowSec : opts.windowSec;
    const buyDev = opts.buyDev == null ? RULES.buyDev : opts.buyDev, sides = opts.sides || RULES.sides;
    const cover = Math.max(0, windowSec - 30);
    const keys = ['total', 'away', 'home'];
    let hist = [];
    const out = [];
    let run = null, prev = null;
    for (const r of readings) {
      // Every reading keeps the clock's history, with a line or without one: `run` is the stretch of readings at one
      // game minute, when it began, the points then, the book's lowest and highest total in it, and whether the clock
      // was seen to tick into it.
      if (!run || Math.abs(r[1] - run.t) > 1e-6) run = { t: r[1], ts: r[0], pts: r[2] + r[3], lo: null, hi: null, seen: !!prev && r[0] - prev[0] <= RULES.jumpSec && r[1] - prev[1] >= -0.5 && r[1] - prev[1] <= RULES.jumpMin };
      prev = r;
      if (r[4] != null) { run.lo = run.lo == null ? r[4] : Math.min(run.lo, r[4]); run.hi = run.hi == null ? r[4] : Math.max(run.hi, r[4]); }
      if (r[4] == null || r[5] == null || r[1] < RULES.averageFrom) continue;
      let num;
      if (opts.box) { let x = null; for (const b of opts.box) { if (b[0] > r[0]) break; x = b; } num = x && r[0] - x[0] <= (r[1] < RULES.lastMinute ? RULES.boxOldSec : RULES.boxLateSec) ? numberAt(pre, r[1], r[2], r[3], x) : null; }
      const j = judge(pre, r[1], r[2], r[3], r[4], r[5], { ...opts, num });
      // A reading taken while the score feed was not following the game has no average and empties the window, so
      // nothing is judged on it and the average starts again once the feed moves.
      if (opts.guard !== false && stalledAt(run, r[0], r[1], r[2] + r[3])) {
        hist = [];
        out.push({ ts: r[0], t: r[1], away: r[2], home: r[3], ready: false, stalled: true, quote: [r[6] == null ? null : r[6], r[7] == null ? null : r[7]], ...j });
        continue;
      }
      if (num === null) { out.push({ ts: r[0], t: r[1], away: r[2], home: r[3], ready: false, stalled: false, blind: true, quote: [r[6] == null ? null : r[6], r[7] == null ? null : r[7]], ...j }); continue; }
      hist.push({ ts: r[0], e: keys.map((k) => j.markets[k].edge) });
      const first = hist.findIndex((x) => r[0] - x.ts <= windowSec);
      const carried = windowSec > 0 && first > 0 && r[0] - windowSec - hist[first - 1].ts <= RULES.carrySec;
      const use = hist.slice(carried ? first - 1 : first);
      const ready = windowSec === 0 || (hist.length - first >= RULES.minReadings && r[0] - hist[first].ts >= cover);
      hist = hist.slice(Math.max(0, first - 1));
      keys.forEach((k, i) => {
        const m = j.markets[k];
        if (!ready) return;
        m.avgEdge = use.reduce((sum, x) => sum + x.e[i], 0) / use.length;
        m.avgDev = m.avgEdge / m.sigma;
        // The average decides whether there is a signal and on which side. The chance stays the one judge() worked out
        // on this reading's own gap, because the line and price shown are the ones on screen now.
        m.side = m.avgEdge >= 0 ? 'Over' : 'Under';
        m.chance = m.side === 'Over' ? m.over : 1 - m.over;
        const quoted = k === 'total' ? (m.side === 'Over' ? r[6] : r[7]) : null;
        m.price = quoted == null ? -115 : quoted;
        m.quoted = quoted != null;
        const size = Math.abs(m.avgDev);
        const callable = sides.includes(m.side); // overs only: the other side is measured and never called
        m.reach = callable && j.eligible && size > 0 && m.chance >= breakEven(m.price) + RULES.margin ? size : 0;
        if (m.reach >= buyDev) m.signal = 'buy';
        else if (callable && j.eligible && size >= RULES.leanDev) m.signal = 'lean';
      });
      out.push({ ts: r[0], t: r[1], away: r[2], home: r[3], ready, stalled: false, quote: [r[6] == null ? null : r[6], r[7] == null ? null : r[7]], ...(num ? { num } : {}), ...j });
    }
    return out;
  }

  /**
   * Signals in a game's readings: the first reading per market and side whose rolling average is buyDev deviations out.
   * finals: {away, home} once the game is over, else null.
   * opts: { yard, buyDev, windowSec, armDev, lopsided, markets }. armDev, when given, also requires the reading before it to
   * have been that far out on the same side (only used by the single-reading comparison rules). markets: where a signal
   * may fire. The rule is the game total alone, the one market with a posted line and price.
   */
  function signalsFor(pre, readings, finals, opts = {}) {
    const fired = new Set();
    const out = [];
    const armDev = opts.armDev == null ? null : opts.armDev;
    const keys = opts.markets || RULES.markets;
    const buyDev = opts.buyDev == null ? RULES.buyDev : opts.buyDev, holdSec = opts.holdSec == null ? RULES.holdSec : opts.holdSec;
    let prev = {}, since = {}, lastTs = null;
    for (const row of track(pre, readings, opts)) {
      if (row.blind) continue; // no box score to read: it neither counts nor breaks a hold
      const cur = {};
      // The hold is counted over judged readings only: one with no average, on a stalled feed or outside the window
      // starts it again, and so does a hole in the readings.
      if (!row.ready || row.stalled || !row.eligible) { since = {}; lastTs = null; } else { if (lastTs != null && row.ts - lastTs > RULES.runBreakSec) since = {}; lastTs = row.ts; }
      for (const k of keys) {
        const m = row.markets[k];
        if (lastTs != null && m.avgDev != null && Math.abs(m.avgDev) >= buyDev) { if (!since[k] || since[k].side !== m.side) since[k] = { side: m.side, ts: row.ts }; } else delete since[k];
        if (!m.reach) continue;
        cur[k] = { side: m.side, reach: m.reach };
        const key = k + m.side;
        const armed = armDev == null || (prev[k] && prev[k].side === m.side && prev[k].reach >= armDev);
        const held = holdSec <= 0 || (since[k] && row.ts - since[k].ts >= holdSec - RULES.holdSlackSec);
        if (m.signal !== 'buy' || !held || !armed || fired.has(key)) continue;
        fired.add(key);
        const final = finals ? (k === 'total' ? finals.away + finals.home : finals[k]) : null;
        out.push({
          market: k, side: m.side, at: row.ts, minute: row.t, score: `${row.away}-${row.home}`,
          line: m.line, fair: m.fair, edge: m.avgEdge, dev: m.avgDev, sigma: m.sigma, chance: m.chance,
          price: m.price, priced: m.quoted ? 'DraftKings' : 'assumed', ...(row.num ? { fouls: row.num.fouls, pace: row.num.pace } : {}),
          final,
          result: final == null ? 'Pending' : final === m.line ? 'Push' : (final > m.line) === (m.side === 'Over') ? 'Won' : 'Lost',
        });
      }
      prev = cur;
    }
    return out;
  }

  /**
   * The worst line still worth taking on one side at a price: the furthest half-point from the line showing at which the
   * chance still beats the price's break-even by the margin. m is a market of a tracked reading. Null when the line
   * showing does not pass, so there is nothing to take.
   */
  function goodTo(m, side, price) {
    if (!m || m.line == null || m.fair == null || !m.sd || price == null) return null;
    const need = breakEven(price) + RULES.margin, step = side === 'Over' ? 0.5 : -0.5;
    const chance = (line) => { const over = 1 - cdf((line - m.fair) / m.sd); return side === 'Over' ? over : 1 - over; };
    if (chance(m.line) < need) return null;
    let line = m.line;
    for (let i = 0; i < 12 && chance(line + step) >= need; i += 1) line += step;
    return line;
  }

  /**
   * What the over on a market is worth at `line`, in cents: the model's chance there less the rule's margin, rounded down.
   * A contract at that total can cost this much and still pass the rule's price test, before any fee. null without a fair value.
   */
  function worth(m, line) {
    if (!m || m.fair == null || !m.sd || line == null) return null;
    return Math.floor(100 * (1 - cdf((line - m.fair) / m.sd) - RULES.margin) + 1e-9);
  }

  return { coef, cdf, fair, numberAt, judge, track, signalsFor, goodTo, worth, yardstick: baseYard, share: (t) => (t <= 0 ? 0 : t >= 40 ? 1 : coef(t).share) };
}

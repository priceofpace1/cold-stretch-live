// What the pages say, in plain words. Pure functions, so every state of a slate can be tested.

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/**
 * The Overview in one sentence, read out by a screen reader as the page's heading.
 * d: { loaded, live, on: [{ call, name }], near: { name, dev } | null, ahead: { n, when } | null }.
 */
export function overviewHead(d) {
  if (!d.loaded) return 'Loading the slate.';
  if (d.on && d.on.length) return `${plural(d.on.length, 'signal')} standing. ${d.on[0].call}, ${d.on[0].name}.`;
  if (d.live) return `${plural(d.live, 'live market')}, no signal standing.${d.near ? ` Closest: ${d.near.name}, ${d.near.dev.toFixed(1)} points over the line.` : ''}`;
  return d.ahead ? `No live markets. ${plural(d.ahead.n, 'game')} next, from ${d.ahead.when}.` : 'No live markets.';
}

/**
 * How often a game standing at this edge, in points, went on to signal within the next ten minutes: every first-half reading
 * of the 28 slates from November 26 to December 23, 2026. A count of what has happened, not a forecast of the bet. Returns
 * a share, or null outside the minutes a signal can fire.
 */
const CHANCE = Object.freeze({ early: [[1, 0.002], [1.5, 0.004], [2, 0.02], [2.5, 0.05], [3, 0.11], [3.5, 0.23], [Infinity, 0.58]], end: [[2, 0.001], [2.5, 0.01], [3, 0.04], [3.5, 0.13], [Infinity, 0.57]] });
export function alertChance(edge, minute) {
  if (edge == null || !(minute >= 4 && minute < 20)) return null;
  return CHANCE[minute < 17 ? 'early' : 'end'].find(([below]) => edge < below)[1];
}
export const chanceText = (p) => (p == null ? '–' : p < 0.0095 ? '<1%' : `${Math.round(100 * p)}%`);

const mss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
/** An edge in points, with its sign. */
const edge = (v) => (v == null || !Number.isFinite(v) ? '–' : `${v < -0.05 ? '−' : v > 0.05 ? '+' : ''}${Math.abs(v).toFixed(1)}`);
export { edge, mss };

/**
 * What stands behind the number, in a sentence. d: { fouls, usualFouls, pace (possessions over the usual) }.
 */
export function behindWords(d) {
  const f = d.usualFouls == null ? 0 : d.fouls - d.usualFouls, F = f >= 2 ? 1 : f <= -2 ? -1 : 0, P = d.pace >= 2 ? 1 : d.pace <= -2 ? -1 : 0;
  if (F > 0 && P > 0) return 'More fouls and a faster game than usual. Both tend to last.';
  if (F < 0 && P < 0) return 'Fewer fouls and a slower game than usual. Both tend to last.';
  if (F > 0) return `More fouls than usual, which means more free throws to come${P < 0 ? ', though the game is slow' : ''}.`;
  if (P > 0) return `A faster game than usual, which tends to last${F < 0 ? ', though few fouls' : ''}.`;
  if (F < 0) return 'Fewer fouls than usual, which holds the number down.';
  if (P < 0) return 'A slower game than usual, which holds the number down.';
  return 'Fouls and pace are both close to usual.';
}

/**
 * The rule as six tests, each with where the game stands on it.
 * d: { dev, held (seconds), minute, spread, lead, chance (0 to 1), need (0 to 1) }, any of them null; r: the rules.
 */
export function confirmChecks(d, r) {
  const has = (v) => v != null && Number.isFinite(v), pct = (v, n = 0) => `${(100 * v).toFixed(n)}%`;
  return [
    { text: `Edge ${r.buyDev.toFixed(1)} points or more`, value: edge(d.dev), ok: has(d.dev) && d.dev >= r.buyDev },
    { text: `Held ${r.holdSec / 60} minutes`, value: has(d.held) ? mss(d.held) : '0:00', ok: has(d.held) && d.held >= r.holdSec - r.holdSlackSec },
    { text: `First half, from minute ${r.firstMinute}`, value: has(d.minute) ? d.minute.toFixed(1) : '–', ok: has(d.minute) && d.minute >= r.firstMinute && d.minute < r.lastMinute },
    { text: `Pregame spread under ${r.blowoutSpread}`, value: has(d.spread) ? Math.abs(d.spread).toFixed(1) : '–', ok: has(d.spread) && Math.abs(d.spread) < r.blowoutSpread },
    { text: `Lead under ${r.blowoutLead}`, value: has(d.lead) ? String(Math.abs(d.lead)) : '–', ok: has(d.lead) && Math.abs(d.lead) < r.blowoutLead },
    { text: has(d.need) ? `Model chance ${pct(d.need, 1)} or more` : 'Model chance over the price', value: has(d.chance) ? pct(d.chance) : '–', ok: has(d.chance) && has(d.need) && d.chance >= d.need },
  ];
}

/** Why a live game cannot signal at the moment, in a few words for a row and a sentence for its panel. '' when it can. */
export function blockWords(b, r) {
  const W = {
    noline: ['no pregame line', 'The sportsbook posted no pregame total, so there is nothing to measure this game against.'],
    spread: [`spread ${r.blowoutSpread} or more`, `Signals are off in games with a pregame spread of ${r.blowoutSpread} or more, where the model runs high.`],
    early: [`before minute ${r.firstMinute}`, `Signals start at minute ${r.firstMinute}.`],
    late: ['second half', 'Signals are first half only. After halftime the same gap has been worth less.'],
    lead: [`lead ${r.blowoutLead} or more`, `Signals are off while the lead is ${r.blowoutLead} or more. This game comes back if it tightens.`],
    dark: ['no live line', 'Paused. The sportsbook is not showing a live line; this resumes by itself when it does.'],
    nobox: ['no foul count', 'Paused. The live box score is not coming through, and the number needs it.'],
    stalled: ['score feed stalled', 'Paused. The score feed has stopped following the game; this resumes by itself when it does.'],
  };
  return W[b] || ['', ''];
}

/** What stands between a game that can signal and a signal. d: { dev, held (seconds or null), priced (the chance clears the price) }. */
export function whyNot(d, r) {
  if (d.dev == null) return 'Measuring. The average needs three minutes of readings.';
  if (d.dev < 0) return 'The market is above the model. Only overs signal.';
  if (d.dev < r.buyDev) return `Needs ${Math.max(0.1, r.buyDev - d.dev).toFixed(1)} points more, held for ${r.holdSec / 60 === 2 ? 'two' : r.holdSec / 60} minutes.`;
  if (d.held == null) return 'Past the threshold, and measuring how long it has held.';
  if (d.held < r.holdSec - r.holdSlackSec) return `Past the threshold. Held ${mss(d.held)} of the ${mss(r.holdSec)} it needs.`;
  return 'Past the threshold and held, but the price leaves too little room.';
}

/** What a balance of `units` with a standard error of `se` amounts to, said plainly. */
export function proofWords(units, se) {
  if (units > 2 * se) return 'Ahead by more than chance alone would usually explain.';
  if (units > 0) return 'Ahead, but not yet proof.';
  if (units > -2 * se) return 'Behind, within what chance can do.';
  return 'Behind by more than chance alone would usually explain.';
}

/**
 * Games still to tip, grouped by start time, each with the stretch in which its first half can signal: roughly 6 to 47
 * minutes after the tip. games: [{ start (ISO), name }], in any order. Tips within five minutes of each other are one group.
 */
export function windowsOf(games) {
  const G = [];
  for (const g of games.map((x) => ({ ...x, at: Date.parse(x.start) })).filter((x) => Number.isFinite(x.at)).sort((a, b) => a.at - b.at)) {
    const last = G[G.length - 1];
    if (last && g.at - last.at <= 300000) last.games.push(g); else G.push({ at: g.at, from: g.at + 6 * 60000, to: g.at + 47 * 60000, games: [g] });
  }
  return G;
}

const price = (p) => `${p > 0 ? '+' : '−'}${Math.abs(p)}`;

/**
 * An open signal against the quote showing now, in a few words. `now` is model.signalNow()'s answer;
 * limits: { lastMinute, lead } from the rules. Returns { text, on }: `on` is true only while the bet can still be made.
 */
export function signalWords(now, limits) {
  if (!now || now.state === 'none') return { text: 'No live line right now', on: false };
  if (now.state === 'off') return { text: now.why === 'stalled' ? 'The score feed has stalled' : now.why === 'late' ? 'Past halftime, where signals stop' : `Lead of ${limits.lead} or more, where signals are off`, on: false };
  const line = now.line.toFixed(1);
  // The line named is the one showing now; the row above it carries the line the signal fired at.
  if (now.state === 'on') return { text: `Still on at ${line}${now.quoted ? ` (${price(now.price)})` : ''}`, on: true };
  return { text: `Edge gone at ${line}`, on: false };
}

const american = (p) => `${p > 0 ? '+' : '−'}${Math.abs(Math.round(p))}`;

/**
 * The words on the bet button of an open signal. venue: { key, name }. For the sportsbook, q is { line, price, goodTo }
 * on the quote showing now; for a prediction market, q is the best contract on the signal's side { line, price } with
 * price in dollars. Returns { label, note }.
 */
export function betWords(venue, side, q) {
  const s = side.toLowerCase();
  if (venue.key === 'book') {
    const further = q.goodTo != null && q.goodTo !== q.line;
    return { label: `Bet ${s} ${q.line.toFixed(1)} at ${american(q.price)}`, note: further ? `Worth taking ${side === 'Over' ? 'up' : 'down'} to ${q.goodTo.toFixed(1)} at that price.` : 'Not worth taking at a worse line.' };
  }
  return { label: `Buy ${s} ${q.line.toFixed(1)} at ${Math.round(q.price * 100)}¢ on ${venue.name}`, note: '' };
}

/** How long ago a signal fired, for the minutes it is fresh. */
export function agoWords(seconds) {
  if (seconds < 60) return 'just now';
  const m = Math.floor(seconds / 60);
  return m < 60 ? `${m} min ago` : '';
}

/** How long a signal stayed bettable before its edge went, to tack on after "Edge gone at 125.5". */
export function lastedWords(seconds) {
  return seconds < 90 ? `after ${Math.max(10, Math.round(seconds / 10) * 10)} sec` : `after ${Math.round(seconds / 60)} min`;
}

/**
 * Each rule there has been, in a line a reader can hold in mind. Keyed by the rule's version (js/model.js RULE_HISTORY);
 * shown beside the signals on the board and the game page and against each rule's own record. `dev` is one deviation in
 * points as a string, where it is known.
 */
export const RULE_BRIEF = Object.freeze({
  '2026-11-19.2': 'the three-minute average gap 2 deviations out, logged the moment it got there, minutes 4 to 38, game and team totals',
  '2026-11-22.1': 'the three-minute average gap 2 deviations out, logged the moment it got there, minutes 4 to 34, game totals only',
  '2026-11-25.1': 'the three-minute average gap 2 deviations out and held there 2 minutes, minutes 4 to 34, game totals only, nothing on a stalled score feed',
  '2026-12-06.1': 'overs only: the three-minute average gap 2 deviations out on the over and held there 2 minutes, minutes 4 to 34, game totals only, nothing on a stalled score feed',
  '2026-12-28.1': 'overs only: the new number, which counts fouls and possessions, 3.5 points over the line on its three-minute average and held there 2 minutes, first half only',
});
/** The same rules as the board says them: shorter, with the distance in points where the day's deviation is known. */
const RULE_SHORT = Object.freeze({
  '2026-11-19.2': (pts) => `three-minute average gap of 2 deviations${pts}, logged when first reached, minutes 4 to 38`,
  '2026-11-22.1': (pts) => `three-minute average gap of 2 deviations${pts}, logged when first reached, minutes 4 to 34`,
  '2026-11-25.1': (pts) => `three-minute average gap of 2 deviations${pts}, held 2 minutes, minutes 4 to 34`,
  '2026-12-06.1': (pts) => `overs only, three-minute average gap of 2 deviations${pts}, held 2 minutes, minutes 4 to 34`,
  '2026-12-28.1': () => 'overs only, model 3.5 points or more over the line for 2 minutes, first half only',
});
export function ruleLine(d) {
  const short = RULE_SHORT[d.version];
  if (!short) return '';
  const said = `${short(d.dev ? ` (${(2 * d.dev).toFixed(1)} points ${d.current && d.today !== false ? 'today' : 'that day'})` : '')}, and the model’s chance at least 5 points over the price’s break-even.`;
  if (d.before) return `From before the record began, and judged afterwards: ${said}`;
  return `${d.current ? `Signal rule since ${d.since}` : `Signal rule on this slate (since ${d.since})`}: ${said}`;
}

/**
 * The two halves of the live board. `on`: a signal stands. `callable`: the game is inside the rule's window, spread and
 * lead. `dev`: the three-minute average edge in points with its sign, null where there is no line. A game that can
 * signal is one whose signal stands, or that is callable and measured; every other live game cannot right now.
 */
export const canSignal = (x) => !!(x.on || (x.callable && x.dev != null));

/** The board's order, for sort(): standing signals, then games that can signal, then those that cannot, each from the biggest edge down; games with no line last. */
export function nearer(a, b) {
  const group = (x) => (x.on ? 3 : canSignal(x) ? 2 : x.dev != null ? 1 : 0), v = (x) => (x.dev == null ? -99 : x.dev);
  return group(b) - group(a) || v(b) - v(a);
}

/**
 * How the sportsbook's line moved after the overs logged since `since` (recorder/record.py move_of): the average ten
 * minutes on and its standard error, how many rose and fell, the same from the line a minute after, and the two halves
 * apart. null with fewer than 20 to go on.
 */
export function moveStats(rows, since) {
  const R = rows.filter((r) => r.kind === 'rule' && r.date >= since && r.at600 != null);
  const mean = (v) => { const n = v.length, avg = v.reduce((a, b) => a + b, 0) / n; return { n, avg, se: Math.sqrt(v.reduce((a, b) => a + (b - avg) ** 2, 0) / (n - 1) / n) }; };
  if (R.length < 20) return null;
  const d = R.map((r) => r.at600 - r.line), late = R.filter((r) => r.at60 != null).map((r) => r.at600 - r.at60), a = R.filter((r) => r.t < 20).map((r) => r.at600 - r.line), b = R.filter((r) => r.t >= 20).map((r) => r.at600 - r.line);
  return { all: mean(d), up: d.filter((x) => x > 0).length, down: d.filter((x) => x < 0).length, late: late.length > 1 ? mean(late) : null, first: a.length >= 10 ? mean(a) : null, later: b.length >= 10 ? mean(b) : null };
}

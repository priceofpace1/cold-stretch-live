// The board's headline and the line under it, in plain words. Pure functions, so every state of a slate can be tested.

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const settled = (s) => `${s.won} won, ${s.lost} lost${s.pushed ? `, ${s.pushed} pushed` : ''}`;

/**
 * d: { loaded, today, weekday, games, live, ahead, nextTip, anyFinal, readings, apart, firstMinute, afterFact,
 *      signals: { n, open, on, won, lost, pushed } } (on: open signals that still pass on the quote showing)
 * The headline says what there is to act on; the standfirst says what a signal is and how close the two numbers ran.
 */
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** A count as a word, the way a headline writes it; past ninety-nine it stays a figure. */
export const numWord = (n) => (n < 20 ? ONES[n] : n < 100 ? TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '') : String(n));
const Cap = (n) => { const w = numWord(n); return w[0].toUpperCase() + w.slice(1); };

/**
 * The board's headline and the explanation under it, for every state of a slate. Beyond the counts it takes
 * `on`: the games whose signal stands right now, furthest out first, each { name, dev, min };
 * `near`: the live game closest to a signal that is not one, { name, dev }, or null; `buy` and `holdMin` from the rule.
 * A gap is a disagreement between a model and a market. The wording never says the market is wrong.
 */
export function boardWords(d) {
  const s = d.signals || { n: 0, open: 0, won: 0, lost: 0, pushed: 0 };
  if (!d.loaded) return { head: 'Loading the slate.', sub: '' };
  if (!d.games) return { head: 'No games on this date.', sub: '' };
  const from = `Signals can fire from minute ${d.firstMinute} of each game.`;
  const are = (n, rest) => `${Cap(n)} ${n === 1 ? 'is' : 'are'} ${rest}`;
  if (!d.readings) {
    if (d.today && d.live) return { head: `${Cap(d.live)} ${d.live === 1 ? 'game is' : 'games are'} underway. The first lines are coming in.`, sub: from };
    if (d.ahead && !d.anyFinal) return { head: `No games are underway. ${are(d.ahead, `on ${d.today ? 'today’s' : 'this'} board`)}, the first at ${d.nextTip}.`, sub: `The board fills in at tip-off. ${from}` };
    if (d.today && d.ahead) return { head: `No games are underway. ${are(d.ahead, 'still to tip')}, the next at ${d.nextTip}.`, sub: `No live line has been recorded yet today. ${from}` };
    return { head: 'No live lines were recorded for this slate.', sub: 'ESPN drops the live line at the final whistle, so a slate can only be measured while the recorder is running.' };
  }
  const apart = `Across ${d.readings === 1 ? '1 reading' : `${Number(d.readings).toLocaleString('en-US')} readings`} the sportsbook and the fair number have been ${d.apart.toFixed(1)} points apart on average.`;
  const done = s.won + s.lost + s.pushed, buy = d.buy || 2, hold = d.holdMin || 2;
  const needs = `A signal needs the three-minute average ${buy} deviations from fair, held for ${numWord(hold)} minutes.`;
  if (d.today && d.live) {
    const on = d.on || [], near = d.near || null, waiting = s.open - on.length;
    const today = done || waiting > 0 ? ` Today so far: ${settled(s)}${waiting > 0 ? `, ${waiting} waiting on a result` : ''}.` : '';
    if (on.length) {
      const head = on.length === 1 ? `One total is out of line with the model: ${on[0].name}.`
        : on.length === 2 ? `Two totals are out of line with the model: ${on[0].name} and ${on[1].name}.`
          : `${Cap(on.length)} games meet the signal criteria, led by ${on[0].name}.`;
      const where = on.length === 1 ? 'The sportsbook’s live total there' : `At ${on[0].name} the sportsbook’s live total`;
      return { head, sub: `${where} has stood ${on[0].dev.toFixed(1)} deviations from the model’s fair number for ${plural(on[0].min, 'minute')}. That is a disagreement between a model and a market, logged before the result is known. It does not mean the market is wrong.${today}` };
    }
    if (near && near.dev >= (d.lean || 1.5)) return { head: `A gap is building at ${near.name}.`, sub: `Its three-minute average is ${near.dev.toFixed(1)} deviations from fair. ${needs}${today}` };
    // only the games with a sportsbook line are being measured; where that is fewer than are live, the sentence says so
    const n = d.measured == null ? d.live : d.measured, lined = n < d.live ? ' with a line' : '';
    const head = n === 0 ? (d.live === 1 ? 'The one live game has no sportsbook line.' : `None of the ${numWord(d.live)} live games has a sportsbook line.`)
      : n === 1 ? `No material gap in the one live game${lined}.` : `No material gaps across ${numWord(n)} live games${lined}.`;
    return { head, sub: `${needs}${near ? ` The closest game is ${near.name}, at ${near.dev.toFixed(1)}.` : ''}${today}${d.record ? '' : ` ${apart}`}` };
  }
  const tally = `${plural(s.n, 'signal')}, ${settled(s)}${s.open ? `, ${s.open} open` : ''}`;
  const head = d.today && d.ahead ? (s.n ? `${Cap(s.n)} ${s.n === 1 ? 'signal' : 'signals'} so far today: ${settled(s)}${s.open ? `, ${s.open} open` : ''}.` : 'No signal so far today.')
    : d.today ? (s.n ? `The slate is final: ${tally}.` : 'The slate is final. No signal was logged.')
      : s.n ? `${d.weekday}’s slate: ${tally}.` : `No signal was logged on ${d.weekday}.`;
  const what = 'A signal is logged when the sportsbook’s live total stays well away from the fair number and the model’s chance clears the price’s break-even by 5 points.';
  const next = d.today && d.ahead ? ` ${d.ahead === 1 ? 'One game is' : `${d.ahead} games are`} still to tip; the next is at ${d.nextTip}.` : '';
  const scored = d.afterFact && s.n ? ' This slate was scored after the fact, under a rule set later.' : '';
  return { head, sub: `${what} ${apart.replace('have been', d.today ? 'have been' : 'were')}${next}${scored}` };
}

const price = (p) => `${p > 0 ? '+' : '−'}${Math.abs(p)}`;

/**
 * An open signal against the quote showing now, in a few words. `now` is model.signalNow()'s answer;
 * limits: { lastMinute, lead } from the rules. Returns { text, on }: `on` is true only while the bet can still be made.
 */
export function signalWords(now, limits) {
  if (!now || now.state === 'none') return { text: 'No live line right now', on: false };
  if (now.state === 'off') return { text: now.why === 'stalled' ? 'The score feed has stalled' : now.why === 'late' ? `Past minute ${limits.lastMinute}, where signals stop` : `Lead of ${limits.lead} or more, where signals are off`, on: false };
  const line = now.line.toFixed(1);
  // The line named is the one showing now; the row above it carries the line the signal fired at.
  if (now.state === 'on') return { text: `Still on at ${line}${now.quoted ? ` (${price(now.price)})` : ''}`, on: true };
  return { text: `Edge gone at ${line}`, on: false };
}

/**
 * A live game nearing a signal, for the board's watch list. d: { dev, lean, book, fair }, dev being the three-minute
 * average in deviations. Returns { side, on, text }: `on` from the watch tier up.
 */
export function watchWords(d) {
  const side = d.dev > 0 ? 'over' : 'under', on = Math.abs(d.dev) >= d.lean, nums = `book ${d.book.toFixed(1)}, fair ${d.fair.toFixed(1)}`;
  if (d.run != null && d.buy != null && Math.abs(d.dev) >= d.buy) { // far enough out: what is left is the hold
    const need = Math.round(d.hold / 60), had = Math.floor(d.run / 60);
    return { side, on: true, text: d.run < d.hold ? `Building on the ${side}, ${had} of ${need} minutes: ${nums}` : `Held ${had} min on the ${side}, not a bet at this line and price: ${nums}` };
  }
  return { side, on, text: `${on ? 'On watch for the' : 'Leaning to the'} ${side}: book ${d.book.toFixed(1)}, fair ${d.fair.toFixed(1)}` };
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
});
/** The same rules as the board says them: shorter, with the distance in points where the day's deviation is known. */
const RULE_SHORT = Object.freeze({
  '2026-11-19.2': (pts) => `three-minute average gap of 2 deviations${pts}, logged when first reached, minutes 4 to 38`,
  '2026-11-22.1': (pts) => `three-minute average gap of 2 deviations${pts}, logged when first reached, minutes 4 to 34`,
  '2026-11-25.1': (pts) => `three-minute average gap of 2 deviations${pts}, held 2 minutes, minutes 4 to 34`,
  '2026-12-06.1': (pts) => `overs only, three-minute average gap of 2 deviations${pts}, held 2 minutes, minutes 4 to 34`,
});
export function ruleLine(d) {
  const short = RULE_SHORT[d.version];
  if (!short) return '';
  const said = `${short(d.dev ? ` (${(2 * d.dev).toFixed(1)} points ${d.current ? 'today' : 'that day'})` : '')}, and the model’s chance at least 5 points over the price’s break-even.`;
  if (d.before) return `From before the record began, and judged afterwards under the rule now in force: ${said}`;
  return `${d.current ? `Signal rule since ${d.since}` : `Signal rule on this slate (since ${d.since})`}: ${said}`;
}

/**
 * The two halves of the live board. `on`: a signal stands. `callable`: the game is inside the rule's window, spread and
 * lead. `dev`: the three-minute average gap in deviations with its sign, null where there is no line. A game that can
 * signal is one whose signal stands, or that is callable and measured; every other live game cannot right now.
 */
export const canSignal = (x) => !!(x.on || (x.callable && x.dev != null));

/** The board's order, for sort(): standing signals, then games that can signal, then those that cannot, each from the highest deviation down; games with no line last. */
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

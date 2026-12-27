// What the pages say in every state of a slate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overviewHead, alertChance, chanceText, edge, behindWords, mss, confirmChecks, blockWords, whyNot, proofWords, windowsOf, signalWords, agoWords, lastedWords } from '../js/words.js';
import { RULES } from '../js/model.js';

test('the Overview says in one sentence what there is to act on', () => {
  assert.equal(overviewHead({ loaded: false }), 'Loading the slate.');
  assert.equal(overviewHead({ loaded: true, live: 23, on: [{ call: 'Over 157.5', name: 'Richmond at East Carolina' }] }), '1 signal standing. Over 157.5, Richmond at East Carolina.');
  assert.equal(overviewHead({ loaded: true, live: 23, on: [], near: { name: 'A at B', dev: 1.72 } }), '23 live markets, no signal standing. Closest: A at B, 1.7 points over the line.');
  assert.equal(overviewHead({ loaded: true, live: 0, on: [], ahead: { n: 4, when: 'Sun, Dec 27, 1:00 PM' } }), 'No live markets. 4 games next, from Sun, Dec 27, 1:00 PM.');
  assert.equal(overviewHead({ loaded: true, live: 0, on: [] }), 'No live markets.');
});

test('the chance of a signal rises with the edge, is lower near halftime, and exists only where one can fire', () => {
  const E = [-1, 1.2, 1.7, 2.2, 2.7, 3.2, 3.9];
  for (const minute of [10, 18]) { const c = E.map((d) => alertChance(d, minute)); assert.deepEqual(c, [...c].sort((a, b) => a - b)); }
  for (const d of E.slice(1)) assert.ok(alertChance(d, 18) <= alertChance(d, 10));
  for (const m of [3.9, 20, 25, null]) assert.equal(alertChance(4, m), null);
  assert.equal(alertChance(null, 10), null);
  assert.deepEqual([null, 0.003, 0.01, 0.14, 0.52].map(chanceText), ['–', '<1%', '1%', '14%', '52%']);
});

test('the rule is shown as six tests, each with where the game stands on it', () => {
  const on = confirmChecks({ dev: 4.06, held: 120, minute: 14.6, spread: -2.5, lead: -1, chance: 0.66, need: 0.595 }, RULES);
  assert.deepEqual(on.map((c) => c.ok), [true, true, true, true, true, true]);
  assert.deepEqual(on.map((c) => c.value), ['+4.1', '2:00', '14.6', '2.5', '1', '66%']);
  assert.equal(on[5].text, 'Model chance 59.5% or more');
  assert.equal(on[0].text, 'Edge 3.5 points or more', 'the level named is the rule’s own');
  // each test sits exactly where the rule puts it
  const fails = (o) => confirmChecks({ dev: 3.5, held: 105, minute: 19.9, spread: 19.5, lead: 14, chance: 0.6, need: 0.6, ...o }, RULES).filter((c) => !c.ok).length;
  assert.equal(fails({}), 0);
  for (const o of [{ dev: 3.49 }, { held: 104 }, { minute: 20 }, { minute: 3.9 }, { spread: -20 }, { lead: 15 }, { chance: 0.599 }]) assert.equal(fails(o), 1, JSON.stringify(o));
  assert.equal(confirmChecks({}, RULES).filter((c) => c.ok).length, 0, 'nothing known passes nothing');
});

test('a market says what it still needs, or why it cannot signal', () => {
  assert.equal(whyNot({ dev: null }, RULES), 'Measuring. The average needs three minutes of readings.');
  assert.equal(whyNot({ dev: -0.4 }, RULES), 'The market is above the model. Only overs signal.');
  assert.equal(whyNot({ dev: 1.68 }, RULES), 'Needs 1.8 points more, held for two minutes.');
  assert.equal(whyNot({ dev: 3.9, held: 58 }, RULES), 'Past the threshold. Held 0:58 of the 2:00 it needs.');
  assert.match(whyNot({ dev: 3.9, held: 130 }, RULES), /the price leaves too little room/);
  for (const b of ['noline', 'spread', 'early', 'late', 'lead', 'dark', 'nobox', 'stalled']) for (const w of blockWords(b, RULES)) assert.ok(w.length > 5, b);
  assert.match(blockWords('spread', RULES)[1], /20 or more/); assert.deepEqual(blockWords('', RULES), ['', '']);
});

test('a balance is never called more than its margin of error allows', () => {
  assert.equal(proofWords(4.5, 11), 'Ahead, but not yet proof.');
  assert.match(proofWords(23, 11), /more than chance alone/);
  assert.equal(proofWords(-3, 11), 'Behind, within what chance can do.');
  assert.match(proofWords(-23, 11), /^Behind by more/);
});

test('games still to tip are grouped by start, with the stretch their first half can signal in', () => {
  const at = (hm) => `2026-12-27T${hm}:00Z`, G = windowsOf([{ start: at('20:00'), name: 'C' }, { start: at('19:00'), name: 'A' }, { start: at('19:05'), name: 'B' }, { start: 'nonsense', name: 'X' }]);
  assert.deepEqual(G.map((g) => g.games.map((x) => x.name)), [['A', 'B'], ['C']]);
  assert.equal(G[0].from - G[0].at, 6 * 60000); assert.equal(G[0].to - G[0].at, 47 * 60000);
});

test('edges and held times are written one way', () => {
  assert.deepEqual([3.361, -1.29, 0.02, -0.03, null].map(edge), ['+3.4', '−1.3', '0.0', '0.0', '–']);
  assert.deepEqual([0, 58.9, 125].map(mss), ['0:00', '0:58', '2:05']);
});

test('what stands behind the number is one sentence, and never claims more than it shows', () => {
  assert.equal(behindWords({ fouls: 12, usualFouls: 8, pace: 4 }), 'More fouls and a faster game than usual. Both tend to last.');
  assert.equal(behindWords({ fouls: 12, usualFouls: 8, pace: 0 }), 'More fouls than usual, which means more free throws to come.');
  assert.equal(behindWords({ fouls: 8, usualFouls: 8, pace: 5 }), 'A faster game than usual, which tends to last.');
  assert.equal(behindWords({ fouls: 8, usualFouls: 8.4, pace: -1 }), 'Fouls and pace are both close to usual.');
});

test('an open signal says whether it can still be bet', () => {
  const lim = { lastMinute: 20, lead: 15 }, say2 = (now) => signalWords(now, lim);
  assert.deepEqual(say2({ state: 'on', line: 147.5, price: -118, quoted: true, moved: false }), { text: 'Still on at 147.5 (−118)', on: true });
  assert.equal(say2({ state: 'on', line: 146.5, price: 105, quoted: true, moved: true }).text, 'Still on at 146.5 (+105)');
  assert.equal(say2({ state: 'on', line: 71, price: -115, quoted: false, moved: false }).text, 'Still on at 71.0', 'an estimated price is not shown as a quote');
  assert.deepEqual(say2({ state: 'gone', line: 144.5, moved: true }), { text: 'Edge gone at 144.5', on: false });
  assert.equal(say2({ state: 'off', why: 'late' }).text, 'Past halftime, where signals stop');
  assert.equal(say2({ state: 'off', why: 'lopsided' }).text, 'Lead of 15 or more, where signals are off');
  assert.equal(say2({ state: 'none' }).on, false);
  assert.equal(say2(null).text, 'No live line right now');
});

test('how long a signal lasted', () => {
  assert.equal(lastedWords(20), 'after 20 sec');
  assert.equal(lastedWords(44), 'after 40 sec');
  assert.equal(lastedWords(200), 'after 3 min');
});

test('how long ago a signal fired', () => {
  assert.equal(agoWords(20), 'just now');
  assert.equal(agoWords(150), '2 min ago');
  assert.equal(agoWords(4000), '');
});

test('the bet button says the bet, and how far the line can move against it', async () => {
  const { betWords } = await import('../js/words.js');
  const book = { key: 'book', name: 'Sportsbook' };
  assert.deepEqual(betWords(book, 'Over', { line: 142.5, price: -110, goodTo: 143.5 }), { label: 'Bet over 142.5 at −110', note: 'Worth taking up to 143.5 at that price.' });
  assert.deepEqual(betWords(book, 'Under', { line: 150.5, price: 105, goodTo: 150.5 }), { label: 'Bet under 150.5 at +105', note: 'Not worth taking at a worse line.' });
  assert.equal(betWords({ key: 'coinbase', name: 'Coinbase' }, 'Over', { line: 141.5, price: 0.52 }).label, 'Buy over 141.5 at 52¢ on Coinbase');
});

test('the rule is said in one line, for the rule of the slate in view', async () => {
  const { ruleLine, RULE_BRIEF } = await import('../js/words.js');
  const { RULE_HISTORY } = await import('../js/model.js');
  const now = RULE_HISTORY[RULE_HISTORY.length - 1];
  for (const r of RULE_HISTORY) { assert.ok(RULE_BRIEF[r.version], `a table line for ${r.version}`); assert.ok(ruleLine({ version: r.version, since: 'x' }), `a board line for ${r.version}`); }
  assert.equal(ruleLine({ version: now.version, since: 'Dec 28', current: true, dev: 1.337 }),
    'Signal rule since Dec 28: overs only, model 3.5 points or more over the line for 2 minutes, first half only, and the model’s chance at least 5 points over the price’s break-even.');
  assert.equal(ruleLine({ version: '2026-11-22.1', since: 'Nov 22', dev: 1.46 }),
    'Signal rule on this slate (since Nov 22): three-minute average gap of 2 deviations (2.9 points that day), logged when first reached, minutes 4 to 34, and the model’s chance at least 5 points over the price’s break-even.');
  assert.match(ruleLine({ version: '2026-12-06.1', since: 'Dec 6', before: true }), /^From before the record began, and judged afterwards: overs only, three-minute average gap of 2 deviations, held 2 minutes/);
  assert.match(ruleLine({ version: '2026-12-06.1', since: 'Dec 6', today: false, dev: 1.25 }), /2 deviations \(2\.5 points that day\)/, 'a slate under the rule before it keeps its own words');
  assert.equal(ruleLine({ version: 'nope' }), '');
});

test('the board lists the game closest to a signal first', async () => {
  const { nearer, canSignal } = await import('../js/words.js');
  const games = [
    { id: 'book far above fair', callable: true, dev: -3.1 }, { id: 'no line', callable: false, dev: null },
    { id: 'wide spread, far out', callable: false, dev: 2.9 }, { id: 'near the mark', callable: true, dev: 1.8 },
    { id: 'signal, since slipped', on: true, callable: true, dev: 1.2 }, { id: 'level', callable: true, dev: 0 },
    { id: 'signal', on: true, callable: true, dev: 2.4 }, { id: 'small gap', callable: true, dev: 0.3 },
  ];
  assert.deepEqual([...games].sort(nearer).map((g) => g.id), ['signal', 'signal, since slipped', 'near the mark', 'small gap', 'level', 'book far above fair', 'wide spread, far out', 'no line']);
  // under each heading the deviation only ever falls, so the order can be read straight off the column
  for (const half of [games.filter((g) => canSignal(g) && !g.on), games.filter((g) => !canSignal(g) && g.dev != null)]) { const d = half.sort(nearer).map((g) => g.dev); assert.deepEqual(d, [...d].sort((a, b) => b - a)); }
});

test('the line scorecard averages the move after each signal and says nothing on a handful', async () => {
  const { moveStats } = await import('../js/words.js');
  const row = (i, o = {}) => ({ id: `g${i}`, kind: 'rule', date: '20261201', ts: i, t: i % 2 ? 10 : 25, line: 140.5, at60: 141.5, at600: i % 4 ? 142.5 : 139.5, ...o });
  assert.equal(moveStats(Array.from({ length: 19 }, (_, i) => row(i)), '20261125'), null);
  const x = moveStats([...Array.from({ length: 40 }, (_, i) => row(i)), row(1, { kind: 'alert', at600: 200 }), row(2, { date: '20261120', at600: 200 }), row(3, { at600: null })], '20261125');
  assert.equal(x.all.n, 40); assert.ok(Math.abs(x.all.avg - 1.25) < 1e-9); assert.deepEqual([x.up, x.down], [30, 10]); assert.ok(Math.abs(x.late.avg - 0.25) < 1e-9);
  assert.equal(x.first.avg, 2); assert.equal(x.later.avg, 0.5); assert.ok(x.all.se > 0.15 && x.all.se < 0.25);
});

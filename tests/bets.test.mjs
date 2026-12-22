import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice, priceText, winOf, resultOf, unitsOf, loadBets, saveBets, putBet, dropBet, settleBets, betStats, betKey } from '../js/bets.js';

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; };
const bet = (o = {}) => ({ date: '20261221', game: '401909692', matchup: 'Duke at Texas Tech', line: 129.5, price: { kind: 'odds', v: -119 }, at: 1, ...o });

test('a price can be typed as American odds or as cents', () => {
  assert.deepEqual(parsePrice('-115'), { kind: 'odds', v: -115 }); assert.deepEqual(parsePrice(' −115 '), { kind: 'odds', v: -115 });
  assert.deepEqual(parsePrice('+105'), { kind: 'odds', v: 105 }); assert.deepEqual(parsePrice('110'), { kind: 'odds', v: 110 });
  assert.deepEqual(parsePrice('57'), { kind: 'cents', v: 57 }); assert.deepEqual(parsePrice('57¢'), { kind: 'cents', v: 57 }); assert.deepEqual(parsePrice('57c'), { kind: 'cents', v: 57 }); assert.deepEqual(parsePrice('$0.57'), { kind: 'cents', v: 57 });
  for (const bad of ['', 'abc', '-57', '0', '-99', '100000', '1e3', null, '57%', '-115c']) assert.equal(parsePrice(bad), null, String(bad));
  assert.equal(priceText({ kind: 'odds', v: -115 }), '−115'); assert.equal(priceText({ kind: 'cents', v: 57 }), '57¢');
});

test('a bet is graded at its own line and price', () => {
  assert.equal(resultOf(bet()), 'Open'); assert.equal(resultOf(bet({ final: 130 })), 'Won'); assert.equal(resultOf(bet({ final: 129 })), 'Lost'); assert.equal(resultOf(bet({ line: 130, final: 130 })), 'Push');
  assert.ok(Math.abs(winOf({ kind: 'cents', v: 50 }) - 1) < 1e-9); assert.ok(Math.abs(winOf({ kind: 'odds', v: -110 }) - 100 / 110) < 1e-9);
  assert.ok(Math.abs(unitsOf(bet({ final: 130 })) - 100 / 119) < 1e-9); assert.equal(unitsOf(bet({ final: 129 })), -1); assert.equal(unitsOf(bet()), 0);
});

test('the list is kept, one bet a game, settled once, and bad entries are dropped', () => {
  const s = store(); let b = putBet([], bet());
  b = putBet(b, bet({ line: 130.5, at: 2 })); assert.equal(b.length, 1); assert.equal(b[0].line, 130.5);
  b = putBet(b, bet({ game: '2', at: 3 })); assert.equal(saveBets(s, b), true); assert.deepEqual(loadBets(s), b);
  const t = settleBets(b, new Map([[betKey(b[0]), 140]])); assert.equal(t[0].final, 140); assert.equal(settleBets(t, new Map([[betKey(b[0]), 99]])), t, 'a settled bet does not change');
  assert.deepEqual([betStats(t).won, betStats(t).open, betStats(t).n], [1, 1, 2]); assert.equal(dropBet(t, betKey(b[0])).length, 1);
  s.setItem('csl.bets', '[{"date":"x"},null,5]'); assert.deepEqual(loadBets(s), []); s.setItem('csl.bets', '{'); assert.deepEqual(loadBets(s), []);
  assert.equal(saveBets({ setItem() { throw new Error('full'); } }, b), false, 'the page is told when nothing was kept');
});

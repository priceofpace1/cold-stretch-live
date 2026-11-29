import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validSubscription, capOdds, clockOf, payloadOf, freshSignals, markerOf, headSha, FRESH_SEC } from '../api/_lib.js';

const row = { id: '401923306|total|Under', date: '20261129', game: '401923306', matchup: 'Niagara at Maine', mkt: 'total', side: 'Under', ts: 1795973215, t: 10.8, score: '20-14', line: 140.5, price: -120, priced: 'DraftKings', fair: 137.6, dev: -2.42, chance: 60, result: 'Pending' };

test('a ledger row reads as an alert a person can act on', () => {
  const p = payloadOf(row);
  assert.equal(p.title, 'Under 140.5 at −120: Niagara at Maine');
  assert.equal(p.body, '1H 9:12, 20–14. Fair 137.6, 2.4 deviations from the sportsbook. At 140.5 the rule passes to −122.');
  assert.equal(p.url, '#/game/20261129/401923306/total');
  assert.equal(payloadOf({ ...row, priced: 'assumed' }).title, 'Under 140.5: Niagara at Maine');
  assert.doesNotMatch(payloadOf({ ...row, priced: 'assumed' }).body, /passes to/);
});
test('the price cap is the price whose break-even is five points under the model’s chance', () => {
  assert.equal(capOdds(55), '−122'); assert.equal(capOdds(50), '−100'); assert.equal(capOdds(45), '+122'); assert.equal(capOdds(60), '−150'); assert.equal(capOdds(0), null);
});
test('the game clock', () => { assert.equal(clockOf(10.8), '1H 9:12'); assert.equal(clockOf(28.17), '2H 11:50'); assert.equal(clockOf(20), '2H 20:00'); assert.equal(clockOf(41), 'OT'); });
test('only a signal logged in the last few minutes, still open, on a healthy feed, is pushed', () => {
  const now = row.ts + 20, L = [row, { ...row, id: 'a', ts: row.ts - FRESH_SEC - 60 }, { ...row, id: 'b', result: 'Won' }, { ...row, id: 'c', fault: 'stalled' }, { ...row, id: 'd', mkt: 'away' }, { ...row, id: 'e', ts: now + 600 }];
  assert.deepEqual(freshSignals(L, now).map((s) => s.id), [row.id]);
  assert.deepEqual(freshSignals(null, now), []);
  assert.equal(markerOf(row), 'sent/20261129/401923306-total-Under-1795973215');
});
test('only real push services are accepted', () => {
  const k = { p256dh: 'x'.repeat(87), auth: 'y'.repeat(22) };
  assert.ok(validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: k }));
  assert.ok(validSubscription({ endpoint: 'https://web.push.apple.com/QABC', keys: k }));
  assert.ok(!validSubscription({ endpoint: 'https://example.com/hook', keys: k }));
  assert.ok(!validSubscription({ endpoint: 'http://fcm.googleapis.com/fcm/send/abc', keys: k }));
  assert.ok(!validSubscription({ endpoint: 'https://fcm.googleapis.com.evil.io/x', keys: k }));
  assert.ok(!validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }));
  assert.ok(!validSubscription(null));
});
test('the head of the data branch is read from GitHub’s own reply', async () => {
  const body = '001e# service=git-upload-pack\n0000015f' + 'a'.repeat(40) + ' HEAD\x00multi_ack\n003d' + 'b'.repeat(40) + ' refs/heads/data\n003d' + 'c'.repeat(40) + ' refs/heads/main\n0000';
  assert.equal(await headSha(async () => new Response(body)), 'b'.repeat(40));
  await assert.rejects(headSha(async () => new Response('0000')));
});

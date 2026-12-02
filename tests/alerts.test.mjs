// Alerts in the reader's browser: what counts as news, and what a reader's choices default to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOUNDS, WIN_SOUND, LOSS_SOUND, hasSound, loadPrefs, savePrefs, fresh, settledSince } from '../js/alerts.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; };

test('alerts are off until a reader turns them on, and the choices are remembered', () => {
  const st = mem();
  assert.deepEqual(loadPrefs(st), { on: false, sound: 'horn', results: true, awake: false });
  assert.equal(loadPrefs(st, true).awake, true, 'a touch screen keeps itself awake by default');
  savePrefs(st, { on: true, sound: 'duck', results: false, awake: false });
  assert.deepEqual(loadPrefs(st, true), { on: true, sound: 'duck', results: false, awake: false });
  st.setItem('csl.signal-alerts', '{"on":"yes","sound":"klaxon"}');
  assert.deepEqual(loadPrefs(st), { on: false, sound: 'horn', results: true, awake: false }, 'anything unrecognised falls back');
  st.setItem('csl.signal-alerts', 'not json');
  assert.equal(loadPrefs(st).on, false);
  assert.equal(loadPrefs(null).on, false, 'a browser with storage switched off');
});

test('every sound a reader can pick, and the two for results, can be played', () => {
  for (const k of Object.keys(SOUNDS)) assert.ok(hasSound(k), k);
  assert.ok(hasSound(WIN_SOUND) && hasSound(LOSS_SOUND));
  assert.ok(!hasSound('klaxon'));
});

test('a signal alerts once: the first time it stands', () => {
  const seen = new Set(['a']);
  assert.deepEqual(fresh(seen, [{ sid: 'a' }, { sid: 'b' }]).map((x) => x.sid), ['b']);
  assert.deepEqual(fresh(seen, []), []);
});

test('a result is news only if the signal was open at the last look', () => {
  const now = [{ key: 'a', result: 'Won' }, { key: 'b', result: 'Lost' }, { key: 'c', result: 'Pending' }, { key: 'd', result: 'Won' }];
  assert.deepEqual(settledSince(null, now), [], 'the first look announces nothing');
  const prev = new Map([['a', 'Pending'], ['b', 'Lost'], ['c', 'Pending']]);
  assert.deepEqual(settledSince(prev, now).map((x) => x.key), ['a'], 'b had already lost, c is still open, d was never seen open');
  assert.deepEqual(settledSince(prev, [{ key: 'a', result: 'Push' }]), [], 'a push makes no sound');
});

test('the worker answers no requests and keeps nothing but access requests for the owner', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.doesNotMatch(sw, /addEventListener\('fetch'/);
  assert.deepEqual(sw.match(/caches\.open\('[^']*'\)/g), ["caches.open('pop-asks')"], 'its one store is the stash of access requests');
  assert.match(sw, /notificationclick/);
});

test('a phone’s code carries its push address and keys and nothing else, and the sender can read it', async () => {
  const { codeOf, sameKey } = await import('../js/alerts.js');
  const sub = { toJSON: () => ({ endpoint: 'https://web.push.apple.com/QABC', expirationTime: null, keys: { p256dh: 'pp-_', auth: 'aa' } }) };
  const code = codeOf(sub);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(JSON.parse(Buffer.from(code, 'base64url').toString()), { endpoint: 'https://web.push.apple.com/QABC', keys: { p256dh: 'pp-_', auth: 'aa' } });
  const key = 'BMG0boGaKdhlokzr8NodJXRVoYoXFV3-p0uRCBeE0evLU9w3O885mt95FyrHK94wgR2fYK9-qgcwz3hMKxfvAYU', raw = Buffer.from(key, 'base64url');
  assert.equal(raw.length, 65);
  assert.equal(sameKey({ options: { applicationServerKey: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) } }, key), true);
  assert.equal(sameKey({ options: { applicationServerKey: new Uint8Array(65).buffer } }, key), false);
});
test('the site ships the public half of the alert key, and the worker shows what is pushed', async () => {
  const { SITE } = await import('../js/site.js');
  assert.equal(Buffer.from(SITE.push.key, 'base64url').length, 65);
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /addEventListener\('push'/); assert.match(sw, /showNotification/);
});

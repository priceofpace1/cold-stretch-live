// The front door: who is let in, how a code is checked, and that no code itself is in the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, hashCode, findCode, admit, remembered, validEmail, requestAccess, enrol, seal } from '../js/access.js';
import { SITE } from '../js/site.js';

const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const CODE = 'PACE-TEST-0000-CODE', list = async (...codes) => Promise.all(codes.map(async (c, i) => ({ id: `t${i}`, h: await hashCode(c) })));

test('a code is compared without regard to case, spaces or dashes, and only its hash is kept', async () => {
  assert.equal(normalize(' pace-test 0000-code '), 'PACETEST0000CODE');
  assert.equal(await hashCode(CODE), await hashCode('pacetest0000code'));
  assert.match(await hashCode(CODE), /^[0-9a-f]{64}$/);
  const codes = await list(CODE);
  assert.equal((await findCode('pace test 0000 code', codes)).id, 't0');
  assert.equal(await findCode('PACE-TEST-0000-CODX', codes), null);
  assert.equal(await findCode('', codes), null);
  assert.equal(await findCode('short', codes), null);
});

test('who is let in', async () => {
  const codes = await list(CODE);
  assert.deepEqual(await admit({ on: false, codes, store: mem() }), { in: true, how: 'open' });
  assert.equal((await admit({ on: true, codes, store: mem() })).in, false, 'a stranger');
  const st = mem();
  const first = await admit({ on: true, codes, store: st, search: '?code=pace-test-0000-code' });
  assert.deepEqual([first.in, first.how, first.linked], [true, 'code', true], 'a personal link');
  assert.equal(remembered(st), 'PACETEST0000CODE');
  assert.equal((await admit({ on: true, codes, store: st })).how, 'code', 'remembered on the next visit');
  assert.equal((await admit({ on: true, codes: [], store: st })).in, false, 'a code taken off the list no longer opens the door');
  assert.equal(remembered(st), '', 'and is forgotten');
  const bad = await admit({ on: true, codes, store: mem(), search: '?code=PACE-NOPE-0000-0000' });
  assert.deepEqual([bad.in, bad.linked], [false, true]);
});

test('a remembered code that cannot be checked is kept, and the reader waits at the door', async () => {
  const codes = await list(CODE), st = mem({ 'csl.access': 'PACETEST0000CODE' }), real = globalThis.crypto.subtle.digest;
  globalThis.crypto.subtle.digest = async () => { throw new Error('no hashing here'); };
  try { const d = await admit({ on: true, codes, store: st }); assert.deepEqual([d.in, d.unchecked], [false, true]); assert.equal(remembered(st), 'PACETEST0000CODE'); }
  finally { globalThis.crypto.subtle.digest = real; }
  assert.equal((await admit({ on: true, codes, store: st })).in, true);
});

test('a phone that already gets push alerts is let in without a code, for as long as push stays on', async () => {
  const codes = await list(CODE), st = mem();
  assert.equal((await admit({ on: true, codes, store: st, devicePush: async () => true })).how, 'device');
  assert.equal((await admit({ on: true, codes, store: st, devicePush: async () => true })).in, true);
  assert.equal((await admit({ on: true, codes, store: st, devicePush: async () => false })).in, false, 'push turned off: back to the door');
  assert.equal((await admit({ on: true, codes, store: mem(), devicePush: async () => { throw new Error('no worker'); } })).in, false);
});

test('an access request is sealed before it leaves, and is sent only for a real address', async () => {
  for (const ok of ['a@b.co', ' reader@example.com ']) assert.ok(validEmail(ok), ok);
  for (const bad of ['', 'nobody', 'a@b', 'a b@c.com', '<x>@y.com', `${'a'.repeat(200)}@b.com`]) assert.ok(!validEmail(bad), bad);
  // a stand-in for the alert key: its public half seals, its private half opens, as push/inbox.py does
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const b64 = (b) => Buffer.from(b).toString('base64url'), key = b64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const open = async (env) => {
    const raw = Buffer.from(env.slice(3), 'base64url'), eph = await crypto.subtle.importKey('raw', raw.subarray(0, 65), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: eph }, pair.privateKey, 256), info = new TextEncoder().encode('pop-inbox-v1');
    const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: raw.subarray(0, 65), info }, await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(65, 77), additionalData: info }, aes, raw.subarray(77))));
  };
  const pipe = { relay: 'https://relay.example.test', topic: 'pop-test' };
  let sent = null; const take = async (u, o) => { sent = { u, body: o.body, method: o.method }; return { ok: true }; };
  assert.equal(await requestAccess(pipe, key, ' reader@example.com ', take), true);
  assert.equal((sent.u, sent.u), 'https://relay.example.test/pop-test'); assert.equal(sent.method, 'POST');
  assert.match(sent.body, /^v1\.[A-Za-z0-9_-]+$/); assert.ok(!sent.body.includes('reader'), 'the address is not readable on the relay');
  const msg = await open(sent.body); assert.equal(msg.t, 'request'); assert.equal(msg.email, 'reader@example.com'); assert.ok(msg.at > 0);
  assert.notEqual(await seal({ a: 1 }, key), await seal({ a: 1 }, key), 'no two envelopes are alike');
  sent = null;
  assert.equal(await requestAccess(pipe, key, 'nobody', take), false); assert.equal(sent, null);
  assert.equal(await requestAccess({ relay: '', topic: '' }, key, 'reader@example.com', take), false, 'nowhere to leave it');
  assert.equal(await requestAccess(pipe, key, 'reader@example.com', async () => ({ ok: false })), false, 'the relay refused');
  assert.equal(await requestAccess(pipe, key, 'reader@example.com', async () => { throw new Error('offline'); }), false);
  // A second relay takes what the first refuses, and the message is left once.
  const two = { ...pipe, also: ['https://second.example.test', 'https://third.example.test', 'not a relay'] }, tried = [];
  const firstRefuses = async (u) => { tried.push(new URL(u).host); return { ok: !u.startsWith(pipe.relay) }; };
  assert.equal(await requestAccess(two, key, 'reader@example.com', firstRefuses), true);
  assert.deepEqual(tried, [new URL(pipe.relay).host, 'second.example.test'], 'the third is not troubled once the second has it');
  tried.length = 0;
  assert.equal(await requestAccess(two, key, 'reader@example.com', async (u) => { tried.push(new URL(u).host); throw new Error('offline'); }), false);
  assert.equal(tried.length, 3, 'every real relay is tried before giving up');
  // a phone's enrolment carries its subscription and the reader's code, and nothing is sent without both
  const sub = { toJSON: () => ({ endpoint: 'https://web.push.apple.com/Q', expirationTime: null, keys: { p256dh: 'pp', auth: 'aa' } }) };
  assert.equal(await enrol(pipe, key, 'pace-test-0000-code', sub, take), true);
  assert.deepEqual((({ at, ...rest }) => rest)(await open(sent.body)), { t: 'enroll', code: 'PACETEST0000CODE', sub: { endpoint: 'https://web.push.apple.com/Q', keys: { p256dh: 'pp', auth: 'aa' } } });
  sent = null;
  assert.equal(await enrol(pipe, key, 'device', sub, take), false); assert.equal(await enrol(pipe, key, CODE, null, take), false); assert.equal(sent, null);
});

test('a code kept in a cookie lets the reader in when the browser storage is new, as in a freshly installed app', async () => {
  const codes = await list(CODE), st = mem();
  const d = await admit({ on: true, codes, store: st, cookie: () => 'PACETEST0000CODE' });
  assert.deepEqual([d.in, d.how], [true, 'code']); assert.equal(remembered(st), 'PACETEST0000CODE');
  assert.equal((await admit({ on: true, codes, store: mem(), cookie: () => 'PACENOPE00000000' })).in, false);
  assert.equal((await admit({ on: true, codes, store: mem(), cookie: () => { throw new Error('no cookies'); } })).in, false);
});

test('the site lists hashes, not codes, and the page hides itself until the door has decided', () => {
  assert.ok(SITE.access.codes.length >= 1);
  for (const c of SITE.access.codes) { assert.match(c.h, /^[0-9a-f]{64}$/); assert.match(c.id, /^c\d\d$/); assert.deepEqual(Object.keys(c).sort(), ['h', 'id']); }
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), src = readFileSync(new URL('../js/site.js', import.meta.url), 'utf8');
  assert.match(html, /<html lang="en" data-gate="on">/); assert.match(html, /className \+= ' gated'/); assert.match(html, /id="gate"/);
  assert.doesNotMatch((src + html).replace('PACE-0000-0000-0000', ''), /PACE-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/, 'no code is written anywhere in the site, only the pattern shown in the box');
});

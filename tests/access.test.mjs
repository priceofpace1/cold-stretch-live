// The front door: who is let in, how a code is checked, and that no code itself is in the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, hashCode, findCode, admit, remembered, validEmail, requestAccess, enrol, seal, newCode, verifyGrant, findGrant, grantTopic, approve, readTicket } from '../js/access.js';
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
  assert.equal(await requestAccess(pipe, key, ' reader@example.com ', '', take), true);
  assert.equal((sent.u, sent.u), 'https://relay.example.test/pop-test'); assert.equal(sent.method, 'POST');
  assert.match(sent.body, /^v1\.[A-Za-z0-9_-]+$/); assert.ok(!sent.body.includes('reader'), 'the address is not readable on the relay');
  const msg = await open(sent.body); assert.equal(msg.t, 'request'); assert.equal(msg.email, 'reader@example.com'); assert.ok(msg.at > 0);
  assert.notEqual(await seal({ a: 1 }, key), await seal({ a: 1 }, key), 'no two envelopes are alike');
  sent = null;
  assert.equal(await requestAccess(pipe, key, 'nobody', '', take), false); assert.equal(sent, null);
  assert.equal(await requestAccess({ relay: '', topic: '' }, key, 'reader@example.com', '', take), false, 'nowhere to leave it');
  assert.equal(await requestAccess(pipe, key, 'reader@example.com', '', async () => ({ ok: false })), false, 'the relay refused');
  assert.equal(await requestAccess(pipe, key, 'reader@example.com', '', async () => { throw new Error('offline'); }), false);
  // A second relay takes what the first refuses, and the message is left once.
  const two = { ...pipe, also: ['https://second.example.test', 'https://third.example.test', 'not a relay'] }, tried = [];
  const firstRefuses = async (u) => { tried.push(new URL(u).host); return { ok: !u.startsWith(pipe.relay) }; };
  assert.equal(await requestAccess(two, key, 'reader@example.com', '', firstRefuses), true);
  assert.deepEqual(tried, [new URL(pipe.relay).host, 'second.example.test'], 'the third is not troubled once the second has it');
  tried.length = 0;
  assert.equal(await requestAccess(two, key, 'reader@example.com', '', async (u) => { tried.push(new URL(u).host); throw new Error('offline'); }), false);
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

// ---------- approval: a device makes itself a code, the inbox signs its hash, the device lets itself in ----------
const signer = async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const key = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const sign = async (h) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode('pop-grant-v1:' + h))).toString('base64url');
  return { key, sign };
};

test('a code made on the device has the shape of a personal code and is different every time', () => {
  const a = newCode(), b = newCode();
  assert.match(a, /^PACE-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/); assert.notEqual(a, b);
  assert.equal(normalize(a).length, 16);
});

test('only the inbox’s signature over a code’s own hash counts as approval', async () => {
  const { key, sign } = await signer(), other = await signer(), code = newCode(), h = await hashCode(code);
  assert.equal(await verifyGrant(key, h, await sign(h)), true);
  assert.equal(await verifyGrant(key, h, await other.sign(h)), false, 'signed by someone else');
  assert.equal(await verifyGrant(key, h, await sign(await hashCode(newCode()))), false, 'a signature for another code');
  for (const junk of ['', 'abc', null]) assert.equal(await verifyGrant(key, h, junk), false);
});

test('an approval is found on a relay or in the lasting list, checked, and kept for later visits', async () => {
  const { key, sign } = await signer(), other = await signer(), code = newCode(), h = await hashCode(code), sig = await sign(h);
  const pipe = { relay: 'https://relay.example.test', topic: 'pop-test', also: ['https://second.example.test'] };
  const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
  const line = (text) => JSON.stringify({ id: 'x', event: 'message', message: text });
  const net = (pages) => { const asked = []; return [asked, async (u) => { asked.push(u.split('?')[0]); const body = pages[u.split('?')[0]]; return body == null ? { ok: false, text: async () => '' } : { ok: true, text: async () => body }; }]; };
  const topicUrl = (relay) => `${relay}/${grantTopic(h)}/json`, list = 'https://list.example.test/grants.json';
  // nothing anywhere: not approved, and nothing is kept
  let [asked, f] = net({}); let st = mem();
  assert.equal(await findGrant({ code, key, pipe, store: st, listUrl: list, fetchImpl: f }), false);
  assert.deepEqual(asked.sort(), [list, topicUrl(pipe.relay), topicUrl(pipe.also[0])].sort()); assert.equal(st.getItem('csl.grant'), null);
  // on the second relay only, beside a forged note: found, and the forgery is passed over
  [asked, f] = net({ [topicUrl(pipe.also[0])]: [line('g1.' + await other.sign(h)), line('hello'), line('g1.' + sig)].join('\n') });
  assert.equal(await findGrant({ code, key, pipe, store: st, listUrl: list, fetchImpl: f }), true);
  assert.deepEqual(JSON.parse(st.getItem('csl.grant')), { h, s: sig });
  // afterwards: no network at all
  [asked, f] = net({});
  assert.equal(await findGrant({ code, key, pipe, store: st, listUrl: list, fetchImpl: f }), true); assert.deepEqual(asked, []);
  // from the lasting list when the relays have forgotten it
  [asked, f] = net({ [list]: JSON.stringify({ grants: [{ id: 'r1', h: 'f'.repeat(64), s: 'x' }, { id: 'r2', h, s: sig }] }) }); st = mem();
  assert.equal(await findGrant({ code, key, pipe, store: st, listUrl: `${list}?_=1`, fetchImpl: f }), true);
  // a forged entry in the list, a revoked hash, and a kept signature that is not the inbox's: all refused
  [asked, f] = net({ [list]: JSON.stringify({ grants: [{ h, s: await other.sign(h) }] }) });
  assert.equal(await findGrant({ code, key, pipe, store: mem(), listUrl: list, fetchImpl: f }), false);
  assert.equal(await findGrant({ code, key, pipe, store: st, listUrl: list, revoked: [h], fetchImpl: f }), false, 'taken away');
  assert.equal(await findGrant({ code, key, pipe, store: mem({ 'csl.grant': JSON.stringify({ h, s: await other.sign(h) }) }), fetchImpl: f }), false);
});

test('a reader with an approved code is let in, by link or from memory, and is shut out when it is taken away', async () => {
  const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
  const code = newCode(), good = async (c) => normalize(c) === normalize(code);
  let st = mem();
  const byLink = await admit({ on: true, codes: [], store: st, search: `?code=${code}`, granted: good });
  assert.deepEqual([byLink.in, byLink.how, byLink.linked], [true, 'grant', true]); assert.equal(remembered(st), normalize(code));
  assert.equal((await admit({ on: true, codes: [], store: st, granted: good })).how, 'grant', 'from memory on the next visit');
  assert.equal((await admit({ on: true, codes: [], store: st, granted: async () => false })).in, false, 'the approval was taken away'); assert.equal(remembered(st), '');
  assert.equal((await admit({ on: true, codes: [], store: mem(), search: '?code=PACE-NOPE-0000-0000', granted: good })).in, false);
  assert.equal((await admit({ on: true, codes: [], store: mem({ 'csl.access': normalize(code) }), granted: async () => { throw new Error('offline'); } })).in, false);
  let calls = 0; assert.equal((await admit({ on: true, codes: [], store: mem(), granted: async () => { calls += 1; return true; } })).in, false); assert.equal(calls, 0, 'a stranger with no code costs no lookup');
});

test('a request carries the hash of the device’s code, and an approval carries the ticket back', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const key = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const pipe = { relay: 'https://relay.example.test', topic: 'pop-test' }; let n = 0; const take = async () => { n += 1; return { ok: true }; };
  const h = await hashCode(newCode());
  assert.equal(await requestAccess(pipe, key, 'reader@example.com', h, take), true);
  const tk = `${Buffer.from(JSON.stringify({ e: 'reader@example.com', h, at: 1 })).toString('base64url')}.abcdef`;
  assert.deepEqual(readTicket(tk), { e: 'reader@example.com', h, at: 1 });
  for (const bad of ['', 'x.y', `${Buffer.from('{"e":"nobody"}').toString('base64url')}.z`]) assert.equal(readTicket(bad), null);
  assert.equal(await approve(pipe, key, tk, h, take), true); assert.equal(await approve(pipe, key, 'no-dot', h, take), false); assert.equal(n, 2);
});

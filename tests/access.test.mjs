// The front door: who is let in, how a code is checked, and that no code itself is in the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, hashCode, findCode, admit, remembered, validEmail, requestAccess, setupAction } from '../js/access.js';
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

test('an access request is posted only for a real address, and failure is reported', async () => {
  for (const ok of ['a@b.co', ' reader@example.com ']) assert.ok(validEmail(ok), ok);
  for (const bad of ['', 'nobody', 'a@b', 'a b@c.com', '<x>@y.com', `${'a'.repeat(200)}@b.com`]) assert.ok(!validEmail(bad), bad);
  let sent = null;
  assert.equal(await requestAccess('https://example.test/in', 'reader@example.com', async (u, o) => { sent = { u, body: JSON.parse(o.body) }; return { ok: true }; }), true);
  assert.equal(sent.u, 'https://example.test/in'); assert.equal(sent.body.email, 'reader@example.com');
  assert.equal(await requestAccess('', 'reader@example.com', async () => ({ ok: true })), false, 'nowhere to send it');
  assert.equal(await requestAccess('https://example.test/in', 'reader@example.com', async () => ({ ok: true, json: async () => ({ success: 'true' }) })), true);
  assert.equal(await requestAccess('https://example.test/in', 'reader@example.com', async () => ({ ok: true, json: async () => ({ success: 'false', message: 'needs activation' }) })), false, 'a 200 that says no is a no');
  assert.equal(setupAction(' reader@example.com '), 'https://formsubmit.co/reader@example.com');
  for (const bad of ['nobody', 'a/b@example.com', 'a@example.com?x=1', 'a#b@example.com']) assert.equal(setupAction(bad), '', bad);
  assert.equal(await requestAccess('https://example.test/in', 'nobody', async () => ({ ok: true })), false);
  assert.equal(await requestAccess('https://example.test/in', 'reader@example.com', async () => { throw new Error('offline'); }), false);
});

test('the site lists hashes, not codes, and the page hides itself until the door has decided', () => {
  assert.ok(SITE.access.codes.length >= 1);
  for (const c of SITE.access.codes) { assert.match(c.h, /^[0-9a-f]{64}$/); assert.match(c.id, /^c\d\d$/); assert.deepEqual(Object.keys(c).sort(), ['h', 'id']); }
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), src = readFileSync(new URL('../js/site.js', import.meta.url), 'utf8');
  assert.match(html, /<html lang="en" data-gate="on">/); assert.match(html, /className \+= ' gated'/); assert.match(html, /id="gate"/);
  assert.doesNotMatch((src + html).replace('PACE-0000-0000-0000', ''), /PACE-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/, 'no code is written anywhere in the site, only the pattern shown in the box');
});

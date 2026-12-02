"""The inbox: that what the site seals can be opened only with the alert key, that an access request reaches the
owner's phone once, and that a phone is enrolled only with a personal code that is on the site's list."""
import base64, hashlib, json, os, shutil, subprocess, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'push'))
try:
    import inbox, send  # noqa: E402
    import cryptography, py_vapid  # noqa: F401
    HAVE = True
except Exception:
    HAVE = False

ROOT = os.path.join(os.path.dirname(__file__), '..')
K = {'p256dh': 'p' * 87, 'auth': 'a' * 22}
CODE = 'PACE-TEST-0000-CODE'
CODES = {hashlib.sha256(b'pop-access-v1:PACETEST0000CODE').hexdigest(): 'c77'}

@unittest.skipUnless(HAVE, 'needs the push libraries')
class Inbox(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(); cls.pub_b64 = send.make_key(cls.dir); cls.priv = inbox.private_key(cls.dir); cls.pub = inbox.public_raw(cls.priv)
    @classmethod
    def tearDownClass(cls): shutil.rmtree(cls.dir, ignore_errors=True)
    def book(self): return {'about': 'x', 'devices': [dict(id='device-1', added='2026-11-29', endpoint='https://web.push.apple.com/OWNER', keys=K), dict(id='device-2', added='2026-11-29', endpoint='https://web.push.apple.com/TWO', keys=K)]}
    def msgs(self, *bodies): return [{'id': 'm%d' % i, 'time': 1000 + i, 'text': inbox.seal(b, self.pub) if isinstance(b, dict) else b} for i, b in enumerate(bodies)]
    def run_(self, msgs, state=None, book=None, push='sent', publish=True):
        sent, saved = [], []
        book = book or self.book()
        st = inbox.process(msgs, state or {}, book, self.priv, CODES, lambda sub, p: (sent.append((sub['endpoint'], p)), push)[1], lambda b: (saved.append(json.loads(json.dumps(b))), publish)[1], now=1796000000)
        return st, sent, saved, book

    def test_only_the_alert_key_opens_what_is_sealed(self):
        env = inbox.seal({'t': 'request', 'email': 'reader@example.com'}, self.pub)
        self.assertTrue(env.startswith('v1.')); self.assertNotIn('reader', env)
        self.assertEqual(inbox.open_envelope(env, self.priv)['email'], 'reader@example.com')
        other = tempfile.mkdtemp(); send.make_key(other)
        with self.assertRaises(Exception): inbox.open_envelope(env, inbox.private_key(other))
        raw = bytearray(inbox.b64d(env[3:])); raw[-1] ^= 1
        with self.assertRaises(Exception): inbox.open_envelope('v1.' + inbox.b64e(bytes(raw)), self.priv)
        for junk in ('', 'hello', 'v1.AAAA', 'v2.' + env[3:]):
            with self.assertRaises(Exception): inbox.open_envelope(junk, self.priv)
        shutil.rmtree(other, ignore_errors=True)

    @unittest.skipUnless(shutil.which('node'), 'needs node')
    def test_what_the_site_seals_in_a_browser_opens_here(self):
        js = "import('./js/access.js').then(async (m) => { console.log(await m.seal({ t: 'request', email: 'reader@example.com', n: 'é' }, process.argv[1])); });"
        out = subprocess.run(['node', '-e', js, self.pub_b64], cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr[-300:])
        self.assertEqual(inbox.open_envelope(out.stdout.strip(), self.priv), {'t': 'request', 'email': 'reader@example.com', 'n': 'é'})

    def test_a_request_is_pushed_to_the_owner_once(self):
        m = self.msgs({'t': 'request', 'email': 'Reader@Example.com'}, {'t': 'request', 'email': 'reader@example.com'}, {'t': 'request', 'email': 'not an address'}, 'junk', {'t': 'ping'})
        st, sent, saved, _ = self.run_(m)
        self.assertEqual([e for e, _ in sent], ['https://web.push.apple.com/OWNER'])
        self.assertEqual(sent[0][1]['title'], 'Access request: Reader@Example.com'); self.assertTrue(sent[0][1]['url'].startswith('#/'))
        self.assertEqual((st['last']['requests'], st['last']['repeats'], st['last']['bad'], st['last']['pings']), (1, 1, 2, 1))
        self.assertEqual((st['seen'], saved), (['m0', 'm1', 'm2', 'm3', 'm4'], []))
        self.assertNotIn('example', json.dumps(st).lower(), 'the state names no one')
        st2, sent2, _, _ = self.run_(m, state=st)
        self.assertEqual((sent2, st2['last']['requests']), ([], 0), 'the same messages read again do nothing')
        st3, sent3, _, _ = self.run_(self.msgs({'t': 'request', 'email': 'reader@example.com'})[:1], state=dict(st, seen=[]))
        self.assertEqual(sent3, [], 'nor does the same address asking again that day')

    def test_a_push_that_fails_is_tried_again_and_a_flood_is_held_back(self):
        m = self.msgs(*[{'t': 'request', 'email': 'r%d@example.com' % i} for i in range(8)])
        st, sent, _, _ = self.run_(m, push='failed')
        self.assertEqual((len(sent), st['seen'], st['last']['waiting']), (1, [], 8))
        st, sent, _, _ = self.run_(m)
        self.assertEqual((len(sent), len(st['seen']), st['last']['waiting']), (inbox.RUN_CAP, inbox.RUN_CAP, 3))
        st, sent, _, _ = self.run_(m, state=st)
        self.assertEqual((len(sent), st['last']['waiting'], st['asked']), (3, 0, 8))
        st, sent, _, _ = self.run_(self.msgs({'t': 'request', 'email': 'late@example.com'}), state=dict(st, asked=inbox.DAY_CAP, seen=[]))
        self.assertEqual((sent, st['last']['refused']), ([], 1), 'past the daily limit nothing more is pushed')

    def test_a_phone_is_enrolled_only_with_a_code_on_the_list(self):
        sub = {'endpoint': 'https://web.push.apple.com/NEW', 'keys': K}
        st, sent, saved, book = self.run_(self.msgs({'t': 'enroll', 'code': 'pacetest0000code', 'sub': sub}))
        self.assertEqual(st['last']['enrolled'], 1)
        self.assertEqual(book['devices'][-1], dict(id='device-3', by='c77', added='2026-11-30', endpoint='https://web.push.apple.com/NEW', keys=K))
        self.assertEqual((len(saved), saved[0]['devices'][-1]['id']), (1, 'device-3'))
        self.assertEqual([(e, p['title']) for e, p in sent], [('https://web.push.apple.com/NEW', 'Alerts are on')], 'the new phone is told; the owner is not buzzed')
        for bad in ({'t': 'enroll', 'code': 'PACE-NOPE-0000-0000', 'sub': sub}, {'t': 'enroll', 'sub': sub}):
            st, sent, saved, book = self.run_(self.msgs(bad)); self.assertEqual((st['last']['refused'], saved, len(book['devices'])), (1, [], 2))
        st, sent, saved, book = self.run_(self.msgs({'t': 'enroll', 'code': CODE, 'sub': {'endpoint': 'https://example.com/hook', 'keys': K}}))
        self.assertEqual((st['last']['bad'], saved), (1, []), 'an address that is not a push service is not a phone')
        st, sent, saved, book = self.run_(self.msgs({'t': 'enroll', 'code': CODE, 'sub': {'endpoint': 'https://web.push.apple.com/TWO', 'keys': K}}))
        self.assertEqual((st['last']['known'], saved, sent), (1, [], []), 'a phone already on the list is left alone')

    def test_one_code_enrols_a_few_phones_and_a_list_that_will_not_publish_is_tried_again(self):
        m = self.msgs(*[{'t': 'enroll', 'code': CODE, 'sub': {'endpoint': 'https://web.push.apple.com/N%d' % i, 'keys': K}} for i in range(5)])
        st, sent, saved, book = self.run_(m)
        self.assertEqual((st['last']['enrolled'], st['last']['refused'], len(book['devices'])), (inbox.PER_CODE, 2, 2 + inbox.PER_CODE))
        st, sent, saved, book = self.run_(m[:1], publish=False)
        self.assertEqual((st['seen'], st['last']['waiting'], len(book['devices']), sent), ([], 1, 2, []))

    def test_watching_looks_often_saves_when_something_came_and_gives_a_sign_of_life(self):
        t = [0.0]; saves = []; looks = []
        def look(st):
            looks.append(t[0]); return dict(st, n=len(looks)), len(looks) == 3   # something arrives on the third look
        end = inbox.watch({'since': 5}, 100, 15, look, lambda st: saves.append((t[0], st['n'])), clock=lambda: t[0], sleep=lambda s: t.__setitem__(0, t[0] + s), beat=40)
        self.assertEqual(looks, [0, 15, 30, 45, 60, 75, 90, 105], 'every fifteen seconds until the time is up')
        self.assertEqual(saves, [(0, 1), (30, 3), (75, 6), (105, 8)], 'at the start, when something came, as a sign of life, and at the end')
        self.assertEqual((end['since'], end['looks'], end['began']), (5, 8, 0))

    def test_one_look_reads_the_relay_and_survives_it_being_down(self):
        subs = os.path.join(self.dir, 'subscribers.json'); json.dump(self.book(), open(subs, 'w'))
        calls = []
        st, dealt = inbox.once({}, self.dir, subs, refresh=lambda: calls.append('refresh'), read=lambda relay, topic, since: [], now=1796000000)
        self.assertEqual((dealt, calls, st['last']['read']), (False, [], 0), 'nothing new: main is not fetched')
        real = inbox.deliver; sent = []
        inbox.deliver = lambda sub, payload, key_dir, ttl: (sent.append(payload['title']), 'sent')[1]
        try: st2, dealt2 = inbox.once(dict(st, looks=4), self.dir, subs, refresh=lambda: calls.append('refresh'), read=lambda relay, topic, since: self.msgs({'t': 'request', 'email': 'reader@example.com'}), now=1796000100)
        finally: inbox.deliver = real
        self.assertEqual((dealt2, calls, sent, st2['last']['requests'], st2['looks']), (True, ['refresh'], ['Access request: reader@example.com'], 1, 4))
        cfg = inbox.site_config(); self.assertEqual(cfg['relays'][0], cfg['relay']); self.assertGreaterEqual(len(cfg['relays']), 2, 'there is a second relay')
        def second_only(relay, topic, since):
            if relay == cfg['relays'][0]: raise OSError('first relay down')
            return self.msgs({'t': 'ping'}) if relay == cfg['relays'][1] else []
        st4, dealt4 = inbox.once({}, self.dir, subs, read=second_only, now=1796000300)
        self.assertEqual((dealt4, st4['seen'], st4['last']['pings'], len(st4['down'])), (True, ['1:m0'], 1, 1), 'a message left on the second relay is read while the first is down')
        def down(relay, topic, since): raise OSError('relay down')
        st3, dealt3 = inbox.once(st2, self.dir, subs, read=down, now=1796000200)
        self.assertEqual((dealt3, st3['seen'], 'relay not read' in st3['error']), (False, st2['seen'], True), 'a relay that cannot be read loses nothing')

    def test_a_request_with_a_code_hash_reaches_the_owner_with_a_ticket_only_the_inbox_can_write(self):
        h = 'ab' * 32; grants = {'grants': []}; sent = []
        st = inbox.process(self.msgs({'t': 'request', 'email': 'reader@example.com', 'h': h}), {}, self.book(), self.priv, CODES, lambda sub, p: (sent.append(p), 'sent')[1], lambda b: True, now=1796000000, grants=grants, publish_grants=lambda g: True)
        p = sent[0]; self.assertEqual((st['last']['requests'], p['title']), (1, 'Access request: reader@example.com'))
        self.assertTrue(p['url'].startswith('#/approve/')); tk = p['url'][len('#/approve/'):]; self.assertEqual(p['ask']['t'], tk)
        self.assertLess(len(json.dumps(p)), 2500, 'well inside what a push can carry')
        key = inbox.mac_key_of(self.priv)
        self.assertEqual(inbox.open_ticket(tk, key, 1796000100), {'e': 'reader@example.com', 'h': h, 'at': 1796000000})
        body, sig = tk.split('.')
        forged = inbox.b64e(json.dumps({'e': 'intruder@example.com', 'h': h, 'at': 1796000000}).encode()) + '.' + sig
        other = tempfile.mkdtemp(); send.make_key(other)
        for bad in (forged, body + '.' + '0' * 32, body, '', None, inbox.ticket('reader@example.com', h, inbox.mac_key_of(inbox.private_key(other)), 1796000000)):
            self.assertIsNone(inbox.open_ticket(bad, key, 1796000100))
        self.assertIsNone(inbox.open_ticket(tk, key, 1796000000 + inbox.TICKET_LIFE + 1), 'a ticket does not last for ever')
        shutil.rmtree(other, ignore_errors=True)
        # the same address from another device is a new request; the same device again the same day is not
        st2 = inbox.process(self.msgs({'t': 'request', 'email': 'reader@example.com', 'h': h}, {'t': 'request', 'email': 'reader@example.com', 'h': 'cd' * 32}), dict(st, seen=[]), self.book(), self.priv, CODES, lambda sub, p: (sent.append(p), 'sent')[1], lambda b: True, now=1796000200, grants=grants, publish_grants=lambda g: True)
        self.assertEqual((st2['last']['repeats'], st2['last']['requests']), (1, 1))

    def approve_(self, body, grants, state=None, publish=True, now=1796000500):
        sent, saved, said = [], [], []
        st = inbox.process(self.msgs(body), state or {}, self.book(), self.priv, CODES, lambda sub, p: (sent.append((sub['endpoint'], p['title'])), 'sent')[1], lambda b: True, now=now,
                           grants=grants, publish_grants=lambda g: (saved.append(json.loads(json.dumps(g))), publish)[1], announce=lambda h, s: said.append((h, s)))
        return st, sent, saved, said

    def test_the_owners_approval_signs_the_code_and_leaves_the_signature_for_the_device(self):
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
        h, h2 = 'ab' * 32, 'cd' * 32; key = inbox.mac_key_of(self.priv); tk = inbox.ticket('reader@example.com', h, key, 1796000000); grants = {'grants': []}
        st, sent, saved, said = self.approve_({'t': 'approve', 'd': tk, 'h2': h2}, grants)
        self.assertEqual((st['last']['approved'], st['granted'], len(saved)), (1, 1, 1))
        self.assertEqual([g['h'] for g in grants['grants']], [h, h2]); self.assertEqual([x[0] for x in said], [h, h2])
        self.assertEqual(sent, [('https://web.push.apple.com/OWNER', 'Approved: reader@example.com')], 'the owner is told it took')
        for g in grants['grants']:
            raw = inbox.b64d(g['s']); self.assertEqual(len(raw), 64)
            self.priv.public_key().verify(encode_dss_signature(int.from_bytes(raw[:32], 'big'), int.from_bytes(raw[32:], 'big')), inbox.GRANT + g['h'].encode(), ec.ECDSA(hashes.SHA256()))
        self.assertNotIn('reader', json.dumps(grants), 'no address is written to the list')
        # approving twice changes nothing but leaves the signature out again; a forged or stale ticket is refused
        st2, sent2, saved2, said2 = self.approve_({'t': 'approve', 'd': tk}, grants)
        self.assertEqual((st2['last']['known'], saved2, [x[0] for x in said2], len(grants['grants'])), (1, [], [h], 2))
        st3, _, saved3, said3 = self.approve_({'t': 'approve', 'd': tk.split('.')[0] + '.' + 'f' * 32}, {'grants': []})
        self.assertEqual((st3['last']['bad'], saved3, said3), (1, [], []))
        # a list that will not publish: nothing is granted and the approval waits for the next look
        g4 = {'grants': []}; st4, sent4, saved4, said4 = self.approve_({'t': 'approve', 'd': tk}, g4, publish=False)
        self.assertEqual((st4['last']['approved'], st4['last']['waiting'], g4['grants'], said4, sent4, st4['seen']), (0, 1, [], [], [], []))
        # without a list to add to, an approval is not understood and nothing is overwritten
        st5 = inbox.process(self.msgs({'t': 'approve', 'd': tk}), {}, self.book(), self.priv, CODES, lambda sub, p: 'sent', lambda b: True, now=1796000500)
        self.assertEqual(st5['last']['bad'], 1)

    @unittest.skipUnless(shutil.which('node'), 'needs node')
    def test_a_browser_accepts_the_signature_the_inbox_makes(self):
        h = 'ab' * 32; sig = inbox.sign_grant(h, self.priv)
        js = "import('./js/access.js').then(async (m) => { const [key, h, sig] = process.argv.slice(1); console.log(await m.verifyGrant(key, h, sig), await m.verifyGrant(key, 'cd'.repeat(32), sig)); });"
        out = subprocess.run(['node', '-e', js, self.pub_b64, h, sig], cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(out.stdout.strip(), 'true false', out.stderr[-300:])

    def test_a_granted_code_can_enrol_a_phone(self):
        subs = os.path.join(self.dir, 'subscribers.json'); json.dump(self.book(), open(subs, 'w'))
        code = 'PACE-TEST-GRAN-TED1'; h = hashlib.sha256(('pop-access-v1:' + 'PACETESTGRANTED1').encode()).hexdigest()
        json.dump({'grants': [{'id': 'rtest', 'h': h, 's': inbox.sign_grant(h, self.priv), 'at': '2026-12-02'}]}, open(os.path.join(self.dir, 'grants.json'), 'w'))
        real_deliver, real_pub = inbox.deliver, inbox.git_publish; sent = []
        inbox.deliver = lambda sub, payload, key_dir, ttl: (sent.append(payload['title']), 'sent')[1]
        inbox.git_publish = lambda path, rel='push/subscribers.json', message='': (lambda book: True)
        try: st, dealt = inbox.once({}, self.dir, subs, read=lambda relay, topic, since: self.msgs({'t': 'enroll', 'code': code, 'sub': {'endpoint': 'https://web.push.apple.com/NEW', 'keys': K}}) if relay == inbox.site_config()['relay'] else [], now=1796000600, announce=lambda h, s: None)
        finally: inbox.deliver, inbox.git_publish = real_deliver, real_pub
        self.assertEqual((st['last']['enrolled'], sent), (1, ['Alerts are on']))

    def test_the_settings_are_read_from_the_site(self):
        cfg = inbox.site_config()
        self.assertTrue(cfg['relay'].startswith('https://')); self.assertRegex(cfg['topic'], r'^pop-[0-9a-f]{20,}$'); self.assertGreaterEqual(len(cfg['codes']), 4)
        self.assertEqual(inbox.code_id(CODE, CODES), 'c77'); self.assertIsNone(inbox.code_id('short', CODES)); self.assertIsNone(inbox.code_id(None, CODES))

if __name__ == '__main__': unittest.main()

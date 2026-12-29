"""The alert sender: what an alert says, which addresses it will post to, and that a push really is signed and
encrypted the way a phone's push service expects (checked against a stand-in service on this machine)."""
import base64, http.server, json, os, sys, tempfile, threading, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'push'))
import send  # noqa: E402

ROW = dict(id='401923306|total|Over', date='20261129', game='401923306', matchup='Niagara at Maine', mkt='total', side='Over', ts=1795973215, t=10.8,
           score='20-14', line=140.5, price=-120, priced='DraftKings', fair=144.4, dev=3.8, edge=3.8, fouls=12, pace=3.1, chance=60, result='Pending')

class Words(unittest.TestCase):
    def test_the_slate_summary_goes_to_the_owner_alone_and_waits_for_a_phone_that_is_off(self):
        got = []; subs, one = send.subscribers, send.send_all
        send.subscribers = lambda *a, **k: [dict(id='device-1'), dict(id='device-2')]; send.send_all = lambda payload, key, phones=None: got.append([s['id'] for s in phones]) or {'sent': 1}
        try: send.send_slate({'quiet': True}, 'K')
        finally: send.subscribers, send.send_all = subs, one
        self.assertEqual(got, [['device-1']]); self.assertGreater(send.QUIET_TTL, 3600)
        self.assertIsNone(send.slate_payload('20261221', [], {}))

    def test_a_ledger_row_reads_as_an_alert_a_person_can_act_on(self):
        p = send.payload_of(ROW)
        self.assertEqual(p['title'], 'Over 140.5 at −120: Niagara at Maine')
        self.assertEqual(p['body'], '1H 9:12, 20–14. Model 144.4, 3.9 points over the line: 12 fouls in 11 minutes, playing fast. Good to −122 at 140.5.')
        self.assertIn('12 fouls in 11 minutes. Good to', send.payload_of(dict(ROW, pace=0.4))['body'], 'an ordinary pace is not mentioned'); self.assertIn('playing slow', send.payload_of(dict(ROW, pace=-3))['body'])
        ladder = send.payload_of(dict(ROW, worth=[[139.5, 57], [140.5, 54], [141.5, 0]]))['body']
        self.assertTrue(ladder.endswith('Good to −122 at 140.5. In cents: 57¢ at 139.5, 54¢ at 140.5, before fees.'), 'the same in cents, for a market priced that way; a rung worth nothing is left out')
        self.assertEqual((p['url'], p['tag']), ('#/game/20261129/401923306/total', '20261129|401923306|total|Over'))
        self.assertNotIn('Good to', send.payload_of(dict(ROW, priced='assumed'))['body'])
        self.assertEqual(send.payload_of(dict(ROW, priced='assumed'))['title'], 'Over 140.5: Niagara at Maine')
        over = dict(ROW, side='Over', dev=2.61, line=147.5)
        self.assertEqual(send.payload_of(over)['title'], 'Over 147.5 at −120: Niagara at Maine', 'every alert is the alert tier now: the title is the call and the price')
        import sys, os; sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'recorder')); import record
        self.assertEqual(send.STRONG_DEV, record.STRONG_DEV, 'the alert and the recorder mark the same overs')
    def test_the_price_cap_and_the_clock(self):
        self.assertEqual([send.cap_odds(x) for x in (55, 50, 45, 60, 0)], ['−122', '−100', '+122', '−150', None])
        self.assertEqual([send.clock_of(x) for x in (10.8, 28.17, 20, 41)], ['1H 9:12', '2H 11:50', '2H 20:00', 'OT'])
    def test_only_real_push_services_are_posted_to(self):
        k = {'p256dh': 'x' * 87, 'auth': 'y' * 22}
        ok = lambda e: send.valid({'endpoint': e, 'keys': k})
        self.assertTrue(ok('https://fcm.googleapis.com/fcm/send/abc')); self.assertTrue(ok('https://web.push.apple.com/QABC'))
        for bad in ('https://example.com/hook', 'http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com.evil.io/x', 'https://push.apple.com.evil.io/x'): self.assertFalse(ok(bad), bad)
        self.assertFalse(send.valid({'endpoint': 'https://fcm.googleapis.com/fcm/send/abc'})); self.assertFalse(send.valid(None))
    def test_a_phones_code_decodes_to_its_subscription(self):
        sub = {'endpoint': 'https://web.push.apple.com/QABC', 'expirationTime': None, 'keys': {'p256dh': 'pp', 'auth': 'aa'}}
        code = base64.urlsafe_b64encode(json.dumps(sub).encode()).rstrip(b'=').decode()
        self.assertEqual(send.decode(code), {'endpoint': 'https://web.push.apple.com/QABC', 'keys': {'p256dh': 'pp', 'auth': 'aa'}})
    def test_the_shipped_list_is_well_formed_and_never_raises(self):
        self.assertIsInstance(send.subscribers(fresh=False), list)
        self.assertEqual(send.send_signals([dict(ROW, mkt='away')], '/nonexistent'), [])
        strong = dict(ROW, side='Over', dev=2.7, id='g|total|Over'); weak = dict(strong, dev=2.2); under = dict(ROW, side='Under', dev=-3.4)
        self.assertEqual(send.send_signals([dict(strong, tier=True)], '/nonexistent'), [{'sent': 0, 'gone': 0, 'failed': 0}], 'no key: nothing is sent and nothing breaks')
        # an under never interrupts anyone
        self.assertEqual(send.ALERT_ON, 'tier')
        tier = dict(strong, tier=True)
        self.assertEqual([send.wanted(r) for r in (tier, strong, weak, under, dict(under, tier=True), dict(tier, fault='stalled'), dict(tier, mkt='home'))], [True, False, False, False, False, False, False], 'only the alert tier, and never an under')
        self.assertEqual(len(send.send_signals([under, weak, tier, strong, tier], '/nonexistent')), 2, 'one tally for each alert sent, none for the rest')
        self.assertEqual([send.wanted(r, 'overs') for r in (strong, weak, under)], [True, True, False])
        self.assertEqual([send.wanted(r, 'strong-overs') for r in (strong, weak, under, dict(strong, dev=None))], [True, False, False, False]); self.assertEqual([send.wanted(r, 'all') for r in (strong, weak, under)], [True, True, True])

try:
    import pywebpush, http_ece, py_vapid  # noqa: F401
    HAVE = True
except Exception:
    HAVE = False

@unittest.skipUnless(HAVE, 'the push library is installed only where alerts are sent')
class Delivery(unittest.TestCase):
    def test_a_push_is_signed_with_the_key_and_readable_only_by_the_phone(self):
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b'=').decode()
        phone = ec.generate_private_key(ec.SECP256R1()); auth = os.urandom(16); got = {}
        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                got['headers'] = dict(self.headers); got['body'] = self.rfile.read(int(self.headers['Content-Length'])); self.send_response(201); self.end_headers()
            def log_message(self, *a): pass
        srv = http.server.HTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                pub = send.make_key(d)
                self.assertEqual(send.make_key(d), pub, 'made once')
                self.assertEqual(len(base64.urlsafe_b64decode(pub + '=' * (-len(pub) % 4))), 65, 'an uncompressed P-256 point, as a browser wants it')
                self.assertEqual(oct(os.stat(os.path.join(d, send.KEY_FILE)).st_mode & 0o777), '0o600')
                sub = {'endpoint': 'http://127.0.0.1:%d/push/abc' % srv.server_address[1], 'keys': {'p256dh': b64(phone.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)), 'auth': b64(auth)}}
                self.assertEqual(send.send_one(sub, send.payload_of(ROW), d), 'failed', 'an address that is not a push service is refused')
                self.assertEqual(send.send_one(sub, send.payload_of(ROW), d, check=False), 'sent')
                h = {k.lower(): v for k, v in got['headers'].items()}
                self.assertEqual((h['content-encoding'], h['ttl'], h['urgency']), ('aes128gcm', '180', 'high'))
                self.assertIn(pub, h['authorization'], 'signed with the key the phone subscribed to')
                self.assertNotIn(b'Niagara', got['body'], 'the alert is not readable on the way')
                plain = http_ece.decrypt(got['body'], private_key=phone, auth_secret=auth, version='aes128gcm')
                self.assertEqual(json.loads(plain)['title'], 'Over 140.5 at −120: Niagara at Maine')
        finally: srv.shutdown()

class Keep(unittest.TestCase):
    """The check that starts the recorder when GitHub's schedule does not."""
    def test_it_starts_a_missing_recorder_and_replaces_only_one_that_has_been_dead_a_while(self):
        import keep
        gone, up, waiting = 'stale 8 live, 0 about to start, last save 580 minutes ago', [{'status': 'in_progress'}], [{'status': 'queued'}]
        self.assertEqual(keep.decide(gone, [], 0), ('start', 0))
        self.assertEqual(keep.decide('stale 0 live, 3 about to start, nothing saved for this slate', [], 0)[0], 'start', 'before the first tip too')
        for said in ('ok 8 live, 0 about to start, last save 60 seconds ago', 'idle no game is on or about to start', 'unknown scoreboard not read: timed out'):
            self.assertEqual(keep.decide(said, [], 3), (None, 0), said)
        self.assertEqual(keep.decide(gone, None, 2), (None, 0), 'runs that could not be read are no evidence')
        self.assertEqual(keep.decide(gone, waiting, 3), (None, 0), 'one is on its way')
        self.assertEqual(keep.decide('stale 0 live, 3 about to start, nothing saved for this slate', up, 3), (None, 0), 'a recorder waiting for the first tip has nothing to save yet')
        stuck, acts = 0, []
        for _ in range(keep.STUCK): act, stuck = keep.decide(gone, up, stuck); acts.append(act)
        self.assertEqual(acts, [None] * (keep.STUCK - 1) + ['restart'])

if __name__ == '__main__': unittest.main()

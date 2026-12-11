"""The inbox: access requests and phone enrolments, read by a scheduled workflow.

The site is static, so a reader's request has nowhere of its own to go. The page encrypts it to the public half of the
alert key and leaves it on a public relay; only this workflow, which holds the private half in its cache, can read it.
An access request becomes a push to the owner's phone, carrying a ticket only this workflow could have written. The
owner's approval sends the ticket back; the workflow then signs the hash of the code the asking device made for itself,
leaves the signature where that device is looking (and in push/grants.json for good), and the device lets itself in.
An enrolment, which must carry a personal access code that is on the site's list or has been granted, adds the phone
to subscribers.json and sends it one alert to say so.

Nothing a reader sends is written anywhere public: the state this leaves behind is counts, times and message ids.
"""
import argparse, base64, hashlib, hmac, json, os, re, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import send  # noqa: E402  (the phone list's rules: which push addresses are allowed)

INFO = b'pop-inbox-v1'
SALT = 'pop-access-v1:'                 # the same salt the site hashes a code with (js/access.js)
OWNER = os.environ.get('POP_OWNER', 'device-1')
RUN_CAP, DAY_CAP = 5, 30                # requests pushed to the owner per run and per day
GRANT_CAP, TICKET_LIFE = 40, 14 * 86400 # approvals taken per day; how long a request can wait for its answer
HEX64 = re.compile(r'^[0-9a-f]{64}$')
GRANT = b'pop-grant-v1:'                # what is signed is this, then the hash of the reader's code
PER_CODE, MAX_PHONES = 3, 300           # phones one code may enrol; phones in all
EMAIL = re.compile(r'^[^\s@"\'<>]+@[^\s@"\'<>]+\.[a-z]{2,}$', re.I)

def b64d(s): return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))
def b64e(b): return base64.urlsafe_b64encode(b).rstrip(b'=').decode()

def private_key(key_dir):
    from cryptography.hazmat.primitives import serialization
    return serialization.load_pem_private_key(open(os.path.join(key_dir, send.KEY_FILE), 'rb').read(), None)
def _aes(shared, eph_raw):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=eph_raw, info=INFO).derive(shared)
def open_envelope(text, priv):
    """A sealed message as the site leaves it: 'v1.' then base64 of a one-time public key, a nonce and the ciphertext."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    text = (text or '').strip()
    if not text.startswith('v1.') or len(text) > 6000: raise ValueError('not an envelope')
    raw = b64d(text[3:])
    if len(raw) < 65 + 12 + 16: raise ValueError('too short')
    eph = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw[:65])
    msg = json.loads(AESGCM(_aes(priv.exchange(ec.ECDH(), eph), raw[:65])).decrypt(raw[65:77], raw[77:], INFO))
    if not isinstance(msg, dict): raise ValueError('not a message')
    return msg
def seal(msg, pub_raw):
    """The same sealing the site does, for tests and for the workflow's own check of the relay."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    eph = ec.generate_private_key(ec.SECP256R1())
    eph_raw = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    nonce = os.urandom(12)
    shared = eph.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub_raw))
    return 'v1.' + b64e(eph_raw + nonce + AESGCM(_aes(shared, eph_raw)).encrypt(nonce, json.dumps(msg).encode(), INFO))
def public_raw(priv):
    from cryptography.hazmat.primitives import serialization
    return priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)

def site_config(path=None):
    """The relay, the topic and the list of code hashes, read from the site's own settings so there is one copy of each."""
    src = open(path or os.path.join(HERE, '..', 'js', 'site.js'), encoding='utf-8').read()
    m = re.search(r"pipe:\s*\{\s*relay:\s*'(https://[^']+)',\s*topic:\s*'([A-Za-z0-9_-]{16,64})'", src)
    also = re.search(r"pipe:\s*\{[^}]*?also:\s*\[([^\]]*)\]", src)
    relays = ([m.group(1)] if m else []) + (re.findall(r"'(https://[a-z0-9.-]+)'", also.group(1)) if m and also else [])
    return {'relay': m.group(1) if m else '', 'topic': m.group(2) if m else '', 'relays': relays,
            'codes': {h: i for i, h in re.findall(r"\{ id: '(c\d+)', h: '([0-9a-f]{64})' \}", src)}}
def code_id(code, codes):
    norm = re.sub(r'[^A-Z0-9]', '', str(code or '').upper())
    return codes.get(hashlib.sha256((SALT + norm).encode()).hexdigest()) if len(norm) >= 10 else None

def read_relay(relay, topic, since):
    """Messages left since `since` (a unix time), oldest first. Raises if the relay cannot be read."""
    req = urllib.request.Request('%s/%s/json?poll=1&since=%d' % (relay, topic, since), headers={'User-Agent': 'priceofpace-inbox'})
    with urllib.request.urlopen(req, timeout=20) as r: lines = r.read().decode('utf-8', 'replace').splitlines()
    out = []
    for ln in lines:
        try: m = json.loads(ln)
        except Exception: continue
        if m.get('event') == 'message' and m.get('id'): out.append({'id': m['id'], 'time': int(m.get('time') or 0), 'text': m.get('message') or ''})
    return sorted(out, key=lambda m: (m['time'], m['id']))

def deliver(sub, payload, key_dir, ttl):
    """One push to one phone, kept by the push service for `ttl` seconds if the phone is off. 'sent', 'gone' or 'failed'."""
    from pywebpush import webpush, WebPushException
    if not send.valid(sub): return 'failed'
    try:
        webpush(subscription_info={'endpoint': sub['endpoint'], 'keys': sub['keys']}, data=json.dumps(payload, ensure_ascii=False),
                vapid_private_key=os.path.join(key_dir, send.KEY_FILE), vapid_claims={'sub': send.SITE}, ttl=ttl, headers={'Urgency': 'normal'}, timeout=10)
        return 'sent'
    except WebPushException as e:
        code = getattr(getattr(e, 'response', None), 'status_code', None)
        print('inbox push failed', code, flush=True); return 'gone' if code in (404, 410) else 'failed'
    except Exception as e:
        print('inbox push failed', type(e).__name__, flush=True); return 'failed'

def ask_payload(email, mac, tk=None):
    if not tk: return {'title': 'Access request: %s' % email, 'body': 'Asked for access to The Price of Pace. If you approve, send them a personal code.', 'url': '#/board', 'tag': 'ask|' + mac}
    return {'title': 'Access request: %s' % email, 'body': 'Tap to approve or decline. If you approve, their page opens by itself.', 'url': '#/approve/' + tk, 'tag': 'ask|' + mac, 'ask': {'t': tk, 'e': email, 'm': mac}}
def ok_payload(email, mac):
    return {'title': 'Approved: %s' % email, 'body': 'Their page opens by itself on the device they asked from.', 'url': '#/board', 'tag': 'ok|' + mac}

def mac_key_of(priv): return hashlib.sha256(INFO + priv.private_numbers().private_value.to_bytes(32, 'big')).digest()
def ticket(email, h, mac_key, now):
    """What the owner's phone is handed with a request and hands back to approve it. Only this workflow can write one."""
    body = b64e(json.dumps({'e': email, 'h': h, 'at': int(now)}, separators=(',', ':')).encode())
    return body + '.' + hmac.new(mac_key, b'ticket:' + body.encode(), hashlib.sha256).hexdigest()[:32]
def open_ticket(tk, mac_key, now):
    """The request inside a ticket, or None if it was not written here, is too old or is not a request."""
    body, _, sig = str(tk or '').partition('.')
    if len(body) > 900 or not hmac.compare_digest(sig, hmac.new(mac_key, b'ticket:' + body.encode(), hashlib.sha256).hexdigest()[:32]): return None
    try: d = json.loads(b64d(body))
    except Exception: return None
    if not (isinstance(d, dict) and isinstance(d.get('e'), str) and EMAIL.match(d['e']) and HEX64.match(str(d.get('h'))) and 0 <= now - int(d.get('at') or 0) <= TICKET_LIFE): return None
    return d
def sign_grant(h, priv):
    """The signature that lets a code in: over the hash of the code, in the plain r-then-s form a browser checks."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    r, s = decode_dss_signature(priv.sign(GRANT + h.encode(), ec.ECDSA(hashes.SHA256())))
    return b64e(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))
def grant_topic(h): return 'pop-g-' + h[:40]
def post_relays(relays, topic, text):
    """Leaves a short public note on every relay. Returns how many took it."""
    took = 0
    for relay in relays:
        try:
            with urllib.request.urlopen(urllib.request.Request('%s/%s' % (relay, topic), data=text.encode(), method='POST', headers={'User-Agent': 'priceofpace-inbox'}), timeout=15) as r: took += 1 if r.status == 200 else 0
        except Exception: pass
    return took
WELCOME = {'title': 'Alerts are on', 'body': 'This phone now gets an alert when a gap reaches 2.5 deviations and holds: the call, the price, and what it is worth at the totals around it.', 'url': '#/board', 'tag': 'welcome'}

def process(msgs, state, book, priv, codes, push, publish, now=None, grants=None, publish_grants=None, announce=None):
    """
    Works through the messages in order. `book` is subscribers.json as loaded; `push(sub, payload)` delivers one alert
    and returns 'sent', 'gone' or 'failed'; `publish(book)` saves and publishes the phone list and returns True if it
    took. Returns the new state. A message is marked seen only once it has been dealt with, so a push that fails or a
    list that will not publish is tried again on the next run. `grants` is push/grants.json as loaded;
    `publish_grants(grants)` saves and publishes it; `announce(h, sig)` leaves the signature where the asking device looks.
    """
    now = now or time.time(); day = time.strftime('%Y%m%d', time.gmtime(now))
    st = {'since': int(state.get('since') or now - 43200), 'seen': list(state.get('seen') or []), 'day': state.get('day'), 'asked': int(state.get('asked') or 0), 'mac': list(state.get('mac') or []), 'granted': int(state.get('granted') or 0)}
    if st['day'] != day: st.update(day=day, asked=0, mac=[], granted=0)
    tally = {'read': len(msgs), 'requests': 0, 'repeats': 0, 'approved': 0, 'enrolled': 0, 'known': 0, 'refused': 0, 'bad': 0, 'pings': 0, 'waiting': 0}
    mac_key = mac_key_of(priv)
    held = grants.setdefault('grants', []) if isinstance(grants, dict) else None
    owner = next((d for d in book.get('devices', []) if d.get('id') == OWNER), None)
    pushed = 0
    for i, m in enumerate(msgs):
        if m['id'] in st['seen']: continue
        done = True
        try: msg = open_envelope(m['text'], priv)
        except Exception: msg = None
        kind = msg.get('t') if msg else None
        if kind == 'ping': tally['pings'] += 1
        elif kind == 'request' and isinstance(msg.get('email'), str) and len(msg['email']) <= 200 and EMAIL.match(msg['email'].strip()):
            # A request from a device that made itself a code carries the code's hash; the same address from another
            # device is a new request, so the owner can let that device in too.
            email = msg['email'].strip(); h = msg.get('h') if HEX64.match(str(msg.get('h'))) else None
            mac = hmac.new(mac_key, (email.lower() + ('|' + h if h else '')).encode(), hashlib.sha256).hexdigest()[:12]
            if mac in st['mac']: tally['repeats'] += 1
            elif st['asked'] >= DAY_CAP: tally['refused'] += 1
            elif pushed >= RUN_CAP or not owner: done = False
            elif push(owner, ask_payload(email, mac, ticket(email, h, mac_key, now) if h and held is not None else None)) == 'sent': pushed += 1; st['asked'] += 1; st['mac'].append(mac); tally['requests'] += 1
            else: done = False
        elif kind == 'approve' and held is not None and publish_grants:
            tk = open_ticket(msg.get('d'), mac_key, now)
            if not tk: tally['bad'] += 1
            elif any(g.get('h') == tk['h'] for g in held):
                tally['known'] += 1
                if announce: announce(tk['h'], next(g['s'] for g in held if g.get('h') == tk['h']))
            elif st['granted'] >= GRANT_CAP: tally['refused'] += 1
            else:
                rid = 'r' + hmac.new(mac_key, tk['h'].encode(), hashlib.sha256).hexdigest()[:8]; when = time.strftime('%Y-%m-%d', time.gmtime(now)); n0 = len(held)
                held.append({'id': rid, 'h': tk['h'], 's': sign_grant(tk['h'], priv), 'at': when})
                h2 = msg.get('h2') if HEX64.match(str(msg.get('h2'))) and msg.get('h2') != tk['h'] and not any(g.get('h') == msg.get('h2') for g in held) else None
                if h2: held.append({'id': rid + 'b', 'h': h2, 's': sign_grant(h2, priv), 'at': when})
                if publish_grants(grants):
                    st['granted'] += 1; tally['approved'] += 1
                    for g in held[n0:]:
                        if announce: announce(g['h'], g['s'])
                    if owner: push(owner, ok_payload(tk['e'], rid))
                else: del held[n0:]; done = False
        elif kind == 'enroll' and isinstance(msg.get('sub'), dict) and send.valid(msg['sub']):
            cid = code_id(msg.get('code'), codes); devices = book.setdefault('devices', [])
            sub = {'endpoint': msg['sub']['endpoint'], 'keys': {'p256dh': msg['sub']['keys']['p256dh'], 'auth': msg['sub']['keys']['auth']}}
            if not cid: tally['refused'] += 1
            elif any(d.get('endpoint') == sub['endpoint'] for d in devices): tally['known'] += 1
            elif sum(1 for d in devices if d.get('by') == cid) >= PER_CODE or len(devices) >= MAX_PHONES: tally['refused'] += 1
            else:
                n = 1 + max([int(str(d.get('id', '')).split('-')[-1]) for d in devices if str(d.get('id', '')).split('-')[-1].isdigit()] or [0])
                devices.append(dict({'id': 'device-%d' % n, 'by': cid, 'added': time.strftime('%Y-%m-%d', time.gmtime(now))}, **sub))
                if publish(book): tally['enrolled'] += 1; push(sub, WELCOME)
                else: devices.pop(); done = False
        else: tally['bad'] += 1
        if not done:
            tally['waiting'] = sum(1 for x in msgs[i:] if x['id'] not in st['seen']); break
        st['seen'].append(m['id']); st['since'] = max(st['since'], m['time'])
    st['seen'] = st['seen'][-600:]; st['mac'] = st['mac'][-200:]
    st.update(at=int(now), last=tally, phones=len(book.get('devices', [])))
    return st

def git_publish(path, rel='push/subscribers.json', message='alerts: a phone enrolled'):
    """Commits one list (the phones, or the grants) to main, the way the workflow is set up to. True if main now has it."""
    def run(*a): return subprocess.run(a, cwd=os.path.join(HERE, '..'), capture_output=True, text=True).returncode == 0
    def publish(book):
        json.dump(book, open(path, 'w'), indent=1); open(path, 'a').write('\n')
        if not (run('git', 'add', rel) and run('git', 'commit', '-q', '-m', message)): return False
        if run('git', 'push', '-q', 'origin', 'HEAD:main'): return True
        if run('git', 'pull', '-q', '--rebase', 'origin', 'main') and run('git', 'push', '-q', 'origin', 'HEAD:main'): return True
        run('git', 'rebase', '--abort'); run('git', 'reset', '-q', '--hard', 'HEAD~1'); return False
    return publish

def git_state(path):
    """Publishes the state file as the only commit on the branch inbox-state, without touching the checkout. True if it took."""
    cwd = os.path.join(HERE, '..')
    def out(*a, **k):
        r = subprocess.run(a, cwd=cwd, capture_output=True, text=True, **k); return r.stdout.strip() if r.returncode == 0 else ''
    blob = out('git', 'hash-object', '-w', path)
    tree = blob and out('git', 'mktree', input='100644 blob %s\tstate.json\n' % blob)
    commit = tree and out('git', 'commit-tree', tree, '-m', 'inbox: state')
    return bool(commit) and subprocess.run(['git', 'push', '-q', '-f', 'origin', '%s:refs/heads/inbox-state' % commit], cwd=cwd, capture_output=True).returncode == 0

def once(state, key_dir, subs_path, refresh=None, read=read_relay, now=None, announce=None):
    """
    One look at the relay. Returns (state, dealt), where `dealt` says whether anything new was there. `refresh()` is
    called before new messages are worked through, so the code list and the phone list are the ones on main right now.
    """
    cfg = site_config(); now = now or time.time()
    if not cfg['topic']: return dict(state, at=int(now), error='no inbox is configured'), False
    # Every relay is read; a message keeps the number of the relay it was left on, so ids from different relays cannot
    # collide. Two minutes of overlap covers relays whose clocks differ; `seen` stops anything being dealt with twice.
    since = int(state.get('since') or now - 43200) - 120; msgs = []; down = []
    for n, relay in enumerate(cfg.get('relays') or [cfg['relay']]):
        try: msgs += [dict(m, id=m['id'] if n == 0 else '%d:%s' % (n, m['id'])) for m in read(relay, cfg['topic'], since)]
        except Exception as e: down.append('%d %s' % (n, getattr(e, 'code', None) or type(e).__name__))
    if len(down) == len(cfg.get('relays') or [cfg['relay']]):
        return dict(state, at=int(now), error='relay not read: %s' % ', '.join(down)), False
    msgs.sort(key=lambda m: (m['time'], m['id']))
    fresh = [m for m in msgs if m['id'] not in (state.get('seen') or [])]
    if fresh and refresh: refresh(); cfg = site_config()
    book = json.load(open(subs_path)); grants_path = os.path.join(os.path.dirname(subs_path), 'grants.json')
    try: grants = json.load(open(grants_path))
    except Exception: grants = None                                   # no list to add to: approvals wait, nothing is overwritten
    codes = dict(cfg['codes']); codes.update({g['h']: g.get('id', 'r') for g in (grants or {}).get('grants', []) if HEX64.match(str(g.get('h')))})
    relays = cfg.get('relays') or [cfg['relay']]
    new = process(msgs, state, book, private_key(key_dir), codes, lambda sub, payload: deliver(sub, payload, key_dir, 86400), git_publish(subs_path), now=now,
                  grants=grants, publish_grants=git_publish(grants_path, 'push/grants.json', 'access: a reader approved') if grants is not None else None,
                  announce=announce or (lambda h, sig: post_relays(relays, grant_topic(h), 'g1.' + sig)))
    for k in ('ping', 'began', 'looks'):
        if k in state: new[k] = state[k]
    if down: new['down'] = down
    return new, bool(fresh)

def watch(state, seconds, every, look, save, clock=time.time, sleep=time.sleep, beat=600):
    """
    Keeps looking at the relay every `every` seconds for `seconds`, so a request reaches the owner's phone within moments
    of being left. `look(state)` is one look; `save(state)` writes and publishes the state, which happens whenever
    something was dealt with and otherwise every `beat` seconds, as a sign of life. Returns the last state.
    """
    began = clock(); saved = None; state = dict(state, began=int(began), looks=0)
    while True:
        state, dealt = look(state); state['looks'] = int(state.get('looks') or 0) + 1
        if dealt or saved is None or clock() - saved >= beat: save(state); saved = clock()
        if clock() - began >= seconds: break
        sleep(every)
    save(state)
    return state

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--key', default='.push'); ap.add_argument('--state', required=True)
    ap.add_argument('--ping', action='store_true', help='first leave a sealed test message on the relay, to prove the round trip')
    ap.add_argument('--watch', type=int, default=0, help='keep looking for this many seconds, then print TIME_UP')
    ap.add_argument('--every', type=int, default=15, help='seconds between looks while watching')
    a = ap.parse_args()
    cfg = site_config(); subs_path = os.path.join(HERE, 'subscribers.json'); root = os.path.join(HERE, '..')
    try: state = json.load(open(a.state))
    except Exception: state = {}
    if not cfg['topic']: print('no inbox is configured'); sys.exit(0)
    priv = private_key(a.key)
    if a.ping:
        try:
            req = urllib.request.Request('%s/%s' % (cfg['relay'], cfg['topic']), data=seal({'t': 'ping', 'at': int(time.time())}, public_raw(priv)).encode(), method='POST', headers={'User-Agent': 'priceofpace-inbox'})
            with urllib.request.urlopen(req, timeout=20) as r: state['ping'] = {'posted': r.status, 'at': int(time.time())}
        except Exception as e: state['ping'] = {'posted': getattr(e, 'code', None) or type(e).__name__, 'at': int(time.time())}
        time.sleep(2)
    refresh = lambda: subprocess.run(['git', 'pull', '-q', '--rebase', 'origin', 'main'], cwd=root, capture_output=True)
    if a.watch:
        def save(st):
            json.dump(st, open(a.state, 'w')); print('inbox', json.dumps(st.get('last') or st.get('error')), flush=True); git_state(a.state)
        watch(state, a.watch, max(5, a.every), lambda st: once(st, a.key, subs_path, refresh), save)
        print('TIME_UP', flush=True)
    else:
        new, _ = once(state, a.key, subs_path)
        json.dump(new, open(a.state, 'w')); print('inbox', json.dumps(new.get('last') or new.get('error')))

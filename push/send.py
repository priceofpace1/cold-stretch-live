"""Signal alerts as Web Push, sent from the recorder's own workflow.

The site is static and the recorder is a GitHub workflow, so there is no server. This file is the whole sender: it
signs each push with a key that lives only in the workflow's cache, encrypts the alert for each enrolled phone, and
posts it to that phone's push service (Apple, Google, Mozilla). The phones are listed in subscribers.json beside it.

Nothing here decides or grades a signal. It turns a ledger row into words and delivers them.
"""
import argparse, base64, json, os, sys, time, urllib.parse, urllib.request

SITE = 'https://priceofpace.com'
STRONG_DEV = 2.5    # an over logged this many deviations out or more is called strong (recorder/record.py STRONG_DEV, js/app.js)
MARGIN = 5          # the rule's price test: the model's chance must clear the price's break-even by this many points
KEY_FILE = 'private_key.pem'
# Push services a browser can hand out. An address anywhere else is refused, so this cannot be made to post to a
# place of someone's choosing by editing the list of phones.
PUSH_HOSTS = ('fcm.googleapis.com', '.push.apple.com', 'updates.push.services.mozilla.com', '.notify.windows.com')
HERE = os.path.dirname(os.path.abspath(__file__))
SUBS_URL = 'https://raw.githubusercontent.com/priceofpace1/cold-stretch-live/main/push/subscribers.json'

def odds(p): return ('+' if p > 0 else '−') + str(abs(round(p)))
def cap_odds(pct):
    """The American price whose break-even is `pct` percent: the worst price at which the rule's test still passes."""
    p = pct / 100
    if not 0.01 < p < 0.99: return None
    return odds(-(100 * p) / (1 - p) if p >= 0.5 else (100 * (1 - p)) / p)
def clock_of(t):
    if t is None: return ''
    if t >= 40: return 'OT'
    s = round(((20 if t < 20 else 40) - t) * 60)
    return '%s %d:%02d' % ('1H' if t < 20 else '2H', s // 60, s % 60)
def why_of(row):
    """What stands behind the number, in a few words: the fouls so far, and the pace where it is out of the ordinary."""
    if row.get('fouls') is None: return ''
    pace = row.get('pace') or 0
    return '%d fouls in %d minutes%s' % (row['fouls'], round(row['t']), ', playing fast' if pace >= 2 else ', playing slow' if pace <= -2 else '')
def payload_of(row):
    """A ledger row as an alert: the call and price in the title; then where the game stands, why, and how far the price can slip."""
    quoted = row.get('price') is not None and row.get('priced') != 'assumed'
    cap = cap_odds(row['chance'] - MARGIN) if row.get('chance') is not None else None
    bits = ['%s%s.' % (clock_of(row.get('t')), (', ' + str(row['score']).replace('-', '–')) if row.get('score') else '')]
    worth = [(line, cents) for line, cents in (row.get('worth') or []) if 1 <= cents <= 99]
    why = why_of(row)
    bits.append('Model %.1f, %.1f points over the line%s.' % (row['fair'], row['fair'] - row['line'], ': ' + why if why else ''))
    if cap and quoted: bits.append('Good to %s at %s.' % (cap, row['line']))
    if worth: bits.append('In cents: %s, before fees.' % ', '.join('%d¢ at %s' % (cents, line) for line, cents in worth))
    return {'title': '%s %s%s: %s' % (row['side'], row['line'], ' at ' + odds(row['price']) if quoted else '', row['matchup']),
            'body': ' '.join(bits), 'url': '#/game/%s/%s/total' % (row['date'], row['game']), 'tag': '%s|%s' % (row['date'], row['id'])}

RULE_SINCE = '20261228'   # the first slate of the rule in force (js/model.js methodSince)
def slate_payload(date, ledger, tier):
    """A finished slate in one quiet notice: its signals, its alerts, then where the record and the alert test stand. None
    for a slate that logged no signal."""
    def tally(rows):
        w = [r for r in rows if r['result'] == 'Won']; l = [r for r in rows if r['result'] == 'Lost']
        net = sum(100 / -r['price'] if r['price'] < 0 else r['price'] / 100 for r in w) - len(l)
        return len(w), len(l), ('+' if net > -0.05 else '−') + '%.1f' % abs(net)
    overs = [r for r in ledger if r.get('mkt') == 'total' and r['side'] == 'Over' and not r.get('fault')]
    day = [r for r in overs if r['date'] == date]
    if not day: return None
    w, l, net = tally(day); other = len(day) - w - l
    rw, rl, rnet = tally([r for r in overs if r['date'] >= RULE_SINCE]); t = tier.get('test') or {}
    bits = ['%s units on %d signal%s%s.' % (net, len(day), '' if len(day) == 1 else 's', ', %d not settled or level' % other if other else ''),
            'Since Dec 28: %d–%d, %s.' % (rw, rl, rnet)]
    if t.get('graded') is not None: bits.append('Test: %d of %d graded%s.' % (t['graded'], t['of'], ', alerts stopped' if t.get('paused') else ''))
    d = time.strptime(date, '%Y%m%d')
    return {'title': '%s, %s %d: %d won, %d lost' % (time.strftime('%a', d), time.strftime('%b', d), d.tm_mday, w, l), 'body': ' '.join(bits), 'url': '#/board/%s' % date, 'tag': 'slate|%s' % date, 'quiet': True}

def valid(sub):
    try:
        u = urllib.parse.urlparse(sub['endpoint']); host = u.hostname or ''
        return u.scheme == 'https' and any(host == h or (h.startswith('.') and host.endswith(h)) for h in PUSH_HOSTS) and bool(sub['keys']['p256dh']) and bool(sub['keys']['auth'])
    except Exception: return False
def decode(code):
    """The code a phone shows after turning push on: its subscription, as URL-safe base64 of JSON."""
    raw = base64.urlsafe_b64decode(code.strip() + '=' * (-len(code.strip()) % 4))
    sub = json.loads(raw)
    return {'endpoint': sub['endpoint'], 'keys': {'p256dh': sub['keys']['p256dh'], 'auth': sub['keys']['auth']}}
def subscribers(path=None, fresh=True):
    """The enrolled phones: the list on main if it can be fetched (so a phone added an hour ago is reached), else the copy checked out."""
    if fresh:
        try:
            with urllib.request.urlopen(urllib.request.Request(SUBS_URL, headers={'User-Agent': 'Mozilla/5.0'}), timeout=6) as r: return [s for s in json.load(r).get('devices', []) if valid(s)]
        except Exception as e: print('subscribers: using the checked-out list (%s)' % str(e)[:60], flush=True)
    try: return [s for s in json.load(open(path or os.path.join(HERE, 'subscribers.json'))).get('devices', []) if valid(s)]
    except Exception: return []

def public_key(key_dir):
    """The public half of the signing key, in the form a browser subscribes with."""
    from py_vapid import Vapid02
    from cryptography.hazmat.primitives import serialization
    v = Vapid02.from_file(os.path.join(key_dir, KEY_FILE))
    raw = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()
def make_key(key_dir):
    """Makes the signing key if there is none. The private half is written to key_dir and nowhere else; it is never printed."""
    from py_vapid import Vapid02
    path = os.path.join(key_dir, KEY_FILE)
    if not os.path.exists(path):
        os.makedirs(key_dir, exist_ok=True); v = Vapid02(); v.generate_keys(); v.save_key(path); os.chmod(path, 0o600)
    return public_key(key_dir)

def send_one(sub, payload, key_dir, check=True):
    """Sends one alert to one phone. Returns 'sent', 'gone' (the phone dropped its subscription) or 'failed'."""
    from pywebpush import webpush, WebPushException
    if check and not valid(sub): return 'failed'
    try:
        webpush(subscription_info={'endpoint': sub['endpoint'], 'keys': sub['keys']}, data=json.dumps(payload, ensure_ascii=False),
                vapid_private_key=os.path.join(key_dir, KEY_FILE), vapid_claims={'sub': SITE}, ttl=QUIET_TTL if payload.get('quiet') else 180,
                headers={'Urgency': 'normal' if payload.get('quiet') else 'high'}, timeout=8)
        return 'sent'
    except WebPushException as e:
        code = getattr(getattr(e, 'response', None), 'status_code', None)
        print('push failed', code, str(e)[:160].replace(sub.get('endpoint', '?'), '<endpoint>'), flush=True)
        return 'gone' if code in (404, 410) else 'failed'
    except Exception as e:
        print('push failed', str(e)[:120], flush=True); return 'failed'
def send_all(payload, key_dir, subs=None):
    tally = {'sent': 0, 'gone': 0, 'failed': 0}
    if not os.path.exists(os.path.join(key_dir, KEY_FILE)): print('no alert key: nothing sent', flush=True); return tally
    for s in (subscribers() if subs is None else subs): tally[send_one(s, payload, key_dir)] += 1
    return tally
# Which signals interrupt someone. 'tier': the rows recorder/record.py alert_rows gives, which from December 28, 2026 are
# every signal of the rule (from December 11 to 27 they were its test at 2.5 deviations). 'overs': every over the rule logs, and never an under: unders were dropped on
# December 5, 2026. 'strong-overs': only an over logged STRONG_DEV deviations out or more, under the rules in deviations. 'all': every signal, as it was until that day,
# when a 95-game slate sent 24 alerts and went 6-15 (unders 0-5). Over every recorded slate to that date strong overs
# were 27-11, about two a slate, against 28-22 for the other overs and 17-20 for unders.
ALERT_ON = 'tier'
def wanted(row, policy=None):
    """Whether a logged signal is pushed to phones under the alert policy."""
    policy = policy or ALERT_ON
    if row.get('mkt', 'total') != 'total' or row.get('fault'): return False
    if policy == 'all': return True
    if row.get('side') != 'Over': return False
    if policy == 'tier': return bool(row.get('tier'))
    return policy == 'overs' or (row.get('dev') is not None and abs(row['dev']) >= STRONG_DEV)

QUIET_TTL = 8 * 3600     # a summary can wait for a phone that is off; a signal cannot
SLATE_TO = ('device-1',)  # whose phone gets the end-of-slate summary: the owner's. An empty tuple means every phone
def send_slate(payload, key_dir):
    """The end-of-slate summary, to the phones named in SLATE_TO."""
    return send_all(payload, key_dir, [s for s in subscribers() if not SLATE_TO or s.get('id') in SLATE_TO])

def send_signals(rows, key_dir):
    """What the recorder calls with the signals it has just published: the ones wanted() passes are sent, in order,
    and one tally comes back for each of those. Never raises."""
    out = []
    for row in rows:
        try:
            if not wanted(row): continue
            t = send_all(payload_of(row), key_dir); print('ALERT', row['id'], json.dumps(t), flush=True); out.append(t)
        except Exception as e: print('alert error', str(e)[:120], flush=True)
    return out

TEST = {'title': 'Test: Over 148.5 at −110: Alabama at Kansas St', 'body': '1H 9:10, 27–24. Model 152.4, 3.9 points over the line: 12 fouls in 11 minutes, playing fast. Good to −128 at 148.5. This is a test; no signal fired.', 'url': '#/board', 'tag': 'test'}

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--key', default='.push'); ap.add_argument('--make-key', action='store_true'); ap.add_argument('--public', action='store_true'); ap.add_argument('--test', action='store_true')
    ap.add_argument('--status', help='where to write what the test did: counts and a time, nothing about any phone')
    a = ap.parse_args()
    if a.make_key: print(make_key(a.key))
    elif a.public: print(public_key(a.key))
    elif a.test:
        # only phones marked new get the test, so adding one phone does not buzz the rest
        subs = [x for x in json.load(open(os.path.join(HERE, 'subscribers.json'))).get('devices', []) if x.get('new') and valid(x)]; t = {'sent': 0, 'gone': 0, 'failed': 0}
        for x in subs:
            k = {'device-1': 'A', 'device-3': 'B'}[x['id']]; t[send_one(x, {'title': 'Test %s' % k, 'body': 'Alerts reach this device. Tell Claude: %s.' % k, 'url': '#/board', 'tag': 'test-' + k}, a.key)] += 1
        print('test alert to', len(subs), 'new phone(s):', json.dumps(t))
        if a.status: json.dump(dict(t, phones=len(subs), enrolled=len(subscribers(fresh=False)), at=int(time.time())), open(a.status, 'w'))
        sys.exit(0 if not subs or t['sent'] else 1)

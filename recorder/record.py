#!/usr/bin/env python3
"""Records live college basketball scores and DraftKings live lines (as published by ESPN) every 30 seconds,
writes one track file per slate date, and keeps a ledger of model signals with their results.

  python recorder/record.py --out store --minutes 335          # live recorder (used by the GitHub Action)
  python recorder/record.py --out store --import-jsonl f.jsonl  # convert an older raw capture
  python recorder/record.py --out store --rebuild               # re-judge every stored slate with the current rules

Standard library only. ESPN's endpoints are unofficial and can change without notice.
"""
import argparse, bisect, datetime, json, os, subprocess, sys, threading, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SB = "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?dates=%s&groups=50&limit=400&_=%d"
BX = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/mens-college-basketball/events/%s/competitions/%s/competitors/%s/statistics?_=%d"
OD = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/mens-college-basketball/events/%s/competitions/%s/odds?limit=20&_=%d"
# Thresholds are in deviations: (fair minus book) / (yardstick x the model's rest-of-game standard deviation at that minute).
# The signal: the three-minute rolling average of (fair minus book) is BUY_DEV deviations from zero, at a price the chance clears.
# One deviation is the standard deviation of that average, in points, measured on completed slates (about 1.2 for a game total).
# It does not shrink as the game runs out; what a point is worth does, and the chance test covers that.
# Readings from minute A0 feed the average; signals fire between minutes T0 and T1.
BUY_DEV, MARGIN, A0, T0, T1, BLOW_LEAD, BLOW_SPREAD = 2.0, 0.05, 2, 4, 34, 15, 20
# In a game lined at BLOW_SPREAD or more the favourite's second half comes in light: over 107 such games to December 4,
# 2026 it ran about three points under its pregame pace while the underdog's did not, and the fair number ran that much
# high all game. COAST points come off the favourite's rest-of-game estimate there, all of it until halftime and then in
# step with the half remaining. Two points, not three: the size has not been steady (nearer four early, nearer one
# since), so two-thirds is corrected. It applies only where signals are switched off, so it changes no signal.
COAST = 2.0
STRONG_DEV = 2.5   # an over logged this many deviations out or more is marked Strong on the site: a label, tracked below
# THE RULE, from December 28, 2026. The number it is judged on is no longer the fair number above, which knows the score and
# the clock and nothing else, but `number_at`: the same pregame pace, corrected for how fast the game is being played and how
# it is being called (possessions, fouls, free throws, turnovers, offensive rebounds). It was fitted on 34,803 games with
# closing lines, 2018-19 to December 2025, and on nothing from this season. The edge is that number less the live total, in
# points, averaged over the same three minutes; an over is a signal when the edge has stood at EDGE or more for HOLD seconds
# in the first half, at a price the chance clears by MARGIN. A reading with no box score from the last BOX_OLD seconds is
# passed over: it neither counts toward the average nor breaks it. The rule before it, in deviations, runs on in the ladder.
EDGE, EDGE_BEFORE, BOX_OLD = 3.5, 20, 180
POINTS = {'total': 1.0, 'team': 1.0}   # the yardstick for a rule measured in points
# The alert tier, December 11 to 27, 2026 (its rows stay in tier.json). The record went on logging the rule as it was (BUY_DEV). A phone was alerted only
# when the same test is met at ALERT_DEV: the gap that far out, held as long, at a price the chance clears. Replayed on
# the 24 slates to December 10 that was 32-13 at about two a slate, against 63-47 at four and a half for the rule, and
# 5-5 in December where the rule was 14-24. It was chosen after seeing those results, so it is on test: the first
# ALERT_TEST graded alerts are counted at the prices quoted, and if they finish under break-even, alerts stop.
# From December 28 a signal and an alert are one thing, and the test starts again with it.
ALERT_SINCE, ALERT_TEST = '20261228', 30
ALERT_RUNGS = (-1, 0, 1)   # the totals an alert prices, in points from the line it fired at
WINDOW, CARRY = 180, 60   # seconds averaged; how old the reading before the window may be and still be carried into the average
# An average exists only when the window itself holds this many readings and they reach back over all but 30 seconds of
# it. One fresh reading and a stale one carried forward are not a three-minute average: a page that had just opened used
# to fire on exactly that.
MIN_READINGS = 3
# A signal waits for its gap to hold: the average must stay BUY_DEV deviations out, on one side, at every judged reading for
# HOLD seconds (less HOLD_SLACK, since readings are not exactly 30 seconds apart). A hole of RUN_BREAK seconds in the
# readings starts the count again. On the slates recorded through November 24, signals that had held two minutes won 22 of
# 31; the rule's other signals were close to break-even.
HOLD, HOLD_SLACK, RUN_BREAK = 120, 15, 150
STALL_SEC, STALL_PTS, STALL_LINE, JUMP_SEC, JUMP_MIN = 300, 4, 4.0, 150, 3.0   # the score feed is taken as stalled past these (see stalled_at)
# Seconds between stored readings: every 30-second poll is kept, changed or not. A stretch with no readings then always
# means the line was not being read, never that nothing moved, and halftime is a run of readings like any other.
EVERY = 25
MARKETS = ('total',)   # a signal fires on the game total alone, the one market with a posted line and price
LATER = (30, 60, 120)   # seconds after a signal at which the line a late bettor would have found is logged
M0, M1, MIN_YARD_READINGS = 4, 34, 300
# Every rule is run on every slate so the choice can be judged on results:
# (id, deviations, seconds averaged (0 = a single reading), deviations the previous reading must already show (None = not needed)).
VARIANTS = (('signal', BUY_DEV, WINDOW, None), ('avg3-1.5', 1.5, WINDOW, None), ('avg3-2.5', 2.5, WINDOW, None), ('avg3-3', 3.0, WINDOW, None),
            ('avg2-2', 2.0, 120, None), ('avg5-2', 2.0, 300, None), ('one-2', 2.0, 0, None), ('one-3', 3.0, 0, None), ('one-2-after-1.5', 2.0, 0, 1.5))
SHADOW = ('lopsided', BUY_DEV, WINDOW, None)   # the signal, judged only where it is switched off (wide spread or big lead): tracked, not counted
# Ideas under test: each is the signal with one thing changed, tracked beside the record and never in it.
# (name, extra arguments for signals_for, filter on the signals it returns)
IDEAS = (('signal-teams', {'markets': ('away', 'home')}, None),           # team totals, dropped on November 22: implied lines at an assumed price
         ('signal-to-38', {'last': 38}, None),                             # the rule before November 22: signals through minute 38
         ('signal-unguarded', {'guard': False}, None),                     # the rule before November 25: readings on a stalled score feed judged too
         ('signal-at-once', {'hold': 0}, None),                            # the rule before November 25: logged the moment the average reaches two deviations
         ('signal-2.25', {'k': 2.25}, None),                               # the hold at 2.25 deviations
         ('signal-hold-3', {'hold': 180}, None),                           # a three-minute hold
         ('signal-hold-clock', {'hold_by': 'clock'}, None),                # the hold counted on the game clock: two minutes of basketball, however long that takes
         ('signal-hold-live', {'hold_by': 'live'}, None),                  # two minutes by the wall clock, of which the game clock ran at least one: a stoppage cannot satisfy it
         ('signal-hold-poss', {'hold_by': 'poss'}, None),                  # two minutes by the wall clock and four possessions played in them (needs the box readings below)
         ('signal-hold-unbroken', {'run_break': 45}, None),                # the hold restarts at any hole over 45 seconds: a suspended market cannot count toward it
         ('signal-no-price', {'margin': None}, None),                      # without the price test: what the test adds or removes
         ('signal-fresh-line', {'fresh': True}, None),                     # nothing while the sportsbook total has stood two minutes with six points scored: a quote that may be stale
         ('signal-repeat', {'again': 1.0}, None),                          # let a market fire again after its gap has closed
         ('edge', {'k': EDGE, 'last': EDGE_BEFORE - 0.001, 'pace': True}, None),   # the rule from December 28, 2026, and it with one thing changed
         ('edge-later', {'k': EDGE, 'pace': True}, None),                  # let on to minute 34
         ('edge-3', {'k': 3.0, 'last': EDGE_BEFORE - 0.001, 'pace': True}, None),
         ('edge-4', {'k': 4.0, 'last': EDGE_BEFORE - 0.001, 'pace': True}, None),
         ('edge-no-price', {'k': EDGE, 'last': EDGE_BEFORE - 0.001, 'pace': True, 'margin': None}, None),
         ('signal-2.5', {'k': 2.5}, None),                                 # the alert trigger of December 11 to 27
         ('over-strong', {}, lambda s: s['side'] == 'Over' and abs(s['dev']) >= STRONG_DEV),   # the overs the site marks Strong, from December 4
         ('cold-over', {}, lambda s: s['spot'] == 'Cold spot'),            # the original thesis: the over when scoring is well behind pace
         ('cold-over-lopsided', {'lopsided': True}, lambda s: s['spot'] == 'Cold spot'))
# Ideas that are not the signal with one argument changed: (name, a function of a game giving its signals).
EXTRAS = ()   # none now: the two there were, both unders, went with the unders on December 6, 2026
LADDER_REV = 4   # raise this when a comparison is added, so every stored slate is tallied under it once (see migrate)
STAGES = (('all', 0, 41), ('4 to 20', 0, 20), ('20 to 34', 20, 34), ('34 to 38', 34, 41))
SIDES = ('Over',)   # the sides the rule may call. Unders were dropped on December 6, 2026: the over test itself did not change
RULES_VERSION = '2026-12-28.1'   # change this whenever a rule, window or variant changes, and add it to RULE_STARTS
# The first slate each rule was scored live on, oldest first. A slate scored live keeps the signals logged that day for
# good: when the rule changes they are settled and annotated, never judged again. Slates from before the first entry
# were recorded before the record began and are judged again under the current rule, after the fact.
RULE_STARTS = (('20261119', '2026-11-19.2', 'A signal must still carry its edge on the quote showing when it fires, not only on the three-minute average.'),
               ('20261122', '2026-11-22.1', 'Signals stop at minute 34, not 38: the model knows nothing of fouling and clock play. An average needs three readings of its own covering two and a half minutes, and the recorder keeps a reading every 30 seconds. Team totals are dropped: their lines were implied from the total and spread, and their price was an estimate.'),
               ('20261125', '2026-11-25.1', 'No signal on a stalled score feed: when the game clock has stood for five minutes, when four points have gone up or the sportsbook total has moved four points while it stood, or when a game is first seen already standing still. Signals logged on such readings before this date are marked and left out of the headline record. A signal now waits for its gap to hold: the three-minute average must stay two deviations out for a further two minutes, and the signal is logged at the line and price showing then. On the slates recorded through November 24, signals that had held two minutes won 22 of 31, and the others were close to break-even. The rule was installed at about 8 PM Central on November 24, during that slate, and no further signal was logged for it.'),
               ('20261206', '2026-12-06.1', 'Unders dropped: the rule calls overs only. The test for an over is unchanged, so the overs logged since November 25 and those logged from this date are read as one record. Unders logged before this date are no longer shown or counted.'),
               ('20261228', '2026-12-28.1', 'A new number, and one threshold for signals and alerts. The model now counts possessions, fouls, free throws, turnovers and offensive rebounds as well as the score. It was fitted on 34,803 games from 2018-19 to December 2025. An over is a signal when that number stands 3.5 points or more above the live total, on its three-minute average, for two minutes in the first half. Replayed on the 37 slates to December 23, that went 67–33. The change was made on past results, before the review planned at 150 signals (139 were graded), so the record starts again from nothing and every earlier one is kept.'))
def rule_of(date):
    """The rule a slate was scored live under, or None for a slate from before the record began."""
    return next((v for d, v, _ in reversed(RULE_STARTS) if date >= d), None)
MODEL = json.load(open(os.path.join(ROOT, 'model.json'))); PACE = MODEL['pace']; USUAL = {u[0]: u[1:] for u in PACE['usual']}
ROWS = {r['minute']: r for r in MODEL['rows']}; CDF = MODEL['cdf']; YARD = {k: MODEL['yardstick'][k] for k in ('total', 'team')}

def get(u):
    with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'}), timeout=15) as r:
        return json.load(r)
def num(x):
    try: return float(x)
    except Exception: return None
def coef(t):
    t = min(38, max(2, t)); lo = min(37, int(t)); w = t - lo; a, b = ROWS[lo], ROWS[lo + 1]
    return {k: a[k] + (b[k] - a[k]) * w for k in a}
def rest(c, tt0, ott0, p, o):
    e = tt0 * c['share']; short = e - p; osh = ott0 * c['share'] - o; lead = p - o
    r = (c['b0'] + c['b_erem'] * (tt0 - e) + c['b_short'] * short + c['b_oshort'] * osh + c['b_lead'] * max(lead, 0)
         + c['b_trail'] * max(-lead, 0) + c['b_lead12'] * max(lead - 12, 0) + c['b_trail12'] * max(-lead - 12, 0))
    return max(0, r), short
def fair(total, hsp, t, a, h):
    """total, hsp = closing total and home spread (negative = home favoured); a, h = away and home points at elapsed minute t."""
    ht0 = total / 2 - hsp / 2; at0 = total / 2 + hsp / 2; c = coef(t); k = 1.0 if t <= 38 else max(0, (40 - t) / 2)
    hr, hshort = rest(c, ht0, at0, h, a); ar, ashort = rest(c, at0, ht0, a, h)
    if abs(hsp) >= BLOW_SPREAD:   # a heavy favourite coasts (see COAST)
        cut = COAST * max(0.0, min(1.0, (40 - t) / 20.0))
        if hsp < 0: hr = max(0, hr - cut)
        else: ar = max(0, ar - cut)
    return dict(fh=h + hr * k, fa=a + ar * k, hshort=hshort, ashort=ashort, sd_team=c['sd_team'], sd_total=c['sd_total'])
def usual_poss(t, total, spread):
    """Possessions both teams have usually played by minute t, for this closing total and spread."""
    t = min(PACE['minutes'][1], max(PACE['minutes'][0], t)); lo = min(PACE['minutes'][1] - 1, int(t)); w = t - lo
    at = lambda m: USUAL[m][0] + USUAL[m][1] * total + USUAL[m][2] * abs(spread)
    return at(lo) * (1 - w) + at(lo + 1) * w
def number_at(total, hsp, t, a, h, x):
    """The game total as the rule reads it at minute t, or None outside the minutes it was fitted on. x is a complete box
    reading (see add_box). Returns the number with what stands behind it: fouls so far and possessions over the usual."""
    if not PACE['minutes'][0] <= t <= PACE['minutes'][1]: return None
    v = x[2:12]; ft, orb, to, fo = v[1] + v[6], v[2] + v[7], v[3] + v[8], v[4] + v[9]; share = coef(t)['share']; u = t / 20
    over = v[0] + v[5] - orb + to + 0.475 * ft - usual_poss(x[1], total, hsp)
    q = dict(s=a + h - total * share, pp=over, pre=total, spr=abs(hsp), lead=(h - a) if hsp <= 0 else (a - h), al=abs(a - h), ft=ft, fo=fo, to=to, orb=orb)
    n = a + h + total * (1 - share) + PACE['intercept'] + PACE['time'][0] * u + PACE['time'][1] * u * u
    for k, c in PACE['inputs'].items(): n += (c[0] + c[1] * u + c[2] * u * u) * q[k]
    return dict(n=n, fouls=int(fo), pace=over)
def full_boxes(g):
    """The game's complete box readings, oldest first: every figure the number needs is there."""
    return [x for x in g.get('x') or [] if len(x) >= 12 and all(n is not None for n in x[2:12])]
def cdf(z):
    zs = [r[0] for r in CDF]
    if z <= zs[0]: return CDF[0][1]
    if z >= zs[-1]: return CDF[-1][1]
    i = bisect.bisect_right(zs, z); a, b = CDF[i - 1], CDF[i]
    return a[1] + (b[1] - a[1]) * (z - a[0]) / (b[0] - a[0])
def break_even(price):
    """The win rate an American price needs to break even: -110 needs 52.4%."""
    return -price / (-price + 100) if price < 0 else 100 / (price + 100)
def units(price): return 100 / -price if price < 0 else price / 100
def rolled(g, window=WINDOW, guard=True, pace=False):
    """Every reading with a line from minute A0 on, with each market's gap (fair minus book) averaged over the last
    `window` seconds: the readings inside the window plus the one just before it, carried forward. `avg` is None until
    the window holds MIN_READINGS readings reaching back over most of it. window=0 gives the single reading. Markets are
    total, away, home.
    `stalled` marks a reading taken while the score feed was not following the game (see stalled_at). Such a reading has
    no average and empties the window, so nothing is judged on it and the average starts again once the feed moves.
    pace: measure the game total against number_at instead of the fair number. Such a reading carries it as `num`; one
    with no box score recent enough is marked `blind` and passed over."""
    boxes = full_boxes(g) if pace else []; seen = [x[0] for x in boxes]
    out = []; hist = []; tot, hsp = g['pre']; cover = max(0, window - 30); run = None; prev = None
    for ts, t, a, h, bt, bs, op, up in g['r']:
        # Every reading keeps the clock's history, with a line or without one, so a game followed from the tip is known
        # to have been moving before its first live line appears.
        if run is None or abs(t - run['t']) > 1e-6:   # the clock has moved: a new run of readings at one game minute begins
            run = dict(t=t, ts=ts, pts=a + h, lo=None, hi=None, seen=prev is not None and ts - prev[0] <= JUMP_SEC and -0.5 <= t - prev[1] <= JUMP_MIN)
        prev = (ts, t)
        if bt is not None: run['lo'] = bt if run['lo'] is None else min(run['lo'], bt); run['hi'] = bt if run['hi'] is None else max(run['hi'], bt)
        if bt is None or bs is None or t < A0: continue
        f = fair(tot, hsp, t, a, h)
        gaps = (f['fa'] + f['fh'] - bt, f['fa'] - (bt / 2 + bs / 2), f['fh'] - (bt / 2 - bs / 2))
        if guard and stalled_at(run, ts, t, a + h):
            hist = []; out.append(dict(ts=ts, t=t, a=a, h=h, bt=bt, bs=bs, op=op, up=up, f=f, gaps=gaps, avg=None, stalled=True)); continue
        num = None
        if pace:
            i = bisect.bisect_right(seen, ts) - 1
            num = number_at(tot, hsp, t, a, h, boxes[i]) if i >= 0 and ts - seen[i] <= BOX_OLD else None
            if num is None: out.append(dict(ts=ts, t=t, a=a, h=h, bt=bt, bs=bs, op=op, up=up, f=f, gaps=gaps, avg=None, stalled=False, blind=True)); continue
            gaps = (num['n'] - bt,) + gaps[1:]
        hist.append((ts, gaps))
        first = next(i for i, x in enumerate(hist) if ts - x[0] <= window)
        carried = window > 0 and first > 0 and (ts - window) - hist[first - 1][0] <= CARRY
        use = hist[first - 1 if carried else first:]
        ready = window == 0 or (len(hist) - first >= MIN_READINGS and ts - hist[first][0] >= cover)
        hist = hist[max(0, first - 1):]
        avg = tuple(sum(x[1][i] for x in use) / len(use) for i in range(3)) if ready else None
        out.append(dict(ts=ts, t=t, a=a, h=h, bt=bt, bs=bs, op=op, up=up, f=f, gaps=gaps, avg=avg, stalled=False, **({'num': num} if pace else {})))
    return out
def stalled_at(run, ts, t, pts):
    """Whether a reading was taken on a score feed that had stopped following the game. `run` is the stretch of readings
    at one game minute that this reading belongs to: when it began, the points then, and whether the clock was seen to
    tick into it (`seen`: the reading before was at most JUMP_SEC seconds and JUMP_MIN game minutes earlier), and the
    lowest and highest sportsbook total read in it. Four signs, none of them at halftime: the clock has stood for
    STALL_SEC seconds, longer than an ordinary stoppage; STALL_PTS points have gone up while it stood; the sportsbook's
    total has moved STALL_LINE points while it stood, so the book is following a game the feed is not showing; or the
    stretch began with no reading just before it, so the game was first seen, or seen again after a hole, already
    standing still."""
    if abs(t - 20) < 1e-6 or t >= 40: return False
    return (ts - run['ts'] >= STALL_SEC or pts - run['pts'] >= STALL_PTS or (run['lo'] is not None and run['hi'] - run['lo'] >= STALL_LINE)
            or (not run['seen'] and ts > run['ts']))
def devs_of(g):
    """For every reading where a signal could fire (inside the measuring window, three-minute average available, not a
    lopsided game): the averaged total, away and home gaps in points, and the single-reading total gap. The yardstick and
    the daily summary are measured on these, so one deviation describes the games the rule is actually applied to."""
    if not g.get('pre') or abs(g['pre'][1]) >= BLOW_SPREAD: return []
    return [(r['avg'][0], r['avg'][1], r['avg'][2], r['gaps'][0])
            for r in rolled(g) if r['avg'] is not None and M0 <= r['t'] <= M1 and abs(r['a'] - r['h']) < BLOW_LEAD]
def sd(xs):
    m = sum(xs) / len(xs); return (sum((x - m) ** 2 for x in xs) / len(xs)) ** 0.5
def yardstick(out, before):
    """One deviation: the standard deviation, in points, of the three-minute average gap, from every slate recorded
    before `before` (so a slate is never judged with its own data). Falls back to model.json until enough readings exist."""
    tot, team, slates = [], [], []
    tdir = os.path.join(out, 'tracks')
    for name in sorted(os.listdir(tdir)) if os.path.isdir(tdir) else []:
        if not name.endswith('.json') or name[:-5] >= before: continue
        try: games = json.load(open(os.path.join(tdir, name)))['games']
        except Exception: continue
        rows = [d for g in games for d in devs_of(g)]
        if rows: slates.append(name[:-5]); tot += [d[0] for d in rows]; team += [d[1] for d in rows] + [d[2] for d in rows]
    if len(tot) < MIN_YARD_READINGS: return dict(YARD, unit='points', source='model.json')
    return dict(total=round(sd(tot), 3), team=round(sd(team), 3), unit='points', readings=len(tot), slates=len(slates), through=slates[-1], source='recorded')
def elapsed(period, clock):
    try:
        mm, ss = str(clock).split(':'); left = int(mm) + float(ss) / 60
    except Exception:
        left = (num(clock) or 0) / 60
    return 40.0 if (period or 0) >= 3 else ((period or 1) - 1) * 20 + (20 - left)
def slate_date(now=None):
    """ESPN files late tips under the US Eastern date they started on; a slate rolls over at 5 AM Eastern."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    return (now - datetime.timedelta(hours=10)).strftime('%Y%m%d')

HOLD_LIVE, HOLD_POSS, STALE_SEC, STALE_PTS = 1.0, 4, 120, 6
def poss_of(x):
    """Possessions played by both teams at one box reading: field-goal attempts less offensive rebounds, plus turnovers,
    plus 0.475 of free-throw attempts. None where the box reading lacks a figure."""
    v = x[2:12]
    if len(v) < 10 or any(n is None for n in (v[0], v[1], v[2], v[3], v[5], v[6], v[7], v[8])): return None
    return (v[0] - v[2] + v[3] + 0.475 * v[1]) + (v[5] - v[7] + v[8] + 0.475 * v[6])
def poss_at(g, ts):
    """Possessions played up to a moment: the newest complete box reading at or before it, no more than three minutes old."""
    best = None
    for x in g.get('x') or []:
        if x[0] > ts: break
        if ts - x[0] <= 180 and poss_of(x) is not None: best = poss_of(x)
    return best
def held_for(g, start, ts, t, hold, hold_by):
    """Whether a gap that reached the threshold at `start` (side, wall time, game minute) has held long enough by `ts`."""
    if hold_by == 'clock': return t - start[2] >= hold / 60 - 0.05
    if ts - start[1] < hold - HOLD_SLACK: return False
    if hold_by == 'live': return t - start[2] >= HOLD_LIVE
    if hold_by == 'poss':
        p0, p1 = poss_at(g, start[1]), poss_at(g, ts)
        return p0 is not None and p1 is not None and p1 - p0 >= HOLD_POSS
    return True
def signals_for(g, yard=None, k=BUY_DEV, window=WINDOW, arm=None, lopsided=False, again=None, last=T1, markets=MARKETS, guard=True, hold=HOLD, hold_by='wall', margin=MARGIN, fresh=False, run_break=RUN_BREAK, sides=SIDES, pace=False):
    """First reading per market and side whose averaged gap has sat k deviations from zero for `hold` seconds, at a price
    the chance clears on that reading. hold=0 fires on the first reading at k, the rule before November 25.
    arm: if given, the reading before it must already have been that many deviations out on the same side.
    Signals are off in lopsided spots (a pregame spread of BLOW_SPREAD or a lead of BLOW_LEAD). lopsided=True judges only
    those spots instead: it is kept beside the record, never in it, to show what leaving them out costs or saves.
    again: if given, a market and side that has fired may fire once more after its average has come back inside that many
    deviations or crossed to the other side. Left out, each market and side fires once a game.
    last: the last elapsed minute a signal may fire at.
    markets: the markets a signal may fire in. The rule is the game total alone; team totals are kept as a comparison.
    Team totals, where asked for, are implied from the live total and spread and priced at an estimate.
    guard: False judges readings taken on a stalled score feed as well (see stalled_at), kept as a comparison.
    hold_by: how the hold is counted. 'wall' is the rule: seconds by the wall clock. The others are comparisons: 'clock'
    counts the game clock (hold/60 minutes of play); 'live' is the wall clock plus HOLD_LIVE minutes of play inside it;
    'poss' is the wall clock plus HOLD_POSS possessions inside it, from the box readings (no box readings, no signal).
    margin: points of chance over break-even the price must leave; None drops the price test.
    fresh: True skips a reading whose line has stood STALE_SEC seconds while STALE_PTS points were scored.
    run_break: the longest hole between judged readings the hold may run across. The rule allows RUN_BREAK seconds, so a
    minute with no live line (a suspended market) does not restart it; the comparison allows 45.
    pace: judge the total on number_at, in points (the rule from December 28, 2026; see rule_signals)."""
    if pace: yard = POINTS
    yard = yard or YARD
    if not g.get('pre'): return []
    tot, hsp = g['pre']; out = []; fired = set(); count = {}; fin = g.get('final'); prev_ok = {}; wide = abs(hsp) >= BLOW_SPREAD; since = {}; last_ts = None
    if wide and not lopsided: return []
    stood = None   # (ts, points, line) when the sportsbook total last changed
    for r in rolled(g, window, guard, pace):
        if r.get('blind'): continue
        t, a, h, f, bt, bs = r['t'], r['a'], r['h'], r['f'], r['bt'], r['bs']
        if stood is None or stood[2] != bt: stood = (r['ts'], a + h, bt)
        if fresh and r['ts'] - stood[0] >= STALE_SEC and a + h - stood[1] >= STALE_PTS: prev_ok = {}; since = {}; last_ts = None; continue
        if r['avg'] is None or not (T0 <= t <= last) or (wide or abs(a - h) >= BLOW_LEAD) != lopsided: prev_ok = {}; since = {}; last_ts = None; continue
        if last_ts is not None and r['ts'] - last_ts > run_break: since = {}   # a hole in the readings: the hold starts again
        last_ts = r['ts']; now_ok = {}
        mk = [('total', 'Game total', r['num']['n'] if pace else f['fa'] + f['fh'], bt, f['sd_total'], yard['total'], (f['ashort'] + f['hshort']) >= 5, r['op'], r['up'], None if not fin else fin[0] + fin[1]),
              ('away', g['away'] + ' team total', f['fa'], bt / 2 + bs / 2, f['sd_team'], yard['team'], f['ashort'] >= 3, None, None, None if not fin else fin[0]),
              ('home', g['home'] + ' team total', f['fh'], bt / 2 - bs / 2, f['sd_team'], yard['team'], f['hshort'] >= 3, None, None, None if not fin else fin[1])]
        for i, (key, market, fv, line, sd_rest, y, cold, o_price, u_price, final) in enumerate(mk):
            # The averaged gap decides whether there is a signal and on which side. The chance is worked out on this
            # reading's own gap, because the line and price being logged are the ones on screen now: a three-minute
            # disagreement the book has just closed is not a bet.
            gap = r['avg'][i]; sigma = y; dev = gap / sigma; p_over = 1 - cdf(-r['gaps'][i] / sd_rest)
            side, p, price = ('Over', p_over, o_price) if gap >= 0 else ('Under', 1 - p_over, u_price)
            if key not in markets: continue
            paid = price if price is not None else -115; size = abs(dev)
            # since: when this market's average first reached k on this side, in the unbroken run it is in now
            if size >= k: since[key] = since[key] if since.get(key, (None,))[0] == side else (side, r['ts'], t)
            else: since.pop(key, None)
            held = hold <= 0 or (key in since and held_for(g, since[key], r['ts'], t, hold, hold_by))
            if again is not None:   # the gap has closed, or flipped: this market can be bought again
                for held in ('Over', 'Under'):
                    if (key, held) in fired and (held != side or size < again): fired.discard((key, held))
            if size <= 0 or side not in sides or (margin is not None and p < break_even(paid) + margin): continue   # sides: overs only
            now_ok[(key, side)] = size
            if size >= k and held and (arm is None or prev_ok.get((key, side), 0) >= arm) and (key, side) not in fired:
                fired.add((key, side)); count[(key, side)] = nth = count.get((key, side), 0) + 1
                res = 'Pending' if final is None else 'Push' if final == line else 'Won' if (final > line) == (side == 'Over') else 'Lost'
                out.append(dict(id=f"{g['id']}|{key}|{side}" + (f'|{nth}' if nth > 1 else ''), date=g['date'], game=g['id'], matchup=f"{g['away']} at {g['home']}", mkt=key, market=market, side=side,
                                spot='Cold spot' if (cold and side == 'Over') else 'Book below fair' if side == 'Over' else 'Book above fair',
                                ts=r['ts'], t=round(t, 1), score=f'{a}-{h}', line=line, price=paid, priced='DraftKings' if price is not None else 'Assumed',
                                fair=round(fv, 1), edge=round(gap, 1), dev=round(dev, 2), sigma=round(sigma, 2), chance=round(100 * p), final=final, result=res, **(dict(fouls=r['num']['fouls'], pace=round(r['num']['pace'], 1)) if pace else {})))
        prev_ok = now_ok
    return out

def rule_signals(g):
    """The rule in force: see EDGE. `dev` and `edge` are both the averaged edge in points."""
    return signals_for(g, k=EDGE, last=EDGE_BEFORE - 0.001, pace=True)

def settle(s, g):
    """Grade a logged signal against its game's final score, in place."""
    fin = g.get('final') if g else None
    if not fin: return s
    final = fin[0] + fin[1] if s['mkt'] == 'total' else fin[0] if s['mkt'] == 'away' else fin[1]
    s['final'] = final; s['result'] = 'Push' if final == s['line'] else 'Won' if (final > s['line']) == (s['side'] == 'Over') else 'Lost'
    return s

def later_of(g, s, rows=None):
    """What a bettor arriving late would have found. For each delay in LATER: the first reading at least that many seconds
    after the signal and no more than 90 seconds beyond it, as [seconds after, line, price, still on], or None when the
    line was not read in that stretch. Still on means the signal's side still clears the price test on that quote. A
    game total with a line but no price is off the board: its price is None and it is not on."""
    rows = rolled(g, pace='pace' in s) if rows is None else rows
    i = ('total', 'away', 'home').index(s['mkt']); out = {}
    for wait in LATER:
        r = next((r for r in rows if wait <= r['ts'] - s['ts'] <= wait + 90), None)
        if r is None: out[str(wait)] = None; continue
        bt, bs, f = r['bt'], r['bs'], r['f']
        line = bt if i == 0 else bt / 2 + bs / 2 if i == 1 else bt / 2 - bs / 2
        p_over = 1 - cdf(-r['gaps'][i] / (f['sd_total'] if i == 0 else f['sd_team'])); p = p_over if s['side'] == 'Over' else 1 - p_over
        price = (r['op'] if s['side'] == 'Over' else r['up']) if i == 0 else -115
        out[str(wait)] = [r['ts'] - s['ts'], line, price, bool(price is not None and p >= break_even(price) + MARGIN)]
    return out

MOVES_SINCE = '20261119'   # the first slate scored live
MOVE_AT = (60, 600)         # seconds after a signal at which the sportsbook's own line is read again
def move_of(g, s, kind, rows=None):
    """Whether the sportsbook's own line came toward a signal: the line it fired at, then the line at the first reading 60
    and 600 seconds later and no more than 90 seconds beyond each, None where none was read. It grades nothing. If signals
    carry information the line should rise after an over, which takes far fewer signals to see than wins and losses do."""
    rows = rolled(g) if rows is None else rows
    at = [next((r['bt'] for r in rows if wait <= r['ts'] - s['ts'] <= wait + 90 and r['bt'] is not None), None) for wait in MOVE_AT]
    return dict(id=s['id'], date=s['date'], ts=s['ts'], kind=kind, t=s['t'], line=s['line'], at60=at[0], at600=at[1])
def moves_for(date, games, ledger, tier):
    """move_of for the overs logged live on `date` (kind 'rule') and for that day's alerts (kind 'alert'), from its readings."""
    out = []; seen = {}
    for kind, rows in (('rule', ledger), ('alert', tier)):
        for s in rows:
            g = games.get(s['game'])
            if s['date'] != date or s.get('mkt') != 'total' or s['side'] != 'Over' or s.get('fault') or not g or not g.get('pre'): continue
            if g['id'] not in seen: seen[g['id']] = rolled(g)
            out.append(move_of(g, s, kind, seen[g['id']]))
    return out

def alert_rows(g):
    """The signals of a game as phones get them: the rule's own, each with `worth`: for the line it fired at and the totals
    around it, the most the over is worth in cents, which is the model's chance on that reading less the rule's margin,
    rounded down. It is what a contract at that total can cost and still pass the rule's price test, before any fee. These
    rows are kept in tier.json; the ledger has the same signals without it."""
    out = []
    for s in rule_signals(g):
        sd_rest = coef(s['t'])['sd_total']
        worth = [[s['line'] + d, int(100 * (1 - cdf(-(s['fair'] - (s['line'] + d)) / sd_rest) - MARGIN))] for d in ALERT_RUNGS]
        out.append(dict(s, tier=True, worth=worth))
    return out

def alert_test(rows):
    """Where the test of the rule stands: its first ALERT_TEST graded alerts since ALERT_SINCE in the order they fired, at the
    prices quoted. `paused` is True once those are in and under break-even; from then no alert is sent."""
    graded = [s for s in sorted((x for x in rows if x['date'] >= ALERT_SINCE), key=lambda s: (s['date'], s['ts'])) if s['result'] in ('Won', 'Lost')][:ALERT_TEST]
    net = round(sum(units(s['price']) if s['result'] == 'Won' else -1 for s in graded), 2)
    return dict(since=ALERT_SINCE, points=EDGE, of=ALERT_TEST, graded=len(graded), won=sum(s['result'] == 'Won' for s in graded),
                lost=sum(s['result'] == 'Lost' for s in graded), units=net, paused=len(graded) >= ALERT_TEST and net < 0)

class Store:
    def __init__(self, out):
        self.out = out; os.makedirs(os.path.join(out, 'tracks'), exist_ok=True); self.days = {}; self.yards = {}; self.told = None; self.alerted = None
    def path(self, date): return os.path.join(self.out, 'tracks', date + '.json')
    def day(self, date):
        if date not in self.days:
            try: d = json.load(open(self.path(date)))
            except Exception: d = {'date': date, 'games': []}
            self.days[date] = {g['id']: g for g in d['games']}
            if d.get('yardstick'): self.yards[date] = d['yardstick']
        return self.days[date]
    def fresh_signals(self, date, now=None):
        """The signals on `date` that this run has not seen before, from the readings held now. Read by nothing that
        decides or grades a signal: it exists so a new one can be saved and published at once, where the rest of the
        record waits its turn. The first look only takes stock, so a recorder starting mid-slate announces nothing that
        was already there, and a signal found late (more than three minutes after its reading) is not announced at all."""
        games = self.days.get(date) or {}; now = time.time() if now is None else now
        if rule_of(date) != RULES_VERSION: return []
        found = [s for g in games.values() if g.get('r') and now - g['r'][-1][0] <= 300 for s in rule_signals(g)]
        ids = {(date, s['id']) for s in found}
        if self.told is None: self.told = ids; return []
        new = [s for s in found if (date, s['id']) not in self.told and now - s['ts'] <= 180]
        self.told |= ids
        return new
    def fresh_alerts(self, date, now=None):
        """fresh_signals as phones get them (alert_rows). Nothing is returned once the test has paused alerts."""
        games = self.days.get(date) or {}; now = time.time() if now is None else now
        if date < ALERT_SINCE or rule_of(date) != RULES_VERSION: return []
        found = [s for g in games.values() if g.get('r') and g.get('pre') and now - g['r'][-1][0] <= 300 for s in alert_rows(g)]
        ids = {(date, s['id']) for s in found}
        if self.alerted is None: self.alerted = ids; return []
        new = [s for s in found if (date, s['id']) not in self.alerted and now - s['ts'] <= 180]
        self.alerted |= ids
        return [] if self.tier_status().get('paused') else new
    def tier_status(self):
        try: return json.load(open(os.path.join(self.out, 'tier.json')))['test']
        except Exception: return {}
    def add_box(self, date, ev_id, box):
        """A box reading for a game already on the day: [time, minute, then for away and for home: field-goal attempts,
        free-throw attempts, offensive rebounds, turnovers, fouls]. Kept beside the readings, one a minute; the rule reads
        the newest complete one (number_at)."""
        g = self.day(date).get(ev_id)
        if g is None or not box: return
        x = g.setdefault('x', [])
        full = box[4] is not None and box[9] is not None   # rebounds and turnovers arrive every other minute: such a reading is always kept
        if not x or full or box[0] - x[-1][0] >= BOX_KEEP: x.append(box)
    def add(self, date, ev_id, away, home, ar, hr, pre, status, final, reading):
        g = self.day(date).setdefault(ev_id, dict(id=ev_id, date=date, away=away, home=home, ar=ar, hr=hr, pre=None, status='', final=None, r=[]))
        if pre and pre[0] is not None and pre[1] is not None: g['pre'] = pre
        g['status'] = status
        if final: g['final'] = final
        if reading:
            last = g['r'][-1] if g['r'] else None
            if last is not None and ((reading[1] - last[1]) * 60 > (reading[0] - last[0]) + 15 or reading[1] < last[1] - 0.05): return   # game clock cannot outrun the wall clock: ESPN glitch
            if last is None or reading[0] - last[0] >= EVERY: g['r'].append(reading)
    def save(self):
        ledger_path = os.path.join(self.out, 'ledger.json'); index_path = os.path.join(self.out, 'index.json'); ladder_path = os.path.join(self.out, 'ladder.json')
        try: ledger = json.load(open(ledger_path))
        except Exception: ledger = []
        try: index = {d['date']: d for d in json.load(open(index_path))}
        except Exception: index = {}
        try: ladder = json.load(open(ladder_path))
        except Exception: ladder = []
        tier_path = os.path.join(self.out, 'tier.json')
        try: tier = json.load(open(tier_path))['rows']
        except Exception: tier = []
        for date, games in self.days.items():
            gl = sorted(games.values(), key=lambda g: g['id'])
            if (self.yards.get(date) or {}).get('unit') != 'points': self.yards[date] = yardstick(self.out, date)   # fixed the first time a slate is saved
            yard = self.yards[date]
            json.dump({'date': date, 'updated': int(time.time()), 'yardstick': yard, 'games': gl}, open(self.path(date), 'w'), separators=(',', ':'))
            live_rule = rule_of(date)
            if live_rule != RULES_VERSION:   # from before this rule: the signals already in the ledger stand as logged
                fresh = [settle(s, games.get(s['game'])) for s in ledger if s['date'] == date]
            else:
                fresh = [s for g in gl for s in rule_signals(g)]
            rows = {}
            for s in fresh:
                s['rule'] = s.get('rule') or live_rule or RULES_VERSION; g = games.get(s['game'])
                if g and g.get('pre'):
                    if g['id'] not in rows: rows[g['id']] = rolled(g, pace='pace' in s)
                    s['later'] = later_of(g, s, rows[g['id']])
                    # A signal logged on a reading the guard now rejects stays in the ledger, marked, and out of the headline record.
                    at = next((r for r in rows[g['id']] if r['ts'] == s['ts']), None)
                    if at is not None and at['stalled']: s['fault'] = 'stalled'
                    else: s.pop('fault', None)
            ledger = [s for s in ledger if s['date'] != date] + fresh
            if date >= ALERT_SINCE: tier = [s for s in tier if s['date'] != date] + [s for g in gl if g.get('pre') for s in alert_rows(g)]   # the signals as phones got them, beside the ledger
            ladder = [r for r in ladder if r['date'] != date]
            runs = [(rule, [s for g in gl for s in signals_for(g, yard, k, window, arm, rule == SHADOW[0], hold=HOLD if rule in ('signal', SHADOW[0]) else 0)]) for rule, k, window, arm in VARIANTS + (SHADOW,)]   # the comparison rules fire at once, as they always have
            runs += [(rule, [s for g in gl for s in signals_for(g, yard, **extra) if keep is None or keep(s)]) for rule, extra, keep in IDEAS]
            runs += [(rule, [s for g in gl for s in make(g, yard)]) for rule, make in EXTRAS]
            for rule, every in runs:   # what each rule or idea would have done, overall and by stage of the game
                for stage, lo, hi in STAGES:
                    sig = [s for s in every if lo <= s['t'] < hi]; res = [s['result'] for s in sig]
                    ladder.append(dict(date=date, rule=rule, stage=stage, n=len(sig), won=res.count('Won'), lost=res.count('Lost'), push=res.count('Push'), open=res.count('Pending'),
                                       units=round(sum(units(s['price']) if s['result'] == 'Won' else -1 if s['result'] == 'Lost' else 0 for s in sig), 2)))
            rows = [d for g in gl for d in devs_of(g)]; n = len(rows)
            index[date] = dict(date=date, games=sum(1 for g in gl if g['r']), readings=sum(len(g['r']) for g in gl), total_readings=n,
                               gap_abs=round(sum(abs(d[3]) for d in rows) / n, 2) if n else None, gap_mean=round(sum(d[3] for d in rows) / n, 2) if n else None,
                               dev_low=round(100 * sum(d[0] / yard['total'] >= BUY_DEV for d in rows) / n, 1) if n else None,
                               dev_high=round(100 * sum(d[0] / yard['total'] <= -BUY_DEV for d in rows) / n, 1) if n else None, yard_total=yard['total'])
        json.dump(sorted(ladder, key=lambda r: r['date']), open(ladder_path, 'w'), separators=(',', ':'))
        json.dump(sorted(ledger, key=lambda s: (s['date'], s['ts'])), open(ledger_path, 'w'), separators=(',', ':'))
        json.dump(sorted(index.values(), key=lambda d: d['date']), open(index_path, 'w'), separators=(',', ':'))
        tier.sort(key=lambda s: (s['date'], s['ts'])); json.dump(dict(test=alert_test(tier), rows=tier), open(tier_path, 'w'), separators=(',', ':'))
        try: self.save_moves(ledger, tier)
        except Exception as e: print('moves error', str(e)[:120], flush=True)   # a scorecard beside the record: it never holds up a save
    def save_moves(self, ledger, tier):
        """moves.json: how the line moved after each signal logged live. The slates in hand are read again each time; an
        earlier one is read once, from its stored readings."""
        path = os.path.join(self.out, 'moves.json')
        try: old = json.load(open(path)); rows, done = old['rows'], set(old['slates'])
        except Exception: rows, done = [], set()
        for date in sorted({s['date'] for s in ledger if s['date'] >= MOVES_SINCE} | {d for d in self.days if d >= MOVES_SINCE}):
            games = self.days.get(date)
            if games is None:
                if date in done: continue
                try: gl = json.load(open(self.path(date)))['games']
                except Exception: continue
                games = {g['id']: g for g in gl}
            rows = [r for r in rows if r['date'] != date] + moves_for(date, games, ledger, tier); done.add(date)
        rows.sort(key=lambda r: (r['date'], r['ts'], r['kind']))
        json.dump(dict(slates=sorted(done), rows=rows), open(path, 'w'), separators=(',', ':'))

def migrate(out):
    """If the stored results were made under other rules, go through every stored slate again. Readings are never
    changed, and a slate keeps the yardstick it was first judged with (one stored in another unit is measured again).
    A slate scored live keeps the signals logged that day (see RULE_STARTS); slates from before the record began are
    judged again from their readings. The ladder and daily summaries are rebuilt for every slate. Returns True if it ran."""
    path = os.path.join(out, 'rules.json')
    try: was = json.load(open(path)); current = was.get('version'); ladder_rev = was.get('ladder')
    except Exception: current = ladder_rev = None
    if current == RULES_VERSION and ladder_rev == LADDER_REV: return False
    store = Store(out); tdir = os.path.join(out, 'tracks')
    for name in sorted(os.listdir(tdir)):
        if name.endswith('.json'): store.day(name[:-5])
    for stale in ('ladder.json', 'index.json'):   # never the ledger: it holds the signals logged live
        try: os.remove(os.path.join(out, stale))
        except OSError: pass
    store.save()
    json.dump({'version': RULES_VERSION, 'ladder': LADDER_REV, 'signal': {'points': EDGE, 'average_seconds': WINDOW, 'hold_seconds': HOLD, 'margin': MARGIN, 'minutes': [T0, EDGE_BEFORE], 'stalled': {'clock_seconds': STALL_SEC, 'points': STALL_PTS, 'line_points': STALL_LINE}, 'readings': MIN_READINGS},
               'history': [{'since': d, 'version': v, 'change': why} for d, v, why in RULE_STARTS]}, open(path, 'w'))
    return True

# Box readings: shot attempts come with the scoreboard at no cost; offensive rebounds, turnovers and fouls need one small
# request a team, made no more than once every BOX_EVERY seconds a game in the first half, where the rule reads them, and
# every BOX_LATE seconds after it. They must never get in the way of the readings: any failure is skipped, and after a
# poor round the extra requests stop for BOX_REST seconds. BOX_EVERY = 0 switches them off.
BOX_EVERY, BOX_LATE, BOX_KEEP, BOX_REST = 60, 180, 55, 90
BOX_STATE = {'due': {}, 'rest_until': 0}
def stat_of(comp, name):
    for s in comp.get('statistics') or []:
        if s.get('name') == name: return num(s.get('displayValue'))
    return None
def box_extra(ev_id, team_id):
    """(offensive rebounds, turnovers, fouls) for one team in one game, or None."""
    try:
        got = {}
        for cat in (get(BX % (ev_id, ev_id, team_id, int(time.time()))).get('splits') or {}).get('categories', []):
            for s in cat.get('stats', []):
                if s.get('name') in ('offensiveRebounds', 'totalTurnovers', 'fouls') and s.get('value') is not None: got[s['name']] = s['value']
        return [got.get('offensiveRebounds'), got.get('totalTurnovers'), got.get('fouls')]
    except Exception:
        return None
def boxes_for(live_games, now):
    """Box readings for the live games: {event id: reading}. Shot attempts for every game; the rest where it is due."""
    out = {}; asks = []
    for e in live_games:
        cs = {x['homeAway']: x for x in e['competitions'][0]['competitors']}
        if 'away' not in cs or 'home' not in cs: continue
        shots = [stat_of(cs[s], n) for s in ('away', 'home') for n in ('fieldGoalsAttempted', 'freeThrowsAttempted')]
        if any(v is None for v in shots): continue
        out[e['id']] = dict(shots=shots, extra={})
        if BOX_EVERY and now >= BOX_STATE['rest_until'] and now >= BOX_STATE['due'].get(e['id'], 0):
            BOX_STATE['due'][e['id']] = now + (BOX_EVERY if (e['status'].get('period') or 0) <= 1 else BOX_LATE) - 10; asks += [(e['id'], 'away', cs['away']['team']['id']), (e['id'], 'home', cs['home']['team']['id'])]
    if asks:
        with ThreadPoolExecutor(6) as ex: got = list(ex.map(lambda q: box_extra(q[0], q[2]), asks))
        for (ev, side, _), v in zip(asks, got):
            if v is not None: out[ev]['extra'][side] = v
        if sum(v is None for v in got) > len(got) / 2: BOX_STATE['rest_until'] = now + BOX_REST; print('box requests resting', flush=True)
    return out
def odds_for(ev_id):
    pre = live = None
    try:
        for it in get(OD % (ev_id, ev_id, int(time.time()))).get('items', []):
            pid = str((it.get('provider') or {}).get('id')); ou, sp = num(it.get('overUnder')), num(it.get('spread'))
            if pid == '100' and ou is not None and sp is not None: pre = [ou, sp]
            if pid == '200' and ou is not None and sp is not None:
                cur = it.get('current') or {}
                live = [ou, sp, num((cur.get('over') or {}).get('american')), num((cur.get('under') or {}).get('american'))]
    except Exception as e:
        print('odds error', ev_id, str(e)[:80], flush=True)
    return pre, live

def poll(store, pre_cache):
    now = int(time.time()); date = slate_date(); evs = get(SB % (date, now)).get('events', [])
    live_games = [e for e in evs if e['status']['type']['state'] == 'in']
    with ThreadPoolExecutor(8) as ex: odds = dict(zip([e['id'] for e in live_games], ex.map(odds_for, [e['id'] for e in live_games])))
    try: boxes = boxes_for(live_games, now)
    except Exception as err: boxes = {}; print('box error', str(err)[:80], flush=True)
    n_in = n_pre = 0
    for e in evs:
        st = e['status']; state = st['type']['state']; c = e['competitions'][0]; cs = {x['homeAway']: x for x in c['competitors']}
        n_pre += state == 'pre'
        if e['id'] not in store.day(date) and state != 'in': continue
        name = lambda s: cs[s]['team'].get('shortDisplayName') or cs[s]['team'].get('location') or cs[s]['team'].get('abbreviation')
        rank = lambda s: (lambda r: r if r and r <= 25 else None)((cs[s].get('curatedRank') or {}).get('current'))
        a, h = int(num(cs['away'].get('score')) or 0), int(num(cs['home'].get('score')) or 0)
        if state == 'in':
            n_in += 1; pre, live = odds.get(e['id'], (None, None))
            if pre: pre_cache[e['id']] = pre
            t = round(elapsed(st.get('period'), st.get('displayClock')), 2)
            reading = [now, t, a, h] + (live if live else [None, None, None, None]) if (st.get('period') or 0) <= 2 else None
            store.add(date, e['id'], name('away'), name('home'), rank('away'), rank('home'), pre_cache.get(e['id']), st['type'].get('shortDetail') or 'Live', None, reading)
            b = boxes.get(e['id'])
            if b and reading:
                ea, eh = b['extra'].get('away') or [None] * 3, b['extra'].get('home') or [None] * 3
                store.add_box(date, e['id'], [now, t, b['shots'][0], b['shots'][1]] + ea + [b['shots'][2], b['shots'][3]] + eh)
        elif state == 'post':
            store.add(date, e['id'], name('away'), name('home'), rank('away'), rank('home'), pre_cache.get(e['id']), 'Final', [a, h], None)
    return n_in, n_pre

# Addresses told, by a plain request that carries nothing, that a signal has just been published. Each reads the public
# ledger for itself. None is set until the alert service is up; a failure here is logged and never stops a reading.
ANNOUNCE = []
def announce(urls=None):
    for u in (ANNOUNCE if urls is None else urls):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'}), timeout=5) as r: r.read(200)
        except Exception as e: print('announce error', str(e)[:80], flush=True)

def alert(rows, key_dir=None, wait=False, out=None):
    """Sends an alert for each newly logged signal to the enrolled phones (push/send.py), on a thread of its own so a slow
    push service cannot hold up a reading. Without the key or the push library nothing is sent. Never raises.
    What went out is kept in alerts.json beside the record, as counts and times: when the reading was taken, when the
    alert had been sent, and to how many phones. It says nothing about any phone, and nothing reads it to decide anything."""
    def go():
        try:
            if os.path.join(ROOT, 'push') not in sys.path: sys.path.insert(0, os.path.join(ROOT, 'push'))
            import send
            tallies = send.send_signals(rows, key_dir or os.environ.get('PUSH_KEY_DIR') or os.path.join(ROOT, '.push')) or []
            if out and tallies:
                path = os.path.join(out, 'alerts.json'); now = int(time.time())
                try: log = json.load(open(path))
                except Exception: log = []
                total = [r for r in rows if send.wanted(r)]   # the ones that were sent: see ALERT_ON in push/send.py
                log += [dict(id=r['id'], date=r['date'], ts=r['ts'], sent_at=now, **t) for r, t in zip(total, tallies)]
                json.dump(log[-2000:], open(path + '.tmp', 'w'), separators=(',', ':')); os.replace(path + '.tmp', path)
        except Exception as e: print('alert error', str(e)[:120], flush=True)
    try:
        th = threading.Thread(target=go, daemon=True); th.start()
        if wait: th.join(30)
    except Exception as e: print('alert error', str(e)[:120], flush=True)

def slate_note(out, date, key_dir=None):
    """One quiet summary to the owner's phone once a slate is over: what its signals did, and where the record and the alert
    test stand. Sent once a slate (slates.json remembers), and only for a slate that logged a signal. Never raises."""
    try:
        path = os.path.join(out, 'slates.json')
        try: told = json.load(open(path))
        except Exception: told = {}
        if date in told: return None
        ledger = json.load(open(os.path.join(out, 'ledger.json')))
        try: tier = json.load(open(os.path.join(out, 'tier.json')))
        except Exception: tier = dict(test={}, rows=[])
        if os.path.join(ROOT, 'push') not in sys.path: sys.path.insert(0, os.path.join(ROOT, 'push'))
        import send
        payload = send.slate_payload(date, ledger, tier)
        if not payload: return None
        t = send.send_slate(payload, key_dir or os.environ.get('PUSH_KEY_DIR') or os.path.join(ROOT, '.push'))
        print('SLATE_NOTE', date, json.dumps(t), flush=True)
        if t['sent'] or t['gone']: told[date] = dict(sent_at=int(time.time()), **t); json.dump(told, open(path, 'w'), separators=(',', ':'))
        return payload
    except Exception as e: print('slate note error', str(e)[:120], flush=True); return None

def git(out, *args): return subprocess.run(['git', '-C', out] + list(args), capture_output=True, text=True)
WATCHED = ('recorder', 'model.json', '.github/recorder-start')

def superseded(repo=ROOT):
    """True when main has moved on and the recorder's own files differ from the ones this run started with. A run that
    finds this hands over, so a rule change takes effect within minutes even in the middle of a slate."""
    try:
        if git(repo, 'fetch', '-q', '--depth', '1', 'origin', 'main').returncode != 0: return False
        return git(repo, 'diff', '--quiet', 'HEAD', 'FETCH_HEAD', '--', *WATCHED).returncode == 1
    except Exception:
        return False

def push(out):
    git(out, 'add', '-A')
    if git(out, 'diff', '--cached', '--quiet').returncode == 0: return
    git(out, 'commit', '-q', '-m', 'recorder: ' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'))
    r = git(out, 'push', '-q'); print('push', r.returncode, r.stderr.strip()[:120], flush=True)

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--out', default='store'); ap.add_argument('--minutes', type=float, default=335)
    ap.add_argument('--push', action='store_true'); ap.add_argument('--watch', action='store_true'); ap.add_argument('--import-jsonl'); ap.add_argument('--rebuild', action='store_true'); ap.add_argument('--reyard', default='')
    a = ap.parse_args(); store = Store(a.out)
    if a.rebuild:   # recompute the ledger, ladder and summaries of every stored slate with the current rules
        for name in sorted(os.listdir(os.path.join(a.out, 'tracks'))):
            if name.endswith('.json'): store.day(name[:-5])
        for date in a.reyard.split(','): store.yards.pop(date, None)   # --reyard DATE,DATE: measure those slates' yardsticks again
        store.save(); return
    if not a.import_jsonl and migrate(a.out): print('stored slates judged again under rules', RULES_VERSION, flush=True)
    if a.import_jsonl:
        for line in open(a.import_jsonl):
            s = json.loads(line); date = slate_date(datetime.datetime.fromtimestamp(s['ts'], datetime.timezone.utc))
            pre = next(([b['ou'], b['spread']] for b in s['books'] if str(b['pid']) == '100' and b.get('ou') is not None), None)
            lv = next(([b['ou'], b['spread'], b.get('over'), b.get('under')] for b in s['books'] if str(b['pid']) == '200' and b.get('ou') is not None and b.get('spread') is not None), [None] * 4)
            if (s.get('period') or 0) > 2: continue
            store.add(date, s['id'], s['away'], s['home'], None, None, pre, s.get('detail') or 'Live', None, [s['ts'], round(elapsed(s['period'], s['clock']), 2), int(s['as']), int(s['hs'])] + lv)
        store.save(); return
    end = time.time() + a.minutes * 60; last_save = last_push = 0; idle_since = None; pre_cache = {}; finished = False; last_watch = time.time()
    while time.time() < end:
        t0 = time.time()
        try:
            n_in, n_pre = poll(store, pre_cache)
            print(datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S'), 'live', n_in, 'to come', n_pre, flush=True)
            idle_since = None if n_in else (idle_since or t0)
            if n_in == 0 and n_pre == 0 and idle_since and t0 - idle_since > 900: finished = True
        except Exception as e:
            print('poll error', str(e)[:120], flush=True); n_in = 1
        try:   # a new signal is saved and published now, not at the next turn of the five-minute clock
            new = store.fresh_signals(slate_date()); tier = store.fresh_alerts(slate_date())
            if new or tier:
                print('NEW_SIGNAL', ' '.join(x['id'] for x in new), '| ALERT', ' '.join(x['id'] for x in tier), flush=True)
                if tier: alert(tier, out=a.out)   # the phones first, then the public record. Only the alert tier is sent
                store.save(); last_save = t0
                if a.push: push(a.out); last_push = t0
                announce()
        except Exception as e:
            print('signal watch error', str(e)[:120], flush=True)
        if t0 - last_save >= 60: store.save(); last_save = t0
        if a.push and t0 - last_push >= 300: push(a.out); last_push = t0
        if finished: break
        if a.watch and t0 - last_watch >= 300:   # newer recorder code on main: save and hand over to a fresh run
            last_watch = t0
            if superseded(): print('NEWER_RECORDER', flush=True); break
        time.sleep(max(1, (30 if n_in else 120) - (time.time() - t0)))
    store.save()
    if finished: slate_note(a.out, slate_date())
    if a.push: push(a.out)
    print('SLATE_FINISHED' if finished else 'TIME_UP', flush=True)

if __name__ == '__main__': main()

#!/usr/bin/env python3
"""Writes tests/fixtures/parity.json: model outputs from the Python recorder for a fixed set of game states.
The JavaScript model must reproduce them (tests/model.test.mjs). Re-run after changing model.json or the arithmetic."""
import json, os, random, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'recorder'))
import record  # noqa: E402

random.seed(20261117)
cases = []
for _ in range(240):
    total = random.choice([128.5, 136.5, 143.0, 149.5, 158.5, 171.5])
    spread = random.choice([-24.5, -15.5, -9.5, -3.5, -1.5, 0, 2.5, 7.5, 12.5])
    t = round(random.uniform(0.5, 40), 2)
    pace = total / 2 * record.coef(t)['share'] if t >= 2 else total / 2 * t / 40
    a = max(0, int(round(pace + random.gauss(0, 6)))); h = max(0, int(round(pace + random.gauss(0, 6))))
    bt = round((a + h + (total - (a + h)) * random.uniform(0.6, 1.2)) * 2) / 2
    bs = round((spread * (40 - t) / 40 + (a - h)) * 2) / 2
    f = record.fair(total, spread, t, a, h); ft = f['fa'] + f['fh']
    cases.append(dict(pre=[total, spread], t=t, away=a, home=h, book_total=bt, book_spread=bs,
                      fair_away=f['fa'], fair_home=f['fh'], away_short=f['ashort'], home_short=f['hshort'],
                      dev_total=(ft - bt) / record.YARD['total'], dev_away=(f['fa'] - (bt / 2 + bs / 2)) / record.YARD['team'],
                      dev_home=(f['fh'] - (bt / 2 - bs / 2)) / record.YARD['team'],
                      over_total=1 - record.cdf((bt - ft) / f['sd_total']),
                      over_away=1 - record.cdf((bt / 2 + bs / 2 - f['fa']) / f['sd_team']),
                      over_home=1 - record.cdf((bt / 2 - bs / 2 - f['fh']) / f['sd_team'])))
paced = []   # the number the rule reads, from a box score
for _ in range(120):
    total = random.choice([128.5, 143.0, 149.5, 171.5]); spread = random.choice([-15.5, -3.5, 0, 7.5]); t = round(random.uniform(1, 38), 2); tb = round(max(0, t - random.uniform(0, 2)), 2)
    a = max(0, int(random.gauss(total / 80 * t, 5))); h = max(0, int(random.gauss(total / 80 * t, 5)))
    x = [1000, tb] + [float(max(0, int(random.gauss(m * t / 40, 2)))) for m in (58, 19, 10, 12, 18, 58, 19, 10, 12, 18)]
    n = record.number_at(total, spread, t, a, h, x) or dict(n=None, fouls=None, pace=None); paced.append(dict(pre=[total, spread], t=t, away=a, home=h, x=x, n=n['n'], fouls=n['fouls'], pace=n['pace']))
def paced_game(gap, start, fouls):
    r, x = [], []
    for i in range(16):
        t = round(start + i / 2, 2); a, h = 12 + i, 13 + i; f = int(fouls + t / 2)
        if i % 2 == 0: x.append([i * 30, t, 20.0 + i, 4.0, 4.0, 5.0, float(f // 2), 20.0 + i, 4.0, 4.0, 5.0, float(f - f // 2)])
        r.append([i * 30, t, a, h, round(2 * (record.number_at(150, -4, t, a, h, x[-1])['n'] - gap)) / 2, a - h, -110, -110])
    return dict(id='g', date='20261228', away='A', home='B', pre=[150, -4], final=[90, 88], r=r, x=x)
games = []
for gap, start, fouls in ((4, 6, 8), (3.0, 6, 8), (4.5, 12.5, 14), (5, 16, 4), (6, 21, 9)):
    g = paced_game(gap, start, fouls); games.append(dict(pre=g['pre'], r=g['r'], x=g['x'], final=g['final'], signals=[[s['ts'], s['line'], s['fair'], s['edge'], s['fouls'], s['result']] for s in record.rule_signals(g)]))
clocks = [dict(period=p, clock=c, minute=record.elapsed(p, c)) for p, c in [(1, '20:00'), (1, '7:30'), (1, '0:00'), (2, '20:00'), (2, '12:14'), (2, '0:42.5'), (2, '0:00'), (3, '4:10')]]
prices = [dict(price=p, break_even=record.break_even(p)) for p in (-150, -125, -115, -110, -105, 100, 120)]
json.dump({'cases': cases, 'paced': paced, 'games': games, 'clocks': clocks, 'prices': prices}, open(os.path.join(ROOT, 'tests', 'fixtures', 'parity.json'), 'w'), indent=0)
print(len(cases), 'cases', len(paced), 'paced', [len(g['signals']) for g in games], 'signals')

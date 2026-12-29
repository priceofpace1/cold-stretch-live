#!/usr/bin/env python3
"""Keeps the recorder running while games are on or about to start.

GitHub starts this repository's schedules hours late and skips some: on December 29, 2026 no recorder start and no
watchdog came between 4 AM and 1:40 PM Central. The inbox run is always up, because each one starts the next, so it runs
this beside itself. Every five minutes it asks recorder/watchdog.py whether the recorder is saving. If it is not and no
recorder run is up, it starts one. If one is up but has saved nothing through four checks in a row with games in play,
it stops that run and starts another. It runs in a clone of its own and changes nothing but recorder runs."""
import argparse, json, os, re, subprocess, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STUCK = 4   # checks in a row, five minutes apart, before a run that is up is taken for dead

def decide(verdict, runs, stuck):
    """verdict: the watchdog's line. runs: the recorder runs not yet finished, as [{'status': ...}], or None if they could
    not be read. stuck: checks so far with a run up and nothing saved. Returns ('start' | 'restart' | None, stuck)."""
    if not verdict.startswith('stale') or runs is None: return None, 0
    if not runs: return 'start', 0
    live = int((re.search(r'(\d+) live', verdict) or [0, 0])[1])
    if not live or not any(r['status'] == 'in_progress' for r in runs): return None, 0   # it is starting, or no game has tipped yet
    return ('restart', 0) if stuck + 1 >= STUCK else (None, stuck + 1)

def out(*a):
    r = subprocess.run(a, cwd=ROOT, capture_output=True, text=True, timeout=90)
    return r.stdout.strip() if r.returncode == 0 else None

def unfinished():
    try: return [r for r in json.loads(out('gh', 'run', 'list', '--workflow', 'recorder.yml', '--limit', '15', '--json', 'databaseId,status')) if r['status'] != 'completed']
    except Exception: return None

def check(stuck, dry=False):
    if out('git', 'fetch', '-q', '--depth', '1', 'origin', 'data') is None: return 'data branch not read', stuck
    verdict = out('python3', 'recorder/watchdog.py') or 'unknown'
    runs = unfinished() if verdict.startswith('stale') else []
    act, stuck = decide(verdict, runs, stuck)
    if act and not dry:
        if act == 'restart':
            for r in runs:
                if r['status'] == 'in_progress': out('gh', 'run', 'cancel', str(r['databaseId']))
            time.sleep(20)
        out('gh', 'workflow', 'run', 'recorder.yml', '--ref', 'main')
    return verdict + (' | ' + act.upper() if act else ''), stuck

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--every', type=int, default=300); ap.add_argument('--once', action='store_true'); ap.add_argument('--dry', action='store_true')
    a = ap.parse_args(); stuck = 0
    while True:
        try: said, stuck = check(stuck, a.dry)
        except Exception as e: said = 'error ' + str(e)[:120]
        print(time.strftime('%H:%M:%S', time.gmtime()), said, flush=True)
        if a.once: break
        time.sleep(a.every)

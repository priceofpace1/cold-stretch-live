# The Price of Pace

A live board for one question about college basketball totals: **when a team goes cold, does the book's live number drop further than it should?**

The site is served from this repository by GitHub Pages. Where it lives, and every way it pays for itself, is set in one file: `js/site.js`.

The board shows every live game against the model's number, closest to a signal first. Open one to see the line and the number minute by minute, what stands behind the number (fouls and pace), and the tests a signal has to pass. A recorder saves every game's live line as it happens, and a ledger settles each signal against the final score.

## How it works

```
ESPN scoreboard, play-by-play          every 20 s, from the browser
ESPN odds feed (DraftKings pregame, DraftKings live)
        │
        ▼
index.html + js/      the board, the game view, the record
model.json            fair-total model, one row per game minute
        ▲
        │  recorded tracks, ledger, daily summary (raw files on the `data` branch)
        │
recorder/record.py    GitHub Action, every 30 s while games are on
```

There is no server. The page reads ESPN directly; the only stored data is what the recorder commits to the `data` branch. ESPN drops the live line at the final whistle and keeps no history, so recording it as it happens is the only way to keep it.

| Path | What it is |
| --- | --- |
| `index.html`, `css/app.css` | The page. |
| `js/model.js` | The model and the signal rules. Pure functions, shared with the tests. |
| `js/espn.js` | Fetching and parsing ESPN's feeds. |
| `js/charts.js` | The market chart, the record chart and the small trend in each row. |
| `js/words.js` | What the pages say, and the figures worked out for them. Pure functions, tested. |
| `js/app.js` | State, polling, routing and rendering. |
| `model.json` | Coefficients by game minute, and the distribution used for chances. |
| `recorder/record.py` | The recorder. Standard library only. |
| `fonts/`, `vendor/` | Geist, Geist Mono and d3, served from this site. No third-party requests except ESPN and the recorded data. |
| `tests/` | Model parity between JavaScript and Python, parsers against real ESPN responses, recorder behaviour, palette contrast. |

## The number

The number is where the model expects the final total to land. It starts from the pregame total and spread played out at their usual pace, and corrects that for what has happened so far:

- points scored against the pregame pace, and the size of the lead,
- possessions used against the usual for that minute,
- fouls, free throws, turnovers and offensive rebounds.

It is a linear model whose weights change with game time, fitted on 34,803 Division I games from 2018-19 through December 2025 (`pace` in `model.json`, `number_at` in the recorder, `numberAt` in `js/model.js`). No game of the 2026-27 season was used. Fouls are the largest gain over a score-and-clock model: at minute 12 each foul above the usual is worth about half a point of final total, a figure that has been positive in every season tested, and the live line carries about a fifth of it.

The number needs a live box score. A reading whose box score is more than three minutes old is passed over: it neither counts toward a signal nor breaks one that is holding.

The chance of an over comes from how far real games landed from the estimate, not from a bell curve. The older fair number, from the score and the clock alone, is still computed and stored (`rows` in `model.json`), because earlier slates were judged on it and the comparison table still runs it.

## The signal

An over on the game total, logged once a game, when all of these hold:

- the number, less the live total, averages **3.5 points or more** over three minutes, and has for two minutes,
- it is the first half, minute 4 or later,
- the pregame spread is under 20 and the lead under 15,
- the model's chance on the quote showing is at least five points over that price's break-even.

Why points, not standard deviations: in the first half one deviation of the gap is about 1.85 points at every minute, so the two are nearly the same test. At matched volume over eight past seasons a mark in points did best (59.3% against 57.7% for deviations). The last test does what a deviation would: it asks for more when the price is worse.

Why an average: ordinary scoring moves the number about two points a minute, and the score updates before the line does. A single reading's gap is mostly timing.

An average exists only when the window holds three readings reaching back two and a half minutes. The recorder and the browser keep every poll as a reading, changed or not. Readings on a stalled score feed, where the clock stands still while the score or the line moves, are not judged.

### The record

The record does not change when the rule does. `RULE_STARTS` in the recorder (and `RULE_HISTORY` in `js/model.js`, shown on the About page) lists every version of the rule with the first slate it was scored live on. A slate scored live keeps the signals logged that day: the recorder settles and annotates them and never judges them again. The current rule starts its own count on December 28, 2026, and its first 30 graded signals are its test: under break-even at the posted prices, alerts stop.

Each logged signal also carries `later`: the line, price and whether the edge was still there at the first reading 30, 60 and 120 seconds on, to show what someone a little late would have got.

Other marks and ideas run beside the rule on every slate (`ladder.json`): 3 and 4 points, the second half, the current rule with no price test, and the two-deviation rule it replaced. They are never part of the record. When the rules change (`RULES_VERSION`), the recorder rebuilds that comparison from the stored readings the next time it starts, and leaves the ledger alone.

`evidence.json` holds the test on eight past seasons shown on the Performance page. The sportsbook line in it is modelled, since no feed keeps old live totals, so it is a test of the idea and not a record.

While a signal is open the site says whether it can still be bet: `signalNow` in `js/model.js` puts the signal's side through the same price test on the line showing now ("still on", or "edge gone" once the line or the game has moved).

A reading taken at the end of regulation is dropped by the app: if the game is tied it already carries the overtime line. Readings where the game clock runs faster than the wall clock, or backwards, are dropped too.

Game totals are settled at the live sportsbook price logged with the signal. Team totals were part of the first rule and were dropped on November 22; the ones logged before then stay in the ledger and are counted apart.

`recorder/watchdog.py`, run every ten minutes by the `watchdog` workflow, checks that the recorder has saved in the last fifteen minutes whenever a game is on or about to start, and starts it again when it has not.

## Coinbase prices (switched off)

Coinbase's prediction markets trade Kalshi's contracts at Kalshi's prices, with Coinbase's own fee on top. With `coinbase.on` in `js/site.js`, or `?coinbase=1` in one browser, the page reads Kalshi's public market data (no login) for the men's college basketball total-points ladders (`KXNCAAMBTOTAL`, overtime counts) and, for each live game it can match by team names:

- puts the price beside an open game-total signal: the contract on that side with the biggest edge, `chance − price − fees`;
- shows five strikes around the fair number on the game page, the price to buy each side and the model's chance;
- calls it an **entry** when the site's own test holds and a contract on that side beats its price plus fees by five cents. Entries are listed on the board, and the game page can raise a browser notification for each, once, while the page is open.

Fees are Kalshi's published taker fee (7% of p × (1 − p), rounded up to the cent) plus an estimate for Coinbase's, which it does not publish (`coinbase.fee`). Team totals have no matching Kalshi ladder, so they show no Coinbase price. The site never signs in anywhere and places nothing.

## Design

Deep midnight navy, slate for the market, one muted emerald for the model and for anything to act on, a restrained red for a result against. Nothing else has a colour, and no colour is used in a block.

- **Colour.** The market and the model are told apart by the kind of line as well as by hue: the market is stepped (a posted number that jumps), the model runs from reading to reading, and each carries its figure at the right edge. Every text colour clears 4.5 to 1 against every surface. `tests/tokens.test.mjs` checks it against `css/app.css`, so a colour change that breaks legibility fails the build.
- **Type.** Geist for words, Geist Mono for figures, both cut down to the characters the site uses.
- **One market in view.** The Overview and a game's own page show the same panel (`renderPanel` in `js/app.js`): the chart, what to do, the rule's six tests, and the record. The Overview follows the game closest to a signal unless the reader has picked another.

## Keys

| Where | Key | Does |
| --- | --- | --- |
| Overview | `j` / `k` | Show the next / previous market |
| Markets | `j` / `k` | Move down / up |
| Markets | `Enter` | Open the game |
| Markets | `[` / `]` / `t` | Previous day / next day / today |
| Markets | `s` | Signals only |
| Game | `1` / `2` / `3` | Game total / away team / home team |
| Game | `Esc` | Back to the board |

Every view has its own link, so a game and market can be shared directly.

## Site settings (`js/site.js`)

Nothing else in the code names an owner or an address. Each slot draws nothing until it is filled in.

| Setting | What it does |
|---|---|
| `name`, `tagline` | Masthead and page title. |
| `data` | Address of the recorder's files. Needed on a custom domain; a github.io address works it out. |
| `source`, `contact` | Optional footer link to the code and a contact address on the About page. |
| `analytics` | Cloudflare Web Analytics token. Counts visits without cookies. |
| `newsletter.action` | The provider's plain HTML form address. Turns on the signup box under every view. |
| `support.url` | A payment page for readers who want to chip in. Adds one footer link and a line on the About page. |
| `book.name`, `book.url` | A sportsbook referral link shown beside a live signal and marked "paid link" where it is clicked. The About page discloses it. |

For a custom domain: add a `CNAME` file with the domain, set `data` to `https://raw.githubusercontent.com/<owner>/<repo>/data/`, and point DNS at GitHub Pages.

## Run it locally

```sh
python3 -m http.server 8000
# http://localhost:8000/?data=https://raw.githubusercontent.com/<owner>/<repo>/data/
```

```sh
node --test tests/model.test.mjs tests/espn.test.mjs tests/tokens.test.mjs tests/release.test.mjs
python3 -m unittest discover -s tests
python3 recorder/record.py --out store --minutes 5     # record five minutes of live games into ./store
```

After changing `model.json` or the model arithmetic, regenerate the parity fixture with `python3 tests/make_parity.py`. The JavaScript model must match the Python recorder on every case.

## Limits

- DraftKings only, through ESPN's unofficial feeds. They can lag, change or disappear.
- No posted team totals, no other books, no history of live lines before the recorder started on November 17, 2026.
- The model knows nothing about injuries, foul trouble or who is on the floor. A large gap can mean the book knows something.
- Information, not betting advice.

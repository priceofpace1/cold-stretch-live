// Where this copy of the site lives and how it pays for itself. One file to edit; nothing else names an owner.
// Every slot is off until its value is filled in, and a slot that is off draws nothing on the page.

export const SITE = {
  name: 'The Price of Pace',
  short: 'Price of Pace', // the name in the header, where room is short
  tagline: 'College basketball live totals, measured against a fair number',

  // Address the recorder's files are served from, ending in a slash.
  // Empty: worked out from a github.io address, which is all a site without its own domain needs.
  data: 'https://raw.githubusercontent.com/priceofpace1/cold-stretch-live/data/',

  // Public link to the code and recorded data. Empty: no link is shown.
  source: '',

  // Contact address shown on the About page, for example hello@example.com. Empty: none shown.
  contact: '',

  // Cloudflare Web Analytics token. Counts visits without cookies. Empty: nothing is loaded.
  analytics: '',

  // Email list. `action` is the address the provider gives for a plain HTML form; `field` is the name it expects
  // for the email input. Empty action: the signup box is not drawn.
  newsletter: {
    action: '',
    field: 'email',
    pitch: 'One short email on game days: the slate, any signals, and the running record.',
  },

  // Invite link to the alerts channel (a Discord invite, for example), drawn as a button beside the headline.
  // Empty url: no button is drawn.
  alerts: { label: 'Get alerts', url: '' },
  // Where the public history of the ledger can be read: every signal is committed there within seconds of firing, and
  // the commit times are the host's, not the site's. Empty, and the Record page does not mention it.
  ledgerLog: 'https://github.com/priceofpace1/cold-stretch-live/commits/data/ledger.json',
  // The front door (js/access.js). The switch is data-gate on the <html> element, so the page can hide itself before
  // any script loads. `codes` are the hashes of the personal codes in use; a code is taken away by deleting its line.
  access: {
    codes: [
    { id: 'c01', h: 'bffaa3fa810a4575601d7794dc7b3e5ee49c290fc31d65adeab8fd86ab665d60' },
    { id: 'c02', h: '5244f38289640573993115290c3acb6e830e17ffb2dc631a34a21a35b9b059ca' },
    { id: 'c03', h: 'fc2038eefe59f7fdf42125ebac4ea052de67aa3db9024013490de89266e61e20' },
    { id: 'c04', h: 'b041cf635b38650e4fc576fc9f4760a179aaec79c09de0c74e36815a82f7449a' },
    { id: 'c05', h: '858d2cb73ab718c7ea1fc89d605283c4c055ed9eef5640387ea41564a88ec2fe' },
    { id: 'c06', h: '594f7396cd7eea7b4b1ed4cfc63db8d3a369af7a498f212db4666b0acb95040b' },
    { id: 'c07', h: '40b1e2d6d7cb411fc6d2de1e8949d8bedc5e5f9839c7ee752b34206e08d11bce' },
    { id: 'c08', h: 'c4ed7d6979fc7a51379aaf4637be250aaa5b9f44d6a8f08f3da96f1ece3040db' },
    { id: 'c09', h: 'b545fbc86e525576698b3aaaaca1ddfc7aae530f2bad012b1900e5c6c7d289e2' },
    { id: 'c10', h: 'a8dca4deae69d37702892f4810ff5f5aa38554438135b74a11ebe5b287bbc4ad' },
    ],
    // Where a reader's request or a phone's enrolment is left, sealed (js/access.js), for push/inbox.py to collect.
    // Approvals given since the list above was written are in push/grants.json on main, each signed by the alert key.
    // `revoked` are hashes of approved codes that have been taken away again.
    grants: 'https://raw.githubusercontent.com/priceofpace1/cold-stretch-live/main/push/grants.json',
    revoked: [],
    // `also` are further relays of the same kind, tried in order if the first refuses or cannot be reached. The inbox reads them all.
    pipe: { relay: 'https://ntfy.sh', topic: 'pop-19f3aba8e48f3a5cf0d6dbbce4f1', also: ['https://ntfy.adminforge.de', 'https://ntfy.envs.net'] },
  },
  // Push to a locked phone. `key` is the public half of the key the recorder's workflow signs alerts with; a phone
  // subscribes to it. The private half lives only in that workflow's cache. Empty switches push off everywhere.
  push: { key: 'BMG0boGaKdhlokzr8NodJXRVoYoXFV3-p0uRCBeE0evLU9w3O885mt95FyrHK94wgR2fYK9-qgcwz3hMKxfvAYU' },

  // Where the bet button on an open signal can send a reader. Each browser remembers its reader's choice.
  // `book` uses the link the odds feed carries for the exact live total; `hosts` lists where such a link may lead.
  // A prediction market is opened at the game's own page: {event} is the market's event ticker in lower case.
  // The Coinbase address has not been confirmed on a phone; if it does not open the game, correct it here.
  venues: {
    book: { name: 'Sportsbook', hosts: ['sportsbook.draftkings.com'] },
    // `game`: a plain link to the game's page, drawn under an open signal and on the game page. Its event code is built
    // from `series`, the slate's date and the scoreboard's two team codes; nothing is read from the exchange to make it.
    // Where the exchange's code for a school differs from the scoreboard's, the link lands on a page that is not found.
    coinbase: { name: 'Coinbase', event: 'https://www.coinbase.com/predictions/event/{event}', game: true, series: 'KXNCAAMBTOTAL' },
    kalshi: { name: 'Kalshi', event: 'https://kalshi.com/markets/kxncaambtotal/mens-college-basketball-total-points/{event}' },
  },

  // Sportsbook referral link, shown beside a live signal. Empty url: no link is drawn and the About page says the
  // site carries no paid links. Take flat per-signup terms only; the disclosure on the About page says so.
  book: { name: '', url: '' },

  // Coinbase prices beside the game total, read from Kalshi's public market data (Coinbase's prediction markets route to
  // Kalshi). Off: nothing is fetched or drawn. A visitor can turn it on for their own browser with ?coinbase=1 and off
  // with ?coinbase=0, so it can be tried on the live address before anyone else sees it. `fee` is the per-contract
  // estimate added for Coinbase on top of Kalshi's published fee, in dollars. `dev` and `margin` are the entry rule
  // for alerts: the three-minute average that far out, and a contract that beats its price plus fees by that much.
  // `allowed` is the master switch. While it is false nothing is fetched from the exchange or drawn for anyone, the
  // per-browser ?coinbase=1 included, and no prediction market is offered as a venue. It stays false until the exchange
  // has given written permission to display its market data.
  coinbase: { allowed: false, on: false, fee: 0.02, dev: 2, margin: 0.05 },

  // A link for readers who want to chip in (a payment page under the site's name, never a personal one).
  // Empty url: no link is drawn.
  support: { label: 'Support the site', url: '' },
};

/** The recorder's base address: an explicit ?data= wins, then the config, then a github.io address, then a local folder. */
export function dataBase(loc = globalThis.location, site = SITE) {
  const slash = (u) => u.replace(/\/?$/, '/');
  const q = new URLSearchParams(loc.search || '').get('data');
  if (q) return slash(q);
  if (site.data) return slash(site.data);
  const m = /^(.+)\.github\.io$/.exec(loc.hostname || ''), repo = (loc.pathname || '').split('/')[1];
  return m && repo ? `https://raw.githubusercontent.com/${m[1]}/${repo}/data/` : 'data/';
}

/** Whether this browser shows Coinbase prices: ?coinbase=1 or 0 sets it and is remembered; otherwise the setting. */
export function coinbaseOn(loc = globalThis.location, site = SITE, store = globalThis.localStorage) {
  if (!(site.coinbase && site.coinbase.allowed)) return false; // the master switch: off for everyone, whatever a browser remembers
  const q = new URLSearchParams((loc && loc.search) || '').get('coinbase');
  try {
    if (q === '1' || q === '0') store.setItem('csl.coinbase', q);
    const saved = store.getItem('csl.coinbase');
    if (saved === '1' || saved === '0') return saved === '1';
  } catch { /* no storage: the query string alone decides */ if (q === '1' || q === '0') return q === '1'; }
  return !!(site.coinbase && site.coinbase.on);
}

/** Only https links leave the site, and only a real-looking address is offered for mail. */
export const safeLink = (u) => (/^https:\/\/[^\s"'<>]+$/.test(u || '') ? u : '');
export const safeMail = (a) => (/^[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}$/i.test(a || '') ? a : '');

// Sends one test push to the phone that asks for it, and to no other.
import { cors, loadSub, sendOne } from './_lib.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const sub = typeof b.endpoint === 'string' ? await loadSub(b.endpoint) : null;
  if (!sub) return res.status(404).json({ ok: false, error: 'this phone is not signed up' });
  const r = await sendOne(sub, { title: 'Test: Over 148.5 at −110: Alabama at Kansas St', body: '2H 11:50, 73–63. Fair 151.9, 2.4 deviations from the sportsbook. At 148.5 the rule passes to −122. This is a test; no signal fired.', url: '#/board', tag: 'test' });
  res.status(r === 'sent' ? 200 : 502).json({ ok: r === 'sent', result: r });
}

// A phone asks for alerts. What is kept: the address its push service gave it and the two keys that go with it.
import { cors, validSubscription, saveSub, dropSub } from './_lib.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  if (b.off) { if (typeof b.endpoint === 'string') await dropSub(b.endpoint); return res.status(200).json({ ok: true, on: false }); }
  if (!validSubscription(b.subscription)) return res.status(400).json({ ok: false, error: 'not a push subscription' });
  await saveSub(b.subscription, {});
  res.status(200).json({ ok: true, on: true });
}

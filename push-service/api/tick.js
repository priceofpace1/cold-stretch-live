// The recorder calls this the moment it publishes a newly logged signal. Anyone else may call it too: it takes no
// input, reads the ledger from GitHub and pushes only what is there, once.
import { cors, headSha, ledgerAt, freshSignals, claim, payloadOf, sendAll } from './_lib.js';

let last = null; // the head this instance last finished with, so an idle wake-up costs one small request

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const sha = await headSha();
    if (sha === last) return res.status(200).json({ ok: true, head: sha.slice(0, 8), new: 0, same: true });
    const rows = freshSignals(await ledgerAt(sha), Math.floor(Date.now() / 1000)), sent = [];
    for (const row of rows) {
      if (!(await claim(row))) continue;
      const tally = await sendAll(payloadOf(row));
      console.log('pushed', row.id, row.side, row.line, JSON.stringify(tally));
      sent.push({ id: row.id, ...tally });
    }
    last = sha;
    res.status(200).json({ ok: true, head: sha.slice(0, 8), fresh: rows.length, new: sent.length, sent });
  } catch (e) {
    console.error('tick', e && e.message);
    res.status(200).json({ ok: false, error: String(e && e.message).slice(0, 120) });
  }
}

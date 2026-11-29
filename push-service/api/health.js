// Whether the service can see the record and has its keys. Counts only; nothing about any phone.
import { cors, headSha, allSubPaths, vapid } from './_lib.js';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const out = { ok: true, store: !!process.env.BLOB_READ_WRITE_TOKEN };
  try { out.key = (await vapid()).publicKey; } catch (e) { out.ok = false; out.key = null; out.keyError = String(e.message).slice(0, 80); }
  try { out.head = (await headSha()).slice(0, 8); } catch (e) { out.ok = false; out.head = String(e.message); }
  try { out.phones = (await allSubPaths()).length; } catch (e) { out.ok = false; out.phones = String(e.message).slice(0, 80); }
  res.status(200).json(out);
}

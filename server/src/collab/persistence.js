// Storage layout (MongoDB):
//   docsnapshots : one row per board -> merged, GC'd Yjs state (+ optimistic `version`)
//   docupdates   : append-only log of batched Yjs updates written since the snapshot
//
// Load   = snapshot + every remaining update, merged with Y.mergeUpdates (order-free,
//          because Yjs updates are commutative and idempotent).
// Compact= merge snapshot + N updates -> GC through a Y.Doc -> write snapshot with a
//          compare-and-set on `version` -> delete exactly the update rows that were merged.
//          A crash between the two steps only leaves duplicates, which are harmless.
import * as Y from 'yjs';
import { DocSnapshot, DocUpdate, Version } from '../db.js';
import { getPub } from '../redis.js';
import { config } from '../config.js';
import { objectsMap } from '@mirro/shared';

export const toU8 = (b) => {
  if (!b) return null;
  if (b instanceof Uint8Array) return b;
  if (b.buffer instanceof Uint8Array) return b.buffer; // bson Binary
  if (typeof b.value === 'function') return new Uint8Array(b.value(true));
  return new Uint8Array(b);
};

export async function loadState(boardId) {
  const [snap, ups] = await Promise.all([
    DocSnapshot.findOne({ boardId }, { state: 1 }).lean(),
    DocUpdate.find({ boardId }, { update: 1 }).sort({ _id: 1 }).lean(),
  ]);
  const parts = [];
  if (snap?.state) parts.push(toU8(snap.state));
  for (const u of ups) parts.push(toU8(u.update));
  return { state: parts.length === 0 ? null : parts.length === 1 ? parts[0] : Y.mergeUpdates(parts), updateCount: ups.length };
}

export async function compact(boardId) {
  const pub = getPub();
  const lockKey = `mirro:compact:${boardId}`;
  const got = await pub.set(lockKey, config.instanceId, 'PX', 60000, 'NX');
  if (!got) return { skipped: true };
  try {
    const snap = await DocSnapshot.findOne({ boardId }).lean();
    const ups = await DocUpdate.find({ boardId }, { _id: 1, update: 1 }).sort({ _id: 1 }).limit(5000).lean();
    if (!ups.length) return { skipped: true };
    const parts = [];
    if (snap?.state) parts.push(toU8(snap.state));
    for (const u of ups) parts.push(toU8(u.update));
    // Round-trip through a Y.Doc so deleted content is garbage-collected.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.mergeUpdates(parts));
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    const objectCount = objectsMap(doc).size;
    doc.destroy();

    if (snap) {
      const r = await DocSnapshot.updateOne({ boardId, version: snap.version }, { $set: { state, objectCount }, $inc: { version: 1 } });
      if (r.matchedCount === 0) return { skipped: true, reason: 'cas' };
    } else {
      try {
        await DocSnapshot.create({ boardId, state, version: 1, objectCount });
      } catch (e) {
        if (e.code === 11000) return { skipped: true, reason: 'race' };
        throw e;
      }
    }
    await DocUpdate.deleteMany({ _id: { $in: ups.map((u) => u._id) } });
    await maybeAutoVersion(boardId, state, objectCount);
    return { compacted: ups.length, bytes: state.length, objectCount };
  } finally {
    // release only if still ours
    const cur = await pub.get(lockKey);
    if (cur === config.instanceId) await pub.del(lockKey);
  }
}

async function maybeAutoVersion(boardId, state, objectCount) {
  const last = await Version.findOne({ boardId, auto: true }, { createdAt: 1 }).sort({ createdAt: -1 }).lean();
  if (last && Date.now() - new Date(last.createdAt).getTime() < config.autoVersionMinutes * 60000) return;
  await Version.create({ boardId, name: 'Auto-save', auto: true, state, objectCount, createdByName: 'Mirro' });
}

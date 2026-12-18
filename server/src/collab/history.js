import * as Y from 'yjs';
import { Version } from '../db.js';
import { listObjects, objectsMap, applyObjectState } from '@mirro/shared';
import { toU8 } from './persistence.js';

export async function saveVersion(dm, boardId, { name, auto = false, user } = {}) {
  const e = await dm.get(boardId);
  const state = Buffer.from(Y.encodeStateAsUpdate(e.doc));
  const v = await Version.create({
    boardId, name: name || 'Saved version', auto, state,
    objectCount: objectsMap(e.doc).size, createdBy: user?.userId, createdByName: user?.name || 'Mirro',
  });
  return { id: String(v._id), name: v.name, auto, objectCount: v.objectCount, createdAt: v.createdAt, createdByName: v.createdByName };
}

export async function versionObjects(versionId, boardId) {
  const v = await Version.findOne({ _id: versionId, boardId }).lean();
  if (!v) return null;
  const tmp = new Y.Doc();
  Y.applyUpdate(tmp, toU8(v.state));
  const objects = listObjects(tmp);
  tmp.destroy();
  return { version: v, objects };
}

/**
 * Restore = save a "Before restore" version, then rewrite the live doc to the old
 * object set AS A NORMAL CRDT EDIT. Connected clients merge it like any other
 * change (nobody is kicked or reloaded), and concurrent edits are not lost.
 */
export async function restoreVersion(dm, boardId, versionId, user) {
  const found = await versionObjects(versionId, boardId);
  if (!found) return null;
  await saveVersion(dm, boardId, { name: `Before restoring "${found.version.name}"`, auto: true, user });
  const changed = await dm.edit(boardId, (doc) => applyObjectState(doc, found.objects, 'restore'));
  await dm.publishEvent(boardId, { type: 'restored', by: user?.name, versionName: found.version.name });
  return { changed, objectCount: found.objects.length };
}

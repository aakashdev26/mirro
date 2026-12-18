// Server-side role resolution. Every REST route and every websocket connection
// goes through resolveRole(); the client is never trusted with its role.
import { Board, Workspace, isObjectId } from './db.js';

const cache = new Map(); // `${userId}:${boardId}` -> { role, at }
const TTL = 5000;

export async function resolveRole(userId, boardId) {
  if (!userId || !isObjectId(boardId)) return null;
  const key = `${userId}:${boardId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.role;
  const board = await Board.findById(boardId, { workspaceId: 1, members: 1, defaultRole: 1 }).lean();
  let role = null;
  if (board) {
    const m = board.members.find((x) => String(x.userId) === String(userId));
    if (m) role = m.role;
    else {
      const ws = await Workspace.findById(board.workspaceId, { members: 1 }).lean();
      const wm = ws?.members.find((x) => String(x.userId) === String(userId));
      if (wm) role = wm.role === 'owner' ? 'owner' : board.defaultRole === 'none' ? null : board.defaultRole;
    }
  }
  cache.set(key, { role, at: Date.now() });
  if (cache.size > 50000) cache.clear();
  return role;
}

export const invalidateRole = (boardId) => {
  for (const k of cache.keys()) if (k.endsWith(`:${boardId}`)) cache.delete(k);
};

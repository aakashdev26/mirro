import { Board, User, Workspace } from '../db.js';
import { templateObjects, createObject } from '@mirro/shared';

export async function createBoard(dm, { workspaceId, title, template, userId, members = [] }) {
  const board = await Board.create({
    workspaceId, title: title || 'Untitled board', createdBy: userId,
    members: [{ userId, role: 'owner' }, ...members],
  });
  if (template && template !== 'blank') {
    const objs = templateObjects(template, 0, 0);
    if (objs.length) await dm.edit(String(board._id), (doc) => doc.transact(() => objs.forEach((o) => createObject(doc, o, 'template', o.id)), 'template'));
  }
  return board;
}

/** Everyone who can see the board, with their effective role. */
export async function boardMembers(boardId) {
  const board = await Board.findById(boardId).lean();
  if (!board) return [];
  const ws = await Workspace.findById(board.workspaceId).lean();
  const roles = new Map();
  for (const m of ws?.members || []) {
    if (m.role === 'owner') roles.set(String(m.userId), 'owner');
    else if (board.defaultRole !== 'none') roles.set(String(m.userId), board.defaultRole);
  }
  for (const m of board.members) roles.set(String(m.userId), m.role);
  const users = await User.find({ _id: { $in: [...roles.keys()] } }, { name: 1, email: 1, color: 1 }).lean();
  return users.map((u) => ({ id: String(u._id), name: u.name, email: u.email, color: u.color, role: roles.get(String(u._id)) }));
}

import { Router } from 'express';
import { z } from 'zod';
import { Board, Comment, Notification } from '../../db.js';
import { requireAuth } from '../../auth.js';
import { ah, HttpError, requireRole } from '../util.js';
import { boardMembers } from '../services.js';

const fmt = (c) => ({
  id: String(c._id), boardId: String(c.boardId), objectId: c.objectId, parentId: c.parentId ? String(c.parentId) : null,
  authorId: c.authorId ? String(c.authorId) : null, authorName: c.authorName, text: c.text,
  mentions: (c.mentions || []).map(String), resolved: c.resolved, ai: !!c.ai, createdAt: c.createdAt,
});

/** Resolve @mentions: explicit ids from the client's autocomplete, plus @handles typed by hand. */
export function resolveMentions(text, explicit, members) {
  const ids = new Set();
  const byId = new Map(members.map((m) => [m.id, m]));
  for (const id of explicit || []) if (byId.has(id)) ids.add(id);
  const handles = [...text.matchAll(/@([\p{L}\p{N}._-]+)/gu)].map((m) => m[1].toLowerCase());
  for (const h of handles) {
    for (const m of members) {
      const name = m.name.toLowerCase();
      if (name.replace(/\s+/g, '') === h || name.split(/\s+/)[0] === h || m.email.split('@')[0].toLowerCase() === h) ids.add(m.id);
    }
  }
  return [...ids];
}

/** Create a comment + notifications + live fan-out. Shared by REST and the AI critique worker. */
export async function postComment(dm, { boardId, objectId = null, parentId = null, text, mentions = [], author, ai = false }) {
  const members = await boardMembers(boardId);
  const mentionIds = resolveMentions(text, mentions, members).filter((id) => id !== author.userId);
  let root = null;
  if (parentId) {
    root = await Comment.findOne({ _id: parentId, boardId }).lean();
    if (!root) throw new HttpError(404, 'parent comment not found');
    if (root.parentId) root = await Comment.findById(root.parentId).lean();
  }
  const c = await Comment.create({
    boardId, objectId: root ? root.objectId : objectId, parentId: root ? root._id : null,
    authorId: author.userId, authorName: author.name, text, mentions: mentionIds, ai,
  });
  const board = await Board.findById(boardId, { title: 1 }).lean();
  const notes = mentionIds.map((uid) => ({ userId: uid, type: 'mention' }));
  if (root) {
    const thread = await Comment.find({ $or: [{ _id: root._id }, { parentId: root._id }] }, { authorId: 1 }).lean();
    const participants = new Set(thread.map((t) => String(t.authorId)).filter(Boolean));
    for (const uid of participants) if (uid !== author.userId && !mentionIds.includes(uid)) notes.push({ userId: uid, type: 'reply' });
  }
  if (notes.length) {
    await Notification.insertMany(notes.map((n) => ({
      ...n, boardId, boardTitle: board?.title, commentId: c._id, objectId: c.objectId,
      actorName: author.name, text: text.slice(0, 280),
    })));
  }
  await dm.publishEvent(boardId, { type: 'comments', objectId: c.objectId });
  if (notes.length) await dm.publishEvent(boardId, { type: 'notify', userIds: notes.map((n) => n.userId) });
  return fmt(c.toObject());
}

export default (dm) => {
  const r = Router();
  r.use(requireAuth);
  const B = '/boards/:boardId';

  r.get(`${B}/comments`, requireRole('viewer'), ah(async (req, res) => {
    const list = await Comment.find({ boardId: req.params.boardId }).sort({ createdAt: 1 }).limit(5000).lean();
    res.json({ comments: list.map(fmt) });
  }));

  r.post(`${B}/comments`, requireRole('commenter'), ah(async (req, res) => {
    const b = z.object({
      objectId: z.string().max(64).nullish(), parentId: z.string().nullish(),
      text: z.string().min(1).max(5000), mentions: z.array(z.string()).max(50).optional(),
    }).parse(req.body);
    const comment = await postComment(dm, { boardId: req.params.boardId, ...b, author: req.user });
    res.status(201).json(comment);
  }));

  r.patch(`${B}/comments/:commentId`, requireRole('commenter'), ah(async (req, res) => {
    const b = z.object({ text: z.string().min(1).max(5000).optional(), resolved: z.boolean().optional() }).parse(req.body);
    const c = await Comment.findOne({ _id: req.params.commentId, boardId: req.params.boardId });
    if (!c) throw new HttpError(404, 'comment not found');
    if (b.text !== undefined) {
      if (String(c.authorId) !== req.user.userId) throw new HttpError(403, 'only the author can edit');
      c.text = b.text;
    }
    if (b.resolved !== undefined) c.resolved = b.resolved;
    await c.save();
    await dm.publishEvent(req.params.boardId, { type: 'comments', objectId: c.objectId });
    res.json(fmt(c.toObject()));
  }));

  r.delete(`${B}/comments/:commentId`, requireRole('commenter'), ah(async (req, res) => {
    const c = await Comment.findOne({ _id: req.params.commentId, boardId: req.params.boardId });
    if (!c) throw new HttpError(404, 'comment not found');
    if (String(c.authorId) !== req.user.userId && req.role !== 'owner') throw new HttpError(403, 'only the author or an owner can delete');
    await Comment.deleteMany({ $or: [{ _id: c._id }, { parentId: c._id }] });
    await dm.publishEvent(req.params.boardId, { type: 'comments', objectId: c.objectId });
    res.json({ ok: true });
  }));

  // ---- notifications ----
  r.get('/notifications', ah(async (req, res) => {
    const [items, unread] = await Promise.all([
      Notification.find({ userId: req.user.userId }).sort({ createdAt: -1 }).limit(50).lean(),
      Notification.countDocuments({ userId: req.user.userId, read: false }),
    ]);
    res.json({
      unread,
      notifications: items.map((n) => ({
        id: String(n._id), type: n.type, boardId: String(n.boardId), boardTitle: n.boardTitle, objectId: n.objectId,
        commentId: n.commentId ? String(n.commentId) : null, actorName: n.actorName, text: n.text, read: n.read, createdAt: n.createdAt,
      })),
    });
  }));

  r.post('/notifications/read', ah(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string()).optional() }).parse(req.body || {});
    const q = { userId: req.user.userId };
    if (ids?.length) q._id = { $in: ids };
    await Notification.updateMany(q, { $set: { read: true } });
    res.json({ ok: true });
  }));

  return r;
};

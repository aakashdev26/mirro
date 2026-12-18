import { Router } from 'express';
import { z } from 'zod';
import { Board, User, Workspace } from '../../db.js';
import { requireAuth } from '../../auth.js';
import { ah, HttpError } from '../util.js';
import { createBoard } from '../services.js';
import { resolveRole, invalidateRole } from '../../access.js';

export default (dm) => {
  const r = Router();
  r.use(requireAuth);

  const memberOf = async (wsId, userId, ownerOnly = false) => {
    const ws = await Workspace.findById(wsId).lean();
    const m = ws?.members.find((x) => String(x.userId) === userId);
    if (!m || (ownerOnly && m.role !== 'owner')) throw new HttpError(403, 'not allowed in this workspace');
    return ws;
  };

  r.get('/workspaces', ah(async (req, res) => {
    const list = await Workspace.find({ 'members.userId': req.user.userId }).sort({ createdAt: 1 }).lean();
    res.json({ workspaces: list.map((w) => ({ id: String(w._id), name: w.name, role: w.members.find((m) => String(m.userId) === req.user.userId)?.role, memberCount: w.members.length })) });
  }));

  r.post('/workspaces', ah(async (req, res) => {
    const { name } = z.object({ name: z.string().min(1).max(80) }).parse(req.body);
    const w = await Workspace.create({ name, ownerId: req.user.userId, members: [{ userId: req.user.userId, role: 'owner' }] });
    res.status(201).json({ id: String(w._id), name: w.name });
  }));

  r.get('/workspaces/:wsId/members', ah(async (req, res) => {
    const ws = await memberOf(req.params.wsId, req.user.userId);
    const users = await User.find({ _id: { $in: ws.members.map((m) => m.userId) } }, { name: 1, email: 1 }).lean();
    res.json({ members: users.map((u) => ({ id: String(u._id), name: u.name, email: u.email, role: ws.members.find((m) => String(m.userId) === String(u._id)).role })) });
  }));

  r.post('/workspaces/:wsId/members', ah(async (req, res) => {
    const ws = await memberOf(req.params.wsId, req.user.userId, true);
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const u = await User.findOne({ email: email.toLowerCase() });
    if (!u) throw new HttpError(404, 'no user with that email (ask them to sign up first)');
    if (!ws.members.some((m) => String(m.userId) === String(u._id))) {
      await Workspace.updateOne({ _id: ws._id }, { $push: { members: { userId: u._id, role: 'member' } } });
    }
    const boards = await Board.find({ workspaceId: ws._id }, { _id: 1 }).lean();
    boards.forEach((b) => invalidateRole(String(b._id)));
    res.status(201).json({ ok: true });
  }));

  r.get('/workspaces/:wsId/boards', ah(async (req, res) => {
    await memberOf(req.params.wsId, req.user.userId);
    const boards = await Board.find({ workspaceId: req.params.wsId }, { title: 1, updatedAt: 1, createdAt: 1 }).sort({ updatedAt: -1 }).lean();
    const out = [];
    for (const b of boards) {
      const role = await resolveRole(req.user.userId, String(b._id));
      if (role) out.push({ id: String(b._id), title: b.title, role, updatedAt: b.updatedAt });
    }
    res.json({ boards: out });
  }));

  r.post('/workspaces/:wsId/boards', ah(async (req, res) => {
    await memberOf(req.params.wsId, req.user.userId);
    const b = z.object({ title: z.string().max(120).optional(), template: z.string().optional() }).parse(req.body || {});
    const board = await createBoard(dm, { workspaceId: req.params.wsId, title: b.title, template: b.template, userId: req.user.userId });
    res.status(201).json({ id: String(board._id), title: board.title });
  }));

  // Boards shared with me directly (outside my workspaces)
  r.get('/boards', ah(async (req, res) => {
    const boards = await Board.find({ 'members.userId': req.user.userId }, { title: 1, updatedAt: 1, members: 1, workspaceId: 1 }).sort({ updatedAt: -1 }).limit(200).lean();
    const myWs = new Set((await Workspace.find({ 'members.userId': req.user.userId }, { _id: 1 }).lean()).map((w) => String(w._id)));
    res.json({
      boards: boards.filter((b) => !myWs.has(String(b.workspaceId))).map((b) => ({
        id: String(b._id), title: b.title, updatedAt: b.updatedAt, role: b.members.find((m) => String(m.userId) === req.user.userId)?.role,
      })),
    });
  }));

  return r;
};

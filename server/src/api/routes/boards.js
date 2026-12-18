import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { Board, ShareLink, User, Version } from '../../db.js';
import { requireAuth } from '../../auth.js';
import { ah, HttpError, requireRole } from '../util.js';
import { boardMembers } from '../services.js';
import { resolveRole, invalidateRole } from '../../access.js';
import { roleRank, listObjects, createObject, updateObject, deleteObjects, objectsMap, objectToJSON, OBJECT_TYPES, newId } from '@mirro/shared';
import { saveVersion, versionObjects, restoreVersion } from '../../collab/history.js';
import { config } from '../../config.js';

const ObjectIn = z.object({
  type: z.enum(OBJECT_TYPES),
  x: z.coerce.number().optional(), y: z.coerce.number().optional(),
  w: z.coerce.number().optional(), h: z.coerce.number().optional(),
  text: z.string().max(20000).optional(),
}).passthrough();

export default (dm) => {
  const r = Router();
  r.use(requireAuth);
  const B = '/boards/:boardId';

  // ---- board ----
  r.get(B, requireRole('viewer'), ah(async (req, res) => {
    const b = await Board.findById(req.params.boardId).lean();
    res.json({ board: { id: String(b._id), title: b.title, workspaceId: String(b.workspaceId), defaultRole: b.defaultRole }, role: req.role, members: await boardMembers(req.params.boardId) });
  }));

  r.patch(B, requireRole('editor'), ah(async (req, res) => {
    const b = z.object({ title: z.string().min(1).max(120).optional(), defaultRole: z.enum(['editor', 'commenter', 'viewer', 'none']).optional() }).parse(req.body);
    if (b.defaultRole && req.role !== 'owner') throw new HttpError(403, 'only owners can change access');
    await Board.updateOne({ _id: req.params.boardId }, { $set: b });
    invalidateRole(req.params.boardId);
    await dm.publishEvent(req.params.boardId, { type: 'board', ...b });
    res.json({ ok: true });
  }));

  r.delete(B, requireRole('owner'), ah(async (req, res) => {
    await Board.deleteOne({ _id: req.params.boardId });
    invalidateRole(req.params.boardId);
    res.json({ ok: true });
  }));

  // ---- members & sharing (owner only) ----
  r.get(`${B}/members`, requireRole('viewer'), ah(async (req, res) => res.json({ members: await boardMembers(req.params.boardId) })));

  r.post(`${B}/members`, requireRole('owner'), ah(async (req, res) => {
    const { email, role } = z.object({ email: z.string().email(), role: z.enum(['owner', 'editor', 'commenter', 'viewer']) }).parse(req.body);
    const u = await User.findOne({ email: email.toLowerCase() });
    if (!u) throw new HttpError(404, 'no user with that email (ask them to sign up first)');
    await Board.updateOne({ _id: req.params.boardId }, { $pull: { members: { userId: u._id } } });
    await Board.updateOne({ _id: req.params.boardId }, { $push: { members: { userId: u._id, role } } });
    invalidateRole(req.params.boardId);
    res.status(201).json({ ok: true });
  }));

  r.patch(`${B}/members/:userId`, requireRole('owner'), ah(async (req, res) => {
    const { role } = z.object({ role: z.enum(['owner', 'editor', 'commenter', 'viewer']) }).parse(req.body);
    await Board.updateOne({ _id: req.params.boardId }, { $pull: { members: { userId: req.params.userId } } });
    await Board.updateOne({ _id: req.params.boardId }, { $push: { members: { userId: req.params.userId, role } } });
    invalidateRole(req.params.boardId);
    res.json({ ok: true });
  }));

  r.delete(`${B}/members/:userId`, requireRole('owner'), ah(async (req, res) => {
    await Board.updateOne({ _id: req.params.boardId }, { $pull: { members: { userId: req.params.userId } } });
    invalidateRole(req.params.boardId);
    res.json({ ok: true });
  }));

  r.get(`${B}/share-links`, requireRole('owner'), ah(async (req, res) => {
    const links = await ShareLink.find({ boardId: req.params.boardId, revoked: false }).sort({ createdAt: -1 }).lean();
    res.json({ links: links.map((l) => ({ token: l.token, role: l.role, createdAt: l.createdAt })) });
  }));

  r.post(`${B}/share-links`, requireRole('owner'), ah(async (req, res) => {
    const { role } = z.object({ role: z.enum(['editor', 'commenter', 'viewer']) }).parse(req.body);
    const token = crypto.randomBytes(16).toString('base64url');
    await ShareLink.create({ token, boardId: req.params.boardId, role, createdBy: req.user.userId });
    res.status(201).json({ token, role, url: `${config.publicUrl}/join/${token}` });
  }));

  r.delete(`${B}/share-links/:token`, requireRole('owner'), ah(async (req, res) => {
    await ShareLink.updateOne({ token: req.params.token, boardId: req.params.boardId }, { $set: { revoked: true } });
    res.json({ ok: true });
  }));

  r.get('/share/:token', ah(async (req, res) => {
    const l = await ShareLink.findOne({ token: req.params.token, revoked: false }).lean();
    if (!l) throw new HttpError(404, 'link is invalid or revoked');
    const b = await Board.findById(l.boardId, { title: 1 }).lean();
    res.json({ boardId: String(l.boardId), title: b?.title, role: l.role });
  }));

  r.post('/share/:token/accept', ah(async (req, res) => {
    const l = await ShareLink.findOne({ token: req.params.token, revoked: false }).lean();
    if (!l) throw new HttpError(404, 'link is invalid or revoked');
    const boardId = String(l.boardId);
    const current = await resolveRole(req.user.userId, boardId);
    if (roleRank(current) < roleRank(l.role)) {
      await Board.updateOne({ _id: boardId }, { $pull: { members: { userId: req.user.userId } } });
      await Board.updateOne({ _id: boardId }, { $push: { members: { userId: req.user.userId, role: l.role } } });
      invalidateRole(boardId);
    }
    res.json({ boardId, role: await resolveRole(req.user.userId, boardId) });
  }));

  // ---- objects: the eval hooks. Same CRDT as the canvas. ----
  r.get(`${B}/objects`, requireRole('viewer'), ah(async (req, res) => {
    const objects = await dm.read(req.params.boardId, (doc) => listObjects(doc));
    res.json({ objects });
  }));

  r.post(`${B}/objects`, requireRole('editor'), ah(async (req, res) => {
    const body = ObjectIn.parse(req.body);
    const id = await dm.edit(req.params.boardId, (doc) => createObject(doc, { ...body, createdBy: req.user.userId }, 'api', typeof body.id === 'string' && body.id.length <= 64 && !objectsMap(doc).has(body.id) ? body.id : newId('o')));
    res.status(201).json({ id });
  }));

  r.post(`${B}/objects/bulk`, requireRole('editor'), ah(async (req, res) => {
    const { objects } = z.object({ objects: z.array(ObjectIn).max(5000) }).parse(req.body);
    const ids = await dm.edit(req.params.boardId, (doc) => {
      const out = [];
      doc.transact(() => { for (const o of objects) out.push(createObject(doc, { ...o, createdBy: req.user.userId }, 'api', newId('o'))); }, 'api');
      return out;
    });
    res.status(201).json({ ids });
  }));

  const patchObject = ah(async (req, res) => {
    const patch = req.body || {};
    const result = await dm.edit(req.params.boardId, (doc) => {
      if (!updateObject(doc, req.params.objectId, patch, 'api')) return null;
      return objectToJSON(objectsMap(doc).get(req.params.objectId));
    });
    if (!result) throw new HttpError(404, 'object not found');
    res.json({ ok: true, object: result });
  });
  r.patch(`${B}/objects/:objectId`, requireRole('editor'), patchObject);
  r.put(`${B}/objects/:objectId`, requireRole('editor'), patchObject);

  r.get(`${B}/objects/:objectId`, requireRole('viewer'), ah(async (req, res) => {
    const o = await dm.read(req.params.boardId, (doc) => objectsMap(doc).get(req.params.objectId));
    if (!o) throw new HttpError(404, 'object not found');
    res.json(objectToJSON(o));
  }));

  r.delete(`${B}/objects/:objectId`, requireRole('editor'), ah(async (req, res) => {
    const ids = await dm.edit(req.params.boardId, (doc) => (objectsMap(doc).has(req.params.objectId) ? deleteObjects(doc, [req.params.objectId], 'api') : null));
    if (!ids) throw new HttpError(404, 'object not found');
    res.json({ ok: true, deleted: ids });
  }));

  // ---- version history ----
  r.get(`${B}/versions`, requireRole('viewer'), ah(async (req, res) => {
    const vs = await Version.find({ boardId: req.params.boardId }, { state: 0 }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ versions: vs.map((v) => ({ id: String(v._id), name: v.name, auto: v.auto, objectCount: v.objectCount, createdAt: v.createdAt, createdByName: v.createdByName })) });
  }));

  r.post(`${B}/versions`, requireRole('editor'), ah(async (req, res) => {
    const { name } = z.object({ name: z.string().max(120).optional() }).parse(req.body || {});
    res.status(201).json(await saveVersion(dm, req.params.boardId, { name, user: req.user }));
  }));

  r.get(`${B}/versions/:versionId/objects`, requireRole('viewer'), ah(async (req, res) => {
    const found = await versionObjects(req.params.versionId, req.params.boardId);
    if (!found) throw new HttpError(404, 'version not found');
    res.json({ objects: found.objects });
  }));

  r.post(`${B}/versions/:versionId/restore`, requireRole('editor'), ah(async (req, res) => {
    const out = await restoreVersion(dm, req.params.boardId, req.params.versionId, req.user);
    if (!out) throw new HttpError(404, 'version not found');
    res.json({ ok: true, ...out });
  }));

  return r;
};

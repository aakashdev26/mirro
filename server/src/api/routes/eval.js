import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { User, Workspace } from '../../db.js';
import { signToken, colorFor } from '../../auth.js';
import { ah } from '../util.js';
import { createBoard } from '../services.js';

// Test hook (enabled with ENABLE_EVAL_HOOKS=true): one board, four users, one per role.
export default (dm) => {
  const r = Router();
  r.post('/eval/session', ah(async (req, res) => {
    const tag = crypto.randomBytes(4).toString('hex');
    const hash = await bcrypt.hash(`eval-${tag}`, 4);
    const mk = (role) => User.create({ email: `eval-${tag}-${role}@mirro.test`, name: `${role[0].toUpperCase()}${role.slice(1)} ${tag.slice(0, 4)}`, passwordHash: hash });
    const [owner, editor, commenter, viewer] = await Promise.all(['owner', 'editor', 'commenter', 'viewer'].map(mk));
    await Promise.all([owner, editor, commenter, viewer].map((u) => User.updateOne({ _id: u._id }, { $set: { color: colorFor(u._id) } })));
    const ws = await Workspace.create({ name: `Eval ${tag}`, ownerId: owner._id, members: [{ userId: owner._id, role: 'owner' }] });
    const board = await createBoard(dm, {
      workspaceId: ws._id, title: `Eval board ${tag}`, userId: owner._id, template: req.body?.template,
      members: [{ userId: editor._id, role: 'editor' }, { userId: commenter._id, role: 'commenter' }, { userId: viewer._id, role: 'viewer' }],
    });
    res.status(201).json({
      board_id: String(board._id),
      owner_token: signToken(owner),
      editor_token: signToken(editor),
      commenter_token: signToken(commenter),
      viewer_token: signToken(viewer),
    });
  }));
  return r;
};

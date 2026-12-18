import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../auth.js';
import { ah, HttpError, requireRole } from '../util.js';
import { newId, setJob, aiJobsMap, undoAiOp, redoAiOp } from '@mirro/shared';
import { enqueueAi } from '../../ai/queue.js';

const KINDS = { cluster: 'editor', diagram: 'editor', summary: 'editor', ideas: 'editor', critique: 'commenter' };
const Params = z.object({
  objectIds: z.array(z.string()).max(2000).optional(),
  prompt: z.string().max(4000).optional(),
  text: z.string().max(20000).optional(),
  x: z.number().optional(), y: z.number().optional(),
}).passthrough();

export default (dm) => {
  const r = Router();
  r.use(requireAuth);
  const B = '/boards/:boardId/ai';

  r.post(`${B}/jobs/:jobId/undo`, requireRole('editor'), ah(async (req, res) => {
    const ok = await dm.edit(req.params.boardId, (doc) => undoAiOp(doc, req.params.jobId, req.user.name, 'ai-undo'));
    if (!ok) throw new HttpError(409, 'nothing to undo for this job');
    res.json({ ok: true });
  }));

  r.post(`${B}/jobs/:jobId/redo`, requireRole('editor'), ah(async (req, res) => {
    const ok = await dm.edit(req.params.boardId, (doc) => redoAiOp(doc, req.params.jobId, req.user.name, 'ai-undo'));
    if (!ok) throw new HttpError(409, 'nothing to redo for this job');
    res.json({ ok: true });
  }));

  r.get(`${B}/jobs/:jobId`, requireRole('viewer'), ah(async (req, res) => {
    const job = await dm.read(req.params.boardId, (doc) => aiJobsMap(doc).get(req.params.jobId));
    if (!job) throw new HttpError(404, 'job not found');
    const { createdData, ...rest } = job;
    res.json(rest);
  }));

  r.post(`${B}/:kind`, ah(async (req, res, next) => {
    const min = KINDS[req.params.kind];
    if (!min) throw new HttpError(404, 'unknown AI action');
    return requireRole(min)(req, res, next);
  }), ah(async (req, res) => {
    const params = Params.parse(req.body || {});
    const { boardId, kind } = req.params;
    const jobId = newId('ai');
    await dm.edit(boardId, (doc) => setJob(doc, jobId, {
      kind, status: 'queued', progress: 0, message: 'Queued',
      requestedBy: { id: req.user.userId, name: req.user.name }, createdAt: Date.now(),
      prompt: params.prompt || params.text?.slice(0, 200) || null,
    }, 'ai'));
    await enqueueAi({ boardId, jobId, kind, params, user: req.user });
    res.status(202).json({ jobId });
  }));

  return r;
};

// AI edits as first-class, collaboratively-undoable operations.
//
// The worker applies an AI result in ONE Yjs transaction that also writes an
// "op record" into doc.getMap('aiJobs'). The record lists what was created and,
// for modified objects, the before/after values of each touched field. Because
// the record lives in the CRDT, every client (and the server) can undo/redo the
// op by applying the inverse as a normal CRDT edit: it syncs to everyone,
// survives reloads, and never clobbers later human edits (a field is only
// reverted if it still holds the value the AI wrote).
import { aiJobsMap, objectsMap, buildObjectYMap, sanitizePatch } from './board.js';

export function setJob(doc, jobId, patch, origin = null) {
  const jobs = aiJobsMap(doc);
  doc.transact(() => {
    const prev = jobs.get(jobId) || {};
    jobs.set(jobId, { ...prev, ...patch, id: jobId, updatedAt: Date.now() });
  }, origin);
}

/**
 * @param result {{ create?: object[], modify?: Record<string, object>, data?: object }}
 */
export function applyAiResult(doc, jobId, result, origin = null) {
  const objs = objectsMap(doc);
  const jobs = aiJobsMap(doc);
  const created = [];
  const createdData = [];
  const modified = {};
  doc.transact(() => {
    for (const o of result.create || []) {
      const data = { ...o, aiOp: jobId };
      objs.set(o.id, buildObjectYMap(o.id, data));
      created.push(o.id);
      createdData.push(objs.get(o.id).toJSON());
    }
    for (const [id, patch] of Object.entries(result.modify || {})) {
      const m = objs.get(id);
      if (!m) continue;
      const clean = sanitizePatch(patch);
      const before = {};
      for (const [k, v] of Object.entries(clean)) {
        before[k] = m.has(k) ? m.get(k) : null;
        m.set(k, v);
      }
      modified[id] = { before, after: clean };
    }
    const prev = jobs.get(jobId) || {};
    jobs.set(jobId, {
      ...prev,
      id: jobId,
      status: 'done',
      progress: 100,
      message: 'Done',
      created,
      createdData,
      modified,
      data: result.data || null,
      finishedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }, origin);
  return { created, modified };
}

export function undoAiOp(doc, jobId, by = null, origin = null) {
  const jobs = aiJobsMap(doc);
  const job = jobs.get(jobId);
  if (!job || job.status !== 'done') return false;
  const objs = objectsMap(doc);
  doc.transact(() => {
    for (const id of job.created || []) objs.delete(id);
    for (const [id, { before, after }] of Object.entries(job.modified || {})) {
      const m = objs.get(id);
      if (!m) continue;
      for (const [k, v] of Object.entries(before)) {
        if (m.get(k) === after[k]) v === null ? m.delete(k) : m.set(k, v);
      }
    }
    jobs.set(jobId, { ...job, status: 'undone', undoneBy: by, updatedAt: Date.now() });
  }, origin);
  return true;
}

export function redoAiOp(doc, jobId, by = null, origin = null) {
  const jobs = aiJobsMap(doc);
  const job = jobs.get(jobId);
  if (!job || job.status !== 'undone') return false;
  const objs = objectsMap(doc);
  doc.transact(() => {
    for (const o of job.createdData || []) if (!objs.has(o.id)) objs.set(o.id, buildObjectYMap(o.id, o));
    for (const [id, { before, after }] of Object.entries(job.modified || {})) {
      const m = objs.get(id);
      if (!m) continue;
      for (const [k, v] of Object.entries(after)) {
        const cur = m.has(k) ? m.get(k) : null;
        if (cur === before[k]) m.set(k, v);
      }
    }
    jobs.set(jobId, { ...job, status: 'done', redoneBy: by, updatedAt: Date.now() });
  }, origin);
  return true;
}

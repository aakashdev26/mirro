// Async AI worker (BullMQ). Each job:
//   1. reports progress into the board's CRDT (aiJobs map) -> every client sees it live
//   2. reads the board from the same DocManager the sync servers use
//   3. asks Claude (or a deterministic fallback) for a structured result
//   4. applies the result as ONE Yjs transaction tagged with the job id, together
//      with an undo record, so the edit syncs to everyone and anyone can undo it.
import { Worker } from 'bullmq';
import { bullConnection } from '../redis.js';
import { QUEUE_NAME } from './queue.js';
import { setJob, applyAiResult, listObjects, newId, boundsOf, objectsMap } from '@mirro/shared';
import { llmEnabled, llmCluster, llmDiagram, llmSummary, llmCritique, llmIdeas } from './llm.js';
import { heuristicCluster, heuristicDiagram, heuristicSummary, heuristicCritique, heuristicIdeas } from './heuristics.js';
import { User } from '../db.js';
import { config } from '../config.js';
import { postComment } from '../api/routes/comments.js';

const ORIGIN = 'ai';

async function withFallback(llmFn, fallbackFn, log) {
  if (llmEnabled()) {
    try {
      return { result: await llmFn(), engine: 'claude' };
    } catch (err) {
      log.warn?.(`[ai] Claude call failed, using fallback: ${err.message}`);
    }
  }
  return { result: fallbackFn(), engine: 'heuristic' };
}

const KIND_STYLE = {
  client: { type: 'rect', fill: '#e0e7ff', stroke: '#3730a3' },
  service: { type: 'rect', fill: '#dbeafe', stroke: '#1e40af' },
  loadbalancer: { type: 'rect', fill: '#ede9fe', stroke: '#5b21b6' },
  database: { type: 'ellipse', fill: '#dcfce7', stroke: '#166534' },
  cache: { type: 'ellipse', fill: '#fef3c7', stroke: '#92400e' },
  storage: { type: 'ellipse', fill: '#ccfbf1', stroke: '#115e59' },
  queue: { type: 'rect', fill: '#fce7f3', stroke: '#9d174d' },
  external: { type: 'rect', fill: '#f3f4f6', stroke: '#374151' },
  step: { type: 'rect', fill: '#e0f2fe', stroke: '#075985' },
  decision: { type: 'ellipse', fill: '#fff7ed', stroke: '#9a3412' },
};

export function layoutClusters(clusters, origin) {
  const create = [], modify = {};
  const GAP = 60;
  let x = origin.x, y = origin.y, rowH = 0, inRow = 0;
  for (const c of clusters) {
    const cellW = Math.max(...c.notes.map((n) => n.w || 200)) + 24;
    const cellH = Math.max(...c.notes.map((n) => n.h || 200)) + 24;
    const cols = Math.min(4, Math.ceil(Math.sqrt(c.notes.length)));
    const rows = Math.ceil(c.notes.length / cols);
    const fw = cols * cellW + 40, fh = rows * cellH + 84;
    if (inRow === 4) { x = origin.x; y += rowH + GAP; rowH = 0; inRow = 0; }
    create.push({ id: newId('o'), type: 'frame', x, y, w: fw, h: fh, text: c.label, fill: '#f8fafc', stroke: '#6366f1' });
    c.notes.forEach((n, i) => { modify[n.id] = { x: x + 20 + (i % cols) * cellW + 12, y: y + 64 + Math.floor(i / cols) * cellH + 12 }; });
    x += fw + GAP; rowH = Math.max(rowH, fh); inRow++;
  }
  return { create, modify };
}

export function layoutDiagram(spec, origin) {
  const ids = new Set(spec.nodes.map((n) => n.id));
  const edges = spec.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const out = new Map(spec.nodes.map((n) => [n.id, []]));
  const indeg = new Map(spec.nodes.map((n) => [n.id, 0]));
  edges.forEach((e) => { out.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1); });
  // longest-path layering on a DAG (Kahn); cycle members fall back to rank 0 + order
  const rank = new Map(spec.nodes.map((n) => [n.id, 0]));
  const q = spec.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const deg = new Map(indeg);
  while (q.length) {
    const u = q.shift();
    for (const v of out.get(u)) {
      rank.set(v, Math.max(rank.get(v), rank.get(u) + 1));
      deg.set(v, deg.get(v) - 1);
      if (deg.get(v) === 0) q.push(v);
    }
  }
  const cols = new Map();
  spec.nodes.forEach((n) => { const r = rank.get(n.id); if (!cols.has(r)) cols.set(r, []); cols.get(r).push(n); });
  const NW = 210, NH = 96, CX = 320, RY = 150;
  const maxRows = Math.max(...[...cols.values()].map((c) => c.length));
  const objId = new Map();
  const create = [];
  const pad = 60;
  const frameId = newId('o');
  const width = cols.size * CX - (CX - NW) + pad * 2;
  const height = maxRows * RY - (RY - NH) + pad * 2 + 40;
  create.push({ id: frameId, type: 'frame', x: origin.x, y: origin.y, w: width, h: height, text: spec.title || 'Diagram', fill: '#ffffff', stroke: '#6366f1' });
  for (const [r, nodes] of cols) {
    const offset = ((maxRows - nodes.length) * RY) / 2;
    nodes.forEach((n, i) => {
      const id = newId('o');
      objId.set(n.id, id);
      const st = KIND_STYLE[n.kind] || KIND_STYLE.service;
      create.push({ id, ...st, x: origin.x + pad + r * CX, y: origin.y + pad + 40 + offset + i * RY, w: NW, h: NH, text: n.label, fontSize: 16 });
    });
  }
  for (const e of edges) create.push({ id: newId('o'), type: 'connector', from: objId.get(e.from), to: objId.get(e.to), text: e.label || '', stroke: '#334155', x: 0, y: 0, w: 0, h: 0 });
  return { create };
}

function placeRightOfBoard(doc, params) {
  if (Number.isFinite(params?.x) && Number.isFinite(params?.y)) return { x: params.x, y: params.y };
  const b = boundsOf(listObjects(doc));
  return { x: b.x + b.w + 200, y: b.y };
}

async function getBotUser() {
  let u = await User.findOne({ email: 'ai@mirro.bot' }).lean();
  if (!u) {
    try { u = (await User.create({ email: 'ai@mirro.bot', name: 'Mirro AI', isBot: true, color: '#6366f1' })).toObject(); }
    catch { u = await User.findOne({ email: 'ai@mirro.bot' }).lean(); }
  }
  return { userId: String(u._id), name: u.name };
}

export async function runAiJob(dm, data, log = console) {
  const { boardId, jobId, kind, params = {} } = data;
  const progress = (pct, message) => dm.edit(boardId, (doc) => setJob(doc, jobId, { status: 'running', progress: pct, message }, ORIGIN));
  await progress(5, 'Starting');
  const objects = await dm.read(boardId, (doc) => listObjects(doc));

  if (kind === 'cluster') {
    const wanted = new Set(params.objectIds || []);
    const notes = objects.filter((o) => (o.type === 'sticky' || o.type === 'text') && (wanted.size ? wanted.has(o.id) : o.type === 'sticky') && o.text?.trim());
    if (notes.length < 2) throw new Error('select at least 2 sticky notes with text');
    await progress(25, `Reading ${notes.length} notes`);
    const { result: clusters, engine } = await withFallback(() => llmCluster(notes), () => heuristicCluster(notes), log);
    // every note exactly once
    const seen = new Set();
    const clean = clusters.map((c) => ({ label: c.label, notes: c.notes.filter((n) => !seen.has(n.id) && seen.add(n.id)) })).filter((c) => c.notes.length);
    const rest = notes.filter((n) => !seen.has(n.id));
    if (rest.length) clean.push({ label: 'Other', notes: rest });
    await progress(75, `Arranging ${clean.length} themes`);
    const b = boundsOf(notes);
    const { create, modify } = layoutClusters(clean, { x: b.x, y: b.y });
    await dm.edit(boardId, (doc) => applyAiResult(doc, jobId, { create, modify, data: { engine, themes: clean.map((c) => ({ label: c.label, count: c.notes.length })) } }, ORIGIN));
    return { themes: clean.length, engine };
  }

  if (kind === 'diagram') {
    const prompt = String(params.prompt || '').trim();
    if (!prompt) throw new Error('describe the diagram to draw');
    await progress(20, 'Designing diagram');
    const { result: spec, engine } = await withFallback(() => llmDiagram(prompt), () => heuristicDiagram(prompt), log);
    await progress(75, `Laying out ${spec.nodes.length} nodes`);
    const origin = await dm.read(boardId, (doc) => placeRightOfBoard(doc, params));
    const { create } = layoutDiagram(spec, origin);
    await dm.edit(boardId, (doc) => applyAiResult(doc, jobId, { create, data: { engine, title: spec.title, nodes: spec.nodes.length, edges: spec.edges.length } }, ORIGIN));
    return { engine };
  }

  if (kind === 'summary') {
    if (!objects.some((o) => o.text)) throw new Error('the board is empty');
    await progress(20, `Reading ${objects.length} objects`);
    const { result: s, engine } = await withFallback(() => llmSummary(objects), () => heuristicSummary(objects), log);
    await progress(80, 'Writing summary');
    const o = await dm.read(boardId, (doc) => placeRightOfBoard(doc, params));
    const items = s.actionItems || [];
    const cols = 3;
    const fh = 380 + Math.ceil(items.length / cols) * 190;
    const create = [
      { id: newId('o'), type: 'frame', x: o.x, y: o.y, w: 760, h: fh, text: s.title || 'Board summary', fill: '#ffffff', stroke: '#6366f1' },
      { id: newId('o'), type: 'text', x: o.x + 30, y: o.y + 60, w: 700, h: 240, fontSize: 18, fill: 'transparent', text: `${s.summary}${s.themes?.length ? `\n\nThemes: ${s.themes.join(' · ')}` : ''}` },
      { id: newId('o'), type: 'text', x: o.x + 30, y: o.y + 310, w: 700, h: 40, fontSize: 22, fill: 'transparent', text: items.length ? 'Action items' : 'No action items found' },
      ...items.map((a, i) => ({ id: newId('o'), type: 'sticky', fill: '#bfdbfe', x: o.x + 30 + (i % cols) * 240, y: o.y + 360 + Math.floor(i / cols) * 190, w: 220, h: 170, fontSize: 15, text: a.owner ? `${a.text}\n— ${a.owner}` : a.text })),
    ];
    await dm.edit(boardId, (doc) => applyAiResult(doc, jobId, { create, data: { engine, summary: s.summary, themes: s.themes, actionItems: items } }, ORIGIN));
    return { engine };
  }

  if (kind === 'critique') {
    if (!objects.some((o) => o.type !== 'connector' && o.text)) throw new Error('nothing to critique yet');
    await progress(20, 'Reviewing the design');
    const { result: comments, engine } = await withFallback(() => llmCritique(objects), () => heuristicCritique(objects), log);
    await progress(80, `Posting ${comments.length} comments`);
    const bot = await getBotUser();
    const live = await dm.read(boardId, (doc) => new Set(objectsMap(doc).keys()));
    for (const c of comments) {
      await postComment(dm, { boardId, objectId: c.objectId && live.has(c.objectId) ? c.objectId : null, text: c.text, author: bot, ai: true, mentions: data.user ? [data.user.userId] : [] });
    }
    await dm.edit(boardId, (doc) => applyAiResult(doc, jobId, { data: { engine, comments: comments.length } }, ORIGIN));
    return { engine };
  }

  if (kind === 'ideas') {
    const text = String(params.text || '').trim();
    if (!text) throw new Error('nothing was transcribed');
    await progress(30, 'Splitting ideas');
    const { result: ideas, engine } = await withFallback(() => llmIdeas(text), () => heuristicIdeas(text), log);
    const o = await dm.read(boardId, (doc) => placeRightOfBoard(doc, params));
    const create = ideas.slice(0, 40).map((t, i) => ({ id: newId('o'), type: 'sticky', x: o.x + (i % 4) * 230, y: o.y + Math.floor(i / 4) * 230, w: 210, h: 210, text: t, fill: '#fef08a' }));
    await dm.edit(boardId, (doc) => applyAiResult(doc, jobId, { create, data: { engine, ideas: create.length } }, ORIGIN));
    return { engine };
  }

  throw new Error(`unknown AI job kind ${kind}`);
}

export function startAiWorker(dm, { concurrency = 4, log = console } = {}) {
  const worker = new Worker(QUEUE_NAME, async (job) => {
    try {
      return await runAiJob(dm, job.data, log);
    } catch (err) {
      const final = job.attemptsMade + 1 >= (job.opts.attempts || 1) || /select|describe|empty|nothing|unknown/.test(err.message);
      await dm.edit(job.data.boardId, (doc) => setJob(doc, job.data.jobId, final
        ? { status: 'failed', progress: 100, message: err.message }
        : { status: 'running', message: `Retrying: ${err.message}` }, ORIGIN)).catch(() => {});
      if (final) return { failed: err.message };
      throw err;
    }
  }, { connection: bullConnection(), concurrency, prefix: config.queuePrefix });
  worker.on('error', (e) => log.error('[ai worker]', e.message));
  return worker;
}

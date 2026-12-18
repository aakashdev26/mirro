import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as Y from 'yjs';
import { startStack, http, yClient, waitFor } from './helpers.js';
import { buildObjectYMap, newId, objectsMap, aiJobsMap } from '@mirro/shared';

let stack, req, s;
beforeAll(async () => {
  stack = await startStack();
  req = http(stack.base);
  s = (await req('/api/eval/session', { method: 'POST' })).body;
});
afterAll(async () => { await stack?.close(); });

const objs = async (token = s.viewer_token, board = s.board_id) => (await req(`/api/boards/${board}/objects`, { token })).body.objects;

describe('M1 auth & permissions (server-side)', () => {
  it('eval session returns exactly the documented keys', () => {
    expect(Object.keys(s).sort()).toEqual(['board_id', 'commenter_token', 'editor_token', 'owner_token', 'viewer_token']);
  });

  it('enforces roles on object writes', async () => {
    const body = { type: 'sticky', x: 1, y: 2, w: 100, h: 100, text: 'x' };
    expect((await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', body })).status).toBe(401);
    expect((await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.viewer_token, body })).status).toBe(403);
    expect((await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.commenter_token, body })).status).toBe(403);
    const ok = await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body });
    expect(ok.status).toBe(201);
    expect(ok.body.id).toBeTruthy();
    expect((await req(`/api/boards/${s.board_id}/objects/${ok.body.id}`, { method: 'PATCH', token: s.commenter_token, body: { x: 5 } })).status).toBe(403);
    const p = await req(`/api/boards/${s.board_id}/objects/${ok.body.id}`, { method: 'PATCH', token: s.owner_token, body: { x: 5, text: 'patched' } });
    expect(p.body.object).toMatchObject({ x: 5, y: 2, text: 'patched', type: 'sticky' });
    for (const t of [s.viewer_token, s.commenter_token]) expect((await req(`/api/boards/${s.board_id}/objects`, { token: t })).status).toBe(200);
  });

  it('accepts freehand ink (path) objects through the API and validates points', async () => {
    const ok = await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'path', x: 10, y: 10, w: 20, h: 20, pw: 20, ph: 20, points: [0, 0, 10, 20, 20, 0], stroke: '#dc2626', strokeWidth: 4 } });
    expect(ok.status).toBe(201);
    const o = (await objs()).find((x) => x.id === ok.body.id);
    expect(o).toMatchObject({ type: 'path', points: [0, 0, 10, 20, 20, 0], strokeWidth: 4, stroke: '#dc2626' });
    const bad = await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'path', points: [1, 'x', 3] } });
    expect((await objs()).find((x) => x.id === bad.body.id).points).toBeUndefined();
  });

  it('outsiders cannot read; share links grant the link role', async () => {
    const reg = await req('/api/auth/register', { method: 'POST', body: { email: `out${Date.now()}@x.io`, name: 'Out Sider', password: 'secret123' } });
    const out = reg.body.token;
    expect((await req(`/api/boards/${s.board_id}/objects`, { token: out })).status).toBe(403);
    expect((await req(`/api/boards/${s.board_id}/share-links`, { method: 'POST', token: s.editor_token, body: { role: 'commenter' } })).status).toBe(403);
    const link = await req(`/api/boards/${s.board_id}/share-links`, { method: 'POST', token: s.owner_token, body: { role: 'commenter' } });
    const acc = await req(`/api/share/${link.body.token}/accept`, { method: 'POST', token: out });
    expect(acc.body.role).toBe('commenter');
    expect((await req(`/api/boards/${s.board_id}/objects`, { token: out })).status).toBe(200);
    expect((await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: out, body: { type: 'rect' } })).status).toBe(403);
  });
});

describe('M3 realtime CRDT sync', () => {
  it('handles a burst of concurrent REST writes from many users without losing any', async () => {
    const tokens = [s.owner_token, s.editor_token];
    const before = (await objs()).length;
    const results = await Promise.all(Array.from({ length: 120 }, (_, i) => req(`/api/boards/${s.board_id}/objects`, {
      method: 'POST', token: tokens[i % 2], body: { type: ['sticky', 'rect', 'ellipse', 'text', 'frame'][i % 5], x: i * 10, y: i, w: 50, h: 50, text: `burst ${i}` },
    })));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(results.map((r) => r.body.id));
    expect(ids.size).toBe(120);
    const after = await objs();
    expect(after.length).toBe(before + 120);
    for (const id of ids) expect(after.some((o) => o.id === id)).toBe(true);
  });

  it('6 websocket clients editing at once converge with no lost edits (+ REST writes go through the same CRDT)', async () => {
    const tokens = [s.owner_token, s.editor_token, s.owner_token, s.editor_token, s.owner_token, s.editor_token];
    const clients = tokens.map((t) => yClient(stack.base, s.board_id, t));
    await Promise.all(clients.map((c) => c.synced));
    // a shared object everyone fights over
    const shared = (await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'sticky', x: 0, y: 0, text: 'shared' } })).body.id;
    await waitFor(() => clients.every((c) => c.objects.has(shared)));
    const created = [];
    await Promise.all(clients.map(async (c, ci) => {
      for (let i = 0; i < 25; i++) {
        const id = newId('t');
        created.push(id);
        c.doc.transact(() => c.objects.set(id, buildObjectYMap(id, { type: 'sticky', x: ci * 300, y: i * 10, text: `c${ci}-${i}` })));
        const m = c.objects.get(shared);
        c.doc.transact(() => { m.set(`f${ci}`, i); m.set('x', ci * 1000 + i); }); // own field + contended field
        if (i % 5 === 0) await new Promise((r) => setTimeout(r, 5));
      }
    }));
    // a REST write lands while browsers are editing
    const viaRest = (await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.owner_token, body: { type: 'rect', x: 9, y: 9, text: 'from REST' } })).body.id;
    await waitFor(() => clients.every((c) => created.every((id) => c.objects.has(id)) && c.objects.has(viaRest)), { timeout: 15000 });
    // identical state everywhere
    const canon = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    const snap = (c) => JSON.stringify([...c.objects.entries()].map(([k, v]) => [k, canon(v.toJSON())]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    await waitFor(() => new Set(clients.map(snap)).size === 1);
    const sharedState = clients[0].objects.get(shared).toJSON();
    for (let ci = 0; ci < 6; ci++) expect(sharedState[`f${ci}`]).toBe(24); // every writer's own field survived
    expect([0, 1, 2, 3, 4, 5].map((ci) => ci * 1000 + 24)).toContain(sharedState.x); // one deterministic LWW winner
    // and the REST view matches what the browsers see
    const rest = await objs();
    expect(rest.length).toBe(clients[0].objects.size);
    clients.forEach((c) => c.destroy());
  });

  it('drops document updates from viewer connections (enforced on the server)', async () => {
    const v = yClient(stack.base, s.board_id, s.viewer_token);
    await v.synced;
    const id = newId('v');
    v.doc.transact(() => v.objects.set(id, buildObjectYMap(id, { type: 'sticky', text: 'sneaky' })));
    await new Promise((r) => setTimeout(r, 400));
    expect((await objs()).some((o) => o.id === id)).toBe(false);
    v.destroy();
  });

  it('merges offline edits on reconnect', async () => {
    const a = yClient(stack.base, s.board_id, s.editor_token);
    const b = yClient(stack.base, s.board_id, s.owner_token);
    await Promise.all([a.synced, b.synced]);
    const target = (await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'sticky', text: 'base' } })).body.id;
    await waitFor(() => a.objects.has(target) && b.objects.has(target));
    a.provider.disconnect();
    const offId = newId('off');
    a.doc.transact(() => { a.objects.set(offId, buildObjectYMap(offId, { type: 'sticky', text: 'written offline' })); a.objects.get(target).set('text', 'offline text'); });
    b.doc.transact(() => b.objects.get(target).set('fill', '#bbf7d0')); // concurrent online edit, other field
    await new Promise((r) => setTimeout(r, 300));
    expect((await objs()).some((o) => o.id === offId)).toBe(false);
    a.provider.connect();
    await waitFor(async () => {
      const list = await objs();
      const t = list.find((o) => o.id === target);
      return list.some((o) => o.id === offId) && t.text === 'offline text' && t.fill === '#bbf7d0';
    });
    await waitFor(() => b.objects.has(offId) && a.objects.get(target).get('fill') === '#bbf7d0');
    a.destroy(); b.destroy();
  });
});

describe('M4 persistence, compaction, history', () => {
  it('compacts updates into a snapshot and reloads identically from Mongo', async () => {
    const { compact } = await import('../server/src/collab/persistence.js');
    const { DocUpdate, DocSnapshot } = await import('../server/src/db.js');
    const before = await objs();
    await stack.dm.flush(s.board_id);
    expect(await DocUpdate.countDocuments({ boardId: s.board_id })).toBeGreaterThan(0);
    const r = await compact(s.board_id);
    expect(r.compacted).toBeGreaterThan(0);
    expect(await DocUpdate.countDocuments({ boardId: s.board_id })).toBe(0);
    expect(await DocSnapshot.countDocuments({ boardId: s.board_id })).toBe(1);
    // evict from memory and reload cold
    const e = stack.dm.docs.get(s.board_id);
    stack.dm.docs.delete(s.board_id);
    e.doc.destroy();
    const after = await objs();
    expect(after.length).toBe(before.length);
    expect(new Set(after.map((o) => o.id))).toEqual(new Set(before.map((o) => o.id)));
  });

  it('restores a version as a CRDT edit that connected clients receive', async () => {
    const board = (await req('/api/eval/session', { method: 'POST' })).body;
    const c = yClient(stack.base, board.board_id, board.editor_token);
    await c.synced;
    const a = (await req(`/api/boards/${board.board_id}/objects`, { method: 'POST', token: board.editor_token, body: { type: 'sticky', text: 'keep me' } })).body.id;
    const v = await req(`/api/boards/${board.board_id}/versions`, { method: 'POST', token: board.editor_token, body: { name: 'v1' } });
    expect(v.status).toBe(201);
    await req(`/api/boards/${board.board_id}/objects/${a}`, { method: 'PATCH', token: board.editor_token, body: { text: 'changed' } });
    const b = (await req(`/api/boards/${board.board_id}/objects`, { method: 'POST', token: board.editor_token, body: { type: 'rect', text: 'added later' } })).body.id;
    expect((await req(`/api/boards/${board.board_id}/versions/${v.body.id}/restore`, { method: 'POST', token: board.viewer_token })).status).toBe(403);
    const r = await req(`/api/boards/${board.board_id}/versions/${v.body.id}/restore`, { method: 'POST', token: board.editor_token });
    expect(r.status).toBe(200);
    const list = await objs(board.viewer_token, board.board_id);
    expect(list.map((o) => o.id)).toEqual([a]);
    expect(list[0].text).toBe('keep me');
    await waitFor(() => !c.objects.has(b) && c.objects.get(a)?.get('text') === 'keep me');
    const versions = (await req(`/api/boards/${board.board_id}/versions`, { token: board.viewer_token })).body.versions;
    expect(versions.some((x) => x.name.startsWith('Before restoring'))).toBe(true);
    c.destroy();
  });

  it('a fresh client loads a 2,000-object board in under 2 seconds', async () => {
    const board = (await req('/api/eval/session', { method: 'POST' })).body;
    const objects = Array.from({ length: 2000 }, (_, i) => ({ type: i % 7 ? 'sticky' : 'rect', x: (i % 45) * 220, y: Math.floor(i / 45) * 220, w: 200, h: 200, text: `Idea number ${i} about latency, caching and onboarding` }));
    expect((await req(`/api/boards/${board.board_id}/objects/bulk`, { method: 'POST', token: board.editor_token, body: { objects } })).status).toBe(201);
    // cold path: evict + compact so the load reads the Mongo snapshot
    const { compact } = await import('../server/src/collab/persistence.js');
    await compact(board.board_id);
    const e = stack.dm.docs.get(board.board_id);
    stack.dm.docs.delete(board.board_id);
    e?.doc.destroy();
    const t0 = performance.now();
    const c = yClient(stack.base, board.board_id, board.viewer_token);
    await c.synced;
    const ms = performance.now() - t0;
    expect(c.objects.size).toBe(2000);
    expect(ms).toBeLessThan(2000);
    console.log(`2,000-object cold load over websocket: ${ms.toFixed(0)}ms`);
    c.destroy();
  });
});

describe('M5 comments, mentions, notifications', () => {
  it('mentions and replies create notifications; viewers cannot comment', async () => {
    const members = (await req(`/api/boards/${s.board_id}/members`, { token: s.viewer_token })).body.members;
    const owner = members.find((m) => m.role === 'owner');
    const target = (await objs())[0].id;
    expect((await req(`/api/boards/${s.board_id}/comments`, { method: 'POST', token: s.viewer_token, body: { text: 'hi' } })).status).toBe(403);
    const c = await req(`/api/boards/${s.board_id}/comments`, { method: 'POST', token: s.commenter_token, body: { objectId: target, text: `Can you check this @${owner.name.split(' ')[0]}?` } });
    expect(c.status).toBe(201);
    expect(c.body.mentions).toContain(owner.id);
    const n = (await req('/api/notifications', { token: s.owner_token })).body;
    expect(n.unread).toBeGreaterThan(0);
    expect(n.notifications[0]).toMatchObject({ type: 'mention', objectId: target });
    await req(`/api/boards/${s.board_id}/comments`, { method: 'POST', token: s.owner_token, body: { parentId: c.body.id, text: 'On it' } });
    const cn = (await req('/api/notifications', { token: s.commenter_token })).body;
    expect(cn.notifications[0].type).toBe('reply');
    const res = await req(`/api/boards/${s.board_id}/comments/${c.body.id}`, { method: 'PATCH', token: s.commenter_token, body: { resolved: true } });
    expect(res.body.resolved).toBe(true);
  });
});

describe('M6 AI facilitator (async, synced, undoable)', () => {
  const runJob = async (board, token, kind, body) => {
    const r = await req(`/api/boards/${board}/ai/${kind}`, { method: 'POST', token, body });
    expect(r.status).toBe(202);
    return waitFor(async () => {
      const j = (await req(`/api/boards/${board}/ai/jobs/${r.body.jobId}`, { token })).body;
      return ['done', 'failed'].includes(j.status) && j;
    }, { timeout: 20000 });
  };

  it('clusters stickies into labelled frames as one CRDT edit; anyone can undo and redo it', async () => {
    const board = (await req('/api/eval/session', { method: 'POST' })).body;
    const texts = ['Login page is slow', 'Slow dashboard loading', 'Search results slow', 'Add dark mode', 'Dark theme for mobile', 'Onboarding emails confusing', 'Welcome email copy unclear', 'Pricing page confusing'];
    const ids = [];
    for (const [i, text] of texts.entries()) ids.push((await req(`/api/boards/${board.board_id}/objects`, { method: 'POST', token: board.editor_token, body: { type: 'sticky', x: i * 30, y: i * 30, text } })).body.id);
    const watcher = yClient(stack.base, board.board_id, board.viewer_token);
    await watcher.synced;
    const before = await objs(board.viewer_token, board.board_id);
    const job = await runJob(board.board_id, board.editor_token, 'cluster', { objectIds: ids });
    expect(job.status).toBe('done');
    const after = await objs(board.viewer_token, board.board_id);
    const frames = after.filter((o) => o.type === 'frame');
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.every((f) => f.text && f.aiOp === job.id)).toBe(true);
    for (const id of ids) {
      const n = after.find((o) => o.id === id);
      expect(frames.some((f) => n.x >= f.x && n.y >= f.y && n.x + n.w <= f.x + f.w && n.y + n.h <= f.y + f.h)).toBe(true);
    }
    await waitFor(() => frames.every((f) => watcher.objects.has(f.id))); // synced live
    // a human edits one note after the AI moved it -> undo must not clobber it
    const kept = ids[0];
    await req(`/api/boards/${board.board_id}/objects/${kept}`, { method: 'PATCH', token: board.owner_token, body: { x: 5555 } });
    // the OWNER (not the requester) undoes the AI op
    expect((await req(`/api/boards/${board.board_id}/ai/jobs/${job.id}/undo`, { method: 'POST', token: board.owner_token })).status).toBe(200);
    const undone = await objs(board.viewer_token, board.board_id);
    expect(undone.some((o) => o.type === 'frame')).toBe(false);
    for (const id of ids.slice(1)) {
      const o = undone.find((x) => x.id === id), b = before.find((x) => x.id === id);
      expect([o.x, o.y]).toEqual([b.x, b.y]);
    }
    expect(undone.find((o) => o.id === kept).x).toBe(5555);
    await waitFor(() => frames.every((f) => !watcher.objects.has(f.id)));
    expect((await req(`/api/boards/${board.board_id}/ai/jobs/${job.id}/redo`, { method: 'POST', token: board.editor_token })).status).toBe(200);
    expect((await objs(board.viewer_token, board.board_id)).filter((o) => o.type === 'frame').length).toBe(frames.length);
    watcher.destroy();
  });

  it('turns text into an editable diagram of shapes + connectors', async () => {
    const board = (await req('/api/eval/session', { method: 'POST' })).body;
    const job = await runJob(board.board_id, board.editor_token, 'diagram', { prompt: 'draw the architecture of a URL shortener' });
    expect(job.status).toBe('done');
    const list = await objs(board.viewer_token, board.board_id);
    const conns = list.filter((o) => o.type === 'connector');
    expect(list.filter((o) => o.type === 'rect' || o.type === 'ellipse').length).toBeGreaterThanOrEqual(5);
    expect(conns.length).toBeGreaterThanOrEqual(4);
    expect(conns.every((c) => list.some((o) => o.id === c.from) && list.some((o) => o.id === c.to))).toBe(true);
  });

  it('summarises the board with action items, and critique leaves AI comments', async () => {
    const board = (await req('/api/eval/session', { method: 'POST', body: { template: 'retro' } })).body;
    await req(`/api/boards/${board.board_id}/objects`, { method: 'POST', token: board.editor_token, body: { type: 'sticky', text: 'We should fix the flaky deploy script (owner: Priya)' } });
    const job = await runJob(board.board_id, board.editor_token, 'summary', {});
    expect(job.status).toBe('done');
    expect(job.data.summary.length).toBeGreaterThan(20);
    expect(job.data.actionItems.length).toBeGreaterThan(0);
    expect((await req(`/api/boards/${board.board_id}/ai/summary`, { method: 'POST', token: board.viewer_token, body: {} })).status).toBe(403);
    const crit = await runJob(board.board_id, board.commenter_token, 'critique', {});
    expect(crit.status).toBe('done');
    const comments = (await req(`/api/boards/${board.board_id}/comments`, { token: board.viewer_token })).body.comments;
    expect(comments.filter((c) => c.ai).length).toBeGreaterThan(0);
  });

  it('aiOps undo/redo is pure CRDT and works on any replica', () => {
    // Unit-level: the same functions run in the browser (Ctrl+Z / panel) and on the server.
    return import('@mirro/shared').then(({ applyAiResult, undoAiOp, redoAiOp, createObject, listObjects }) => {
      const a = new Y.Doc(), b = new Y.Doc();
      const sync = () => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); };
      const n = createObject(a, { type: 'sticky', x: 0, y: 0, text: 'n' });
      applyAiResult(a, 'job1', { create: [{ id: 'f1', type: 'frame', x: 0, y: 0, w: 10, h: 10, text: 'T' }], modify: { [n]: { x: 100 } } });
      sync();
      expect(aiJobsMap(b).get('job1').status).toBe('done');
      undoAiOp(b, 'job1', 'someone else'); // undone on the OTHER replica
      sync();
      expect(objectsMap(a).has('f1')).toBe(false);
      expect(objectsMap(a).get(n).get('x')).toBe(0);
      redoAiOp(a, 'job1');
      sync();
      expect(listObjects(b).length).toBe(2);
    });
  });
});

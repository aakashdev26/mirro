// Bonus: realtime scaled across 2 sync server instances via Redis pub/sub.
// Spawns the real services as separate processes: api, sync#1, sync#2, worker.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { http, yClient, waitFor } from './helpers.js';
import { buildObjectYMap, newId } from '@mirro/shared';

let mongo; const procs = [];
const ports = { api: 4711, sync1: 4712, sync2: 4713, worker: 4714 };
const prefix = `mi-${crypto.randomBytes(3).toString('hex')}`;

function boot(name, mode, port) {
  const p = spawn(process.execPath, ['server/src/main.js'], {
    env: { ...process.env, MODE: mode, PORT: String(port), MONGO_URL: mongo.getUri('mirro_multi'), ENABLE_EVAL_HOOKS: 'true', AI_ENABLED: 'false', ANTHROPIC_API_KEY: '', QUEUE_PREFIX: prefix, INSTANCE_ID: `${name}-${prefix}`, FLUSH_DELAY_MS: '15' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  procs.push(p);
  return waitFor(() => fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok), { timeout: 20000 });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await Promise.all([boot('api', 'api', ports.api), boot('sync1', 'sync', ports.sync1), boot('sync2', 'sync', ports.sync2), boot('worker', 'worker', ports.worker)]);
});
afterAll(async () => { procs.forEach((p) => p.kill('SIGTERM')); await mongo?.stop(); });

describe('multi-instance realtime (Redis pub/sub)', () => {
  it('clients on different sync instances + REST on the api instance converge, presence crosses instances', async () => {
    const req = http(`http://127.0.0.1:${ports.api}`);
    const s = (await req('/api/eval/session', { method: 'POST' })).body;
    const on1 = [s.owner_token, s.editor_token, s.owner_token].map((t) => yClient(`http://127.0.0.1:${ports.sync1}`, s.board_id, t));
    const on2 = [s.editor_token, s.owner_token, s.editor_token].map((t) => yClient(`http://127.0.0.1:${ports.sync2}`, s.board_id, t));
    const all = [...on1, ...on2];
    await Promise.all(all.map((c) => c.synced));

    const ids = [];
    all.forEach((c, ci) => {
      for (let i = 0; i < 20; i++) {
        const id = newId('m');
        ids.push(id);
        c.doc.transact(() => c.objects.set(id, buildObjectYMap(id, { type: 'sticky', x: ci * 250, y: i * 20, text: `${ci}:${i}` })));
      }
    });
    const rest = (await req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'rect', text: 'via api instance' } })).body.id;
    ids.push(rest);
    await waitFor(() => all.every((c) => ids.every((id) => c.objects.has(id))), { timeout: 15000 });
    await waitFor(async () => (await req(`/api/boards/${s.board_id}/objects`, { token: s.viewer_token })).body.objects.length === ids.length);

    // AI edit from the separate worker process reaches clients on both instances
    const job = (await req(`/api/boards/${s.board_id}/ai/diagram`, { method: 'POST', token: s.editor_token, body: { prompt: 'chat app' } })).body.jobId;
    await waitFor(() => all.every((c) => c.doc.getMap('aiJobs').get(job)?.status === 'done'), { timeout: 20000 });
    const created = on2[0].doc.getMap('aiJobs').get(job).created;
    expect(created.length).toBeGreaterThan(3);
    await waitFor(() => all.every((c) => created.every((id) => c.objects.has(id))));

    // presence: a cursor set on instance 1 is visible on instance 2
    on1[0].provider.awareness.setLocalStateField('user', { id: 'u1', name: 'Ada', color: '#f00' });
    on1[0].provider.awareness.setLocalStateField('cursor', { x: 10, y: 20 });
    await waitFor(() => [...on2[0].provider.awareness.getStates().values()].some((st) => st.user?.name === 'Ada' && st.cursor?.x === 10));
    all.forEach((c) => c.destroy());
  });
});

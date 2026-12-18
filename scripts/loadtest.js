// Load / correctness check against any deployment (uses the eval hooks).
//   BASE=https://your-app node scripts/loadtest.js [clients=10] [opsPerClient=40] [restWriters=20]
// Opens N websocket CRDT clients + concurrent REST writers on one board, then verifies
// every client and the REST API converge to the same object set (no lost edits).
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { buildObjectYMap, newId } from '@mirro/shared';

process.setMaxListeners(0);
const BASE = process.env.BASE || 'http://localhost:4000';
const [N = 10, OPS = 40, REST = 20] = process.argv.slice(2).map(Number);
const post = (p, t, b) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(b || {}) }).then((r) => r.json());
const get = (p, t) => fetch(BASE + p, { headers: { authorization: `Bearer ${t}` } }).then((r) => r.json());

const s = await post('/api/eval/session');
console.log(`board ${s.board_id}: ${N} ws clients x ${OPS} ops + ${REST} concurrent REST writes`);
const t0 = performance.now();
const clients = Array.from({ length: N }, (_, i) => {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(BASE.replace(/^http/, 'ws') + '/ws', s.board_id, doc, { params: { token: i % 2 ? s.editor_token : s.owner_token }, WebSocketPolyfill: WebSocket, disableBc: true });
  provider.messageHandlers[100] = () => {};
  return { doc, provider, objects: doc.getMap('objects'), synced: new Promise((r) => provider.once('sync', r)) };
});
await Promise.all(clients.map((c) => c.synced));
console.log(`all clients synced in ${(performance.now() - t0).toFixed(0)}ms`);
const ids = [];
const t1 = performance.now();
await Promise.all([
  ...clients.map(async (c, ci) => {
    for (let k = 0; k < OPS; k++) {
      const id = newId('l');
      ids.push(id);
      c.doc.transact(() => c.objects.set(id, buildObjectYMap(id, { type: 'sticky', x: ci * 250, y: k * 10, text: `c${ci}-${k}` })));
      if (k % 4 === 0) await new Promise((r) => setTimeout(r, 2));
    }
  }),
  ...Array.from({ length: REST }, (_, i) => post(`/api/boards/${s.board_id}/objects`, s.editor_token, { type: 'rect', x: i * 10, y: -500, text: `rest-${i}` }).then((r) => ids.push(r.id))),
]);
const expected = N * OPS + REST;
for (;;) {
  const ok = clients.every((c) => c.objects.size === expected);
  const rest = (await get(`/api/boards/${s.board_id}/objects`, s.viewer_token)).objects.length;
  if (ok && rest === expected) break;
  if (performance.now() - t1 > 30000) { console.error('✗ did not converge', clients.map((c) => c.objects.size), rest); process.exit(1); }
  await new Promise((r) => setTimeout(r, 100));
}
const missing = ids.filter((id) => !clients[0].objects.has(id));
console.log(`✓ converged: ${expected} objects on all ${N} clients and REST in ${(performance.now() - t1).toFixed(0)}ms, missing=${missing.length}`);
clients.forEach((c) => c.provider.destroy());
process.exit(missing.length ? 1 : 0);

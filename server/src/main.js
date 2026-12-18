// One codebase, several services. MODE picks which run in this process:
//   MODE=api     REST API (auth, workspaces, permissions, objects, comments, versions, AI enqueue)
//   MODE=sync    realtime CRDT websocket server (run 2+ of these behind a LB; Redis fans out)
//   MODE=worker  async AI worker (BullMQ)
//   MODE=all     everything in one process (simple single-service deploys)
// Combine with commas, e.g. MODE=api,sync
import http from 'node:http';
import { config } from './config.js';
import { connectMongo } from './db.js';
import { DocManager } from './collab/docManager.js';
import { attachSync } from './collab/syncServer.js';
import { createApp } from './api/app.js';
import { startAiWorker } from './ai/worker.js';
import { closeQueue } from './ai/queue.js';

export async function start(overrides = {}) {
  Object.assign(config, overrides);
  const modes = new Set(config.mode === 'all' ? ['api', 'sync', 'worker'] : config.mode.split(/[,+]/).map((s) => s.trim()));
  await connectMongo();
  const dm = new DocManager({ withAwareness: modes.has('sync') });
  const app = modes.has('api') ? createApp(dm) : (req, res) => {
    if (req.url === '/api/health' || req.url === '/health') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ok: true, instance: config.instanceId, mode: config.mode })); }
    res.statusCode = 404; res.end();
  };
  const server = http.createServer(app);
  let sync;
  if (modes.has('sync')) sync = attachSync(server, dm);
  else server.on('upgrade', (req, socket) => socket.destroy());
  const worker = modes.has('worker') ? startAiWorker(dm) : null;
  if (modes.has('api') || modes.has('sync') || modes.has('worker')) {
    await new Promise((r) => server.listen(config.port, r));
  }
  console.log(`[mirro] ${[...modes].join('+')} on :${server.address()?.port} (instance ${config.instanceId}, eval hooks ${config.enableEvalHooks ? 'ON' : 'off'})`);
  const stop = async () => {
    await worker?.close();
    await closeQueue();
    sync?.wss.clients.forEach((c) => c.terminate());
    await dm.close();
    await new Promise((r) => server.close(r));
  };
  return { server, dm, stop, port: server.address().port };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  start().then(({ stop }) => {
    const bye = async () => { await stop().catch(() => {}); process.exit(0); };
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
  }).catch((e) => { console.error(e); process.exit(1); });
}

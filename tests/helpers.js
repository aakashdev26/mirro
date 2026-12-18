import { MongoMemoryServer } from 'mongodb-memory-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import crypto from 'node:crypto';
import * as decoding from 'lib0/decoding';

/** Boot the full stack (api+sync+worker) in-process against a throwaway MongoDB and the local Redis. */
export async function startStack(overrides = {}) {
  delete process.env.ANTHROPIC_API_KEY; // tests use the deterministic AI fallback
  const mongo = await MongoMemoryServer.create();
  const { start } = await import('../server/src/main.js');
  const { config } = await import('../server/src/config.js');
  const app = await start({
    mongoUrl: mongo.getUri('mirro_test'), port: 0, enableEvalHooks: true, mode: 'all', aiEnabled: false,
    flushDelayMs: 15, queuePrefix: `test-${crypto.randomBytes(4).toString('hex')}`, instanceId: `test-${process.pid}`, ...overrides,
  });
  const base = `http://127.0.0.1:${app.port}`;
  return {
    ...app, base, mongo, config,
    async close() {
      await app.stop();
      const mongoose = (await import('mongoose')).default;
      await mongoose.disconnect();
      const { closeRedis } = await import('../server/src/redis.js');
      await closeRedis();
      await mongo.stop();
    },
  };
}

export const http = (base) => async (path, { method = 'GET', token, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/** A headless Yjs client speaking the same protocol as the browser canvas. */
export function yClient(base, boardId, token, { connect = true } = {}) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(base.replace('http', 'ws') + '/ws', boardId, doc, { params: { token }, WebSocketPolyfill: WebSocket, connect, disableBc: true });
  const events = [];
  provider.messageHandlers[100] = (_e, dec) => events.push(JSON.parse(decoding.readVarString(dec)));
  const synced = new Promise((resolve) => { if (provider.synced) resolve(); provider.once('sync', (s) => s && resolve()); });
  return { doc, provider, synced, events, objects: doc.getMap('objects'), destroy: () => { provider.destroy(); doc.destroy(); } };
}

export const waitFor = async (fn, { timeout = 8000, interval = 30 } = {}) => {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* retry */ }
    if (Date.now() - t0 > timeout) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, interval));
  }
};

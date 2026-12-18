// Realtime sync server: y-websocket wire protocol + server-side role enforcement.
//
//   ws(s)://host/ws/<boardId>?token=<jwt>
//
// - Every connection is authenticated and its role resolved on the server.
// - viewer/commenter connections may READ (sync step 1 -> we answer step 2) and
//   share presence (awareness), but their document updates are dropped here, so a
//   modified client still cannot edit.
// - Roles are re-checked every 20s; revoked users are disconnected (close 4403,
//   which y-websocket treats as "do not reconnect").
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { verifyToken } from '../auth.js';
import { resolveRole } from '../access.js';
import { canEdit } from '@mirro/shared';
import { REMOTE } from './docManager.js';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;
export const MSG_EVENT = 100; // custom: JSON app events (comments, notifications, read-only notice)

const send = (conn, buf) => {
  if (conn.ws.readyState !== 1) return;
  conn.ws.send(buf, (err) => err && conn.ws.close());
};

const eventMessage = (evt) => {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_EVENT);
  encoding.writeVarString(enc, JSON.stringify(evt));
  return encoding.toUint8Array(enc);
};

function hook(e) {
  if (e.hooked) return;
  e.hooked = true;
  e.doc.on('update', (update, origin) => {
    if (!e.conns.size) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    const buf = encoding.toUint8Array(enc);
    for (const c of e.conns) if (c !== origin) send(c, buf);
  });
  e.awareness.on('update', ({ added, updated, removed }, origin) => {
    const changed = added.concat(updated, removed);
    if (origin && origin !== REMOTE && origin.clientIds) {
      for (const id of added.concat(updated)) origin.clientIds.add(id);
      for (const id of removed) origin.clientIds.delete(id);
    }
    if (!e.conns.size) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(e.awareness, changed));
    const buf = encoding.toUint8Array(enc);
    for (const c of e.conns) send(c, buf);
  });
}

export function attachSync(server, dm, { path = '/ws', log = console } = {}) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 2048 }, maxPayload: 32 * 1024 * 1024 });
  const stats = { connections: 0 };

  dm.onEvent((boardId, evt) => {
    const e = dm.docs.get(boardId);
    if (!e?.conns.size) return;
    const buf = eventMessage(evt);
    for (const c of e.conns) send(c, buf);
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(path + '/')) return;
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url).catch((err) => {
      log.error('ws connection error', err);
      ws.close(1011, 'server error');
    }));
  });

  async function onConnection(ws, url) {
    ws.binaryType = 'arraybuffer';
    const boardId = decodeURIComponent(url.pathname.slice(path.length + 1)).split('/')[0];
    const user = verifyToken(url.searchParams.get('token'));
    if (!user) return ws.close(4401, 'unauthorized');
    // Buffer early messages while the doc loads; ws drops events without listeners.
    const early = [];
    ws.on('message', (d) => early.push(d));
    const role = await resolveRole(user.userId, boardId);
    if (!role) return ws.close(4403, 'forbidden');
    const e = await dm.get(boardId);
    hook(e);
    const conn = { ws, user, role, canWrite: canEdit(role), clientIds: new Set(), alive: true };
    e.conns.add(conn);
    stats.connections++;

    ws.removeAllListeners('message');
    ws.on('message', (d) => onMessage(conn, e, d));
    ws.on('pong', () => { conn.alive = true; });
    ws.on('close', () => {
      e.conns.delete(conn);
      stats.connections--;
      e.lastUsed = Date.now();
      clearInterval(conn.timer);
      awarenessProtocol.removeAwarenessStates(e.awareness, [...conn.clientIds], null);
    });
    conn.timer = setInterval(async () => {
      if (!conn.alive) return ws.terminate();
      conn.alive = false;
      try { ws.ping(); } catch {}
      const r = await resolveRole(user.userId, boardId).catch(() => conn.role);
      if (!r) return ws.close(4403, 'access revoked');
      if (r !== conn.role) {
        conn.role = r;
        conn.canWrite = canEdit(r);
        send(conn, eventMessage({ type: 'role', role: r }));
      }
    }, 20000);

    // Handshake: our state vector (client replies with what we lack, e.g. offline edits),
    // then current presence.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, e.doc);
    send(conn, encoding.toUint8Array(enc));
    const states = e.awareness.getStates();
    if (states.size) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(e.awareness, [...states.keys()]));
      send(conn, encoding.toUint8Array(a));
    }
    send(conn, eventMessage({ type: 'role', role }));
    for (const d of early) onMessage(conn, e, d);
  }

  function onMessage(conn, e, data) {
    try {
      const dec = decoding.createDecoder(new Uint8Array(data));
      const type = decoding.readVarUint(dec);
      if (type === MSG_SYNC) {
        const syncType = decoding.readVarUint(dec);
        if (syncType === syncProtocol.messageYjsSyncStep1) {
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, MSG_SYNC);
          syncProtocol.writeSyncStep2(enc, e.doc, decoding.readVarUint8Array(dec));
          send(conn, encoding.toUint8Array(enc));
        } else if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
          const update = decoding.readVarUint8Array(dec);
          if (conn.canWrite) Y.applyUpdate(e.doc, update, conn);
          else if (!conn.warned) { conn.warned = true; send(conn, eventMessage({ type: 'readonly' })); }
        }
      } else if (type === MSG_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(e.awareness, decoding.readVarUint8Array(dec), conn);
      } else if (type === MSG_QUERY_AWARENESS) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_AWARENESS);
        encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(e.awareness, [...e.awareness.getStates().keys()]));
        send(conn, encoding.toUint8Array(enc));
      }
    } catch (err) {
      console.error('bad ws message', err.message);
    }
  }

  return { wss, stats };
}

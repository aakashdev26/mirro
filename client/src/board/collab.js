// One collaboration session per open board:
//   Y.Doc  <-> IndexedDB (offline persistence: edits survive reloads while offline)
//          <-> WebsocketProvider (y-websocket protocol to the sync server; auto-reconnect,
//              state-vector handshake merges offline edits both ways)
//   awareness: cursors, names, colours, selections (ephemeral, never persisted)
//   history  : per-user Y.UndoManager (only this user's LOCAL transactions) + AI ops.
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as decoding from 'lib0/decoding';
import { objectsMap, aiJobsMap, undoAiOp, redoAiOp } from '@mirro/shared';

export const LOCAL = 'local';        // tracked by this user's undo manager
export const AI_UNDO = 'ai-undo';    // inverse of an AI op (not tracked, handled separately)
const MSG_EVENT = 100;

export function createSession({ boardId, token, user }) {
  const doc = new Y.Doc();
  const listeners = new Set();
  const emit = (evt) => listeners.forEach((l) => l(evt));

  const idb = new IndexeddbPersistence(`mirro:${user.id}:${boardId}`, doc);
  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const provider = new WebsocketProvider(wsUrl, boardId, doc, { params: { token }, maxBackoffTime: 4000 });
  provider.messageHandlers[MSG_EVENT] = (_enc, decoder) => {
    try { emit(JSON.parse(decoding.readVarString(decoder))); } catch { /* ignore */ }
  };
  provider.on('status', ({ status }) => emit({ type: 'status', status }));
  provider.on('sync', (synced) => emit({ type: 'synced', synced }));
  provider.on('connection-close', (ev) => { if (ev?.code >= 4400 && ev.code < 4500) emit({ type: 'denied', code: ev.code, reason: ev.reason }); });
  idb.on('synced', () => emit({ type: 'idb' }));

  const awareness = provider.awareness;
  awareness.setLocalStateField('user', { id: user.id, name: user.name, color: user.color });

  // ---- per-user history (Ctrl+Z) ----
  const undo = new Y.UndoManager(objectsMap(doc), { trackedOrigins: new Set([LOCAL]), captureTimeout: 350 });
  const stamp = (e) => e.stackItem.meta.set('at', performance.now());
  undo.on('stack-item-added', stamp);
  undo.on('stack-item-updated', stamp);
  // AI ops requested by me join my history; others can still undo them from the AI panel.
  const myAi = []; // [{ jobId, at }]
  const aiRedo = [];
  const seenDone = new Set();
  aiJobsMap(doc).observe((ev) => {
    ev.keysChanged.forEach((k) => {
      const j = aiJobsMap(doc).get(k);
      if (j?.status === 'done' && j.requestedBy?.id === user.id && !seenDone.has(k) && (j.created?.length || Object.keys(j.modified || {}).length)) {
        seenDone.add(k);
        if (ev.transaction.origin !== AI_UNDO) myAi.push({ jobId: k, at: performance.now() });
      }
    });
  });
  const lastAt = (stack) => stack.length ? stack[stack.length - 1].meta.get('at') || 0 : 0;
  const history = {
    undo() {
      const ai = myAi[myAi.length - 1];
      if (ai && ai.at > lastAt(undo.undoStack) && aiJobsMap(doc).get(ai.jobId)?.status === 'done') {
        myAi.pop();
        undoAiOp(doc, ai.jobId, user.name, AI_UNDO);
        aiRedo.push({ jobId: ai.jobId, at: performance.now() });
        return;
      }
      undo.undo();
    },
    redo() {
      const ai = aiRedo[aiRedo.length - 1];
      if (ai && ai.at > lastAt(undo.redoStack) && aiJobsMap(doc).get(ai.jobId)?.status === 'undone') {
        aiRedo.pop();
        redoAiOp(doc, ai.jobId, user.name, AI_UNDO);
        myAi.push({ jobId: ai.jobId, at: performance.now() });
        return;
      }
      undo.redo();
    },
    canUndo: () => undo.undoStack.length > 0 || myAi.length > 0,
    canRedo: () => undo.redoStack.length > 0 || aiRedo.length > 0,
    stopCapturing: () => undo.stopCapturing(),
  };

  return {
    doc, provider, awareness, idb, undo, history,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    transact(fn) { doc.transact(fn, LOCAL); },
    destroy() {
      listeners.clear();
      undo.destroy();
      provider.destroy();
      idb.destroy();
      doc.destroy();
    },
  };
}

// DocManager: the one place a process holds live board documents.
//
// Used by every service that edits boards (sync servers, the REST API, the AI
// worker), so they all speak the same protocol:
//
//   local edit -> doc 'update' event -> batch (FLUSH_DELAY_MS)
//              -> INSERT merged update into Mongo (durable first)
//              -> PUBLISH on Redis channel mirro:board:<id>
//   other processes receive -> Y.applyUpdate(origin=REMOTE) -> their WS clients
//
// "Commit, then publish" + "subscribe, then load" closes the gap where a freshly
// loading process could miss an update: either the update was committed before
// our load (we read it from Mongo) or it is published after we subscribed (we
// receive it). Applying an update twice is a no-op in Yjs.
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { DocUpdate } from '../db.js';
import { getPub, getSub } from '../redis.js';
import { config } from '../config.js';
import { loadState, compact } from './persistence.js';

export const REMOTE = Symbol('remote');
const KIND_UPDATE = 0;
const KIND_AWARENESS = 1;
const KIND_EVENT = 2;
const PREFIX = 'mirro:board:';

export class DocManager {
  constructor({ instanceId = config.instanceId, withAwareness = false, log = console } = {}) {
    this.instanceId = instanceId;
    this.withAwareness = withAwareness;
    this.log = log;
    this.docs = new Map();
    this.loading = new Map();
    this.eventHandlers = new Set();
    this.pub = getPub();
    this.sub = getSub();
    this._onMessage = this._onMessage.bind(this);
    this.sub.on('messageBuffer', this._onMessage);
    let wasReady = false;
    this.sub.on('ready', () => {
      if (wasReady) this.resyncAll().catch((e) => log.error('resync failed', e));
      wasReady = true;
    });
    this.gcTimer = setInterval(() => this.gc(), 5000);
    this.gcTimer.unref?.();
  }

  onEvent(fn) { this.eventHandlers.add(fn); return () => this.eventHandlers.delete(fn); }

  /** Get (loading if needed) the live entry for a board. */
  async get(boardId) {
    const e = this.docs.get(boardId);
    if (e && e.ready) { e.lastUsed = Date.now(); return e; }
    if (!this.loading.has(boardId)) {
      const p = this._load(boardId).finally(() => this.loading.delete(boardId));
      this.loading.set(boardId, p);
    }
    return this.loading.get(boardId);
  }

  async _load(boardId) {
    const doc = new Y.Doc({ gc: true });
    const e = {
      boardId, doc, awareness: null, conns: new Set(), refs: 0, lastUsed: Date.now(),
      pending: [], timer: null, flushChain: Promise.resolve(), flushes: 0, ready: false, buffer: [],
    };
    this.docs.set(boardId, e); // so Redis messages during load get buffered
    try {
      await this.sub.subscribe(PREFIX + boardId);
      const { state, updateCount } = await loadState(boardId);
      if (state) Y.applyUpdate(doc, state, REMOTE);
      for (const u of e.buffer) Y.applyUpdate(doc, u, REMOTE);
      e.buffer = [];
      if (updateCount > config.compactEvery) compact(boardId).catch((err) => this.log.error('compact', err));
    } catch (err) {
      this.docs.delete(boardId);
      throw err;
    }
    doc.on('update', (u, origin) => { if (origin !== REMOTE) this._enqueue(e, u); });
    if (this.withAwareness) {
      e.awareness = new awarenessProtocol.Awareness(doc);
      e.awareness.setLocalState(null);
      e.awareness.on('update', ({ added, updated, removed }, origin) => {
        if (origin === REMOTE) return;
        const changed = added.concat(updated, removed);
        if (changed.length) this._publish(boardId, KIND_AWARENESS, awarenessProtocol.encodeAwarenessUpdate(e.awareness, changed));
      });
    }
    e.ready = true;
    return e;
  }

  _enqueue(e, u) {
    e.pending.push(u);
    if (!e.timer) e.timer = setTimeout(() => this.flush(e.boardId), config.flushDelayMs);
  }

  /** Persist + publish everything pending for this board. Resolves when durable. */
  flush(boardId) {
    const e = this.docs.get(boardId);
    if (!e) return Promise.resolve();
    clearTimeout(e.timer);
    e.timer = null;
    e.flushChain = e.flushChain.then(async () => {
      if (!e.pending.length) return;
      const batch = e.pending;
      e.pending = [];
      const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);
      try {
        await DocUpdate.create({ boardId, update: Buffer.from(merged), by: this.instanceId });
      } catch (err) {
        this.log.error('persist failed, will retry', err.message);
        e.pending = batch.concat(e.pending);
        if (!e.timer) e.timer = setTimeout(() => this.flush(boardId), 1000);
        return;
      }
      await this._publish(boardId, KIND_UPDATE, merged);
      if (++e.flushes % config.compactEvery === 0) compact(boardId).catch((err) => this.log.error('compact', err));
    }).catch((err) => this.log.error('flush', err));
    return e.flushChain;
  }

  /** Run a synchronous edit against a board and wait until it is durable + published. */
  async edit(boardId, fn) {
    const e = await this.get(boardId);
    e.refs++;
    let out;
    try { out = fn(e.doc, e); } finally { e.refs--; e.lastUsed = Date.now(); }
    await this.flush(boardId);
    return out;
  }

  async read(boardId, fn) {
    const e = await this.get(boardId);
    return fn(e.doc, e);
  }

  /** App-level events (comments changed, notifications...) fanned out to all instances. */
  async publishEvent(boardId, event) {
    for (const h of this.eventHandlers) h(boardId, event);
    await this._publish(boardId, KIND_EVENT, new TextEncoder().encode(JSON.stringify(event)));
  }

  _publish(boardId, kind, payload) {
    const enc = encoding.createEncoder();
    encoding.writeVarString(enc, this.instanceId);
    encoding.writeVarUint(enc, kind);
    encoding.writeVarUint8Array(enc, payload);
    // Never throw: data is already durable in Mongo; peers re-merge from Mongo after a Redis reconnect.
    return this.pub.publish(PREFIX + boardId, Buffer.from(encoding.toUint8Array(enc))).catch((err) => this.log.error('redis publish failed', err.message));
  }

  _onMessage(channelBuf, msg) {
    const channel = channelBuf.toString();
    if (!channel.startsWith(PREFIX)) return;
    const boardId = channel.slice(PREFIX.length);
    let from, kind, payload;
    try {
      const dec = decoding.createDecoder(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength));
      from = decoding.readVarString(dec);
      kind = decoding.readVarUint(dec);
      payload = decoding.readVarUint8Array(dec);
    } catch { return; }
    if (from === this.instanceId) return;
    if (kind === KIND_EVENT) {
      let evt;
      try { evt = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
      for (const h of this.eventHandlers) h(boardId, evt);
      return;
    }
    const e = this.docs.get(boardId);
    if (!e) return;
    if (kind === KIND_UPDATE) {
      if (!e.ready) e.buffer.push(payload);
      else Y.applyUpdate(e.doc, payload, REMOTE);
    } else if (kind === KIND_AWARENESS && e.awareness && e.ready) {
      awarenessProtocol.applyAwarenessUpdate(e.awareness, payload, REMOTE);
    }
  }

  /** After a Redis reconnect we may have missed messages: re-merge from Mongo. */
  async resyncAll() {
    for (const e of this.docs.values()) {
      const { state } = await loadState(e.boardId);
      if (state) Y.applyUpdate(e.doc, state, REMOTE);
    }
  }

  gc() {
    const now = Date.now();
    for (const e of this.docs.values()) {
      if (!e.ready || e.conns.size || e.refs || now - e.lastUsed < config.docIdleMs) continue;
      if (e.pending.length) { this.flush(e.boardId); continue; }
      this.docs.delete(e.boardId);
      this.sub.unsubscribe(PREFIX + e.boardId).catch(() => {});
      e.awareness?.destroy();
      e.doc.destroy();
    }
  }

  async close() {
    clearInterval(this.gcTimer);
    await Promise.all([...this.docs.keys()].map((id) => this.flush(id)));
    this.sub.off('messageBuffer', this._onMessage);
  }
}

// Shared CRDT document model for Mirro boards.
//
// Every board is one Y.Doc:
//   doc.getMap('objects') : Y.Map<objectId, Y.Map<field, value>>
//   doc.getMap('aiJobs')  : Y.Map<jobId, plain JSON job record>
//   doc.getMap('meta')    : Y.Map with board-level settings
//
// Each object is its OWN nested Y.Map, so concurrent edits to different fields of
// the same object (A moves a sticky while B edits its text) both survive. Two
// concurrent writes to the SAME field converge deterministically (Yjs orders
// concurrent map entries by client id), so all replicas pick the same winner.
import * as Y from 'yjs';

export const OBJECT_TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame', 'path'];
export const PEN_COLORS = ['#0f172a', '#dc2626', '#2563eb', '#16a34a', '#ea580c', '#9333ea'];
export const PEN_WIDTHS = [2, 4, 8];
const MAX_POINTS = 20000; // numbers (x,y pairs) per ink stroke
export const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
export const roleRank = (r) => ROLES.indexOf(r);
export const canEdit = (r) => roleRank(r) >= 2;
export const canComment = (r) => roleRank(r) >= 1;
export const isOwner = (r) => r === 'owner';

export const STICKY_COLORS = ['#fef08a', '#fbcfe8', '#bbf7d0', '#bfdbfe', '#fed7aa', '#ddd6fe'];

export const DEFAULTS = {
  sticky: { w: 200, h: 200, fill: '#fef08a', text: '', fontSize: 18 },
  rect: { w: 180, h: 100, fill: '#dbeafe', stroke: '#1e3a8a', text: '', fontSize: 16 },
  ellipse: { w: 160, h: 110, fill: '#dcfce7', stroke: '#14532d', text: '', fontSize: 16 },
  text: { w: 240, h: 40, fill: 'transparent', text: 'Text', fontSize: 22 },
  connector: { w: 0, h: 0, stroke: '#334155', text: '', fontSize: 14 },
  frame: { w: 600, h: 400, fill: '#f8fafc', stroke: '#94a3b8', text: 'Frame', fontSize: 18 },
  // freehand ink: `points` = flat [x0,y0,x1,y1..] relative to (x,y), drawn at natural size pw x ph
  // and scaled to w x h, so resizing a stroke is just a w/h edit.
  path: { w: 1, h: 1, stroke: '#0f172a', strokeWidth: 3, fill: 'transparent' },
};

// Fields a client/API may write. Anything else is dropped.
const NUM_FIELDS = new Set(['x', 'y', 'w', 'h', 'z', 'fontSize', 'rotation', 'pw', 'ph', 'strokeWidth']);
const STR_FIELDS = new Set(['type', 'text', 'fill', 'stroke', 'from', 'to', 'aiOp', 'createdBy', 'arrow', 'label']);
const MAX_TEXT = 20000;

export function sanitizePatch(patch, { allowType = false } = {}) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id') continue;
    if (k === 'type' && !allowType) continue;
    if (NUM_FIELDS.has(k)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = Math.max(-1e7, Math.min(1e7, n));
    } else if (STR_FIELDS.has(k)) {
      if (v === null) out[k] = null;
      else if (typeof v === 'string' || typeof v === 'number') out[k] = String(v).slice(0, MAX_TEXT);
    } else if (k === 'locked') {
      out[k] = !!v;
    } else if (k === 'points') {
      if (Array.isArray(v) && v.length >= 2 && v.length <= MAX_POINTS && v.length % 2 === 0 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        out.points = v.map((n) => Math.round(n * 10) / 10);
      }
    }
  }
  if (out.type !== undefined && !OBJECT_TYPES.includes(out.type)) delete out.type;
  if (out.w !== undefined) out.w = Math.max(0, out.w);
  if (out.h !== undefined) out.h = Math.max(0, out.h);
  if (out.strokeWidth !== undefined) out.strokeWidth = Math.min(64, Math.max(0.5, out.strokeWidth));
  return out;
}

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export function newId(prefix = '') {
  let s = prefix;
  const bytes = new Uint8Array(14);
  (globalThis.crypto || {}).getRandomValues
    ? globalThis.crypto.getRandomValues(bytes)
    : bytes.forEach((_, i) => (bytes[i] = Math.floor(Math.random() * 256)));
  for (const b of bytes) s += ALPHABET[b % 36];
  return s;
}

export const objectsMap = (doc) => doc.getMap('objects');
export const aiJobsMap = (doc) => doc.getMap('aiJobs');
export const metaMap = (doc) => doc.getMap('meta');

// z values are timestamps + jitter: monotonic per writer, convergent across writers,
// no read-modify-write of a shared counter (which would conflict).
let zSeq = 0;
export const nextZ = () => Date.now() + (zSeq++ % 1000) / 1000;

/** Build a Y.Map for an object (not yet attached). */
export function buildObjectYMap(id, data) {
  const type = OBJECT_TYPES.includes(data.type) ? data.type : 'sticky';
  const clean = sanitizePatch({ x: 0, y: 0, ...DEFAULTS[type], ...data, type }, { allowType: true });
  // frames always render beneath content
  if (clean.z === undefined) clean.z = type === 'frame' ? nextZ() - 1e12 : nextZ();
  // NB: a Y.Map that is not yet attached to a doc returns undefined from get(),
  // so all defaults are resolved on the plain object above.
  const m = new Y.Map();
  m.set('id', id);
  for (const [k, v] of Object.entries(clean)) m.set(k, v);
  return m;
}

/** Create an object. Must be called inside or outside a transaction; returns id. */
export function createObject(doc, data, origin = null, id = data.id || newId('o')) {
  doc.transact(() => {
    objectsMap(doc).set(id, buildObjectYMap(id, data));
  }, origin);
  return id;
}

export function updateObject(doc, id, patch, origin = null) {
  const m = objectsMap(doc).get(id);
  if (!m) return false;
  const clean = sanitizePatch(patch);
  doc.transact(() => {
    for (const [k, v] of Object.entries(clean)) {
      if (m.get(k) !== v) m.set(k, v);
    }
  }, origin);
  return true;
}

/** Delete objects and any connectors attached to them. */
export function deleteObjects(doc, ids, origin = null) {
  const objs = objectsMap(doc);
  const set = new Set(ids);
  doc.transact(() => {
    objs.forEach((m, id) => {
      if (m.get('type') === 'connector' && (set.has(m.get('from')) || set.has(m.get('to')))) set.add(id);
    });
    for (const id of set) objs.delete(id);
  }, origin);
  return [...set];
}

export function objectToJSON(m) {
  const o = m.toJSON();
  if (o.text === undefined) o.text = '';
  return o;
}

export function listObjects(doc) {
  const out = [];
  objectsMap(doc).forEach((m) => out.push(objectToJSON(m)));
  return out;
}

export function boundsOf(objs) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const o of objs) {
    if (o.type === 'connector') continue;
    minX = Math.min(minX, o.x);
    minY = Math.min(minY, o.y);
    maxX = Math.max(maxX, o.x + o.w);
    maxY = Math.max(maxY, o.y + o.h);
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Make the live doc's objects equal `target` (array of plain objects) as a normal
 * CRDT edit: deletes extras, creates missing, sets only differing fields. Used for
 * version restore so connected clients merge it like any other change.
 */
export function applyObjectState(doc, target, origin = null) {
  const objs = objectsMap(doc);
  const byId = new Map(target.map((o) => [o.id, o]));
  let changed = 0;
  doc.transact(() => {
    for (const id of [...objs.keys()]) if (!byId.has(id)) { objs.delete(id); changed++; }
    for (const [id, o] of byId) {
      const m = objs.get(id);
      if (!m) { objs.set(id, buildObjectYMap(id, o)); changed++; continue; }
      for (const [k, v] of Object.entries(o)) if (k !== 'id' && m.get(k) !== v) { m.set(k, v); changed++; }
      for (const k of [...m.keys()]) if (k !== 'id' && !(k in o)) { m.delete(k); changed++; }
    }
  }, origin);
  return changed;
}

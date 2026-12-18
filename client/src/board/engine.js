// CanvasEngine: infinite canvas (pan/zoom), tools, selection, move/resize,
// connectors, keyboard shortcuts, live cursors. Rendering is Canvas2D with
// viewport culling + text level-of-detail and only re-renders when dirty.
// Drag edits are coalesced to one CRDT transaction per animation frame.
import { createObject, deleteObjects, objectsMap, newId, nextZ, DEFAULTS, PEN_COLORS } from '@mirro/shared';
import { drawObject, objectBBox, connectorPoints, inkHit, drawInk } from './render.js';
import { LOCAL } from './collab.js';

const HANDLE = 9;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
const TOOL_KEYS = { v: 'select', h: 'hand', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', c: 'connector', f: 'frame', p: 'pencil', e: 'eraser' };
const ERASER_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3Ccircle cx='10' cy='10' r='8' fill='white' stroke='%23334155' stroke-width='1.5'/%3E%3C/svg%3E") 10 10, crosshair`;

/** Ramer-Douglas-Peucker on a flat [x,y,...] array. */
function simplify(pts, eps) {
  const n = pts.length / 2;
  if (n <= 2) return pts;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i * 2] - dx * pts[i * 2 + 1] + bx * ay - by * ax) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}
const inter = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const contains = (outer, o) => o.x >= outer.x && o.y >= outer.y && o.x + o.w <= outer.x + outer.w && o.y + o.h <= outer.y + outer.h;
const norm = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export class CanvasEngine {
  constructor({ canvas, container, session, store, me, cb }) {
    Object.assign(this, { canvas, container, session, store, me, cb });
    this.doc = session.doc;
    this.ctx = canvas.getContext('2d');
    this.cam = { x: -100, y: -100, zoom: 1 };
    this.tool = 'select';
    this.selection = new Set();
    this.readOnly = true;
    this.editingId = null;
    this.commentCounts = new Map();
    this.drag = null;
    this.pointers = new Map();
    this.spaceDown = false;
    this.clipboard = null;
    this.lastCursorSent = 0;
    this.stats = { frameMs: 0 };
    this.penColor = PEN_COLORS[0];
    this.penWidth = 4;
    this.bus = new Map(); // engine events -> React subscribers (camera, selectionData, tool)

    this._raf = 0;
    this.unsubs = [
      store.onChange((touched) => {
        let selGone = false;
        for (const id of this.selection) if (!store.get(id)) { this.selection.delete(id); selGone = true; }
        if (selGone) this.emitSelection();
        else if ([...touched].some((id) => this.selection.has(id))) this.emit('selectionData');
        this.requestRender();
      }),
    ];
    const onAw = () => this.requestRender();
    session.awareness.on('change', onAw);
    this.unsubs.push(() => session.awareness.off('change', onAw));

    this.bind();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
  }

  // ---------- tiny event bus (keeps React re-renders scoped) ----------
  subscribe(evt, fn) {
    if (!this.bus.has(evt)) this.bus.set(evt, new Set());
    this.bus.get(evt).add(fn);
    return () => this.bus.get(evt).delete(fn);
  }
  emit(evt, data) { this.bus.get(evt)?.forEach((fn) => fn(data)); }

  // ---------- coordinates ----------
  toWorld(sx, sy) { return { x: sx / this.cam.zoom + this.cam.x, y: sy / this.cam.zoom + this.cam.y }; }
  toScreen(x, y) { return { x: (x - this.cam.x) * this.cam.zoom, y: (y - this.cam.y) * this.cam.zoom }; }
  eventPoint(e) {
    const r = this.canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }
  viewportWorld() {
    const { width, height } = this.size;
    return { x: this.cam.x, y: this.cam.y, w: width / this.cam.zoom, h: height / this.cam.zoom };
  }
  viewCenter() { const v = this.viewportWorld(); return { x: v.x + v.w / 2, y: v.y + v.h / 2 }; }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.size = { width: w, height: h, dpr };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.requestRender(true);
  }

  setCamera(cam) {
    this.cam = { ...this.cam, ...cam };
    this.cam.zoom = Math.min(8, Math.max(0.04, this.cam.zoom));
    this.requestRender(true);
  }
  zoomAt(factor, sx, sy) {
    const before = this.toWorld(sx, sy);
    const zoom = Math.min(8, Math.max(0.04, this.cam.zoom * factor));
    this.setCamera({ zoom, x: before.x - sx / zoom, y: before.y - sy / zoom });
  }
  zoomBy(f) { this.zoomAt(f, this.size.width / 2, this.size.height / 2); }
  fitTo(objs) {
    const list = (objs || this.store.all()).filter((o) => o.type !== 'connector');
    if (!list.length) return this.setCamera({ x: -this.size.width / 2, y: -this.size.height / 2, zoom: 1 });
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const o of list) { const b = objectBBox(o); x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h); }
    const pad = 80;
    const zoom = Math.min(2, Math.max(0.04, Math.min(this.size.width / (x2 - x1 + pad * 2), this.size.height / (y2 - y1 + pad * 2))));
    this.setCamera({ zoom, x: (x1 + x2) / 2 - this.size.width / 2 / zoom, y: (y1 + y2) / 2 - this.size.height / 2 / zoom });
  }
  centerOn(x, y) { this.setCamera({ x: x - this.size.width / 2 / this.cam.zoom, y: y - this.size.height / 2 / this.cam.zoom }); }

  // ---------- state ----------
  setTool(t) {
    if (this.readOnly && !['select', 'hand'].includes(t)) return;
    this.tool = t;
    this.canvas.style.cursor = t === 'hand' ? 'grab' : t === 'select' ? 'default' : t === 'eraser' ? ERASER_CURSOR : 'crosshair';
    if (t === 'pencil' || t === 'eraser') { this.selection.clear(); this.emitSelection(); }
    this.cb.onTool?.(t);
    this.emit('tool', t);
  }
  setPen({ color, width }) {
    if (color) this.penColor = color;
    if (width) this.penWidth = width;
    this.emit('pen');
  }
  setReadOnly(ro) {
    this.readOnly = ro;
    if (ro && !['select', 'hand'].includes(this.tool)) this.setTool('select');
    this.requestRender();
  }
  select(ids, { add = false } = {}) {
    if (!add) this.selection.clear();
    for (const id of ids) if (this.store.get(id)) this.selection.add(id);
    this.emitSelection();
  }
  emitSelection() {
    this.cb.onSelection?.([...this.selection]);
    this.session.awareness.setLocalStateField('selection', [...this.selection].slice(0, 200));
    this.requestRender();
  }
  setEditing(id) { this.editingId = id; this.requestRender(); }
  setCommentCounts(m) { this.commentCounts = m; this.requestRender(); }

  // ---------- edits (all LOCAL -> this user's undo stack) ----------
  tx(fn) { this.doc.transact(fn, LOCAL); }
  setFields(id, patch) {
    const m = objectsMap(this.doc).get(id);
    if (!m) return;
    for (const [k, v] of Object.entries(patch)) if (m.get(k) !== v) m.set(k, v);
  }
  updateSelected(patch) {
    if (this.readOnly) return;
    this.tx(() => { for (const id of this.selection) this.setFields(id, patch); });
  }
  create(data) {
    if (this.readOnly) return null;
    let id;
    this.tx(() => { id = createObject(this.doc, { ...data, createdBy: this.me.id }, LOCAL); });
    return id;
  }
  deleteSelection() {
    if (this.readOnly || !this.selection.size) return;
    this.tx(() => deleteObjects(this.doc, [...this.selection], LOCAL));
    this.selection.clear();
    this.emitSelection();
  }
  bringToFront() { this.tx(() => [...this.selection].forEach((id) => this.store.get(id)?.type !== 'frame' && this.setFields(id, { z: nextZ() }))); }
  sendToBack() {
    const minZ = Math.min(...this.store.all().filter((o) => o.type !== 'frame').map((o) => o.z));
    this.tx(() => [...this.selection].forEach((id, i) => this.store.get(id)?.type !== 'frame' && this.setFields(id, { z: minZ - 1 - i })));
  }
  copy() { this.clipboard = [...this.selection].map((id) => this.store.get(id)).filter(Boolean).map((o) => ({ ...o })); }
  paste(offset = 30) {
    if (this.readOnly || !this.clipboard?.length) return;
    const idMap = new Map(this.clipboard.map((o) => [o.id, newId('o')]));
    const out = [];
    this.tx(() => {
      for (const o of this.clipboard) {
        if (o.type === 'connector' && (o.from && !idMap.has(o.from) || o.to && !idMap.has(o.to))) continue;
        const n = { ...o, id: idMap.get(o.id), x: o.x + offset, y: o.y + offset, z: undefined, aiOp: undefined, from: o.from ? idMap.get(o.from) : undefined, to: o.to ? idMap.get(o.to) : undefined };
        Object.keys(n).forEach((k) => n[k] === undefined && delete n[k]);
        createObject(this.doc, n, LOCAL, n.id);
        out.push(n.id);
      }
    });
    this.clipboard = this.clipboard.map((o) => ({ ...o, x: o.x + offset, y: o.y + offset }));
    this.select(out);
  }
  duplicate() { const keep = this.clipboard; this.copy(); this.paste(24); this.clipboard = keep; }

  // ---------- hit testing ----------
  hit(p, { skipConnectors = false, skipFrames = false, exclude } = {}) {
    const list = this.store.all();
    const tol = 6 / this.cam.zoom;
    const get = (id) => this.store.get(id);
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      if (o.id === exclude || o.type === 'frame') continue;
      if (o.type === 'connector') {
        if (skipConnectors) continue;
        const [a, b] = connectorPoints(o, get);
        if (distToSeg(p, a, b) < tol) return o;
      } else if (o.type === 'path') {
        if (inkHit(o, p, tol)) return o;
      } else if (p.x >= o.x - tol && p.x <= o.x + o.w + tol && p.y >= o.y - tol && p.y <= o.y + o.h + tol) return o;
    }
    if (skipFrames) return null;
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      if (o.type === 'frame' && o.id !== exclude && p.x >= o.x && p.x <= o.x + o.w && p.y >= o.y - 30 && p.y <= o.y + o.h) return o;
    }
    return null;
  }
  handleAt(p) {
    if (this.readOnly || this.selection.size !== 1) return null;
    const o = this.store.get([...this.selection][0]);
    if (!o || o.type === 'connector') return null;
    const r = HANDLE / this.cam.zoom;
    for (const [h, q] of Object.entries(this.handlePoints(o))) if (Math.abs(p.x - q.x) <= r && Math.abs(p.y - q.y) <= r) return { h, o };
    return null;
  }
  handlePoints(o) {
    const { x, y, w, h } = o;
    return { nw: { x, y }, n: { x: x + w / 2, y }, ne: { x: x + w, y }, e: { x: x + w, y: y + h / 2 }, se: { x: x + w, y: y + h }, s: { x: x + w / 2, y: y + h }, sw: { x, y: y + h }, w: { x, y: y + h / 2 } };
  }

  // ---------- input ----------
  bind() {
    const c = this.canvas;
    this.listen(c, 'pointerdown', (e) => this.onDown(e));
    this.listen(window, 'pointermove', (e) => this.onMove(e));
    this.listen(window, 'pointerup', (e) => this.onUp(e));
    this.listen(window, 'pointercancel', (e) => this.onUp(e));
    this.listen(c, 'wheel', (e) => this.onWheel(e), { passive: false });
    this.listen(c, 'dblclick', (e) => this.onDbl(e));
    this.listen(c, 'contextmenu', (e) => e.preventDefault());
    this.listen(window, 'keydown', (e) => this.onKey(e));
    this.listen(window, 'keyup', (e) => { if (e.code === 'Space') { this.spaceDown = false; this.setTool(this.tool); } });
    this.listen(c, 'pointerleave', () => this.session.awareness.setLocalStateField('cursor', null));
  }
  listen(t, ev, fn, opts) { t.addEventListener(ev, fn, opts); this.unsubs.push(() => t.removeEventListener(ev, fn, opts)); }

  onDown(e) {
    this.container.focus?.();
    const { sx, sy } = this.eventPoint(e);
    this.pointers.set(e.pointerId, { sx, sy });
    if (this.pointers.size === 2) { // pinch
      const [a, b] = [...this.pointers.values()];
      this.drag = { kind: 'pinch', d0: Math.hypot(a.sx - b.sx, a.sy - b.sy), zoom0: this.cam.zoom, mid: { sx: (a.sx + b.sx) / 2, sy: (a.sy + b.sy) / 2 } };
      return;
    }
    const p = this.toWorld(sx, sy);
    this.cb.onCanvasPointer?.();
    if (e.button === 1 || e.button === 2 || this.spaceDown || this.tool === 'hand') {
      this.drag = { kind: 'pan', sx, sy, cam0: { ...this.cam } };
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (this.tool === 'select' || this.readOnly) {
      const hh = this.handleAt(p);
      if (hh) { this.drag = { kind: 'resize', h: hh.h, id: hh.o.id, orig: { ...hh.o }, start: p }; return; }
      const o = this.hit(p);
      if (o) {
        if (e.shiftKey) { this.selection.has(o.id) ? this.selection.delete(o.id) : this.selection.add(o.id); this.emitSelection(); }
        else if (!this.selection.has(o.id)) this.select([o.id]);
        if (this.readOnly) return;
        // moving a frame carries everything inside it
        const ids = new Set(this.selection);
        for (const id of this.selection) {
          const f = this.store.get(id);
          if (f?.type === 'frame') for (const x of this.store.all()) if (x.type !== 'frame' && x.type !== 'connector' && contains(f, x)) ids.add(x.id);
        }
        const orig = new Map();
        for (const id of ids) { const x = this.store.get(id); if (x && !(x.type === 'connector' && (x.from || x.to))) orig.set(id, { x: x.x, y: x.y }); }
        this.session.history.stopCapturing();
        this.drag = { kind: 'move', start: p, orig, moved: false };
      } else {
        this.drag = { kind: 'marquee', start: p, cur: p, base: e.shiftKey ? new Set(this.selection) : new Set() };
        if (!e.shiftKey && this.selection.size) { this.selection.clear(); this.emitSelection(); }
      }
      return;
    }
    if (this.tool === 'pencil') {
      this.drag = { kind: 'draw', pts: [p.x, p.y], lastSent: 0 };
      this.requestRender();
      return;
    }
    if (this.tool === 'eraser') {
      this.drag = { kind: 'erase', hits: new Set() };
      this.eraseAt(p);
      return;
    }
    if (this.tool === 'connector') {
      const from = this.hit(p, { skipConnectors: true });
      this.drag = { kind: 'connect', from: from?.id || null, start: p, cur: p };
      return;
    }
    this.drag = { kind: 'create', type: this.tool, start: p, cur: p };
  }

  onMove(e) {
    const { sx, sy } = this.eventPoint(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { sx, sy });
    const p = this.toWorld(sx, sy);
    const now = performance.now();
    if (e.target === this.canvas && now - this.lastCursorSent > 33) {
      this.lastCursorSent = now;
      this.session.awareness.setLocalStateField('cursor', { x: Math.round(p.x), y: Math.round(p.y) });
    }
    const d = this.drag;
    if (!d) {
      if (e.target !== this.canvas || this.tool !== 'select') return;
      const hh = this.handleAt(p);
      this.canvas.style.cursor = hh ? CURSORS[hh.h] : this.hit(p) && !this.readOnly ? 'move' : 'default';
      return;
    }
    if (d.kind === 'pinch' && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.sx - b.sx, a.sy - b.sy);
      this.zoomAt((d.zoom0 * dist / d.d0) / this.cam.zoom, d.mid.sx, d.mid.sy);
      return;
    }
    if (d.kind === 'pan') {
      this.setCamera({ x: d.cam0.x - (sx - d.sx) / this.cam.zoom, y: d.cam0.y - (sy - d.sy) / this.cam.zoom });
      return;
    }
    if (d.kind === 'draw') {
      const n = d.pts.length;
      if (Math.hypot(p.x - d.pts[n - 2], p.y - d.pts[n - 1]) * this.cam.zoom >= 1.5) {
        // coalesced pointer events give smoother ink on fast strokes
        const evs = e.getCoalescedEvents?.() || [];
        if (evs.length > 1) for (const ce of evs) { const q = this.eventPoint(ce); const w = this.toWorld(q.sx, q.sy); d.pts.push(w.x, w.y); }
        else d.pts.push(p.x, p.y);
        if (now - d.lastSent > 60) { // let others watch the stroke form
          d.lastSent = now;
          this.session.awareness.setLocalStateField('ink', { pts: d.pts.slice(-800).map((v) => Math.round(v)), color: this.penColor, width: this.penWidth });
        }
        this.requestRender();
      }
      return;
    }
    if (d.kind === 'erase') { this.eraseAt(p); return; }
    d.cur = p;
    if (d.kind === 'move') {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) * this.cam.zoom < 3) return;
      d.moved = true;
      this.pendingEdit = () => this.tx(() => { for (const [id, o] of d.orig) this.setFields(id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) }); });
    } else if (d.kind === 'resize') {
      const o = d.orig, dx = p.x - d.start.x, dy = p.y - d.start.y;
      let { x, y, w, h } = o;
      if (d.h.includes('e')) w = o.w + dx;
      if (d.h.includes('s')) h = o.h + dy;
      if (d.h.includes('w')) { x = o.x + dx; w = o.w - dx; }
      if (d.h.includes('n')) { y = o.y + dy; h = o.h - dy; }
      if (e.shiftKey && o.w && o.h) { const r = o.w / o.h; if (w / h > r) w = h * r; else h = w / r; }
      if (w < 20) { if (d.h.includes('w')) x -= 20 - w; w = 20; }
      if (h < 20) { if (d.h.includes('n')) y -= 20 - h; h = 20; }
      this.pendingEdit = () => this.tx(() => this.setFields(d.id, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }));
    } else if (d.kind === 'marquee') {
      const r = norm(d.start, p);
      const sel = new Set(d.base);
      const get = (id) => this.store.get(id);
      for (const o of this.store.all()) {
        const b = objectBBox(o, get);
        if (o.type === 'frame' ? contains(r, o) : inter(r, b)) sel.add(o.id);
      }
      this.selection = sel;
      this.emitSelectionThrottled();
    }
    this.requestRender();
  }

  emitSelectionThrottled() {
    if (this._selT) return;
    this._selT = setTimeout(() => { this._selT = null; this.emitSelection(); }, 60);
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'pinch') { if (this.pointers.size < 2) this.drag = null; return; }
    this.drag = null;
    if (this.pendingEdit) { this.pendingEdit(); this.pendingEdit = null; }
    if (d.kind === 'pan') { this.setTool(this.tool); return; }
    if (d.kind === 'draw') { this.finishStroke(d.pts); return; }
    if (d.kind === 'erase') {
      if (d.hits.size && !this.readOnly) this.tx(() => deleteObjects(this.doc, [...d.hits], LOCAL));
      this.erasing = null;
      this.requestRender();
      return;
    }
    if (d.kind === 'move' || d.kind === 'resize') { this.session.history.stopCapturing(); this.emit('selectionData'); }
    if (d.kind === 'marquee') this.emitSelection();
    if (d.kind === 'create') {
      const def = DEFAULTS[d.type];
      const r = norm(d.start, d.cur);
      const small = r.w * this.cam.zoom < 8 && r.h * this.cam.zoom < 8;
      const box = small ? { x: d.start.x - def.w / 2, y: d.start.y - def.h / 2, w: def.w, h: def.h } : r;
      const id = this.create({ type: d.type, ...box, x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h), ...(d.type === 'sticky' ? { fill: this.stickyColor || def.fill } : {}) });
      this.setTool('select');
      if (id) { this.select([id]); if (d.type !== 'frame') this.cb.onEdit?.(id); }
    }
    if (d.kind === 'connect') {
      const to = this.hit(d.cur, { skipConnectors: true, exclude: d.from });
      const len = Math.hypot(d.cur.x - d.start.x, d.cur.y - d.start.y) * this.cam.zoom;
      if (len > 10 || (to && d.from)) {
        const data = { type: 'connector', from: d.from, to: to?.id || null, x: Math.round(d.start.x), y: Math.round(d.start.y), w: Math.round(d.cur.x - d.start.x), h: Math.round(d.cur.y - d.start.y) };
        if (!data.from) delete data.from;
        if (!data.to) delete data.to;
        const id = this.create(data);
        if (id) this.select([id]);
      }
      this.setTool('select');
    }
    this.requestRender();
  }

  finishStroke(raw) {
    this.session.awareness.setLocalStateField('ink', null);
    if (this.readOnly) { this.requestRender(); return; }
    const pts = simplify(raw, 0.6 / this.cam.zoom);
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { x1 = Math.min(x1, pts[i]); y1 = Math.min(y1, pts[i + 1]); x2 = Math.max(x2, pts[i]); y2 = Math.max(y2, pts[i + 1]); }
    const w = Math.max(1, x2 - x1), h = Math.max(1, y2 - y1);
    const rel = [];
    for (let i = 0; i < pts.length && rel.length < 19998; i += 2) rel.push(pts[i] - x1, pts[i + 1] - y1);
    this.session.history.stopCapturing(); // each stroke = its own undo step
    this.create({ type: 'path', x: x1, y: y1, w, h, pw: w, ph: h, points: rel, stroke: this.penColor, strokeWidth: this.penWidth });
    this.session.history.stopCapturing();
    this.requestRender();
  }

  eraseAt(p) {
    const tol = 8 / this.cam.zoom;
    const list = this.store.all();
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      if (o.type === 'path' && !this.drag.hits.has(o.id) && inkHit(o, p, tol)) this.drag.hits.add(o.id);
    }
    this.erasing = this.drag.hits;
    this.requestRender();
  }

  onWheel(e) {
    e.preventDefault();
    const { sx, sy } = this.eventPoint(e);
    if (e.ctrlKey || e.metaKey) this.zoomAt(Math.exp(-e.deltaY * 0.0105), sx, sy);
    else {
      const k = e.deltaMode === 1 ? 16 : 1;
      this.setCamera({ x: this.cam.x + (e.deltaX * k) / this.cam.zoom, y: this.cam.y + (e.deltaY * k) / this.cam.zoom });
    }
  }

  onDbl(e) {
    if (this.readOnly) return;
    const { sx, sy } = this.eventPoint(e);
    const p = this.toWorld(sx, sy);
    const o = this.hit(p);
    // frame body -> new sticky inside it; frame title bar -> rename frame
    if (o && !(o.type === 'frame' && p.y > o.y)) { this.select([o.id]); this.cb.onEdit?.(o.id); return; }
    const id = this.create({ type: 'sticky', x: Math.round(p.x - 100), y: Math.round(p.y - 100), fill: this.stickyColor });
    if (id) { this.select([id]); this.cb.onEdit?.(id); }
  }

  onKey(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (e.code === 'Space' && !e.repeat) { this.spaceDown = true; this.canvas.style.cursor = 'grab'; e.preventDefault(); return; }
    if (mod && k === 'z') { e.preventDefault(); if (!this.readOnly) (e.shiftKey ? this.session.history.redo() : this.session.history.undo()); return; }
    if (mod && k === 'y') { e.preventDefault(); if (!this.readOnly) this.session.history.redo(); return; }
    if (mod && k === 'a') { e.preventDefault(); this.select(this.store.all().map((o) => o.id)); return; }
    if (mod && k === 'c') { this.copy(); return; }
    if (mod && k === 'v') { e.preventDefault(); this.paste(); return; }
    if (mod && k === 'd') { e.preventDefault(); this.duplicate(); return; }
    if (mod && (k === '=' || k === '+')) { e.preventDefault(); this.zoomBy(1.2); return; }
    if (mod && k === '-') { e.preventDefault(); this.zoomBy(1 / 1.2); return; }
    if (e.shiftKey && e.code === 'Digit1') { this.fitTo(); return; }
    if (e.shiftKey && e.code === 'Digit2') { this.fitTo([...this.selection].map((id) => this.store.get(id)).filter(Boolean)); return; }
    if (k === 'escape') { this.select([]); this.setTool('select'); return; }
    if ((k === 'delete' || k === 'backspace') && this.selection.size) { e.preventDefault(); this.deleteSelection(); return; }
    if (k === 'enter' && this.selection.size === 1 && !this.readOnly) { e.preventDefault(); this.cb.onEdit?.([...this.selection][0]); return; }
    if (k.startsWith('arrow') && this.selection.size && !this.readOnly) {
      e.preventDefault();
      const s = e.shiftKey ? 10 : 1;
      const [dx, dy] = { arrowleft: [-s, 0], arrowright: [s, 0], arrowup: [0, -s], arrowdown: [0, s] }[k];
      this.tx(() => { for (const id of this.selection) { const o = this.store.get(id); if (o) this.setFields(id, { x: o.x + dx, y: o.y + dy }); } });
      return;
    }
    if (!mod && !e.altKey && TOOL_KEYS[k]) this.setTool(TOOL_KEYS[k]);
  }

  // ---------- rendering ----------
  requestRender(cameraChanged = false) {
    if (cameraChanged) this._camDirty = true;
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      if (this.pendingEdit) { this.pendingEdit(); this.pendingEdit = null; }
      this.render();
      if (this._camDirty) {
        this._camDirty = false;
        // background grid moves with the camera via CSS (no canvas cost, no React render)
        const g = 24 * this.cam.zoom;
        this.container.style.backgroundSize = `${g}px ${g}px`;
        this.container.style.backgroundPosition = `${-this.cam.x * this.cam.zoom}px ${-this.cam.y * this.cam.zoom}px`;
        this.emit('camera', this.cam);
        this.cb.onCamera?.(this.cam);
      }
    });
  }

  render() {
    const t0 = performance.now();
    const { ctx } = this;
    const { width, height, dpr } = this.size;
    const z = this.cam.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(dpr * z, 0, 0, dpr * z, -this.cam.x * z * dpr, -this.cam.y * z * dpr);
    const view = this.viewportWorld();
    const pad = 40 / z;
    const vp = { x: view.x - pad, y: view.y - pad, w: view.w + pad * 2, h: view.h + pad * 2 };
    const get = (id) => this.store.get(id);
    let drawn = 0;
    const erasing = this.erasing;
    for (const o of this.store.all()) {
      if (!inter(objectBBox(o, get), vp)) continue;
      if (erasing?.has(o.id)) { ctx.globalAlpha = 0.2; drawObject(ctx, o, get, z); ctx.globalAlpha = 1; continue; }
      drawObject(ctx, o, get, z, this.editingId);
      drawn++;
    }
    this.stats.drawn = drawn;

    // ink being drawn right now: mine + other people's (from presence)
    const states = this.session.awareness.getStates();
    const myId = this.session.awareness.clientID;
    if (this.drag?.kind === 'draw') drawInk(ctx, this.drag.pts, this.penColor, this.penWidth);
    states.forEach((st, cid) => { if (cid !== myId && st.ink?.pts?.length) drawInk(ctx, st.ink.pts, st.ink.color, st.ink.width, 0.6); });

    // remote selections
    ctx.setLineDash([6 / z, 4 / z]);
    states.forEach((s, cid) => {
      if (cid === myId || !s.user || !s.selection?.length) return;
      ctx.strokeStyle = s.user.color;
      ctx.lineWidth = 2 / z;
      for (const id of s.selection) { const o = get(id); if (o) { const b = objectBBox(o, get); ctx.strokeRect(b.x - 4 / z, b.y - 4 / z, b.w + 8 / z, b.h + 8 / z); } }
    });
    ctx.setLineDash([]);

    // my selection
    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 1.5 / z;
    for (const id of this.selection) {
      const o = get(id);
      if (!o) continue;
      if (o.type === 'connector') {
        const [a, b] = connectorPoints(o, get);
        ctx.fillStyle = '#6366f1';
        for (const q of [a, b]) { ctx.beginPath(); ctx.arc(q.x, q.y, 5 / z, 0, Math.PI * 2); ctx.fill(); }
      } else ctx.strokeRect(o.x - 2 / z, o.y - 2 / z, o.w + 4 / z, o.h + 4 / z);
    }
    if (this.selection.size === 1 && !this.readOnly) {
      const o = get([...this.selection][0]);
      if (o && o.type !== 'connector') {
        const r = HANDLE / 2 / z;
        ctx.fillStyle = '#fff';
        for (const h of HANDLES) { const q = this.handlePoints(o)[h]; ctx.fillRect(q.x - r, q.y - r, r * 2, r * 2); ctx.strokeRect(q.x - r, q.y - r, r * 2, r * 2); }
      }
    }

    // gestures in progress
    const d = this.drag;
    if (d?.kind === 'marquee') {
      const r = norm(d.start, d.cur);
      ctx.fillStyle = 'rgba(99,102,241,0.08)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    } else if (d?.kind === 'create') {
      const r = norm(d.start, d.cur);
      ctx.setLineDash([4 / z, 4 / z]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
    } else if (d?.kind === 'connect') {
      const from = d.from && get(d.from);
      const a = from ? { x: from.x + from.w / 2, y: from.y + from.h / 2 } : d.start;
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 2 / z;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(d.cur.x, d.cur.y); ctx.stroke();
    }

    // screen-space overlays: comment badges + cursors
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    this.commentCounts.forEach((n, id) => {
      const o = get(id);
      if (!o || !n) return;
      const p = this.toScreen(o.x + o.w, o.y);
      if (p.x < -20 || p.y < -20 || p.x > width + 20 || p.y > height + 20) return;
      ctx.fillStyle = '#6366f1';
      ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(String(n), p.x, p.y + 0.5);
    });
    ctx.textAlign = 'left';
    states.forEach((s, cid) => {
      if (cid === myId || !s.user || !s.cursor) return;
      const p = this.toScreen(s.cursor.x, s.cursor.y);
      if (p.x < -50 || p.y < -50 || p.x > width + 50 || p.y > height + 50) return;
      ctx.fillStyle = s.user.color;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 4, p.y + 16); ctx.lineTo(p.x + 8, p.y + 9); ctx.lineTo(p.x + 16, p.y + 7); ctx.closePath(); ctx.fill();
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      const w = ctx.measureText(s.user.name).width + 12;
      ctx.beginPath(); ctx.roundRect?.(p.x + 12, p.y + 16, w, 20, 6); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(s.user.name, p.x + 18, p.y + 26.5);
    });
    this.stats.frameMs = performance.now() - t0;
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this.ro.disconnect();
    this.unsubs.forEach((f) => f());
  }
}

// Canvas2D rendering shared by the live canvas and PNG/PDF export.
const FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const wrapCache = new Map();
let measureCtx;

export function wrapText(text, maxW, fontSize, ctx) {
  const key = `${fontSize}|${Math.round(maxW)}|${text}`;
  const hit = wrapCache.get(key);
  if (hit) return hit;
  ctx = measureCtx ||= document.createElement('canvas').getContext('2d');
  ctx.font = `${fontSize}px ${FONT}`;
  const lines = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width > maxW && line.trim()) {
        lines.push(line.trimEnd());
        line = w.trimStart();
        // hard-break very long words
        while (ctx.measureText(line).width > maxW && line.length > 1) {
          let i = line.length - 1;
          while (i > 1 && ctx.measureText(line.slice(0, i)).width > maxW) i--;
          lines.push(line.slice(0, i));
          line = line.slice(i);
        }
      } else line = test;
    }
    lines.push(line.trimEnd());
  }
  if (wrapCache.size > 20000) wrapCache.clear();
  wrapCache.set(key, lines);
  return lines;
}

const center = (o) => ({ x: o.x + o.w / 2, y: o.y + o.h / 2 });

/** Point where the ray from o's center toward p leaves o's outline. */
function edgePoint(o, p) {
  const c = center(o);
  const dx = p.x - c.x, dy = p.y - c.y;
  if (!dx && !dy) return c;
  if (o.type === 'ellipse') {
    const a = o.w / 2, b = o.h / 2;
    const t = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
    return { x: c.x + dx * t, y: c.y + dy * t };
  }
  const sx = dx ? (o.w / 2) / Math.abs(dx) : Infinity, sy = dy ? (o.h / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

export function connectorPoints(o, get) {
  const a = o.from && get(o.from), b = o.to && get(o.to);
  let p1 = a ? center(a) : { x: o.x, y: o.y };
  let p2 = b ? center(b) : { x: o.x + o.w, y: o.y + o.h };
  if (a) p1 = edgePoint(a, p2);
  if (b) p2 = edgePoint(b, p1);
  return [p1, p2];
}

// ---- freehand ink ----
// Objects are replaced (new reference) whenever any field changes, so a WeakMap keyed
// by the object is a free, always-correct cache of the built Path2D.
const inkCache = new WeakMap();
export function inkWorldPoints(o) {
  const pts = o.points || [];
  const sx = o.pw ? o.w / o.pw : 1, sy = o.ph ? o.h / o.ph : 1;
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i += 2) { out[i] = o.x + pts[i] * sx; out[i + 1] = o.y + pts[i + 1] * sy; }
  return out;
}
/** Smooth polyline through points using quadratic curves between midpoints. */
export function smoothPath(pts, target) {
  const p = target || new Path2D();
  if (pts.length < 2) return p;
  p.moveTo(pts[0], pts[1]);
  if (pts.length === 2) { p.lineTo(pts[0] + 0.01, pts[1]); return p; }
  for (let i = 2; i < pts.length - 2; i += 2) {
    const mx = (pts[i] + pts[i + 2]) / 2, my = (pts[i + 1] + pts[i + 3]) / 2;
    p.quadraticCurveTo(pts[i], pts[i + 1], mx, my);
  }
  p.lineTo(pts[pts.length - 2], pts[pts.length - 1]);
  return p;
}
function inkPath(o) {
  let p = inkCache.get(o);
  if (!p) { p = smoothPath(inkWorldPoints(o)); inkCache.set(o, p); }
  return p;
}
export function drawInk(ctx, pts, color, width, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(smoothPath(pts));
  ctx.globalAlpha = 1;
}
/** Distance-based hit test for ink (world units). */
export function inkHit(o, p, tol) {
  const r = tol + (o.strokeWidth || 3) / 2;
  if (p.x < o.x - r || p.x > o.x + o.w + r || p.y < o.y - r || p.y > o.y + o.h + r) return false;
  const w = inkWorldPoints(o);
  if (w.length === 2) return Math.hypot(p.x - w[0], p.y - w[1]) <= r;
  for (let i = 0; i < w.length - 2; i += 2) {
    const ax = w[i], ay = w[i + 1], bx = w[i + 2], by = w[i + 3];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / l2));
    if (Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)) <= r) return true;
  }
  return false;
}

export function objectBBox(o, get) {
  if (o.type === 'connector') {
    const [p1, p2] = connectorPoints(o, get);
    return { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y), w: Math.abs(p2.x - p1.x), h: Math.abs(p2.y - p1.y) };
  }
  if (o.type === 'frame') return { x: o.x, y: o.y - 28, w: o.w, h: o.h + 28 };
  if (o.type === 'path') { const r = (o.strokeWidth || 3) / 2; return { x: o.x - r, y: o.y - r, w: o.w + r * 2, h: o.h + r * 2 }; }
  return o;
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawText(ctx, o, zoom, align) {
  if (!o.text) return;
  const fs = o.fontSize || 16;
  if (fs * zoom < 5) { // level of detail: unreadable -> skip glyphs
    if (o.type === 'sticky' || o.type === 'text') {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      const lines = Math.min(4, Math.ceil(o.text.length / 20));
      for (let i = 0; i < lines; i++) ctx.fillRect(o.x + 12, o.y + 14 + i * fs * 1.3, Math.max(10, (o.w - 24) * (i === lines - 1 ? 0.6 : 1)), fs * 0.7);
    }
    return;
  }
  const pad = o.type === 'text' ? 4 : 14;
  const lines = wrapText(o.text, Math.max(10, o.w - pad * 2), fs);
  const lh = fs * 1.25;
  ctx.font = `${o.type === 'frame' ? '600 ' : ''}${fs}px ${FONT}`;
  ctx.fillStyle = o.color || '#0f172a';
  ctx.textBaseline = 'top';
  const maxLines = Math.max(1, Math.floor((o.h - pad) / lh));
  const shown = o.type === 'text' ? lines : lines.slice(0, maxLines);
  const total = shown.length * lh;
  let y = align === 'middle' ? o.y + Math.max(pad, (o.h - total) / 2) : o.y + pad;
  ctx.textAlign = align === 'middle' ? 'center' : 'left';
  const x = align === 'middle' ? o.x + o.w / 2 : o.x + pad;
  for (const l of shown) { ctx.fillText(l, x, y); y += lh; }
  ctx.textAlign = 'left';
}

export function drawObject(ctx, o, get, zoom = 1, editingId = null) {
  switch (o.type) {
    case 'frame': {
      ctx.fillStyle = o.fill || '#f8fafc';
      ctx.strokeStyle = o.stroke || '#94a3b8';
      ctx.lineWidth = 1.5 / zoom;
      roundRect(ctx, o.x, o.y, o.w, o.h, 8);
      ctx.fill();
      ctx.stroke();
      const fs = Math.max(12, 14 / Math.max(zoom, 0.2));
      if (o.text && editingId !== o.id && fs * zoom >= 4) {
        ctx.font = `600 ${Math.min(fs, 60)}px ${FONT}`;
        ctx.fillStyle = '#475569';
        ctx.textBaseline = 'bottom';
        ctx.fillText(o.text.split('\n')[0].slice(0, 80), o.x + 2, o.y - 6);
      }
      break;
    }
    case 'sticky': {
      if (zoom > 0.25) { ctx.fillStyle = 'rgba(15,23,42,0.10)'; ctx.fillRect(o.x + 3, o.y + 5, o.w, o.h); }
      ctx.fillStyle = o.fill || '#fef08a';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      if (editingId !== o.id) drawText(ctx, o, zoom, 'top');
      break;
    }
    case 'rect': {
      ctx.fillStyle = o.fill || '#dbeafe';
      roundRect(ctx, o.x, o.y, o.w, o.h, 6);
      ctx.fill();
      ctx.strokeStyle = o.stroke || '#1e3a8a';
      ctx.lineWidth = 2 / Math.max(zoom, 0.5);
      ctx.stroke();
      if (editingId !== o.id) drawText(ctx, o, zoom, 'middle');
      break;
    }
    case 'ellipse': {
      ctx.fillStyle = o.fill || '#dcfce7';
      ctx.beginPath();
      ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.max(1, o.w / 2), Math.max(1, o.h / 2), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = o.stroke || '#14532d';
      ctx.lineWidth = 2 / Math.max(zoom, 0.5);
      ctx.stroke();
      if (editingId !== o.id) drawText(ctx, o, zoom, 'middle');
      break;
    }
    case 'text': {
      if (o.fill && o.fill !== 'transparent') { ctx.fillStyle = o.fill; ctx.fillRect(o.x, o.y, o.w, o.h); }
      if (editingId !== o.id) drawText(ctx, o, zoom, 'top');
      break;
    }
    case 'path': {
      if (!o.points?.length) break;
      ctx.strokeStyle = o.stroke || '#0f172a';
      ctx.lineWidth = o.strokeWidth || 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(inkPath(o));
      break;
    }
    case 'connector': {
      const [p1, p2] = connectorPoints(o, get);
      ctx.strokeStyle = o.stroke || '#334155';
      ctx.lineWidth = 2 / Math.max(zoom, 0.5);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      if (o.arrow !== 'none') {
        const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const s = 12 / Math.max(zoom, 0.5);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(p2.x, p2.y);
        ctx.lineTo(p2.x - s * Math.cos(ang - 0.4), p2.y - s * Math.sin(ang - 0.4));
        ctx.lineTo(p2.x - s * Math.cos(ang + 0.4), p2.y - s * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
      }
      if (o.text && (o.fontSize || 14) * zoom >= 5) {
        const fs = o.fontSize || 14;
        const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
        ctx.font = `${fs}px ${FONT}`;
        const w = ctx.measureText(o.text).width;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fillRect(mx - w / 2 - 4, my - fs / 2 - 3, w + 8, fs + 6);
        ctx.fillStyle = '#334155';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillText(o.text, mx, my);
        ctx.textAlign = 'left';
      }
      break;
    }
    default:
  }
}

export { FONT, roundRect };

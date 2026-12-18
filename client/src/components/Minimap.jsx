import { useEffect, useRef } from 'react';

const W = 200, H = 130;
/** Overview of the whole board with the current viewport; click or drag to navigate. */
export default function Minimap({ engine, store }) {
  const ref = useRef(null);
  const frame = useRef(null);
  useEffect(() => {
    if (!engine || !store) return undefined;
    const c = ref.current;
    const dpr = window.devicePixelRatio || 1;
    c.width = W * dpr; c.height = H * dpr;
    const ctx = c.getContext('2d');
    let timer = null;
    const draw = () => {
      timer = null;
      const objs = store.all();
      const v = engine.viewportWorld();
      let x1 = v.x, y1 = v.y, x2 = v.x + v.w, y2 = v.y + v.h;
      for (const o of objs) { if (o.type === 'connector') continue; x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y); x2 = Math.max(x2, o.x + o.w); y2 = Math.max(y2, o.y + o.h); }
      const pad = 40;
      x1 -= pad; y1 -= pad; x2 += pad; y2 += pad;
      const s = Math.min(W / (x2 - x1), H / (y2 - y1));
      const ox = (W - (x2 - x1) * s) / 2 - x1 * s, oy = (H - (y2 - y1) * s) / 2 - y1 * s;
      frame.current = { s, ox, oy };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      for (const o of objs) {
        if (o.type === 'connector') continue;
        ctx.fillStyle = o.type === 'frame' ? '#e2e8f0' : o.type === 'path' ? (o.stroke || '#0f172a') : (o.fill && o.fill !== 'transparent' ? o.fill : '#cbd5e1');
        ctx.fillRect(o.x * s + ox, o.y * s + oy, Math.max(1, o.w * s), Math.max(1, o.h * s));
      }
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5;
      ctx.fillStyle = 'rgba(99,102,241,0.08)';
      ctx.fillRect(v.x * s + ox, v.y * s + oy, v.w * s, v.h * s);
      ctx.strokeRect(v.x * s + ox, v.y * s + oy, v.w * s, v.h * s);
    };
    const schedule = () => { if (!timer) timer = setTimeout(draw, 120); };
    draw();
    const u1 = store.onChange(schedule);
    const u2 = engine.subscribe('camera', schedule);
    return () => { u1(); u2(); clearTimeout(timer); };
  }, [engine, store]);

  const nav = (e) => {
    const f = frame.current;
    if (!f) return;
    const r = ref.current.getBoundingClientRect();
    engine.centerOn((e.clientX - r.left - f.ox) / f.s, (e.clientY - r.top - f.oy) / f.s);
  };
  return (
    <canvas ref={ref} className="minimap" style={{ width: W, height: H }}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); nav(e); }}
      onPointerMove={(e) => e.buttons && nav(e)} />
  );
}

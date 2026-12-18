import { drawObject, objectBBox, connectorPoints, wrapText, FONT, inkWorldPoints } from './render.js';

function bounds(objs, get) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objs) { const b = objectBBox(o, get); x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h); }
  if (x1 === Infinity) return { x: 0, y: 0, w: 800, h: 600 };
  const pad = 40;
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

export function renderToCanvas(objs, get, maxPx = 8000) {
  const b = bounds(objs, get);
  const scale = Math.min(2, maxPx / Math.max(b.w, b.h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(b.w * scale));
  c.height = Math.max(1, Math.round(b.h * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(scale, 0, 0, scale, -b.x * scale, -b.y * scale);
  for (const o of objs) drawObject(ctx, o, get, Math.max(scale, 1));
  return c;
}

const download = (blob, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function exportPNG(objs, get, name) {
  const c = renderToCanvas(objs, get);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  download(blob, `${name}.png`);
}

export async function exportPDF(objs, get, name) {
  const { jsPDF } = await import('jspdf');
  const c = renderToCanvas(objs, get, 5000);
  const landscape = c.width >= c.height;
  const pdf = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'px', format: [c.width, c.height], hotfixes: ['px_scaling'] });
  pdf.addImage(c.toDataURL('image/png'), 'PNG', 0, 0, c.width, c.height);
  pdf.save(`${name}.pdf`);
}

export function toSVG(objs, get) {
  const b = bounds(objs, get);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" width="${Math.round(b.w)}" height="${Math.round(b.h)}" font-family='${FONT}'>`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#334155"/></marker></defs>',
    `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#fff"/>`];
  const text = (o, align) => {
    if (!o.text) return '';
    const fs = o.fontSize || 16, pad = o.type === 'text' ? 4 : 14, lh = fs * 1.25;
    const lines = wrapText(o.text, Math.max(10, o.w - pad * 2), fs);
    const total = lines.length * lh;
    const y0 = align === 'middle' ? o.y + Math.max(pad, (o.h - total) / 2) : o.y + pad;
    const x = align === 'middle' ? o.x + o.w / 2 : o.x + pad;
    return `<text x="${x}" y="${y0}" font-size="${fs}" fill="#0f172a" text-anchor="${align === 'middle' ? 'middle' : 'start'}" dominant-baseline="hanging">${lines.map((l, i) => `<tspan x="${x}" y="${y0 + i * lh}">${esc(l)}</tspan>`).join('')}</text>`;
  };
  for (const o of objs) {
    if (o.type === 'frame') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${o.fill || '#f8fafc'}" stroke="${o.stroke || '#94a3b8'}"/><text x="${o.x + 2}" y="${o.y - 8}" font-size="14" font-weight="600" fill="#475569">${esc(o.text || '')}</text>`);
    else if (o.type === 'sticky') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${o.fill || '#fef08a'}"/>${text(o, 'top')}`);
    else if (o.type === 'rect') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="6" fill="${o.fill}" stroke="${o.stroke}" stroke-width="2"/>${text(o, 'middle')}`);
    else if (o.type === 'ellipse') out.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${o.fill}" stroke="${o.stroke}" stroke-width="2"/>${text(o, 'middle')}`);
    else if (o.type === 'text') out.push(text(o, 'top'));
    else if (o.type === 'path' && o.points?.length) {
      const w = inkWorldPoints(o).map((n) => Math.round(n * 10) / 10);
      let d = `M${w[0]} ${w[1]}`;
      if (w.length === 2) d += ` L${w[0] + 0.01} ${w[1]}`;
      for (let i = 2; i < w.length - 2; i += 2) d += ` Q${w[i]} ${w[i + 1]} ${(w[i] + w[i + 2]) / 2} ${(w[i + 1] + w[i + 3]) / 2}`;
      if (w.length > 2) d += ` L${w[w.length - 2]} ${w[w.length - 1]}`;
      out.push(`<path d="${d}" fill="none" stroke="${o.stroke || '#0f172a'}" stroke-width="${o.strokeWidth || 3}" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    else if (o.type === 'connector') {
      const [p1, p2] = connectorPoints(o, get);
      out.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="${o.stroke || '#334155'}" stroke-width="2" ${o.arrow === 'none' ? '' : 'marker-end="url(#arrow)"'}/>`);
      if (o.text) out.push(`<text x="${(p1.x + p2.x) / 2}" y="${(p1.y + p2.y) / 2}" font-size="${o.fontSize || 14}" text-anchor="middle" fill="#334155" paint-order="stroke" stroke="#fff" stroke-width="4">${esc(o.text)}</text>`);
    }
  }
  out.push('</svg>');
  return out.join('\n');
}

export function exportSVG(objs, get, name) {
  download(new Blob([toSVG(objs, get)], { type: 'image/svg+xml' }), `${name}.svg`);
}

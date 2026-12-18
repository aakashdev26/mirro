import { newId } from './board.js';

/** Returns plain object specs (with ids) for a template placed at (ox, oy). */
export function templateObjects(name, ox = 0, oy = 0) {
  const out = [];
  const add = (o) => { const id = newId('o'); out.push({ id, ...o }); return id; };
  if (name === 'retro') {
    add({ type: 'text', x: ox, y: oy - 90, w: 900, h: 60, text: 'Sprint Retrospective', fontSize: 40, fill: 'transparent' });
    const cols = [
      ['What went well', '#bbf7d0', ['Shipped on time', 'Great pairing sessions']],
      ['What to improve', '#fbcfe8', ['Flaky CI pipeline', 'Too many meetings']],
      ['Action items', '#bfdbfe', ['Fix flaky tests (owner: ?)']],
    ];
    cols.forEach(([title, color, notes], i) => {
      const fx = ox + i * 680;
      add({ type: 'frame', x: fx, y: oy, w: 640, h: 900, text: title, fill: '#f8fafc', stroke: '#94a3b8' });
      notes.forEach((t, j) => add({ type: 'sticky', x: fx + 30 + (j % 2) * 300, y: oy + 60 + Math.floor(j / 2) * 240, w: 260, h: 200, text: t, fill: color }));
    });
  } else if (name === 'journey') {
    add({ type: 'text', x: ox, y: oy - 90, w: 900, h: 60, text: 'User Journey Map', fontSize: 40, fill: 'transparent' });
    const stages = ['Awareness', 'Consideration', 'Purchase', 'Onboarding', 'Advocacy'];
    const rows = [['Actions', '#bfdbfe'], ['Thoughts', '#fef08a'], ['Pain points', '#fbcfe8'], ['Opportunities', '#bbf7d0']];
    rows.forEach(([r], j) => add({ type: 'text', x: ox - 220, y: oy + 80 + j * 240, w: 200, h: 40, text: r, fontSize: 22, fill: 'transparent' }));
    let prev = null;
    stages.forEach((s, i) => {
      const fx = ox + i * 420;
      const f = add({ type: 'frame', x: fx, y: oy, w: 380, h: 1040, text: s, fill: '#f8fafc', stroke: '#94a3b8' });
      rows.forEach(([, color], j) => add({ type: 'sticky', x: fx + 90, y: oy + 60 + j * 240, w: 200, h: 200, text: '', fill: color }));
      if (prev) add({ type: 'connector', from: prev, to: f, x: 0, y: 0, w: 0, h: 0, stroke: '#64748b' });
      prev = f;
    });
  } else if (name === 'brainstorm') {
    add({ type: 'ellipse', x: ox + 300, y: oy + 200, w: 260, h: 160, text: 'Central question?', fill: '#ddd6fe', stroke: '#4c1d95', fontSize: 20 });
  }
  return out;
}

export const TEMPLATES = [
  { id: 'blank', name: 'Blank board' },
  { id: 'retro', name: 'Retrospective' },
  { id: 'journey', name: 'User journey' },
  { id: 'brainstorm', name: 'Brainstorm' },
];

// Deterministic fallbacks so every AI feature works with no API key (and in CI).
const STOP = new Set('a an the and or but if of to in on for with at by from is are was were be been being it its this that these those we our you your they their i me my he she his her them us as not no so do does did have has had will would should could can may might must just very too also more most less than then there here what which who whom when where why how all any each few other some such only own same into over under again further once about against between during before after above below up down out off'.split(' '));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '').replace(/(.)\1$/, '$1');
export const tokens = (t) => (t || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)).map(stem).filter((w) => w.length > 2);
const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function heuristicCluster(notes) {
  const docs = notes.map((n) => tokens(n.text));
  const df = new Map();
  docs.forEach((d) => new Set(d).forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  const N = notes.length;
  const vecs = docs.map((d) => {
    const v = new Map();
    d.forEach((w) => v.set(w, (v.get(w) || 0) + 1));
    let norm = 0;
    for (const [w, tf] of v) { const x = tf * Math.log(1 + N / df.get(w)); v.set(w, x); norm += x * x; }
    norm = Math.sqrt(norm) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
  const cos = (a, b) => { let s = 0; for (const [w, x] of a) { const y = b.get(w); if (y) s += x * y; } return s; };
  const empty = [], live = [];
  vecs.forEach((v, i) => (v.size ? live : empty).push(i));
  const k = Math.max(1, Math.min(live.length, Math.round(Math.sqrt(live.length / 1.5)), 7));
  // farthest-first init (deterministic)
  const cents = live.length ? [vecs[live[0]]] : [];
  while (cents.length < k) {
    let best = -1, bestD = -1;
    for (const i of live) { const d = 1 - Math.max(...cents.map((c) => cos(vecs[i], c))); if (d > bestD) { bestD = d; best = i; } }
    cents.push(vecs[best]);
  }
  let assign = new Array(N).fill(-1);
  for (let it = 0; it < 12; it++) {
    for (const i of live) { let b = 0, bs = -1; cents.forEach((c, j) => { const s = cos(vecs[i], c); if (s > bs) { bs = s; b = j; } }); assign[i] = bs > 0 ? b : -1; }
    for (let j = 0; j < cents.length; j++) {
      const c = new Map();
      for (const i of live) if (assign[i] === j) for (const [w, x] of vecs[i]) c.set(w, (c.get(w) || 0) + x);
      if (c.size) cents[j] = c;
    }
  }
  const groups = cents.map((c, j) => {
    const members = live.filter((i) => assign[i] === j);
    const score = new Map();
    for (const i of members) for (const [w, x] of vecs[i]) score.set(w, (score.get(w) || 0) + x * (docs.filter((d, di) => assign[di] === j && d.includes(w)).length));
    const top = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([w]) => title(w));
    return { label: top.join(' & ') || `Theme ${j + 1}`, notes: members.map((i) => notes[i]) };
  }).filter((g) => g.notes.length);
  const other = [...empty, ...live.filter((i) => assign[i] === -1)];
  if (other.length) groups.push({ label: 'Other', notes: other.map((i) => notes[i]) });
  return groups;
}

const T = {
  url: {
    title: 'URL Shortener Architecture',
    nodes: [['client', 'Browser / Mobile Client', 'client'], ['lb', 'Load Balancer', 'loadbalancer'], ['api', 'Shortener API', 'service'], ['redirect', 'Redirect Service', 'service'], ['idgen', 'ID Generator (base62)', 'service'], ['cache', 'Redis Cache (hot links)', 'cache'], ['db', 'URL Store (KV / NoSQL)', 'database'], ['queue', 'Click Events Queue', 'queue'], ['analytics', 'Analytics Worker', 'service'], ['olap', 'Analytics DB', 'database']],
    edges: [['client', 'lb', 'HTTPS'], ['lb', 'api', 'POST /shorten'], ['lb', 'redirect', 'GET /:code'], ['api', 'idgen', 'new id'], ['api', 'db', 'write'], ['redirect', 'cache', 'lookup'], ['cache', 'db', 'miss'], ['redirect', 'queue', 'click event'], ['queue', 'analytics', ''], ['analytics', 'olap', 'aggregate']],
  },
  chat: {
    title: 'Chat Application Architecture',
    nodes: [['client', 'Chat Client', 'client'], ['gw', 'WebSocket Gateway', 'loadbalancer'], ['chat', 'Chat Service', 'service'], ['presence', 'Presence Service', 'service'], ['redis', 'Redis Pub/Sub', 'cache'], ['db', 'Message Store', 'database'], ['push', 'Push Notifications', 'external'], ['media', 'Media Storage + CDN', 'storage']],
    edges: [['client', 'gw', 'WebSocket'], ['gw', 'chat', 'messages'], ['gw', 'presence', 'heartbeats'], ['chat', 'redis', 'fan-out'], ['chat', 'db', 'persist'], ['chat', 'push', 'offline users'], ['client', 'media', 'uploads']],
  },
  shop: {
    title: 'E-commerce Architecture',
    nodes: [['client', 'Web / Mobile', 'client'], ['cdn', 'CDN', 'external'], ['gw', 'API Gateway', 'loadbalancer'], ['catalog', 'Catalog Service', 'service'], ['cart', 'Cart Service', 'service'], ['order', 'Order Service', 'service'], ['pay', 'Payment Provider', 'external'], ['db', 'Orders DB', 'database'], ['search', 'Search Index', 'database'], ['queue', 'Event Bus', 'queue'], ['notify', 'Notification Service', 'service']],
    edges: [['client', 'cdn', 'assets'], ['client', 'gw', 'API'], ['gw', 'catalog', ''], ['gw', 'cart', ''], ['gw', 'order', 'checkout'], ['catalog', 'search', ''], ['order', 'pay', 'charge'], ['order', 'db', ''], ['order', 'queue', 'OrderPlaced'], ['queue', 'notify', 'email/SMS']],
  },
};

export function heuristicDiagram(prompt) {
  const p = prompt.toLowerCase();
  let t = /url|link|shorten|bit\.?ly|tinyurl/.test(p) ? T.url : /chat|messag|slack|whatsapp/.test(p) ? T.chat : /shop|commerce|store|cart|checkout|order/.test(p) ? T.shop : null;
  if (t) return { title: t.title, nodes: t.nodes.map(([id, label, kind]) => ({ id, label, kind })), edges: t.edges.map(([from, to, label]) => ({ from, to, label })) };
  // Generic: "A -> B -> C" chains, or "of/with A, B and C" lists.
  if (prompt.includes('->')) {
    const parts = prompt.split('->').map((s) => s.replace(/^.*?:\s*/, '').trim()).filter(Boolean);
    return { title: 'Flow', nodes: parts.map((l, i) => ({ id: `n${i}`, label: title(l), kind: 'step' })), edges: parts.slice(1).map((_, i) => ({ from: `n${i}`, to: `n${i + 1}`, label: '' })) };
  }
  const m = prompt.match(/(?:of|with|using|:)\s+(.+)$/i);
  const comps = (m ? m[1] : '').split(/,|\band\b|\+/).map((s) => s.trim()).filter((s) => s && s.split(' ').length <= 5);
  if (comps.length >= 2) {
    const nodes = [{ id: 'client', label: 'Client', kind: 'client' }, { id: 'api', label: 'API', kind: 'service' }, ...comps.map((c, i) => ({ id: `c${i}`, label: title(c), kind: /db|database|sql|mongo|store/i.test(c) ? 'database' : /cache|redis/i.test(c) ? 'cache' : /queue|kafka|bus/i.test(c) ? 'queue' : 'service' }))];
    return { title: title(prompt.slice(0, 60)), nodes, edges: [{ from: 'client', to: 'api', label: '' }, ...comps.map((_, i) => ({ from: 'api', to: `c${i}`, label: '' }))] };
  }
  return {
    title: title(prompt.slice(0, 60)) || 'Web Application',
    nodes: [{ id: 'client', label: 'Client', kind: 'client' }, { id: 'lb', label: 'Load Balancer', kind: 'loadbalancer' }, { id: 'app', label: 'App Servers', kind: 'service' }, { id: 'cache', label: 'Cache', kind: 'cache' }, { id: 'db', label: 'Primary Database', kind: 'database' }, { id: 'q', label: 'Job Queue', kind: 'queue' }, { id: 'w', label: 'Workers', kind: 'service' }],
    edges: [{ from: 'client', to: 'lb', label: 'HTTPS' }, { from: 'lb', to: 'app', label: '' }, { from: 'app', to: 'cache', label: 'read-through' }, { from: 'app', to: 'db', label: '' }, { from: 'app', to: 'q', label: 'enqueue' }, { from: 'q', to: 'w', label: '' }, { from: 'w', to: 'db', label: '' }],
  };
}

const ACTION_RE = /\b(todo|to-do|action|should|need to|needs to|must|fix|follow[- ]?up|owner|assign|let's|lets|will|plan to|investigate|add|remove|improve|schedule)\b/i;
export function heuristicSummary(objects) {
  const withText = objects.filter((o) => o.type !== 'connector' && o.text && o.text.trim());
  const frames = objects.filter((o) => o.type === 'frame');
  const stickies = objects.filter((o) => o.type === 'sticky');
  const freq = new Map();
  withText.forEach((o) => new Set(tokens(o.text)).forEach((w) => freq.set(w, (freq.get(w) || 0) + 1)));
  const themes = [...freq.entries()].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => title(w));
  const actionItems = withText.filter((o) => o.type !== 'frame' && ACTION_RE.test(o.text)).slice(0, 10).map((o) => {
    const owner = o.text.match(/(?:owner|@)\s*:?\s*([A-Z][a-z]+)/);
    return { text: o.text.trim().replace(/\s+/g, ' '), owner: owner ? owner[1] : '' };
  });
  const parts = [`The board has ${objects.length} objects including ${stickies.length} sticky notes${frames.length ? ` organised into ${frames.length} frame(s): ${frames.map((f) => `"${f.text}"`).join(', ')}` : ''}.`];
  if (themes.length) parts.push(`Recurring topics: ${themes.join(', ')}.`);
  parts.push(actionItems.length ? `${actionItems.length} item(s) read as next steps.` : 'No explicit action items were found; consider adding owners and next steps.');
  return { title: 'Board summary', summary: parts.join(' '), themes, actionItems };
}

export function heuristicCritique(objects) {
  const nodes = objects.filter((o) => o.type !== 'connector' && o.type !== 'frame' && o.text);
  const conns = objects.filter((o) => o.type === 'connector');
  const has = (re) => nodes.filter((n) => re.test(n.text));
  const out = [];
  const dbs = has(/\b(db|database|sql|postgres|mysql|mongo|dynamo|store)\b/i);
  if (dbs.length === 1) out.push({ objectId: dbs[0].id, text: '[high] Single database instance is a single point of failure. Add replicas / automated failover and define backup + restore RPO/RTO.' });
  if (!has(/cache|redis|memcache|cdn/i).length) out.push({ objectId: null, text: '[medium] No caching layer. Hot reads will all hit the primary store; consider a read-through cache or CDN with explicit TTL/invalidation rules.' });
  if (!has(/load ?balanc|\blb\b|gateway|ingress/i).length) out.push({ objectId: null, text: '[medium] No load balancer / gateway shown. How are app instances scaled horizontally and health-checked?' });
  if (!has(/queue|kafka|sqs|rabbit|pub.?sub|stream|event/i).length) out.push({ objectId: null, text: '[low] Everything looks synchronous. Move slow or retryable work (emails, analytics, webhooks) behind a queue.' });
  if (!has(/monitor|metric|log|trace|observ|alert/i).length) out.push({ objectId: null, text: '[low] No observability: add metrics, structured logs and tracing, plus SLO-based alerts.' });
  if (!has(/auth|login|oauth|jwt|token|iam/i).length) out.push({ objectId: null, text: '[medium] Authentication/authorisation is not shown. Where are identities verified and permissions enforced?' });
  const linked = new Set(conns.flatMap((c) => [c.from, c.to]));
  for (const n of nodes.filter((n) => (n.type === 'rect' || n.type === 'ellipse') && !linked.has(n.id)).slice(0, 3)) out.push({ objectId: n.id, text: `[low] "${n.text.slice(0, 40)}" is not connected to anything. Is it used? Show its data flow.` });
  return out.slice(0, 8);
}

export function heuristicIdeas(text) {
  return text.split(/[.!?;\n]+|\band then\b|\balso\b|\bnext\b/i).map((s) => s.trim().replace(/^(and|so|um+|uh+)\s+/i, '')).filter((s) => s.length > 2).map((s) => title(s));
}

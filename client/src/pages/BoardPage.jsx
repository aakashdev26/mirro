import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { canEdit, aiJobsMap, objectsMap, templateObjects, createObject, STICKY_COLORS, TEMPLATES, PEN_COLORS, PEN_WIDTHS, newId } from '@mirro/shared';
import { api, getToken } from '../api.js';
import { useAuth } from '../App.jsx';
import { createSession, LOCAL } from '../board/collab.js';
import { ObjectStore } from '../board/store.js';
import { CanvasEngine } from '../board/engine.js';
import { useCamera, useEngineEvent } from '../board/hooks.js';
import Icon from '../components/Icon.jsx';
import Notifications from '../components/Notifications.jsx';
import Minimap from '../components/Minimap.jsx';
import ShortcutsHelp from '../components/ShortcutsHelp.jsx';

// Side panels are code-split: the canvas loads first, panels on demand.
const CommentsPanel = lazy(() => import('../components/CommentsPanel.jsx'));
const HistoryPanel = lazy(() => import('../components/HistoryPanel.jsx'));
const SharePanel = lazy(() => import('../components/SharePanel.jsx'));
const AiPanel = lazy(() => import('../components/AiPanel.jsx'));

const TOOLS = [
  ['select', 'select', 'Select', 'V'], ['hand', 'hand', 'Pan', 'H'], ['sticky', 'sticky', 'Sticky note', 'S'], ['rect', 'rect', 'Rectangle', 'R'],
  ['ellipse', 'ellipse', 'Ellipse', 'O'], ['text', 'text', 'Text', 'T'], ['connector', 'connector', 'Connector', 'C'], ['frame', 'frame', 'Frame', 'F'],
  ['pencil', 'pencil', 'Pencil', 'P'], ['eraser', 'eraser', 'Eraser', 'E'],
];
const SHAPE_FILLS = ['#dbeafe', '#dcfce7', '#fef3c7', '#fce7f3', '#ede9fe', '#f1f5f9', '#ffffff', 'transparent'];
const PANEL_TITLES = { ai: 'AI facilitator', comments: 'Comments', history: 'Version history', share: 'Share & permissions' };

export default function BoardPage() {
  const { boardId } = useParams();
  const { user } = useAuth();
  const [qs, setQs] = useSearchParams();
  const [info, setInfo] = useState(null);
  const [role, setRole] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('connecting');
  const [synced, setSynced] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [tool, setTool] = useState('select');
  const [selection, setSelection] = useState([]);
  const [panel, setPanel] = useState(qs.get('comments') || qs.get('object') ? 'comments' : null);
  const [editing, setEditing] = useState(null);
  const [presence, setPresence] = useState([]);
  const [comments, setComments] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [toastMsg, setToastMsg] = useState('');
  const [count, setCount] = useState(0);
  const [menu, setMenu] = useState(null);
  const [stickyColor, setStickyColor] = useState(STICKY_COLORS[0]);
  const [title, setTitle] = useState('');
  const [help, setHelp] = useState(false);
  const [showMap, setShowMap] = useState(() => localStorage.getItem('mirro_minimap') !== '0');
  const [live, setLive] = useState(null); // { engine, session, store } once created
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const notifPing = useRef(null);
  const toastT = useRef(null);

  const toast = useCallback((m) => { setToastMsg(m); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToastMsg(''), 3500); }, []);
  const loadInfo = useCallback(() => api(`/boards/${boardId}`).then((d) => { setInfo(d); setRole(d.role); setTitle(d.board.title); }).catch((e) => setError(e.status === 403 ? 'You do not have access to this board.' : e.message)), [boardId]);
  const loadComments = useCallback(() => api(`/boards/${boardId}/comments`).then((d) => setComments(d.comments)).catch(() => {}), [boardId]);
  useEffect(() => { loadInfo(); loadComments(); }, [loadInfo, loadComments]);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // ---- collaboration session + canvas engine (created once per board) ----
  const ready = !!info;
  useEffect(() => {
    if (!ready) return undefined;
    const t0 = performance.now();
    const session = createSession({ boardId, token: getToken(), user });
    const store = new ObjectStore(session.doc);
    let camSaveT = null;
    const engine = new CanvasEngine({
      canvas: canvasRef.current, container: wrapRef.current, session, store, me: user,
      cb: {
        onSelection: (ids) => setSelection(ids),
        onTool: setTool,
        onEdit: (id) => setEditing(id),
        onCamera: (c) => { clearTimeout(camSaveT); camSaveT = setTimeout(() => localStorage.setItem(`mirro_cam_${boardId}`, JSON.stringify(c)), 300); },
        onCanvasPointer: () => setMenu(null),
      },
    });
    window.__mirro = { session, store, engine }; // debugging / perf checks / e2e tests
    engine.setReadOnly(true);
    const saved = localStorage.getItem(`mirro_cam_${boardId}`);
    if (saved) try { engine.setCamera(JSON.parse(saved)); } catch { /* ignore */ }
    let positioned = !!saved;
    const focusFromUrl = () => {
      const oid = qs.get('object');
      const o = oid && store.get(oid);
      if (o) { engine.select([oid]); engine.centerOn(o.x + o.w / 2, o.y + o.h / 2); return true; }
      return false;
    };
    // Only re-render the page when the object COUNT changes, not on every drag frame.
    let lastCount = -1;
    const syncCount = () => { if (store.size !== lastCount) { lastCount = store.size; setCount(lastCount); } };
    const unCount = store.onChange(syncCount);
    const off = session.on((evt) => {
      if (evt.type === 'status') setStatus(evt.status);
      else if (evt.type === 'synced' && evt.synced) {
        setSynced(true);
        syncCount();
        if (!window.__mirroLoadMs) window.__mirroLoadMs = Math.round(performance.now() - t0);
        if (!focusFromUrl() && !positioned) { positioned = true; engine.fitTo(); }
      } else if (evt.type === 'idb') { syncCount(); if (!positioned && store.size) { positioned = true; engine.fitTo(); } }
      else if (evt.type === 'role') setRole(evt.role);
      else if (evt.type === 'readonly') toast('Your role is read-only here; edits were not saved.');
      else if (evt.type === 'denied') setError(evt.code === 4401 ? 'Session expired, please log in again.' : 'Access to this board was revoked.');
      else if (evt.type === 'comments') loadComments();
      else if (evt.type === 'notify' && evt.userIds?.includes(user.id)) notifPing.current?.();
      else if (evt.type === 'restored') toast(`${evt.by || 'Someone'} restored version "${evt.versionName}"`);
      else if (evt.type === 'board' && evt.title) setTitle(evt.title);
    });
    // Presence list changes only when people join/leave, not on every cursor move.
    let presenceKey = '';
    const onAw = () => {
      const seen = new Map();
      session.awareness.getStates().forEach((s, cid) => { if (s.user && !seen.has(s.user.id)) seen.set(s.user.id, { ...s.user, cid }); });
      const key = [...seen.values()].map((p) => `${p.id}:${p.name}:${p.color}`).join('|');
      if (key !== presenceKey) { presenceKey = key; setPresence([...seen.values()]); }
    };
    session.awareness.on('change', onAw);
    onAw();
    const jm = aiJobsMap(session.doc);
    const onJobs = () => setJobs([...jm.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 30));
    jm.observe(onJobs);
    onJobs();
    setLive({ engine, session, store });
    return () => {
      clearTimeout(camSaveT);
      jm.unobserve(onJobs);
      session.awareness.off('change', onAw);
      off(); unCount();
      engine.destroy(); store.destroy(); session.destroy();
      setLive(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, boardId, user.id]);

  const engine = live?.engine;
  const store = live?.store;
  const session = live?.session;
  const editor = canEdit(role);
  useEffect(() => { engine?.setReadOnly(!editor); }, [engine, editor]);
  useEffect(() => { if (engine) engine.stickyColor = stickyColor; }, [engine, stickyColor]);
  useEffect(() => { engine?.setEditing(editing); }, [engine, editing]);
  useEffect(() => {
    const m = new Map();
    for (const c of comments) if (c.objectId && !c.resolved) m.set(c.objectId, (m.get(c.objectId) || 0) + 1);
    engine?.setCommentCounts(m);
  }, [comments, engine]);
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === '?') setHelp((h) => !h);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { if (qs.get('object') || qs.get('comments')) setQs({}, { replace: true }); /* eslint-disable-next-line */ }, []);

  // ---- actions ----
  const insertTemplate = (name) => {
    const c = engine.viewCenter();
    const objs = templateObjects(name, Math.round(c.x - 900), Math.round(c.y - 400));
    session.transact(() => objs.forEach((o) => createObject(session.doc, o, LOCAL, o.id)));
    engine.fitTo(objs);
    setMenu(null);
  };
  const stress = (n = 2000) => {
    const c = engine.viewCenter();
    const cols = Math.ceil(Math.sqrt(n));
    const words = ['latency', 'cache', 'deploy', 'onboarding', 'pricing', 'bug', 'search', 'retention', 'design', 'docs', 'billing', 'mobile'];
    session.transact(() => {
      for (let i = 0; i < n; i++) {
        createObject(session.doc, {
          type: i % 10 === 0 ? 'rect' : 'sticky', x: Math.round(c.x + (i % cols) * 230), y: Math.round(c.y + Math.floor(i / cols) * 230), w: 200, h: 200,
          fill: STICKY_COLORS[i % STICKY_COLORS.length], text: `Note ${i + 1}: ${words[i % words.length]} ${words[(i * 7) % words.length]}`,
        }, LOCAL, newId('o'));
      }
    });
    engine.fitTo();
    setMenu(null);
    toast(`Added ${n} objects`);
  };
  const doExport = async (kind) => {
    setMenu(null);
    const { exportPNG, exportSVG, exportPDF } = await import('../board/export.js');
    const all = store.all();
    const get = (id) => store.get(id);
    const sel = selection.map((id) => store.get(id)).filter(Boolean);
    const objs = sel.length ? sel.flatMap((o) => (o.type === 'frame' ? all.filter((x) => x.id === o.id || (x.x >= o.x && x.y >= o.y && x.x + x.w <= o.x + o.w && x.y + x.h <= o.y + o.h)) : [o])) : all;
    const name = (title || 'board').replace(/[^\w-]+/g, '_');
    if (kind === 'png') await exportPNG(objs, get, name);
    if (kind === 'svg') exportSVG(objs, get, name);
    if (kind === 'pdf') await exportPDF(objs, get, name);
  };
  const saveTitle = async () => {
    if (!editor || !title.trim() || title === info.board.title) return;
    try { await api(`/boards/${boardId}`, { method: 'PATCH', body: { title } }); } catch (e) { toast(e.message); }
  };
  const openPanel = (p) => setPanel(panel === p ? null : p);
  const toggleMap = () => setShowMap((v) => { localStorage.setItem('mirro_minimap', v ? '0' : '1'); return !v; });

  if (error) return <div className="splash"><div className="center-card"><div className="error">{error}</div><Link to="/">← Back to boards</Link></div></div>;
  if (!info) return <div className="splash"><div className="spinner" /> Loading board…</div>;

  const connected = status === 'connected' && online;
  const unresolved = comments.filter((c) => !c.parentId && !c.resolved).length;

  return (
    <div className="board-page">
      <header className="topbar">
        <div className="row gap">
          <Link to="/" className="icon-link" title="All boards"><span className="logo" /></Link>
          <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} readOnly={!editor} aria-label="Board title" />
          <span className={`tag role-${role}`}>{role}</span>
          <span className={`status ${connected ? (synced ? 'ok' : 'sync') : 'off'}`} title={connected ? 'Connected' : 'Offline — edits are saved on this device and merge when you reconnect'}>
            <i />{connected ? (synced ? 'Live' : 'Syncing…') : 'Offline · saved locally'}
          </span>
        </div>
        <div className="row gap">
          <Presence presence={presence} me={user.id} session={session} engine={engine} />
          <div className="btn-group">
            <button className={`tb ${panel === 'ai' ? 'on' : ''}`} onClick={() => openPanel('ai')} title="AI facilitator"><Icon name="sparkles" /> <span>AI</span></button>
            <button className={`tb ${panel === 'comments' ? 'on' : ''}`} onClick={() => openPanel('comments')} title="Comments"><Icon name="comment" />{unresolved > 0 && <span className="count">{unresolved}</span>}</button>
            <button className={`tb ${panel === 'history' ? 'on' : ''}`} onClick={() => openPanel('history')} title="Version history"><Icon name="history" /></button>
            <div className="menu-wrap">
              <button className={`tb ${menu === 'export' ? 'on' : ''}`} onClick={() => setMenu(menu === 'export' ? null : 'export')} title="Export"><Icon name="download" /></button>
              {menu === 'export' && (
                <div className="dropdown">
                  <div className="muted small pad">{selection.length ? `Export ${selection.length} selected` : 'Export whole board'}</div>
                  <button onClick={() => doExport('png')}>PNG image</button>
                  <button onClick={() => doExport('svg')}>SVG vector</button>
                  <button onClick={() => doExport('pdf')}>PDF document</button>
                </div>
              )}
            </div>
          </div>
          <button className={`primary share-btn ${panel === 'share' ? 'on' : ''}`} onClick={() => openPanel('share')}><Icon name="share" size={16} /> Share</button>
          <Notifications pingRef={notifPing} />
        </div>
      </header>

      <div className="board-main">
        <Toolbar engine={engine} session={session} tool={tool} editor={editor} stickyColor={stickyColor} setStickyColor={setStickyColor}
          menu={menu} setMenu={setMenu} insertTemplate={insertTemplate} stress={stress} onHelp={() => setHelp(true)} />

        <div className="canvas-wrap" ref={wrapRef} tabIndex={0}>
          <canvas ref={canvasRef} />
          {engine && editing && store?.get(editing) && <TextEditor engine={engine} store={store} id={editing} session={session} onDone={() => setEditing(null)} />}
          {engine && editor && selection.length > 0 && !editing && !['pencil', 'eraser'].includes(tool) && (
            <PropsBar engine={engine} store={store} selection={selection} onComment={() => setPanel('comments')} onEdit={() => setEditing(selection[0])} />
          )}
          {engine && !editor && selection.length === 1 && (
            <div className="propsbar"><button className="ghost sm" onClick={() => setPanel('comments')}><Icon name="comment" size={16} /> Comment</button></div>
          )}
          <div className="corner">
            {engine && showMap && <Minimap engine={engine} store={store} />}
            <div className="zoombar">
              <ZoomControls engine={engine} />
              <span className="sep-v" />
              <button onClick={toggleMap} className={showMap ? 'on' : ''} title="Minimap"><Icon name="map" size={16} /></button>
              <button onClick={() => setHelp(true)} title="Shortcuts (?)"><Icon name="help" size={16} /></button>
            </div>
          </div>
          {engine && <PerfBadge engine={engine} count={count} />}
          {count === 0 && synced && editor && (
            <div className="empty-hint">
              <b>Start collaborating</b>
              <span>Double-click for a sticky · <kbd>P</kbd> to draw · <kbd>?</kbd> shortcuts · or ask ✨ AI to draw a diagram</span>
            </div>
          )}
        </div>

        {panel && (
          <aside className="panel">
            <div className="panel-head">
              <b>{PANEL_TITLES[panel]}</b>
              <button className="icon-only" onClick={() => setPanel(null)} title="Close"><Icon name="x" size={16} /></button>
            </div>
            <Suspense fallback={<div className="panel-body muted">Loading…</div>}>
              {panel === 'ai' && <AiPanel boardId={boardId} session={session} engine={engine} store={store} role={role} selection={selection} jobs={jobs} user={user} toast={toast} />}
              {panel === 'comments' && <CommentsPanel boardId={boardId} comments={comments} reload={loadComments} members={info.members} selection={selection} store={store} role={role} user={user} engine={engine} toast={toast} />}
              {panel === 'history' && <HistoryPanel boardId={boardId} canEditBoard={editor} toast={toast} />}
              {panel === 'share' && <SharePanel boardId={boardId} info={info} role={role} reloadInfo={loadInfo} toast={toast} />}
            </Suspense>
          </aside>
        )}
      </div>
      {help && <ShortcutsHelp onClose={() => setHelp(false)} />}
      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

const Presence = memo(function Presence({ presence, me, session, engine }) {
  const jump = (p) => {
    const st = session?.awareness.getStates().get(p.cid);
    if (st?.cursor) engine?.centerOn(st.cursor.x, st.cursor.y);
  };
  return (
    <div className="presence">
      {presence.slice(0, 6).map((p) => (
        <button key={p.id} className="avatar" style={{ background: p.color }} title={`${p.name}${p.id === me ? ' (you)' : ''} — click to jump to their cursor`} onClick={() => jump(p)}>
          {p.name[0]}
        </button>
      ))}
      {presence.length > 6 && <span className="avatar more" title={presence.slice(6).map((p) => p.name).join(', ')}>+{presence.length - 6}</span>}
    </div>
  );
});

const Toolbar = memo(function Toolbar({ engine, session, tool, editor, stickyColor, setStickyColor, menu, setMenu, insertTemplate, stress, onHelp }) {
  useEngineEvent(engine, 'pen');
  return (
    <div className="toolbar" onPointerDown={(e) => e.stopPropagation()}>
      {TOOLS.map(([id, icon, label, key]) => (
        <button key={id} className={`tool ${tool === id ? 'on' : ''}`} data-tool={id} title={`${label} (${key})`} disabled={!editor && !['select', 'hand'].includes(id)} onClick={() => engine?.setTool(id)}>
          <Icon name={icon} size={19} />
        </button>
      ))}
      <div className="sep" />
      <button className="tool" title="Undo (⌘/Ctrl+Z)" disabled={!editor} onClick={() => session?.history.undo()}><Icon name="undo" size={19} /></button>
      <button className="tool" title="Redo (⌘/Ctrl+Shift+Z)" disabled={!editor} onClick={() => session?.history.redo()}><Icon name="redo" size={19} /></button>
      <div className="menu-wrap">
        <button className={`tool ${menu === 'tpl' ? 'on' : ''}`} title="Templates & more" disabled={!editor} onClick={() => setMenu(menu === 'tpl' ? null : 'tpl')}><Icon name="template" size={19} /></button>
        {menu === 'tpl' && (
          <div className="dropdown side">
            <div className="muted small pad">Insert template</div>
            {TEMPLATES.filter((t) => t.id !== 'blank').map((t) => <button key={t.id} onClick={() => insertTemplate(t.id)}>{t.name}</button>)}
            <div className="muted small pad">Performance</div>
            <button onClick={() => stress(2000)}>Add 2,000 objects (stress test)</button>
            <button onClick={onHelp}>Keyboard shortcuts</button>
          </div>
        )}
      </div>

      {/* contextual options flyout */}
      {editor && tool === 'sticky' && (
        <div className="flyout">
          {STICKY_COLORS.map((c) => <button key={c} className={`swatch ${stickyColor === c ? 'on' : ''}`} style={{ background: c }} title="Sticky colour" onClick={() => setStickyColor(c)} />)}
        </div>
      )}
      {editor && tool === 'pencil' && engine && (
        <div className="flyout">
          {PEN_COLORS.map((c) => <button key={c} className={`swatch round ${engine.penColor === c ? 'on' : ''}`} style={{ background: c }} title="Ink colour" onClick={() => engine.setPen({ color: c })} />)}
          <span className="sep-v" />
          {PEN_WIDTHS.map((w) => (
            <button key={w} className={`width-btn ${engine.penWidth === w ? 'on' : ''}`} title={`${w}px`} onClick={() => engine.setPen({ width: w })}>
              <span style={{ width: w + 2, height: w + 2, background: engine.penColor }} />
            </button>
          ))}
        </div>
      )}
      {editor && tool === 'eraser' && <div className="flyout hint">Drag over ink strokes to erase</div>}
    </div>
  );
});

function ZoomControls({ engine }) {
  const cam = useCamera(engine);
  return (
    <>
      <button onClick={() => engine?.zoomBy(1 / 1.2)} title="Zoom out"><Icon name="minus" size={16} /></button>
      <button className="zoom-pct" onClick={() => engine?.setCamera({ zoom: 1 })} title="Reset to 100%">{Math.round(cam.zoom * 100)}%</button>
      <button onClick={() => engine?.zoomBy(1.2)} title="Zoom in"><Icon name="plus" size={16} /></button>
      <button onClick={() => engine?.fitTo()} title="Zoom to fit (Shift+1)"><Icon name="fit" size={16} /></button>
    </>
  );
}

function PerfBadge({ engine, count }) {
  const [s, setS] = useState({});
  useEffect(() => {
    const t = setInterval(() => setS({ drawn: engine.stats.drawn, ms: engine.stats.frameMs, load: window.__mirroLoadMs }), 1000);
    return () => clearInterval(t);
  }, [engine]);
  return (
    <div className="perf" title="Render stats">
      {count} objects{s.drawn !== undefined ? ` · ${s.drawn} drawn · ${s.ms?.toFixed(1)} ms/frame` : ''}{s.load ? ` · loaded in ${s.load} ms` : ''}
    </div>
  );
}

function TextEditor({ engine, store, id, session, onDone }) {
  const cam = useCamera(engine);
  const o = store.get(id);
  const ref = useRef(null);
  const [val, setVal] = useState(o?.text || '');
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, [id]);
  if (!o) return null;
  const z = cam.zoom;
  const isFrame = o.type === 'frame', isConn = o.type === 'connector';
  let style;
  if (isFrame) style = { left: (o.x - cam.x) * z, top: (o.y - cam.y) * z - 34, width: Math.max(160, o.w * z), height: 30, fontSize: 14 };
  else if (isConn) {
    const a = o.from && store.get(o.from), b = o.to && store.get(o.to);
    const mx = a && b ? (a.x + a.w / 2 + b.x + b.w / 2) / 2 : o.x + o.w / 2, my = a && b ? (a.y + a.h / 2 + b.y + b.h / 2) / 2 : o.y + o.h / 2;
    style = { left: (mx - cam.x) * z - 110, top: (my - cam.y) * z - 17, width: 220, height: 34, fontSize: 14, textAlign: 'center' };
  } else {
    style = {
      left: (o.x - cam.x) * z, top: (o.y - cam.y) * z, width: o.w * z, height: Math.max(o.h * z, 30), fontSize: (o.fontSize || 16) * z,
      padding: `${(o.type === 'text' ? 4 : 14) * z}px`, textAlign: o.type === 'rect' || o.type === 'ellipse' ? 'center' : 'left',
      background: o.type === 'sticky' ? o.fill : 'rgba(255,255,255,0.95)',
    };
  }
  const commit = (v) => {
    setVal(v);
    const m = objectsMap(session.doc).get(id);
    if (m) session.transact(() => m.set('text', v));
  };
  return (
    <textarea ref={ref} className="text-editor" style={style} value={val} placeholder={isConn ? 'Connector label' : 'Type…'}
      onChange={(e) => commit(e.target.value)} onBlur={onDone}
      onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey || isFrame || isConn))) { e.preventDefault(); onDone(); } e.stopPropagation(); }} />
  );
}

function PropsBar({ engine, store, selection, onComment, onEdit }) {
  const cam = useCamera(engine);
  useEngineEvent(engine, 'selectionData');
  const objs = selection.map((id) => store.get(id)).filter(Boolean);
  const pos = useMemo(() => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity;
    for (const o of objs) { if (o.type === 'connector') continue; x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y); x2 = Math.max(x2, o.x + o.w); }
    if (x1 === Infinity) return { left: '50%', top: 14 };
    const p = engine.toScreen((x1 + x2) / 2, y1);
    return { left: Math.max(190, Math.min(p.x, engine.size.width - 190)), top: Math.max(10, p.y - 66) };
  }, [objs, engine, cam]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!objs.length) return null;
  const types = new Set(objs.map((o) => o.type));
  const only = (t) => types.size === 1 && types.has(t);
  const first = objs[0];
  const fs = first.fontSize || 16;
  const fills = only('sticky') ? STICKY_COLORS : SHAPE_FILLS;
  return (
    <div className="propsbar floating" style={pos} onPointerDown={(e) => e.stopPropagation()}>
      {only('path') ? (
        <>
          {PEN_COLORS.map((c) => <button key={c} className={`swatch round ${first.stroke === c ? 'on' : ''}`} style={{ background: c }} title="Ink colour" onClick={() => engine.updateSelected({ stroke: c })} />)}
          <span className="sep-v" />
          {PEN_WIDTHS.map((w) => (
            <button key={w} className={`width-btn ${first.strokeWidth === w ? 'on' : ''}`} title={`${w}px`} onClick={() => engine.updateSelected({ strokeWidth: w })}>
              <span style={{ width: w + 2, height: w + 2, background: first.stroke || '#0f172a' }} />
            </button>
          ))}
        </>
      ) : !types.has('connector') && !types.has('path') ? (
        <>
          {fills.map((c) => (
            <button key={c} className={`swatch ${first.fill === c ? 'on' : ''}`} style={{ background: c === 'transparent' ? 'repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 50%/8px 8px' : c }} title={c} onClick={() => engine.updateSelected({ fill: c })} />
          ))}
          <span className="sep-v" />
          <button className="ghost sm" title="Smaller text" onClick={() => engine.updateSelected({ fontSize: Math.max(8, fs - 2) })}>A−</button>
          <button className="ghost sm" title="Larger text" onClick={() => engine.updateSelected({ fontSize: Math.min(120, fs + 2) })}>A+</button>
        </>
      ) : only('connector') ? (
        <button className="ghost sm" onClick={() => engine.updateSelected({ arrow: first.arrow === 'none' ? 'end' : 'none' })}>{first.arrow === 'none' ? '→ Arrow' : '— Line'}</button>
      ) : null}
      {objs.length === 1 && first.type !== 'path' && <button className="icon-only" title="Edit text (Enter)" onClick={onEdit}><Icon name="edit" size={16} /></button>}
      <span className="sep-v" />
      <button className="icon-only" title="Bring to front" onClick={() => engine.bringToFront()}><Icon name="front" size={16} /></button>
      <button className="icon-only" title="Send to back" onClick={() => engine.sendToBack()}><Icon name="back" size={16} /></button>
      <button className="icon-only" title="Duplicate (⌘/Ctrl+D)" onClick={() => engine.duplicate()}><Icon name="copy" size={16} /></button>
      <button className="icon-only" title="Comment" onClick={onComment}><Icon name="comment" size={16} /></button>
      <button className="icon-only danger" title="Delete (Del)" onClick={() => engine.deleteSelection()}><Icon name="trash" size={16} /></button>
      {objs.length > 1 && <span className="muted small sel-count">{objs.length} selected</span>}
    </div>
  );
}

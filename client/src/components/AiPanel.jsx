import { useRef, useState } from 'react';
import { canEdit, canComment, undoAiOp, redoAiOp } from '@mirro/shared';
import { api, timeAgo } from '../api.js';
import { AI_UNDO } from '../board/collab.js';

const KIND_LABEL = { cluster: '🧩 Cluster notes', diagram: '🗺️ Text → diagram', summary: '📝 Summary', critique: '🔍 Design critique', ideas: '🎙️ Voice ideas' };
const EXAMPLES = ['Draw the architecture of a URL shortener', 'Chat app with presence and push notifications', 'E-commerce checkout flow', 'Signup -> Verify email -> Onboarding -> First board'];

export default function AiPanel({ boardId, session, engine, store, role, selection, jobs, user, toast }) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState('');
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const rec = useRef(null);
  const editor = canEdit(role);
  const stickies = selection.map((id) => store?.get(id)).filter((o) => o && (o.type === 'sticky' || o.type === 'text') && o.text);
  const allStickies = store ? store.all().filter((o) => o.type === 'sticky' && o.text).length : 0;

  const run = async (kind, body = {}) => {
    setBusy(kind);
    try {
      const c = engine.viewCenter();
      await api(`/boards/${boardId}/ai/${kind}`, { method: 'POST', body: { x: Math.round(c.x - 300), y: Math.round(c.y - 200), ...body } });
    } catch (e) { toast(e.message); } finally { setBusy(''); }
  };

  const toggleVoice = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      const t = window.prompt('Speech recognition is not supported in this browser. Type or paste your ideas instead:');
      if (t) run('ideas', { text: t });
      return;
    }
    if (listening) { rec.current?.stop(); return; }
    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    let finalText = '';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += `${e.results[i][0].transcript}. `;
        else interim += e.results[i][0].transcript;
      }
      setTranscript(finalText + interim);
    };
    r.onerror = (e) => toast(`Voice: ${e.error}`);
    r.onend = () => { setListening(false); if (finalText.trim()) run('ideas', { text: finalText }); };
    rec.current = r;
    setTranscript('');
    setListening(true);
    r.start();
  };

  const zoomTo = (j) => {
    const objs = (j.created || []).map((id) => store.get(id)).filter(Boolean);
    if (objs.length) engine.fitTo(objs);
    else if (j.modified) engine.fitTo(Object.keys(j.modified).map((id) => store.get(id)).filter(Boolean));
  };

  return (
    <div className="panel-body">
      <div className="ai-card">
        <b>🧩 Cluster sticky notes</b>
        <div className="muted small">Groups notes into labelled theme frames on the canvas.</div>
        <button className="primary sm" disabled={!editor || busy || (stickies.length < 2 && allStickies < 2)} onClick={() => run('cluster', { objectIds: stickies.length >= 2 ? stickies.map((o) => o.id) : [] })}>
          {stickies.length >= 2 ? `Cluster ${stickies.length} selected notes` : `Cluster all notes (${allStickies})`}
        </button>
      </div>
      <div className="ai-card">
        <b>🗺️ Text to diagram</b>
        <textarea rows={2} placeholder="e.g. draw the architecture of a URL shortener" value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={!editor} />
        <div className="chips">{EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => setPrompt(x)}>{x}</button>)}</div>
        <button className="primary sm" disabled={!editor || busy || !prompt.trim()} onClick={() => run('diagram', { prompt })}>Generate editable diagram</button>
      </div>
      <div className="ai-card row-2">
        <button className="secondary" disabled={!editor || !!busy} onClick={() => run('summary')}>📝 Summarise board + action items</button>
        <button className="secondary" disabled={!canComment(role) || !!busy} onClick={() => run('critique')}>🔍 Critique my system design</button>
        <button className={`secondary ${listening ? 'rec' : ''}`} disabled={!editor} onClick={toggleVoice}>{listening ? '⏹ Stop & add stickies' : '🎙️ Voice → sticky notes'}</button>
      </div>
      {listening && <div className="transcript">{transcript || 'Listening…'}</div>}
      {!editor && <div className="muted small">Your role ({role}) can't run AI actions that edit the board.</div>}

      <h4>Activity</h4>
      {jobs.length === 0 && <div className="muted small">AI results land as normal board edits: synced to everyone and undoable by anyone (or Ctrl+Z for whoever asked).</div>}
      {jobs.map((j) => (
        <div key={j.id} className={`job ${j.status}`}>
          <div className="row between">
            <b>{KIND_LABEL[j.kind] || j.kind}</b>
            <span className={`tag ${j.status}`}>{j.status}</span>
          </div>
          {j.prompt && <div className="muted small clamp">“{j.prompt}”</div>}
          {(j.status === 'queued' || j.status === 'running') && <div className="progress"><div style={{ width: `${j.progress || 3}%` }} /></div>}
          <div className="muted small">{j.message} · {j.requestedBy?.name} · {timeAgo(j.createdAt || j.updatedAt)}{j.data?.engine ? ` · ${j.data.engine}` : ''}</div>
          {j.kind === 'summary' && j.data?.summary && j.status === 'done' && (
            <div className="summary">
              <p>{j.data.summary}</p>
              {j.data.actionItems?.length > 0 && <ul>{j.data.actionItems.map((a, i) => <li key={i}>{a.text}{a.owner ? ` — ${a.owner}` : ''}</li>)}</ul>}
            </div>
          )}
          {j.kind === 'cluster' && j.data?.themes && <div className="small">{j.data.themes.map((t) => `${t.label} (${t.count})`).join(' · ')}</div>}
          <div className="row gap">
            {j.status === 'done' && (j.created?.length > 0 || Object.keys(j.modified || {}).length > 0) && (
              <>
                <button className="ghost sm" onClick={() => zoomTo(j)}>Zoom to</button>
                {editor && <button className="ghost sm" onClick={() => undoAiOp(session.doc, j.id, user.name, AI_UNDO)}>Undo</button>}
              </>
            )}
            {j.status === 'undone' && editor && <button className="ghost sm" onClick={() => redoAiOp(session.doc, j.id, user.name, AI_UNDO)}>Redo</button>}
            {j.undoneBy && j.status === 'undone' && <span className="muted small">undone by {j.undoneBy}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

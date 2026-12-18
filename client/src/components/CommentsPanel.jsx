import { useMemo, useState } from 'react';
import { canComment } from '@mirro/shared';
import { api, timeAgo } from '../api.js';
import MentionInput from './MentionInput.jsx';

const renderText = (t) => t.split(/(@[\p{L}\p{N}._-]+)/u).map((p, i) => (p.startsWith('@') ? <span key={i} className="mention">{p}</span> : p));

export default function CommentsPanel({ boardId, comments, reload, members, selection, store, role, user, engine, toast }) {
  const [showResolved, setShowResolved] = useState(false);
  const [scope, setScope] = useState('auto');
  const sel = selection.length === 1 ? store?.get(selection[0]) : null;
  const objectId = scope === 'all' ? null : sel?.id || null;
  const threads = useMemo(() => {
    const roots = comments.filter((c) => !c.parentId);
    const replies = new Map();
    comments.filter((c) => c.parentId).forEach((c) => { if (!replies.has(c.parentId)) replies.set(c.parentId, []); replies.get(c.parentId).push(c); });
    return roots
      .filter((r) => (objectId ? r.objectId === objectId : true) && (showResolved || !r.resolved))
      .map((r) => ({ root: r, replies: replies.get(r.id) || [] }))
      .reverse();
  }, [comments, objectId, showResolved]);

  const post = async (text, mentions, extra = {}) => {
    try {
      await api(`/boards/${boardId}/comments`, { method: 'POST', body: { text, mentions, objectId: extra.parentId ? undefined : objectId, ...extra } });
      reload();
    } catch (e) { toast(e.message); }
  };
  const patch = async (id, body) => { try { await api(`/boards/${boardId}/comments/${id}`, { method: 'PATCH', body }); reload(); } catch (e) { toast(e.message); } };
  const del = async (id) => { try { await api(`/boards/${boardId}/comments/${id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message); } };
  const label = (id) => { const o = store?.get(id); return o ? `${o.type}${o.text ? `: ${o.text.slice(0, 30)}` : ''}` : 'deleted object'; };
  const focus = (id) => { const o = store?.get(id); if (o) { engine.select([id]); engine.centerOn(o.x + (o.w || 0) / 2, o.y + (o.h || 0) / 2); } };
  const allowed = canComment(role);

  return (
    <div className="panel-body">
      <div className="row between">
        <div className="seg">
          <button className={scope !== 'all' ? 'on' : ''} onClick={() => setScope('auto')}>{sel ? 'This object' : 'Board'}</button>
          <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All</button>
        </div>
        <label className="small"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> resolved</label>
      </div>
      {allowed ? (
        <MentionInput members={members} onSubmit={(t, m) => post(t, m)} placeholder={objectId ? `Comment on ${label(objectId)} — @ to mention` : 'Comment on the board — @ to mention'} />
      ) : <div className="muted small">Viewers can read comments but not post.</div>}
      {threads.length === 0 && <div className="muted pad">No comments {objectId ? 'on this object' : ''} yet.</div>}
      {threads.map(({ root, replies }) => (
        <div key={root.id} className={`thread ${root.resolved ? 'resolved' : ''}`}>
          {root.objectId && <button className="link small" onClick={() => focus(root.objectId)}>↳ {label(root.objectId)}</button>}
          {[root, ...replies].map((c) => (
            <div key={c.id} className="comment">
              <div className="row between">
                <b className={c.ai ? 'ai-name' : ''}>{c.ai ? '✨ ' : ''}{c.authorName}</b>
                <span className="muted small">{timeAgo(c.createdAt)}</span>
              </div>
              <div className="comment-text">{renderText(c.text)}</div>
              {(c.authorId === user.id || role === 'owner') && <button className="link small danger" onClick={() => del(c.id)}>delete</button>}
            </div>
          ))}
          {allowed && (
            <div className="thread-actions">
              <MentionInput members={members} onSubmit={(t, m) => post(t, m, { parentId: root.id })} placeholder="Reply…" />
              <button className="ghost sm" onClick={() => patch(root.id, { resolved: !root.resolved })}>{root.resolved ? 'Reopen' : 'Resolve'}</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api } from '../api.js';

const ROLES = ['owner', 'editor', 'commenter', 'viewer'];
export default function SharePanel({ boardId, info, role, reloadInfo, toast }) {
  const isOwner = role === 'owner';
  const [email, setEmail] = useState('');
  const [newRole, setNewRole] = useState('editor');
  const [links, setLinks] = useState([]);
  const [linkRole, setLinkRole] = useState('viewer');
  const loadLinks = () => isOwner && api(`/boards/${boardId}/share-links`).then((d) => setLinks(d.links)).catch(() => {});
  useEffect(() => { loadLinks(); /* eslint-disable-next-line */ }, [boardId, isOwner]);
  const url = (t) => `${location.origin}/join/${t}`;
  const act = async (fn, ok) => { try { await fn(); ok && toast(ok); reloadInfo(); loadLinks(); } catch (e) { toast(e.message); } };

  return (
    <div className="panel-body">
      {isOwner && (
        <form className="row gap" onSubmit={(e) => { e.preventDefault(); act(() => api(`/boards/${boardId}/members`, { method: 'POST', body: { email, role: newRole } }), 'Member added').then(() => setEmail('')); }}>
          <input type="email" required placeholder="Invite by email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select value={newRole} onChange={(e) => setNewRole(e.target.value)}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
          <button className="primary sm">Add</button>
        </form>
      )}
      <h4>People with access</h4>
      {info.members.map((m) => (
        <div key={m.id} className="row between member">
          <span><span className="avatar xs" style={{ background: m.color || '#64748b' }}>{m.name[0]}</span> {m.name} <span className="muted small">{m.email}</span></span>
          {isOwner ? (
            <select value={m.role} onChange={(e) => act(() => api(`/boards/${boardId}/members/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }), 'Role updated')}>
              {ROLES.map((r) => <option key={r}>{r}</option>)}
            </select>
          ) : <span className="tag">{m.role}</span>}
        </div>
      ))}
      {isOwner && (
        <>
          <h4>Workspace members get</h4>
          <select value={info.board.defaultRole} onChange={(e) => act(() => api(`/boards/${boardId}`, { method: 'PATCH', body: { defaultRole: e.target.value } }), 'Updated')}>
            {['editor', 'commenter', 'viewer', 'none'].map((r) => <option key={r}>{r}</option>)}
          </select>
          <h4>Share links</h4>
          <div className="row gap">
            <select value={linkRole} onChange={(e) => setLinkRole(e.target.value)}>{['editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}</select>
            <button className="secondary sm" onClick={() => act(async () => { const l = await api(`/boards/${boardId}/share-links`, { method: 'POST', body: { role: linkRole } }); await navigator.clipboard?.writeText(url(l.token)).catch(() => {}); }, 'Link created and copied')}>Create link</button>
          </div>
          {links.map((l) => (
            <div key={l.token} className="link-row">
              <span className="tag">{l.role}</span>
              <input readOnly value={url(l.token)} onFocus={(e) => e.target.select()} />
              <button className="ghost sm" onClick={() => navigator.clipboard?.writeText(url(l.token)).then(() => toast('Copied'))}>Copy</button>
              <button className="ghost sm danger" onClick={() => act(() => api(`/boards/${boardId}/share-links/${l.token}`, { method: 'DELETE' }), 'Link revoked')}>Revoke</button>
            </div>
          ))}
        </>
      )}
      {!isOwner && <div className="muted small">Only owners can change access.</div>}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { TEMPLATES } from '@mirro/shared';
import { api, timeAgo } from '../api.js';
import { useAuth } from '../App.jsx';
import Notifications from '../components/Notifications.jsx';

export default function Dashboard() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const [workspaces, setWorkspaces] = useState([]);
  const [wsId, setWsId] = useState(localStorage.getItem('mirro_ws') || '');
  const [boards, setBoards] = useState([]);
  const [shared, setShared] = useState([]);
  const [members, setMembers] = useState([]);
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState('blank');
  const [invite, setInvite] = useState('');
  const [msg, setMsg] = useState('');

  const loadWs = async () => {
    const d = await api('/workspaces');
    setWorkspaces(d.workspaces);
    if (!d.workspaces.find((w) => w.id === wsId) && d.workspaces[0]) setWsId(d.workspaces[0].id);
  };
  useEffect(() => { loadWs(); api('/boards').then((d) => setShared(d.boards)); /* eslint-disable-next-line */ }, []);
  useEffect(() => {
    if (!wsId) return;
    localStorage.setItem('mirro_ws', wsId);
    api(`/workspaces/${wsId}/boards`).then((d) => setBoards(d.boards)).catch(() => setBoards([]));
    api(`/workspaces/${wsId}/members`).then((d) => setMembers(d.members)).catch(() => setMembers([]));
  }, [wsId]);

  const create = async (e) => {
    e.preventDefault();
    const b = await api(`/workspaces/${wsId}/boards`, { method: 'POST', body: { title: title || 'Untitled board', template } });
    nav(`/board/${b.id}`);
  };
  const newWs = async () => {
    const name = prompt('Workspace name');
    if (!name) return;
    const w = await api('/workspaces', { method: 'POST', body: { name } });
    await loadWs();
    setWsId(w.id);
  };
  const inviteMember = async (e) => {
    e.preventDefault();
    try {
      await api(`/workspaces/${wsId}/members`, { method: 'POST', body: { email: invite } });
      setInvite('');
      setMsg('Member added');
      api(`/workspaces/${wsId}/members`).then((d) => setMembers(d.members));
    } catch (err) { setMsg(err.message); }
  };
  const current = workspaces.find((w) => w.id === wsId);

  return (
    <div className="dash">
      <header className="dash-head">
        <div className="brand"><span className="logo" /> Mirro</div>
        <div className="row gap">
          <Notifications />
          <span className="avatar" style={{ background: user.color }}>{user.name[0]}</span>
          <span>{user.name}</span>
          <button className="ghost" onClick={logout}>Log out</button>
        </div>
      </header>
      <div className="dash-body">
        <aside className="dash-side">
          <div className="side-title">Workspaces <button className="link" onClick={newWs}>+ New</button></div>
          {workspaces.map((w) => (
            <button key={w.id} className={`side-item ${w.id === wsId ? 'active' : ''}`} onClick={() => setWsId(w.id)}>
              {w.name} <span className="muted small">{w.role}</span>
            </button>
          ))}
          {current?.role === 'owner' && (
            <form className="invite" onSubmit={inviteMember}>
              <div className="side-title">Invite to workspace</div>
              <input type="email" placeholder="teammate@email.com" value={invite} onChange={(e) => setInvite(e.target.value)} required />
              <button className="secondary">Add member</button>
              {msg && <div className="muted small">{msg}</div>}
            </form>
          )}
          <div className="side-title">Members</div>
          {members.map((m) => <div key={m.id} className="muted small">{m.name} · {m.role}</div>)}
        </aside>
        <main className="dash-main">
          <form className="create-board" onSubmit={create}>
            <input placeholder="New board title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <select value={template} onChange={(e) => setTemplate(e.target.value)}>
              {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="primary" disabled={!wsId}>Create board</button>
          </form>
          <h3>Boards in {current?.name || '…'}</h3>
          <div className="board-grid">
            {boards.map((b) => (
              <Link key={b.id} to={`/board/${b.id}`} className="board-card">
                <div className="board-thumb" />
                <b>{b.title}</b>
                <span className="muted small">{b.role} · {timeAgo(b.updatedAt)}</span>
              </Link>
            ))}
            {boards.length === 0 && <div className="muted">No boards yet — create one above.</div>}
          </div>
          {shared.length > 0 && (
            <>
              <h3>Shared with me</h3>
              <div className="board-grid">
                {shared.map((b) => (
                  <Link key={b.id} to={`/board/${b.id}`} className="board-card">
                    <div className="board-thumb shared" />
                    <b>{b.title}</b>
                    <span className="muted small">{b.role}</span>
                  </Link>
                ))}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, timeAgo } from '../api.js';
import Icon from './Icon.jsx';

/** Bell with unread count. `pingRef.current()` lets the board page refresh it on live events. */
export default function Notifications({ pingRef }) {
  const [data, setData] = useState({ unread: 0, notifications: [] });
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const box = useRef(null);
  const load = useCallback(() => api('/notifications').then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    if (pingRef) pingRef.current = load;
    return () => clearInterval(t);
  }, [load, pingRef]);
  useEffect(() => {
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  const markAll = async () => { await api('/notifications/read', { method: 'POST', body: {} }); load(); };
  const openOne = async (n) => {
    await api('/notifications/read', { method: 'POST', body: { ids: [n.id] } });
    setOpen(false);
    load();
    nav(`/board/${n.boardId}${n.objectId ? `?object=${n.objectId}` : '?comments=1'}`);
  };
  return (
    <div className="notif" ref={box}>
      <button className="icon-btn" title="Notifications" onClick={() => setOpen(!open)}>
        <Icon name="bell" size={19} />{data.unread > 0 && <span className="badge">{data.unread}</span>}
      </button>
      {open && (
        <div className="dropdown notif-list">
          <div className="dropdown-head"><b>Notifications</b><button className="link" onClick={markAll}>Mark all read</button></div>
          {data.notifications.length === 0 && <div className="muted pad">Nothing yet. You'll be notified when someone @mentions you or replies.</div>}
          {data.notifications.map((n) => (
            <button key={n.id} className={`notif-item ${n.read ? '' : 'unread'}`} onClick={() => openOne(n)}>
              <div><b>{n.actorName}</b> {n.type === 'mention' ? 'mentioned you' : 'replied'} in <b>{n.boardTitle}</b></div>
              <div className="muted clamp">{n.text}</div>
              <div className="muted small">{timeAgo(n.createdAt)}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

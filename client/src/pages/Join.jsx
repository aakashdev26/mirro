import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';

export default function Join() {
  const { token } = useParams();
  const nav = useNavigate();
  const [err, setErr] = useState('');
  useEffect(() => {
    api(`/share/${token}/accept`, { method: 'POST' })
      .then((d) => nav(`/board/${d.boardId}`, { replace: true }))
      .catch((e) => setErr(e.message));
  }, [token, nav]);
  return <div className="splash">{err ? <span className="error">{err}</span> : 'Joining board…'}</div>;
}

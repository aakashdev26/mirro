import { createContext, lazy, Suspense, useContext, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, getToken, setToken } from './api.js';
import Login from './pages/Login.jsx';
// route-level code splitting: login stays tiny, the canvas bundle loads only on a board
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const BoardPage = lazy(() => import('./pages/BoardPage.jsx'));
import Join from './pages/Join.jsx';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export default function App() {
  const [user, setUser] = useState(undefined);
  const location = useLocation();

  useEffect(() => {
    // Allow ?token=<jwt> (e.g. tokens from /api/eval/session) to log a browser in directly.
    const qs = new URLSearchParams(location.search);
    const t = qs.get('token');
    if (t) {
      setToken(t);
      qs.delete('token');
      const rest = qs.toString();
      window.history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : ''));
    }
    if (!getToken()) return setUser(null);
    api('/auth/me').then((d) => setUser(d.user)).catch(() => { setToken(null); setUser(null); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const auth = {
    user,
    login: (token, u) => { setToken(token); setUser(u); },
    logout: () => { setToken(null); setUser(null); },
  };
  if (user === undefined) return <div className="splash">Loading…</div>;
  const guard = (el) => (user ? el : <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />);
  return (
    <AuthCtx.Provider value={auth}>
      <Suspense fallback={<div className="splash"><div className="spinner" /></div>}>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/" element={guard(<Dashboard />)} />
        <Route path="/board/:boardId" element={guard(<BoardPage />)} />
        <Route path="/join/:token" element={guard(<Join />)} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </AuthCtx.Provider>
  );
}

import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { User } from './db.js';

export const signToken = (user, expiresIn = '30d') =>
  jwt.sign({ sub: String(user._id), name: user.name }, config.jwtSecret, { expiresIn });

export function verifyToken(token) {
  try {
    const p = jwt.verify(token, config.jwtSecret);
    return { userId: p.sub, name: p.name };
  } catch {
    return null;
  }
}

export const bearer = (req) => {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return req.query?.token || null;
};

const COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899'];
export const colorFor = (s) => COLORS[[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

export function requireAuth(req, res, next) {
  const t = bearer(req);
  const p = t && verifyToken(t);
  if (!p) return res.status(401).json({ error: 'unauthorized' });
  req.user = p;
  next();
}

export const publicUser = (u) => ({ id: String(u._id), email: u.email, name: u.name, color: u.color || colorFor(u._id) });
export const loadUser = (id) => User.findById(id).lean();

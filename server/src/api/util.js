import { resolveRole } from '../access.js';
import { roleRank } from '@mirro/shared';

export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Middleware: require at least `min` role on req.params.boardId. */
export const requireRole = (min) => ah(async (req, res, next) => {
  const role = await resolveRole(req.user.userId, req.params.boardId);
  if (!role) throw new HttpError(403, 'no access to this board');
  if (roleRank(role) < roleRank(min)) throw new HttpError(403, `requires ${min} role (you are ${role})`);
  req.role = role;
  next();
});

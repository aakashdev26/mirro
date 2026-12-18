import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User, Workspace } from '../../db.js';
import { signToken, requireAuth, publicUser, colorFor } from '../../auth.js';
import { ah, HttpError } from '../util.js';

const r = Router();

const Register = z.object({ email: z.string().email(), name: z.string().min(1).max(60), password: z.string().min(6).max(200) });
r.post('/register', ah(async (req, res) => {
  const b = Register.parse(req.body);
  if (await User.exists({ email: b.email.toLowerCase() })) throw new HttpError(409, 'email already registered');
  const user = await User.create({ email: b.email, name: b.name, passwordHash: await bcrypt.hash(b.password, 10) });
  user.color = colorFor(user._id);
  await user.save();
  await Workspace.create({ name: `${b.name}'s workspace`, ownerId: user._id, members: [{ userId: user._id, role: 'owner' }] });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

r.post('/login', ah(async (req, res) => {
  const { email, password } = z.object({ email: z.string(), password: z.string() }).parse(req.body);
  const user = await User.findOne({ email: email.toLowerCase().trim() });
  if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) throw new HttpError(401, 'invalid email or password');
  res.json({ token: signToken(user), user: publicUser(user) });
}));

r.get('/me', requireAuth, ah(async (req, res) => {
  const user = await User.findById(req.user.userId);
  if (!user) throw new HttpError(401, 'user not found');
  res.json({ user: publicUser(user) });
}));

export default r;

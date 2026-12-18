import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { config } from '../config.js';
import authRoutes from './routes/auth.js';
import workspaceRoutes from './routes/workspaces.js';
import boardRoutes from './routes/boards.js';
import commentRoutes from './routes/comments.js';
import aiRoutes from './routes/ai.js';
import evalRoutes from './routes/eval.js';

export function createApp(dm, { serveClient = config.serveClient } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(cors());
  app.use(compression());
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true, instance: config.instanceId, mode: config.mode, evalHooks: config.enableEvalHooks }));
  if (config.enableEvalHooks) app.use('/api', evalRoutes(dm));
  app.use('/api/auth', authRoutes);
  app.use('/api', workspaceRoutes(dm));
  app.use('/api', boardRoutes(dm));
  app.use('/api', commentRoutes(dm));
  app.use('/api', aiRoutes(dm));
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../client/dist');
  if (serveClient && fs.existsSync(dist)) {
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.get(/^(?!\/api|\/ws).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'invalid request', details: err.issues });
    if (err.name === 'CastError') return res.status(400).json({ error: 'invalid id' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err.message || 'server error' });
  });
  return app;
}

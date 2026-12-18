import 'dotenv/config';
import os from 'node:os';
import crypto from 'node:crypto';

const bool = (v, d = false) => (v === undefined ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

export const config = {
  mode: process.env.MODE || 'all', // all | api | sync | worker | api+sync ...
  port: Number(process.env.PORT || 4000),
  mongoUrl: process.env.MONGO_URL || 'mongodb://127.0.0.1:27017/mirro',
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-me',
  enableEvalHooks: bool(process.env.ENABLE_EVAL_HOOKS, false),
  anthropicModel: process.env.AI_MODEL || 'claude-opus-5-5',
  aiEnabled: bool(process.env.AI_ENABLED, true),
  publicUrl: process.env.PUBLIC_URL || '',
  serveClient: bool(process.env.SERVE_CLIENT, true),
  queuePrefix: process.env.QUEUE_PREFIX || 'mirro',
  instanceId: process.env.INSTANCE_ID || `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`,
  // persistence tuning
  flushDelayMs: Number(process.env.FLUSH_DELAY_MS || 40),
  compactEvery: Number(process.env.COMPACT_EVERY || 200),
  autoVersionMinutes: Number(process.env.AUTO_VERSION_MINUTES || 10),
  docIdleMs: Number(process.env.DOC_IDLE_MS || 30000),
};

export const hasAnthropicCreds = () =>
  !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);

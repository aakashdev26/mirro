import Redis from 'ioredis';
import { config } from './config.js';

let pub, sub;
const opts = { maxRetriesPerRequest: null, enableReadyCheck: true };

export function getPub() {
  if (!pub) pub = new Redis(config.redisUrl, opts);
  return pub;
}
export function getSub() {
  if (!sub) sub = new Redis(config.redisUrl, opts);
  return sub;
}
/** BullMQ wants its own connections; give it a factory. */
export const bullConnection = () => new Redis(config.redisUrl, opts);

export async function closeRedis() {
  await Promise.allSettled([pub?.quit(), sub?.quit()]);
  pub = sub = undefined;
}

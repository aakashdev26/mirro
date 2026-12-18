import { Queue } from 'bullmq';
import { bullConnection } from '../redis.js';
import { config } from '../config.js';

export const QUEUE_NAME = 'mirro-ai';
let queue;
export function getQueue() {
  if (!queue) queue = new Queue(QUEUE_NAME, { connection: bullConnection(), prefix: config.queuePrefix });
  return queue;
}
export const enqueueAi = (data) =>
  getQueue().add(data.kind, data, { jobId: data.jobId, attempts: 2, backoff: { type: 'fixed', delay: 1500 }, removeOnComplete: 200, removeOnFail: 200 });
export async function closeQueue() { await queue?.close(); queue = undefined; }

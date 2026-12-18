// Local MongoDB without installing anything: a real mongod binary managed by
// mongodb-memory-server, persisted to ./.data/mongo. Use MONGO_URL in prod.
import { MongoMemoryServer } from 'mongodb-memory-server';
import fs from 'node:fs';
const dbPath = new URL('../.data/mongo', import.meta.url).pathname;
fs.mkdirSync(dbPath, { recursive: true });
const port = Number(process.env.MONGO_PORT || 27017);
const m = await MongoMemoryServer.create({ instance: { port, dbPath, storageEngine: 'wiredTiger' } });
console.log(`[mongo] ${m.getUri()} (data in ${dbPath})`);
const stop = async () => { await m.stop({ doCleanup: false }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);

// npm run dev: local MongoDB (if none running) + server (watch) + Vite client.
import { spawn } from 'node:child_process';
import net from 'node:net';
const up = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.end(); r(true); }); s.on('error', () => r(false)); });
const run = (name, cmd, args, env = {}, cwd = process.cwd()) => {
  const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const out = (d) => process.stdout.write(d.toString().split('\n').filter(Boolean).map((l) => `[${name}] ${l}`).join('\n') + '\n');
  p.stdout.on('data', out); p.stderr.on('data', out);
  return p;
};
const procs = [];
if (!process.env.MONGO_URL && !(await up(27017))) {
  procs.push(run('mongo', 'node', ['scripts/dev-mongo.js']));
  for (let i = 0; i < 120 && !(await up(27017)); i++) await new Promise((r) => setTimeout(r, 500));
}
if (!(await up(6379)) && !process.env.REDIS_URL) console.warn('⚠ Redis is not running on :6379 — start it (e.g. `brew services start redis` or `docker run -p 6379:6379 redis`).');
let port = Number(process.env.PORT || 4000);
while (await up(port)) port++; // first free port
procs.push(run('server', 'node', ['--watch-path=server/src', '--watch-path=shared', 'server/src/main.js'], { ENABLE_EVAL_HOOKS: process.env.ENABLE_EVAL_HOOKS || 'true', PORT: String(port) }));
procs.push(run('client', 'npx', ['vite', '--host'], { MIRRO_SERVER: `http://localhost:${port}` }, new URL('../client', import.meta.url).pathname));
console.log(`Mirro dev: open the client URL printed by Vite below (API/WS on :${port})`);
const stop = () => { procs.forEach((p) => p.kill('SIGTERM')); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);

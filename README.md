# Mirro

**A realtime collaborative whiteboard with an AI facilitator.**

Many people edit the same infinite canvas at once without conflicts, edits made offline merge
cleanly when the connection returns, and an AI facilitator clusters sticky notes, turns text
into diagrams, summarises the board and critiques system designs. Every AI result is an ordinary
CRDT edit, so anyone on the board can undo it.

**Stack (MERN + realtime):** MongoDB · Express 5 · React 19 (Vite, Canvas2D) · Node.js 20 ·
Yjs CRDT · Redis pub/sub · BullMQ · Claude (`claude-opus-5-5`, structured outputs)

---

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Project layout](#project-layout)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [Test hooks (automated evaluation)](#test-hooks-automated-evaluation)
- [REST API overview](#rest-api-overview)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Tests](#tests)
- [Deployment](#deployment)
- [Troubleshooting](#troubleshooting)

---

## Features

| Area | What you get | Where it lives |
|---|---|---|
| **M1 · Accounts and permissions** | Email/password sign-up (JWT), workspaces, boards, four roles (owner / editor / commenter / viewer) enforced on the server for both REST and websocket, share links | `server/src/access.js`, `api/util.js#requireRole`, `collab/syncServer.js`, Share panel |
| **M2 · Canvas** | Infinite pan/zoom; sticky, rectangle, ellipse, text, connector, frame and freehand ink; select, marquee, move, resize; per-user undo/redo | `client/src/board/engine.js`, `render.js` |
| **M3 · Realtime** | CRDT sync, live cursors with names, remote selections, 10+ concurrent editors, automatic reconnect, offline edits merged on reconnect | Yjs + y-websocket + y-indexeddb, `server/src/collab/*` |
| **M4 · Persistence** | Snapshot + append-only update log with compaction, version history with restore, 2,000-object boards load in under 2 s | `collab/persistence.js`, `collab/history.js`, History panel |
| **M5 · Comments** | Threads on objects, @mentions with autocomplete, live reply/mention notifications | `api/routes/comments.js`, Comments panel, bell menu |
| **M6 · AI facilitator** | Cluster stickies into themed frames, text → diagram, summary + action items. Runs asynchronously with live progress, lands as a CRDT edit and can be undone by anyone (Ctrl+Z for the person who ran it) | `server/src/ai/*`, `shared/aiOps.js`, AI panel |
| **G1 · Export and templates** | PNG / SVG / PDF of the whole board or the selection; retro, user-journey and brainstorm templates | `client/src/board/export.js`, `shared/templates.js` |
| **G2 · Performance** | Viewport culling + text level-of-detail: about 1 ms per frame while panning 2,000 objects | `render.js`; "＋ → Add 2,000 objects" stress button |
| **Pencil and eraser** | Freehand ink in 6 colours and 3 widths; other people see the stroke while it is drawn; one stroke = one undo step | `engine.js` (draw/erase, stroke simplification), `render.js` (cached `Path2D`) |
| **Bonus** | Voice → sticky notes (Web Speech API + AI splitting), AI "critique my system design" leaves comments, realtime across 2 sync instances via Redis pub/sub | AI panel, `docker-compose.yml`, `tests/multi-instance.test.js` |

**UI:** icon toolbar with pop-out colour and width menus, floating properties bar for the
selection, minimap, zoom bar, presence avatars (click to jump to a collaborator) and a
shortcuts sheet (`?`).

**Without an Anthropic API key** the AI features use built-in deterministic fallbacks
(TF-IDF clustering, diagram templates, extractive summary, rule-based critique), so the whole
app still works end to end.

---

## Quick start

**Requirements**

- Node.js **20+**
- Redis on `localhost:6379`: `brew services start redis` or `docker run -p 6379:6379 redis`
- MongoDB is **optional** locally. If nothing is listening on `27017`, `npm run dev` starts a
  real `mongod` through mongodb-memory-server and keeps its data in `.data/mongo`.

```bash
git clone <this repo>
cd mirro
cp .env.example .env      # optional: set ANTHROPIC_API_KEY for Claude-powered AI
npm install
npm run dev               # Mongo (if needed) + API/sync/worker + Vite client
```

Open the URL Vite prints (default `http://localhost:5173`), **sign up** with any email and
password, create a board and start drawing. Open the same board in a second window, or share
it from the Share panel, to see realtime collaboration.

There are no built-in demo accounts. For a quick multi-user session without signing up, use
the [test hooks](#test-hooks-automated-evaluation).

**Production-style, single process:**

```bash
npm run build
ENABLE_EVAL_HOOKS=true npm start          # client + API + websocket on http://localhost:4000
```

---

## Architecture

```
            browser (React + Canvas2D + Yjs + IndexedDB)
                 │  REST /api/*          │  websocket /ws/<boardId>
                 ▼                       ▼
          ┌────────────┐          ┌────────────┐   ┌────────────┐
          │    api     │          │  sync #1   │   │  sync #2   │   … N instances
          │  Express   │          │ y-websocket│   │ y-websocket│
          └─────┬──────┘          └─────┬──────┘   └─────┬──────┘
                │   enqueue AI jobs     │   Redis pub/sub fan-out
                ▼                       ▼                ▼
          ┌────────────┐          ┌───────────────────────────────┐
          │   worker   │◀────────▶│            Redis              │
          │  BullMQ +  │          │  board channels · AI queue ·  │
          │   Claude   │          │  compaction locks             │
          └─────┬──────┘          └───────────────────────────────┘
                │                                 
                ▼                                 
          ┌──────────────────────────────────────────────────────┐
          │ MongoDB: users, workspaces, boards, share links,     │
          │ doc snapshots + update log, versions, comments,      │
          │ notifications                                        │
          └──────────────────────────────────────────────────────┘
```

All services are built from one codebase and selected with `MODE`:

| `MODE` | Responsibility |
|---|---|
| `api` | Auth (JWT), workspaces, boards, roles, share links, objects REST (incl. test hooks), comments, notifications, versions, AI job enqueue; serves the built client |
| `sync` | y-websocket protocol server with role enforcement and presence; scales horizontally through Redis fan-out |
| `worker` | Asynchronous AI jobs on BullMQ: cluster, diagram, summary, critique, voice ideas |
| `all` (default) | All three in one process, the simplest way to run it |

Key design points (details in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**):

1. **Conflict resolution:** each board object is a `Y.Map` inside a `Y.Map`, so concurrent edits
   to *different* fields of the same object both survive, and concurrent edits to the *same*
   field converge to one deterministic winner on every replica.
2. **Storage:** every update is appended to Mongo (`docupdates`) before it is acknowledged, then
   periodically merged into a versioned snapshot (`docsnapshots`) under a Redis lock. Loading a
   board means one snapshot plus a short tail of updates.
3. **Undo for everyone:** an AI result is written as a CRDT transaction together with a small
   operation record (what it created, and the before/after of what it changed). Undo reverts only
   the fields that still hold the AI's values, so it never overwrites a later human edit, and any
   collaborator can trigger it.

---

## Project layout

```
.
├── client/                 React app (Vite)
│   └── src/
│       ├── board/          canvas engine, renderer, Yjs session, object store, export
│       ├── components/     AI / comments / history / share panels, minimap, icons, shortcuts
│       └── pages/          Login, Dashboard, BoardPage, Join (share links)
├── server/
│   └── src/
│       ├── api/            Express app and routes (auth, workspaces, boards, comments, ai, eval)
│       ├── collab/         DocManager (Yjs docs + Redis fan-out), sync server, persistence, versions
│       ├── ai/             BullMQ queue, worker, Claude client, heuristic fallbacks
│       ├── access.js       role resolution
│       ├── db.js           Mongoose models
│       └── main.js         entry point (MODE = all | api | sync | worker)
├── shared/                 code used by client and server: object schema, AI ops, templates
├── tests/                  vitest (API, CRDT, persistence, AI, multi-instance) + Playwright e2e
├── scripts/                dev runner, local Mongo, websocket load test
├── docs/ARCHITECTURE.md    design notes and walkthrough answers
├── deploy/nginx.conf       gateway for the multi-instance Docker Compose stack
├── Dockerfile, docker-compose.yml, render.yaml
└── .env.example
```

---

## Configuration

Copy `.env.example` to `.env`. Every setting has a working default for local development.

| Variable | Default | Purpose |
|---|---|---|
| `MODE` | `all` | Which services this process runs: `all`, `api`, `sync`, `worker` (or combinations like `api+sync`) |
| `PORT` | `4000` | HTTP + websocket port (`npm run dev` picks the first free port from 4000) |
| `MONGO_URL` | `mongodb://127.0.0.1:27017/mirro` | MongoDB connection string |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis for pub/sub, AI queue and locks |
| `JWT_SECRET` | `dev-secret-change-me` | **Change in production.** Signs login tokens |
| `ENABLE_EVAL_HOOKS` | `false` | Turns on `POST /api/eval/session` |
| `ANTHROPIC_API_KEY` | *(unset)* | Enables Claude for the AI facilitator; heuristic fallbacks are used when unset |
| `AI_MODEL` | `claude-opus-5-5` | Claude model for AI jobs |
| `AI_ENABLED` | `true` | Set `false` to always use the heuristic fallbacks |
| `PUBLIC_URL` | *(empty)* | Public base URL, used in share links |
| `SERVE_CLIENT` | `true` | Serve the built client from the API process |
| `QUEUE_PREFIX` | `mirro` | BullMQ key prefix (lets several stacks share one Redis) |
| `FLUSH_DELAY_MS` | `40` | How long the server batches updates before writing them to Mongo |
| `COMPACT_EVERY` | `200` | Merge the update log into a snapshot after this many updates |
| `AUTO_VERSION_MINUTES` | `10` | Interval for automatic version-history entries |
| `DOC_IDLE_MS` | `30000` | Unload a board from memory after it has been idle this long |

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Local Mongo if needed, server on a free port, Vite dev client with proxy |
| `npm run dev:mongo` | Only the local MongoDB |
| `npm run build` | Production build of the client into `client/dist` |
| `npm start` | Start the server (serves `client/dist` when built) |
| `npm test` | Vitest: API, websocket CRDT, persistence, AI, 2-instance Redis fan-out |
| `npm run test:e2e` | Build, then Playwright in real browsers |
| `npm run test:all` | Both suites |
| `npm run loadtest -- <clients> <ops> <restWriters>` | Websocket + REST load test against `BASE` (default local) |

---

## Test hooks (automated evaluation)

Enabled with `ENABLE_EVAL_HOOKS=true`.

| Endpoint | Behaviour |
|---|---|
| `POST /api/eval/session` | Creates a board and 4 users → `{"board_id","owner_token","editor_token","commenter_token","viewer_token"}` |
| `GET /api/boards/{board_id}/objects` | `{"objects":[{"id","type","x","y","w","h","text",...}]}` (any role) |
| `POST /api/boards/{board_id}/objects` | `{"type":"sticky\|rect\|ellipse\|text\|connector\|frame\|path","x","y","w","h","text"}` → `201 {"id"}` (editor/owner) |
| `PATCH /api/boards/{board_id}/objects/{id}` | Partial update → `{"ok":true,"object":{...}}` (editor/owner) |

Send `Authorization: Bearer <token>`. Writes go through the **same Yjs document** as the canvas
and are durable before the response returns, so open browsers see them live. Viewer and
commenter writes get `403`; a missing or invalid token gets `401`.

Connectors may reference shapes: `{"type":"connector","from":"<id>","to":"<id>"}`.

**Open the board in a browser as a test user:** `http://<host>/board/<board_id>?token=<token>`.
The token is moved to localStorage and removed from the URL.

```bash
curl -s -X POST localhost:4000/api/eval/session
# {"board_id":"…","owner_token":"…","editor_token":"…","commenter_token":"…","viewer_token":"…"}

curl -s -X POST localhost:4000/api/boards/$BOARD/objects \
  -H "Authorization: Bearer $EDITOR" -H 'Content-Type: application/json' \
  -d '{"type":"sticky","x":100,"y":100,"w":200,"h":200,"text":"hello"}'
```

---

## REST API overview

All routes are under `/api` and take `Authorization: Bearer <jwt>` unless noted. `:id` is a board id.

| Group | Routes |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `GET /auth/me` |
| Workspaces | `GET/POST /workspaces` · `GET/POST /workspaces/:wsId/members` · `GET/POST /workspaces/:wsId/boards` · `GET /boards` |
| Board | `GET/PATCH/DELETE /boards/:id` |
| Members | `GET/POST /boards/:id/members` · `PATCH/DELETE /boards/:id/members/:userId` |
| Share links | `GET/POST /boards/:id/share-links` · `DELETE /boards/:id/share-links/:token` · `GET /share/:token` · `POST /share/:token/accept` |
| Objects | `GET/POST /boards/:id/objects` · `POST /boards/:id/objects/bulk` · `GET/PATCH/PUT/DELETE /boards/:id/objects/:objectId` |
| Versions | `GET/POST /boards/:id/versions` · `GET /boards/:id/versions/:versionId/objects` · `POST /boards/:id/versions/:versionId/restore` |
| Comments | `GET/POST /boards/:id/comments` · `PATCH/DELETE /boards/:id/comments/:commentId` |
| Notifications | `GET /notifications` · `POST /notifications/read` |
| AI | `POST /boards/:id/ai/:kind` (`cluster`, `diagram`, `summary`, `ideas`, `critique`) · `GET /boards/:id/ai/jobs/:jobId` · `POST …/jobs/:jobId/undo` · `POST …/jobs/:jobId/redo` |
| Health | `GET /health` (no auth) |

Realtime: `ws(s)://<host>/ws/<boardId>?token=<jwt>` speaks the standard y-websocket protocol
(sync + awareness).

---

## Keyboard shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `V` | Select | `P` | Pencil |
| `H` / hold Space | Pan | `E` | Eraser |
| `S` | Sticky note | `R` | Rectangle |
| `O` | Ellipse | `T` | Text |
| `C` | Connector | `F` | Frame |
| Double-click | Add / edit text | Del / Backspace | Delete |
| Ctrl/Cmd + Z | Undo | Ctrl/Cmd + Shift + Z | Redo |
| Ctrl/Cmd + D | Duplicate | Ctrl/Cmd + C / V | Copy / paste |
| Arrow keys | Nudge | Shift + 1 | Zoom to fit |
| Ctrl + wheel / pinch | Zoom | `?` | Show all shortcuts |

---

## Tests

```bash
npm test               # 17 vitest tests
npm run test:e2e       # 5 Playwright scenarios in real Chromium
BASE=http://localhost:4000 npm run loadtest -- 12 50 40
```

Both suites need Redis running; they start their own in-memory MongoDB and server.

What they check (all passing locally):

- Role matrix on REST and share links; websocket updates from viewers are dropped by the server
- 120 concurrent REST creates by different users: none lost
- 6 websocket clients writing to the same object at once: every client's field survives, the
  contended field converges to one winner, and all replicas match the REST view
- **6 real browsers** editing one board at once converge, with presence for everyone
- Offline edits merge on reconnect (Node client and a real browser using `setOffline`)
- Compaction followed by a cold reload from Mongo is identical; version restore reaches
  connected clients
- A 2,000-object board loads in ~50–80 ms on the server and under 1 s in the browser; panning
  p95 ≈ 1 ms per frame
- Pencil: a second browser sees the stroke while it is being drawn; it syncs as one object and
  can be erased and undone
- AI cluster creates frames with the notes inside them, synced live; another user undoes it
  without overwriting a later human edit; redo works; diagram connectors reference real shapes
- Separate `api`, `sync #1`, `sync #2` and `worker` processes: clients on both sync instances
  converge, presence crosses instances, and AI edits from the worker reach everyone

---

## Deployment

- **Docker Compose** (multi-service: nginx gateway → api, 2 sync instances, worker, Mongo, Redis):
  ```bash
  ANTHROPIC_API_KEY=... docker compose up --build      # http://localhost:8080
  ```
- **Single service (Render / Railway / Fly):** build the `Dockerfile` with `MODE=all` and set
  `MONGO_URL` (e.g. MongoDB Atlas), `REDIS_URL`, `JWT_SECRET`, `ENABLE_EVAL_HOOKS=true`,
  `ANTHROPIC_API_KEY` and `PUBLIC_URL`. A Render blueprint is in `render.yaml`. The websocket
  is served on the same origin at `/ws`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `ECONNREFUSED 127.0.0.1:6379` | Redis is not running; start it (see [Quick start](#quick-start)) |
| Port 4000 or 5173 already in use | `npm run dev` picks the next free server port automatically; Vite does the same and prints the URL |
| AI results look simple / template-like | No `ANTHROPIC_API_KEY` is set, so the heuristic fallbacks are used |
| "Login" asks for an account | There are no default users: sign up, or use `POST /api/eval/session` tokens with `/board/<id>?token=<token>` |
| Playwright says the browser is missing | `npx playwright install chromium` |

# Mirro architecture

```
             ┌──────────────── browser (React + Canvas2D) ─────────────────┐
             │ Y.Doc ── y-indexeddb (offline)   Y.UndoManager (per user)  │
             │   │  y-websocket protocol (sync step1/2, updates, awareness)│
             └───┼──────────────────────────────────────────────┬─────────┘
          wss /ws/<board>?token=                          https /api/*
                 │                                              │
        ┌────────▼────────┐   ┌────────────────┐      ┌─────────▼────────┐
        │ sync #1 (MODE=  │   │ sync #2 (MODE= │      │ API (MODE=api)   │
        │ sync) DocManager│   │ sync)DocManager│      │ auth, workspaces,│
        └───┬─────────┬───┘   └──┬─────────┬───┘      │ roles, objects,  │
            │ publish │ subscribe│         │          │ comments, history│
            ▼         ▼          ▼         ▼          │ DocManager       │
        ┌──────────────── Redis ─────────────────┐    └───┬──────────┬───┘
        │ pub/sub  mirro:board:<id>  (updates,   │◄───────┘          │ enqueue
        │ awareness, app events)  +  BullMQ queue│◄──────────────────┘
        └──────────────────┬─────────────────────┘
                           │ jobs                ┌──────────────────────┐
                           └────────────────────►│ AI worker (MODE=     │──► Claude API
                                                 │ worker) DocManager   │   (structured output)
                                                 └──────────────────────┘
        MongoDB: users, workspaces, boards, sharelinks, comments, notifications,
                 docsnapshots, docupdates, versions
```

Every process that touches a board (sync servers, API, worker) holds it through the
same `DocManager` (`server/src/collab/docManager.js`), so a REST `POST /objects`, an
AI result and a browser drag are all just Yjs updates on the same document.

## 1. How the CRDT resolves a conflict

Board state is a single `Y.Doc`. `objects` is a `Y.Map<id, Y.Map>`: **each object is its
own nested map and each field is its own map entry.**

* **Different fields, same object** (A drags a sticky while B edits its text): both writes
  are independent entries, so both survive. Tested in `tests/server.test.js` ("6 websocket
  clients… every writer's own field survived").
* **Same field, concurrently** (A and B both move the sticky): Yjs stores map values as
  items with a unique id `(clientID, clock)`. Concurrent inserts for the same key are
  ordered deterministically by the YATA rules (origin, then clientID), and the last item in
  that order is the visible value; the rest are tombstoned. Every replica applies the same
  rule to the same set of items, so **every replica picks the same winner regardless of
  the order the updates arrived.** That's last-writer-wins with a deterministic tiebreak and
  no coordinator.
* **Create vs. create**: object ids are random (`newId`), so two creations never collide.
* **Delete vs. edit**: the delete wins (the edited map is gone). Deleting a shape also
  deletes connectors attached to it in the same transaction.
* **z-order** uses `Date.now()+jitter` values instead of a shared counter, so "bring to front"
  never needs a read-modify-write that could conflict.
* Updates are commutative and idempotent: applying the same update twice, or in another
  order, gives the same state. That property is what makes offline merge, reconnect, Redis
  fan-out and snapshot loading simple.

**Offline / reconnect**: the browser persists the doc in IndexedDB. On reconnect the
y-websocket handshake exchanges *state vectors*: the server sends what the client is
missing, and the client sends what the server is missing (the offline edits). Both sides
merge by the rules above.

## 2. How snapshots and updates are stored

MongoDB collections (`server/src/db.js`):

| collection | contents |
|---|---|
| `docupdates` | append-only log of Yjs updates `{boardId, update: Binary, by}` |
| `docsnapshots` | one row per board: merged, garbage-collected state + `version` (for CAS) |
| `versions` | named / auto checkpoints `{state, objectCount, name, createdBy}` for history |

**Write path** (`DocManager.flush`): local updates are batched for ~40ms, merged with
`Y.mergeUpdates`, **inserted into Mongo first, then published to Redis**. Durable-then-publish,
combined with "subscribe to Redis, then read Mongo" when a process loads a board, means a
loader can't miss an update: it was either committed before the read or published after the
subscribe. Duplicates are harmless because updates are idempotent. Clients on the same
instance get the update immediately, before the DB write.

**Load**: `snapshot + all remaining update rows`, merged with `Y.mergeUpdates`, so one
`applyUpdate`. A cold load of a 2,000-object board takes ~50–80ms server-side, and a browser shows
all 2,000 objects ~130ms after navigation (`tests/e2e/board.spec.js`).

**Compaction** (`persistence.js#compact`, every 200 flushes or when a load sees >200
rows): take a Redis lock, read the snapshot and the update rows, merge, round-trip through a
`Y.Doc` so deleted content is GC'd, write the snapshot with **compare-and-set on `version`**,
then delete **exactly the rows that were merged** (by `_id`). A row that commits during
compaction isn't in that list, so it survives. A crash between the two writes leaves
duplicates, which are harmless.

**History**: an auto version is written during compaction (at most every 10 min of activity),
plus manual "Save version". **Restore** first saves a "Before restoring…" version, then
rewrites the live doc to the old object set **as a normal CRDT transaction** (delete extra
objects, create missing ones, set only fields that differ). Connected clients just receive an
update; nobody reloads.

## 3. How the AI edit stays undoable for everyone

1. The API writes a job record into the board's CRDT (`aiJobs` map) and enqueues a BullMQ job.
   Everyone sees "queued → running 40% → done" live, because progress is itself CRDT state.
2. The worker reads the board through `DocManager`, asks Claude for **structured output**
   (zod schema; deterministic heuristics if no key), lays the result out, and applies it in
   **one Yjs transaction** (`shared/aiOps.js#applyAiResult`) that:
   * creates the new objects tagged `aiOp: <jobId>`,
   * applies field changes (e.g. cluster moves notes into theme frames), and
   * writes an **op record** in the same transaction: `created[]`, `createdData[]`,
     and for each modified object `{before, after}` per field.
3. Because the record lives in the CRDT, **any client (or the server) can apply the inverse**
   (`undoAiOp`): delete the created objects and put back `before` values, **only for fields
   that still equal `after`**. A human edit made after the AI isn't clobbered. The inverse is
   an ordinary CRDT edit, so it syncs to everyone and survives reloads; `redoAiOp` re-applies it.
4. For the requester it's also on **Ctrl+Z**: the client keeps its `Y.UndoManager` (local
   edits only) and a stack of its own landed AI ops. Ctrl+Z undoes whichever is newer, and
   Ctrl+Shift+Z redoes. Everyone else gets Undo/Redo buttons in the AI panel, and the REST
   endpoint `POST /api/boards/:id/ai/jobs/:jobId/undo` does the same server-side.

Why not just `Y.UndoManager`? It only tracks the local client's transactions, and the AI edit
arrives from the server as a remote update. Storing an explicit inverse in the document makes
the AI edit undoable by anyone, from any replica, at any time.

## Permissions

`resolveRole(user, board)` (board member role → workspace owner → workspace default role) is
used by every REST route (`requireRole`) and every websocket connection. Viewer/commenter
sockets may sync *down* and share presence, but the sync server **drops their document
updates**. Roles are re-checked every 20s, and revoked sockets are closed with code 4403.

## Performance notes

* Client mirrors the Y.Doc into a plain `Map` **incrementally** from `observeDeep` events.
* Canvas2D renderer: viewport culling, cached text wrapping, text level-of-detail (glyphs
  skipped below 5px), no shadows when zoomed out, the background grid in CSS, renders only when
  dirty, and drag edits coalesced to one transaction per animation frame.
* At 2,000 objects all on screen the frame takes ~1ms (p95) while panning.
* Websocket `permessage-deflate`; Mongo snapshot keeps reloads to two queries.

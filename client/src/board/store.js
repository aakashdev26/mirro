// Plain-JS mirror of the Y.Doc objects, updated INCREMENTALLY from observeDeep
// events (never a full toJSON per change), so 2,000-object boards stay cheap.
import { objectsMap } from '@mirro/shared';

export class ObjectStore {
  constructor(doc) {
    this.ymap = objectsMap(doc);
    this.map = new Map();
    this.sorted = [];
    this.dirtyOrder = true;
    this.listeners = new Set();
    this.version = 0;
    this.ymap.forEach((m, id) => this.map.set(id, m.toJSON()));
    this.handler = (events) => {
      const touched = new Set();
      for (const ev of events) {
        if (ev.target === this.ymap) {
          ev.changes.keys.forEach((ch, key) => {
            touched.add(key);
            this.dirtyOrder = true;
            if (ch.action === 'delete') this.map.delete(key);
            else { const m = this.ymap.get(key); if (m) this.map.set(key, m.toJSON()); }
          });
        } else {
          const id = ev.path[0];
          const m = this.ymap.get(id);
          if (!m) continue;
          const prev = this.map.get(id);
          const next = { ...(prev || {}) };
          ev.changes.keys.forEach((ch, key) => {
            if (key === 'z') this.dirtyOrder = true;
            if (ch.action === 'delete') delete next[key];
            else next[key] = m.get(key);
          });
          this.map.set(id, next);
          touched.add(id);
        }
      }
      this.version++;
      for (const l of this.listeners) l(touched);
    };
    this.ymap.observeDeep(this.handler);
  }
  destroy() { this.ymap.unobserveDeep(this.handler); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get(id) { return this.map.get(id); }
  get size() { return this.map.size; }
  all() {
    if (this.dirtyOrder) {
      this.sorted = [...this.map.values()].sort((a, b) => (a.z - b.z) || (a.id < b.id ? -1 : 1));
      this.dirtyOrder = false;
    } else if (this.sorted.length !== this.map.size) {
      this.dirtyOrder = true;
      return this.all();
    } else {
      // objects are replaced on change; refresh references in place (O(n), no sort)
      for (let i = 0; i < this.sorted.length; i++) {
        const cur = this.map.get(this.sorted[i].id);
        if (!cur) { this.dirtyOrder = true; return this.all(); }
        this.sorted[i] = cur;
      }
    }
    return this.sorted;
  }
}

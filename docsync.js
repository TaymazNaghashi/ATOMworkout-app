/* ATOM web apps - one JSON document per app, merged and synced through a private GitHub repo.
 *
 * The document lives on the `data` branch of the app's private repo and is read and written
 * through the GitHub contents API with a fine-grained token pasted into Settings on each device.
 * The token is kept only in this device's storage - it is never part of the app's code.
 *
 * Document:  { v: 1, <collection>: { <id>: { id, ..., updatedAt, deleted? } }, settings: { updatedAt, ... } }
 *
 * Merging two copies never loses a change: each item keeps the copy with the newer updatedAt
 * (ties broken by comparing JSON text, so every device ends up identical). Deleting writes a
 * { id, deleted: true, updatedAt } tombstone so the delete beats older copies elsewhere.
 * atom_sync.py on ATOM merges exactly the same way.
 *
 * A document can opt in to more (the to-do list does; atom_sync.DocStore(fields=True, ...) matches):
 *  - fields: items and settings merge field by field, like habitsync.js: an edit stamps the fields
 *    it changed in _t {field: ms, _u: updatedAt}, so a title changed on the phone and a date changed
 *    on the laptop both survive. A copy whose updatedAt moved past _t._u came from an app that
 *    doesn't stamp, and then all its fields count as edited. Ties compare key-sorted JSON, so Python
 *    and JavaScript always pick the same winner.
 *  - keyed: settings arrays of {id, updatedAt, deleted?} (projects, saved filters) merge per id, so
 *    a project added on one device and a section added on another both survive.
 *  - pruneDays: tombstones older than that are dropped when merging (both sides use the same rule,
 *    or the other side would keep putting them back).
 */
(function () {
  "use strict";

  const BRANCH = "data";

  // The last copy of each file this page read, as text (the app may change the objects it was parsed
  // into). Re-reads send its ETag: an unchanged file comes back as a 304 with no body, which GitHub
  // doesn't count against the rate limit, instead of the whole document every poll.
  const lastRead = new Map();

  function canon(v) {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === "object") {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
      return o;
    }
    return v;
  }

  function newer(a, b, stamp) {
    if (!a) return b;
    if (!b) return a;
    const ta = stamp(a), tb = stamp(b);
    if (ta !== tb) return ta > tb ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  }

  /* same winner on every device and in atom_sync.py: newer updatedAt, then key-sorted JSON */
  function newerCanon(a, b) {
    if (!a) return b;
    if (!b) return a;
    const ta = a.updatedAt || 0, tb = b.updatedAt || 0;
    if (ta !== tb) return ta > tb ? a : b;
    return JSON.stringify(canon(a)) >= JSON.stringify(canon(b)) ? a : b;
  }
  const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  /* a write's updatedAt: now, but always after the copy it replaces (same-millisecond edits, a clock
     that runs behind) */
  const stampAfter = (prev) => Math.max(Date.now(), (+prev || 0) + 1);
  /* a field's edit time (see the header) */
  function fieldStamp(r, f) {
    const t = r._t, u = r.updatedAt || 0;
    return t && t._u === u ? (t[f] || 0) : u;
  }
  /* `after` is `before` edited: stamp the fields that differ */
  function stampFields(before, after) {
    const now = stampAfter(before && before.updatedAt);
    const t = Object.assign({}, before && before._t && before._t._u === before.updatedAt ? before._t : {});
    for (const f of new Set([...Object.keys(after), ...Object.keys(before || {})])) {
      if (f === "_t" || f === "updatedAt") continue;
      if (!before || JSON.stringify(canon(before[f])) !== JSON.stringify(canon(after[f]))) t[f] = now;
    }
    after.updatedAt = now;
    t._u = now;
    after._t = t;
    return after;
  }
  /* settings arrays merged per id; order: `order` then id (ids start with their creation time) */
  function mergeById(a, b) {
    const m = new Map();
    for (const x of [].concat(Array.isArray(a) ? a : [], Array.isArray(b) ? b : [])) {
      if (!x || typeof x !== "object" || x.id == null) continue;
      m.set(x.id, newerCanon(m.get(x.id), x));
    }
    return [...m.values()].sort((p, q) => ((p.order || 0) - (q.order || 0)) || (String(p.id) < String(q.id) ? -1 : String(p.id) > String(q.id) ? 1 : 0));
  }
  /* one item (or the settings): tombstones win or lose whole; otherwise field by field */
  function mergeRecord(a, b, keyed) {
    if (!a) return b;
    if (!b) return a;
    const base = newerCanon(a, b);
    let out = base;
    if (!(a.deleted || b.deleted || (!a._t && !b._t) || same(a, b))) {
      out = Object.assign({}, base);
      const t = {};
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => f !== "_t" && f !== "updatedAt").sort();
      for (const f of keys) {
        const ta = fieldStamp(a, f), tb = fieldStamp(b, f);
        const src = ta > tb ? a : tb > ta ? b : null;
        if (src) { if (f in src) out[f] = src[f]; else delete out[f]; }
        if (Math.max(ta, tb)) t[f] = Math.max(ta, tb);
      }
      out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
      t._u = out.updatedAt;
      out._t = t;
    }
    if (keyed && keyed.length) {
      for (const k of keyed) {
        if (!Array.isArray(a[k]) && !Array.isArray(b[k])) continue;
        const merged = mergeById(a[k], b[k]);
        if (!same(merged, out[k])) { out = out === base ? Object.assign({}, base) : out; out[k] = merged; }
      }
    }
    return out;
  }

  function b64decode(s) {
    const bin = atob(s.replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // SYNC-3: `v` is the document's format. An app knows formats up to its SCHEMA: an older document is
  // migrated when read (MIGRATE[v] turns format v into v + 1), and one saved by a newer app is never
  // written back by this one - it would drop what it doesn't understand. Python: atom.suite.sync.
  const SCHEMA = 1;
  const MIGRATE = {};
  function version(d) { const v = Math.floor(Number(d && d.v)); return v >= 1 ? v : 1; }
  function migrated(d, schema, steps) {
    for (let v = version(d); v < schema && steps[v]; v++) d = Object.assign(steps[v](d), { v: v + 1 });
    return d;
  }

  class SyncError extends Error {
    constructor(message, kind) { super(message); this.kind = kind; }   // auth | missing | network | conflict | newer | other
  }

  function makeDoc(collection, settingsDefaults, opts = {}) {
    const schema = opts.schema || SCHEMA, steps = opts.migrate || MIGRATE;
    const emptyDoc = () => ({ v: schema, [collection]: {}, settings: Object.assign({ updatedAt: 0 }, settingsDefaults) });
    const normalize = (doc) => {
      let d = doc && typeof doc === "object" ? doc : {};
      const v = Math.max(version(d), schema);
      d = migrated(d, schema, steps);
      const items = d[collection] && typeof d[collection] === "object" ? d[collection] : {};
      return { v, [collection]: items, settings: Object.assign({ updatedAt: 0 }, settingsDefaults, d.settings || {}) };
    };
    const merge = (a, b) => {
      a = normalize(a); b = normalize(b);
      const out = emptyDoc();
      const cutoff = opts.pruneDays ? Date.now() - opts.pruneDays * 864e5 : 0;
      for (const id of new Set([...Object.keys(a[collection]), ...Object.keys(b[collection])])) {
        const x = opts.fields ? mergeRecord(a[collection][id], b[collection][id])
          : newer(a[collection][id], b[collection][id], (y) => y.updatedAt || 0);
        if (cutoff && x && x.deleted && (x.updatedAt || 0) < cutoff) continue;     // an old tombstone
        out[collection][id] = x;
      }
      out.settings = opts.fields ? mergeRecord(a.settings, b.settings, opts.keyed)
        : newer(a.settings, b.settings, (s) => s.updatedAt || 0);
      out.v = Math.max(a.v, b.v);
      return out;
    };
    return { emptyDoc, normalize, merge, schema };
  }

  class GitHubFile {
    constructor(repo, token, file, normalize) { Object.assign(this, { repo, token, file, normalize }); }

    async _req(method, body, etag) {
      const url = `https://api.github.com/repos/${this.repo}/contents/${this.file}` +
        (method === "GET" ? `?ref=${BRANCH}` : "");
      let res;
      try {
        res = await fetch(url, {
          method, cache: "no-store",
          headers: { Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github+json",
                     "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}),
                     ...(etag ? { "If-None-Match": etag } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        throw new SyncError("Offline - saved on this device", "network");
      }
      if (res.status === 401) throw new SyncError("Token rejected - paste a new one", "auth");
      if (res.status === 403) {
        const t = await res.text();
        if (/rate limit/i.test(t)) throw new SyncError("GitHub rate limit - retrying", "network");
        throw new SyncError("Token can't access the repo (needs Contents: read & write)", "auth");
      }
      if (res.status === 404) throw new SyncError("Repo or data branch not found", "missing");
      if (res.status === 409 || res.status === 422) throw new SyncError("conflict", "conflict");
      if (res.status === 304) return res;
      if (!res.ok) throw new SyncError(`GitHub error ${res.status}`, "other");
      return res;
    }

    /* -> { doc, sha, text }: text is the doc's canonical JSON, worked out once per version of the file */
    async load() {
      const key = `${this.repo}/${this.file}`;
      let last = lastRead.get(key);
      const res = await this._req("GET", null, last && last.etag);
      if (res.status !== 304 || !last) {
        const r = await res.json();
        let text = "{}";
        if (r.content) text = b64decode(r.content);
        else if (r.git_url) {                       // files over 1 MB come without inline content
          const raw = await fetch(r.git_url, { cache: "no-store", headers: {
            Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github.raw+json" } });
          if (!raw.ok) throw new SyncError(`GitHub error ${raw.status}`, "other");
          text = await raw.text();
        }
        last = { etag: res.headers.get("ETag"), raw: text, sha: r.sha, text: null };
        lastRead.set(key, last);
      }
      const doc = this.normalize(JSON.parse(last.raw || "{}"));
      if (last.text === null) last.text = JSON.stringify(canon(doc));
      return { doc, sha: last.sha, text: last.text };
    }

    async save(doc, sha, message) {
      let res;
      try {
        res = await this._req("PUT", { message, branch: BRANCH, sha,
          content: b64encode(JSON.stringify(canon(doc), null, 1) + "\n") });
      } catch (e) {
        if (e.kind === "conflict") lastRead.delete(`${this.repo}/${this.file}`);   // re-read it in full
        throw e;
      }
      return (await res.json()).content.sha;
    }
  }

  /* Local copy (works offline) + background push/pull. onChange(doc) fires when a pull changed things. */
  class Syncer {
    constructor({ storageKey, file, collection, settings, onChange, onStatus, device, fields = false, keyed = [], pruneDays = 0 }) {
      Object.assign(this, makeDoc(collection, settings || {}, { fields, keyed, pruneDays }));
      Object.assign(this, { key: storageKey, file, collection, onChange, onStatus, device, fields });
      const saved = this._read("doc");
      this.doc = saved ? this.normalize(saved) : this.emptyDoc();
      this.dirty = !!this._read("dirty");
      this.lastSync = this._read("lastSync") || 0;
      this.busy = null; this.again = false; this.timer = null; this.msgs = []; this.rev = 0;
      this.status = { state: "idle", text: "" };
      this.storageError = "";
      // another tab of the same site (To-do and Calendar open side by side) saved its copy: merge it
      // in, instead of the next save here overwriting it
      if (typeof addEventListener === "function") addEventListener("storage", (e) => {
        if (e.key !== `${this.key}.doc` || !e.newValue) return;
        let theirs;
        try { theirs = JSON.parse(e.newValue); } catch (err) { return; }
        const before = this._text();
        this.doc = this.merge(this.doc, theirs);
        this.rev++;
        if (this._text() !== before && this.onChange) this.onChange(this.doc);
      });
    }

    _read(k) { try { return JSON.parse(localStorage.getItem(`${this.key}.${k}`)); } catch (e) { return null; } }
    _write(k, v) {
      try {
        localStorage.setItem(`${this.key}.${k}`, JSON.stringify(v));
        if (k === "doc" && this.storageError) { this.storageError = ""; this._status(this.status.state, this.status.text); }
      } catch (e) {
        // full storage (or private mode): say so - the change is still in memory and gets synced, but
        // it won't survive a reload until it has been
        if (k === "doc") { this.storageError = "This device's storage is full - changes are kept only until they sync"; this._status("error", this.storageError); }
      }
    }

    get config() { return this._read("config") || { repo: "", token: "" }; }
    set config(c) { this._write("config", c); }
    get connected() { const c = this.config; return !!(c.repo && c.token); }

    _status(state, text) { this.status = { state, text }; if (this.onStatus) this.onStatus(this.status); }

    /* this.doc as canonical JSON, kept until the next local edit (every edit bumps rev) */
    _text() {
      if (!this.canonText || this.canonText.rev !== this.rev) this.canonText = { rev: this.rev, text: JSON.stringify(canon(this.doc)) };
      return this.canonText.text;
    }

    get items() { return Object.values(this.doc[this.collection]).filter((x) => x && !x.deleted); }
    get(id) { const x = this.doc[this.collection][id]; return x && !x.deleted ? x : null; }

    change(mutate, message) {
      mutate(this.doc);
      this.rev++;
      this.dirty = true;
      this._write("doc", this.doc);
      this._write("dirty", true);
      if (message) this.msgs.push(message);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.sync(), 600);
    }
    /* save an item. Pass an edited copy and only the fields that differ are stamped (see fields in the
       header); the stored object itself, edited in place, counts as every field edited. */
    put(item, message) {
      this.change((d) => {
        const prev = d[this.collection][item.id];
        if (this.fields && prev && prev !== item && !prev.deleted) stampFields(prev, item);
        else { item.updatedAt = stampAfter(prev && prev.updatedAt); delete item._t; }
        d[this.collection][item.id] = item;
      }, message);
    }
    remove(id, message) {
      this.change((d) => {
        const prev = d[this.collection][id];
        d[this.collection][id] = { id, deleted: true, updatedAt: stampAfter(prev && prev.updatedAt) };
      }, message);
    }
    setSetting(key, value, message = "Settings") {
      this.change((d) => {
        if (this.fields) { const before = JSON.parse(JSON.stringify(d.settings)); d.settings[key] = value; stampFields(before, d.settings); }
        else { d.settings[key] = value; d.settings.updatedAt = stampAfter(d.settings.updatedAt); }
      }, message);
    }
    replaceAll(doc) {
      this.doc = this.merge(this.doc, doc);
      this.rev++; this.dirty = true;
      this._write("doc", this.doc); this._write("dirty", true);
      return this.sync();
    }

    sync() {
      if (!this.connected) { this._status("local", "On this device only"); return Promise.resolve(); }
      if (this.busy) { this.again = true; return this.busy; }
      this.busy = this._sync().finally(() => {
        this.busy = null;
        if (this.again) { this.again = false; this.sync(); }
      });
      return this.busy;
    }

    async _sync() {
      const { repo, token } = this.config;
      const gh = new GitHubFile(repo, token, this.file, this.normalize);
      this._status("syncing", "Syncing");
      try {
        for (let attempt = 0; attempt < 5; attempt++) {
          const remote = await gh.load();
          if (remote.doc.v > this.schema) throw new SyncError("Saved by a newer version of this app - reload it to update", "newer");
          const rev = this.rev;
          const before = this._text();
          const merged = this.merge(remote.doc, this.doc);
          const mergedText = JSON.stringify(canon(merged));
          if (mergedText !== remote.text) {
            const msgs = this.msgs.splice(0);
            const msg = (msgs.length ? msgs.slice(0, 3).join(", ") + (msgs.length > 3 ? "…" : "") : "Sync") + ` · ${this.device}`;
            try {
              await gh.save(merged, remote.sha, msg);
            } catch (e) {
              this.msgs.unshift(...msgs);
              if (e.kind === "conflict") continue;
              throw e;
            }
          }
          const meanwhile = this.rev !== rev;
          // with no edits in between, merged already is this.doc merged with the remote copy
          this.doc = meanwhile ? this.merge(this.doc, merged) : merged;
          if (!meanwhile) this.canonText = { rev: this.rev, text: mergedText };
          const changed = before !== this._text();
          this.dirty = meanwhile;
          if (changed || meanwhile) this._write("doc", this.doc);
          this._write("dirty", this.dirty);
          this.lastSync = Date.now(); this._write("lastSync", this.lastSync);
          if (changed && this.onChange) this.onChange(this.doc);
          this._status("ok", "Synced");
          if (meanwhile) this.again = true;
          return;
        }
        throw new SyncError("Kept colliding with another device", "network");
      } catch (e) {
        this._status(["auth", "missing", "newer"].includes(e.kind) ? "error" : "offline", e.message);
      }
    }
  }

  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, "0");
  }

  window.DocSync = { Syncer, SyncError, makeDoc, canon, uid, stampAfter, stampFields, mergeRecord, mergeById };
})();

/* ATOM Workout - the user's data and the engine, all in the browser.

   Saved on this device (works offline) and, once a GitHub token is pasted into Settings, synced through
   workout.json on the `data` branch of the private ATOMworkout repo - the same DocSync the other ATOM apps use.

   Document:  { v: 1, sessions: { <id>: finished workout }, settings: { units, gym, profiles, plan, deload, active,
                last_deload, "next:<exercise>": target, "pref:<name>": preference, "note:<exercise>": pinned cue } }
   Settings merge field by field, and next targets, preferences and cues are a field each, so a target earned on the
   phone and one earned on the laptop both survive, and so do a sound toggle here and a tempo change there. Deload
   sits outside the plan (toggling it never clobbers an exercise edit). Gym profiles merge per id. Finished workouts
   merge one by one. In memory the app works on one plain object, S.state; every commit writes only what changed
   since the last time S.state and the document agreed. Anything read from the document or a backup file goes
   through clean() first: it is someone else's data until it has the right shape. */
(() => {
  "use strict";

  const REPO = "TaymazNaghashi/ATOMworkout";
  const PLAIN = ["units", "gym", "profiles", "plan", "deload", "active", "last_deload"];
  const PREFIX = { next: "next:", settings: "pref:", notes: "note:" };
  const PREFS = { sound: true, haptics: true, deload_every: 6, tempo: [3, 1, 1, 0], auto_rest: true, wake_lock: true, bodyweight: 0,
    generator: { days: 4, goal: "hypertrophy", priority: [], supersets: false, split: "upper_lower" } };
  const DEMO = /[?&]demo\b/.test(location.search);
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(DocSync.canon(a ?? null)) === JSON.stringify(DocSync.canon(b ?? null));
  const device = /iPhone|iPad|Android/i.test(navigator.userAgent) ? "phone" : "laptop";

  const listeners = new Set();
  let syncer = null, base = null;
  const statusListeners = new Set();

  const S = {
    db: null,           // equipment, exercises, muscles, groups, patterns (read-only, db.json)
    state: null,        // the user's data, as one plain object
    ex: {},             // exercise by id
    eq: {},             // equipment by id
    REPO,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit() { listeners.forEach((f) => f()); },
    onStatus(fn) { statusListeners.add(fn); },
    get status() { return syncer ? syncer.status : { state: "idle", text: "" }; },
    get syncer() { return syncer; },

    async boot() {
      const res = await fetch("db.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`db.json: HTTP ${res.status}`);
      const db = await res.json();
      S.db = db;
      db.equipment.forEach((e) => { S.eq[e.id] = e; });
      db.exercises.forEach((e) => {
        S.ex[e.id] = e;
        // search by name, pattern, every muscle (and its group) and the equipment it can use
        const words = [e.name, e.pattern, ...[...e.primary, ...e.secondary].flatMap((m) => [db.muscles[m].name, db.groups[db.muscles[m].group].name]),
          ...e.equipment.flat().map((a) => (S.eq[a] ? S.eq[a].name : a))];
        e._q = words.join(" ").toLowerCase().replace(/[_()/]/g, " ");
      });
      Engine.init(db);
      syncer = new DocSync.Syncer({
        storageKey: DEMO ? "wk-demo" : "wk", file: "workout.json", collection: "sessions", settings: {}, device,
        fields: true, keyed: ["profiles"], pruneDays: 120,
        onChange: () => { S.persist(); adoptDoc(); S.emit(); },
        onStatus: (st) => statusListeners.forEach((f) => f(st)),
      });
      borrowToken();
      adoptDoc();
      migrate();
      syncer.sync();
      // pick up the other device's changes: on open, when the app comes back, and every minute while open
      addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { borrowToken(); syncer.sync(); } });
      addEventListener("online", () => syncer.sync());
      addEventListener("storage", (e) => { if (/^(todo|hk|cal)\.config$/.test(e.key || "")) borrowToken(); });
      setInterval(() => { if (document.visibilityState === "visible" && !syncer.busy) syncer.sync(); }, 60000);
    },

    /* change the data, redraw now, write the change down right after (one write per burst of edits) */
    commit(mutate, { quiet } = {}) {
      if (mutate) mutate(S.state);
      if (!quiet) S.emit();
      clearTimeout(S._t);
      S._t = setTimeout(S.persist, 250);
    },
    /* write what changed since S.state last matched the document */
    persist(message) {
      clearTimeout(S._t);
      if (!syncer || !S.state || !base) return;
      const cur = toFields(S.state), was = toFields(base);
      const fields = [...new Set([...Object.keys(cur), ...Object.keys(was)])].filter((k) => !same(cur[k], was[k]));
      const before = new Map(base.sessions.map((s) => [s.id, s]));
      const now = new Map(S.state.sessions.map((s) => [s.id, s]));
      const put = [...now.values()].filter((s) => !before.has(s.id) || !same(s, before.get(s.id)));
      const gone = [...before.keys()].filter((id) => !now.has(id));
      if (!fields.length && !put.length && !gone.length) return;
      syncer.change((d) => {
        if (fields.length) {
          const prev = clone(d.settings);
          for (const k of fields) { if (cur[k] === undefined) delete d.settings[k]; else d.settings[k] = clone(cur[k]); }
          DocSync.stampFields(prev, d.settings);
        }
        for (const s of put) {
          const prev = d.sessions[s.id];
          d.sessions[s.id] = Object.assign(clone(s), { updatedAt: DocSync.stampAfter(prev && prev.updatedAt) });
        }
        for (const id of gone) d.sessions[id] = { id, deleted: true, updatedAt: DocSync.stampAfter(d.sessions[id] && d.sessions[id].updatedAt) };
      }, message || (put.length || gone.length ? "Workout" : fields.includes("plan") ? "Plan" : fields.includes("active") ? "Logging" : "Settings"));
      base = clone(S.state);
    },
    flush() { S.persist(); return syncer ? syncer.sync() : Promise.resolve(); },
    adopt(state) { S.state = state; S.commit(); },
    /* next targets, last deload and PR badges recomputed from the logged workouts (after a delete or an edit) */
    rebuild() { Engine.rebuildDerived(S.state); },
    setUnits(to) { S.commit((st) => { Engine.convertUnits(st, to); }); },
    /* a backup replaces everything (workouts missing from it are deleted). Takes the app's own export or the raw
       workout.json from the repo's data branch. */
    importState(doc) {
      if (!doc || typeof doc !== "object") throw new Error("not a workout backup");
      let st;
      if (doc.settings && doc.sessions && typeof doc.sessions === "object" && !Array.isArray(doc.sessions)) st = fromDoc(doc);
      else if (doc.gym && typeof doc.gym === "object") st = clean(doc);
      else throw new Error("not a workout backup");
      Engine.rebuildDerived(st);
      S.state = st;
      S.persist("Import");
      S.emit();
    },
    exportState() { return clone(S.state); },

    // ---- the engine (async, so views can stay as they were when this ran on a server) ------------------
    async generate({ days, goal, priority, supersets, split }) {
      const plan = Engine.generate(S.state.gym.equipment, days, goal, priority, supersets, { today: Engine.todayKey(), split, uid: S.uid });
      S.state.plan = plan;
      S.state.settings.generator = { days: plan.days_per_week, goal: plan.goal, priority: plan.priority, supersets: plan.supersets, split: plan.split_id };
      S.persist("Generated plan");
      return S.state;
    },
    async swap(ex, exclude) { return { options: Engine.swapOptions(ex, S.state.gym.equipment, exclude || []) }; },
    async planVolume(plan, deload) { return plan ? Engine.planVolume(plan, !!deload) : { groups: {}, muscles: {} }; },
    async finish(session) {
      if (!session || !session.entries || !session.entries.length) throw new Error("nothing logged");
      const r = Engine.finishSession(S.state, session);
      S.state.active = null;
      S.persist("Workout");
      return Object.assign(r, { state: S.state });
    },
    async insights() { return Engine.insights(S.state, Kit.dkey(new Date())); },

    // ---- sync settings -------------------------------------------------------------------------------
    get connected() { return !!(syncer && syncer.connected); },
    get config() { return syncer ? syncer.config : { repo: "", token: "" }; },
    connect(repo, token) { syncer.config = { repo, token }; return syncer.sync(); },
    disconnect() { syncer.config = { repo: "", token: "" }; syncer._status("local", "On this device only"); },
    get lastSync() { return syncer ? syncer.lastSync : 0; },

    have() { return new Set([...(S.state.gym.equipment || []), "bodyweight"]); },
    available(ex, have = S.have()) { return ex.equipment.every((alts) => alts.some((a) => have.has(a))); },
    groupName: (g) => (S.db.groups[g] || { name: g }).name,
    muscleName: (m) => (S.db.muscles[m] || { name: m }).name,
    /* {group: credit} for one set: the best credit of any muscle in the group (bench = 1.0 chest) */
    groupCredit: (ex) => Engine.groupCredit(ex),
    /* 12 hex characters of real randomness */
    uid() {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      if (window.crypto && crypto.getRandomValues) return [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
      return DocSync.uid("").replace(/[^\w]/g, "").slice(-12);
    },
  };

  /* the document changed (a pull, another tab): take it, and when the workouts moved recompute what follows from
     them (targets, last deload, PR badges) - written back on the next save, the same on every device */
  function adoptDoc() {
    const prev = S.state;
    S.state = fromDoc(syncer.doc);
    base = clone(S.state);
    const sig = (st) => JSON.stringify(st.sessions.map((s) => [s.id, s.date, s.units, s.entries]));
    if (!prev || sig(prev) !== sig(S.state)) {
      Engine.rebuildDerived(S.state);
      clearTimeout(S._t); S._t = setTimeout(S.persist, 250);
    }
  }
  /* documents written before targets, preferences and cues were a field each: spread them out once */
  function migrate() {
    const s = syncer.doc.settings || {};
    if (!("next" in s) && !("prefs" in s)) return;
    base = Object.assign(clone(S.state), { next: {}, settings: {} });
    syncer.change((d) => {
      const prev = clone(d.settings);
      delete d.settings.next; delete d.settings.prefs;
      DocSync.stampFields(prev, d.settings);
    }, "Upgrade");
    S.persist("Upgrade");
  }

  // ---- document <-> state ------------------------------------------------------------------------------
  function defaults() {
    const commercial = (S.db.presets.find((p) => p.id === "commercial") || S.db.presets[0]).equipment;
    return { units: "lb", gym: { equipment: [...commercial], profile: "commercial" }, profiles: [], plan: null, next: {},
      active: null, last_deload: null, notes: {}, settings: clone(PREFS), sessions: [] };
  }
  /* the state's fields as they're stored in the document */
  function toFields(st) {
    const out = {};
    for (const k of PLAIN) out[k] = st[k];
    if (st.plan) { out.plan = Object.assign({}, st.plan); delete out.plan.deload; out.deload = !!st.plan.deload; } else out.deload = undefined;
    for (const [key, pre] of Object.entries(PREFIX)) for (const [k, v] of Object.entries(st[key] || {})) out[pre + k] = v;
    return out;
  }
  function fromDoc(doc) {
    const s = doc.settings || {};
    const flat = { next: Object.assign({}, s.next || {}), settings: Object.assign({}, s.prefs || {}), notes: {} };
    for (const k of PLAIN) if (k !== "deload" && s[k] !== undefined) flat[k] = s[k];
    for (const [k, v] of Object.entries(s)) {
      for (const [key, pre] of Object.entries(PREFIX)) if (k.startsWith(pre)) flat[key][k.slice(pre.length)] = v;
    }
    if (flat.plan && typeof flat.plan === "object" && "deload" in s) flat.plan = Object.assign({}, flat.plan, { deload: !!s.deload });
    flat.sessions = Object.values(doc.sessions || {}).filter((x) => x && !x.deleted);
    return clean(flat);
  }

  // ---- clean(): the shape every field must have ---------------------------------------------------------------
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const str = (v, max = 80) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
  const ID = /^[\w.:@-]{1,64}$/;
  const id = (v) => (typeof v === "string" && ID.test(v) ? v : null);
  const numIn = (v, lo, hi, dflt) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt; };
  const intIn = (v, lo, hi, dflt) => Math.round(numIn(v, lo, hi, dflt));
  const pair = (v, lo, hi, dflt) => {
    if (!Array.isArray(v) || v.length !== 2) return [...dflt];
    const a = intIn(v[0], lo, hi, dflt[0]), b = intIn(v[1], lo, hi, dflt[1]);
    return [Math.min(a, b), Math.max(a, b)];
  };
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const SS = /^[A-J]$/;
  const SET_TYPES = ["work", "warmup", "drop", "failure", "myo"];
  /* a field typed into a set: digits and at most one dot ("" while empty) */
  const digits = (v, dec = true) => {
    const s = String(v ?? "").replace(dec ? /[^\d.]/g : /\D/g, "");
    const i = s.indexOf(".");
    return (i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "")).slice(0, 7);
  };

  function cleanItem(it) {
    if (!isObj(it) || !S.ex[it.ex]) return null;
    const ex = S.ex[it.ex];
    return { uid: id(it.uid) || S.uid(), ex: ex.id, sets: intIn(it.sets, 1, 10, 3),
      reps: pair(it.reps, 1, ex.is_timed ? 3600 : 100, ex.rep_range), rir: pair(it.rir, 0, 10, [1, 2]),
      rest: intIn(it.rest, 0, 900, ex.rest_seconds), superset: SS.test(it.superset || "") ? it.superset : null, tempo: !!it.tempo };
  }
  function cleanPlan(p) {
    if (!isObj(p) || !Array.isArray(p.days)) return null;
    const days = p.days.filter(isObj).slice(0, 14).map((d) => ({
      id: id(d.id) || S.uid(), name: str(d.name, 40) || "Day", type: str(d.type, 20),
      focus: (Array.isArray(d.focus) ? d.focus : []).filter((g) => S.db.groups[g]),
      items: (Array.isArray(d.items) ? d.items : []).map(cleanItem).filter(Boolean).slice(0, 30),
    }));
    for (const d of days) d.items.forEach((x, i) => {            // a superset needs a partner next to it
      if (x.superset && !(d.items[i - 1] && d.items[i - 1].superset === x.superset) && !(d.items[i + 1] && d.items[i + 1].superset === x.superset)) x.superset = null;
    });
    return { id: id(p.id) || S.uid(), created: DATE.test(p.created || "") ? p.created : Engine.todayKey(), goal: p.goal === "strength" ? "strength" : "hypertrophy",
      days_per_week: intIn(p.days_per_week, 1, 7, days.length), split: str(p.split, 60), split_id: str(p.split_id, 20),
      priority: (Array.isArray(p.priority) ? p.priority : []).filter((g) => S.db.groups[g]).slice(0, 3), supersets: !!p.supersets,
      deload: !!p.deload, days, notes: (Array.isArray(p.notes) ? p.notes : []).map((n) => str(n, 300)).filter(Boolean),
      volume: isObj(p.volume) ? p.volume : undefined };
  }
  function cleanSet(s, live) {
    if (!isObj(s)) return null;
    const out = { type: SET_TYPES.includes(s.type) ? s.type : "work", done: !!s.done };
    if (live) Object.assign(out, { w: digits(s.w), reps: digits(s.reps, false), rir: digits(s.rir, false).slice(0, 2), secs: digits(s.secs, false) });
    else Object.assign(out, { w: numIn(s.w, 0, 9999, 0), reps: intIn(s.reps, 0, 1000, 0), secs: intIn(s.secs, 0, 36000, 0),
      rir: s.rir === null || s.rir === "" || s.rir === undefined ? null : intIn(s.rir, 0, 10, 0) });
    return out;
  }
  function cleanEntry(e, live) {
    if (!isObj(e) || !S.ex[e.ex]) return null;
    const out = { ex: e.ex, sets: (Array.isArray(e.sets) ? e.sets : []).map((s) => cleanSet(s, live)).filter(Boolean).slice(0, 30) };
    // a finished workout keeps the rep range it was done at (what its progression was judged against)
    if (!live && isObj(e.target) && Array.isArray(e.target.reps)) out.target = { reps: pair(e.target.reps, 1, S.ex[e.ex].is_timed ? 3600 : 100, S.ex[e.ex].rep_range) };
    if (live) {
      const ex = S.ex[e.ex], t = isObj(e.target) ? e.target : {};
      Object.assign(out, { uid: id(e.uid) || S.uid(), superset: SS.test(e.superset || "") ? e.superset : null, tempo: !!e.tempo,
        target: { sets: intIn(t.sets, 1, 30, out.sets.length || 3), reps: pair(t.reps, 1, ex.is_timed ? 3600 : 100, ex.rep_range),
          rir: pair(t.rir, 0, 10, [1, 2]), rest: intIn(t.rest, 0, 900, ex.rest_seconds) } });
    }
    return out;
  }
  function cleanSession(s, live) {
    if (!isObj(s) || !id(s.id) || !DATE.test(s.date || "")) return null;
    const out = { id: s.id, date: s.date, day_id: id(s.day_id), day_name: str(s.day_name, 40), deload: !!s.deload,
      started: numIn(s.started, 0, 1e14, 0), units: s.units === "kg" ? "kg" : s.units === "lb" ? "lb" : undefined,
      note: str(s.note, 600), entries: (Array.isArray(s.entries) ? s.entries : []).map((e) => cleanEntry(e, live)).filter(Boolean).slice(0, 40) };
    if (out.units === undefined) delete out.units;
    if (live) {
      const t = s.timer;           // the running rest / hold timer, so a reload or the other device picks it up
      if (isObj(t) && ["rest", "lead", "timed"].includes(t.kind)) out.timer = { kind: t.kind, end: numIn(t.end, 0, 1e14, 0), total: numIn(t.total, 0, 36000, 0),
        secs: numIn(t.secs, 0, 36000, 0), next: str(t.next, 120), label: str(t.label, 80), uid: id(t.uid), k: intIn(t.k, -1, 30, -1), side: intIn(t.side, 0, 2, 0) };
    }
    else { out.finished = numIn(s.finished, 0, 1e14, 0); out.prs = (Array.isArray(s.prs) ? s.prs : []).filter((x) => S.ex[x]); }
    return out;
  }
  function cleanNext(n) {
    if (!isObj(n)) return null;
    return { weight: numIn(n.weight, 0, 9999, 0), target: Array.isArray(n.target) ? pair(n.target, 0, 36000, [8, 12]) : [8, 12],
      bump: !!n.bump, reason: str(n.reason, 200), miss: intIn(n.miss, 0, 10, 0) };
  }
  function cleanSettings(v) {
    const p = Object.assign(clone(PREFS), isObj(v) ? v : {}), out = {};
    for (const k of ["sound", "haptics", "auto_rest", "wake_lock"]) out[k] = !!p[k];
    out.deload_every = intIn(p.deload_every, 2, 12, 6);
    out.tempo = Array.isArray(p.tempo) && p.tempo.length === 4 ? p.tempo.map((x, i) => intIn(x, i === 1 || i === 3 ? 0 : 1, 10, PREFS.tempo[i])) : [...PREFS.tempo];
    out.bodyweight = numIn(p.bodyweight, 0, 1000, 0);
    const g = isObj(p.generator) ? p.generator : {};
    out.generator = { days: intIn(g.days, 2, 6, 4), goal: g.goal === "strength" ? "strength" : "hypertrophy",
      priority: (Array.isArray(g.priority) ? g.priority : []).filter((x) => S.db.groups[x]).slice(0, 3), supersets: !!g.supersets,
      split: Engine.SPLIT_TYPES[g.split] ? g.split : "upper_lower" };
    return out;
  }
  /* any state-shaped object (an export, the flattened document) -> a state the app can trust */
  function clean(doc) {
    const d = defaults(), st = {};
    st.units = doc.units === "kg" ? "kg" : "lb";
    const gym = isObj(doc.gym) ? doc.gym : d.gym;
    st.gym = { equipment: (Array.isArray(gym.equipment) ? gym.equipment : d.gym.equipment).filter((x) => S.eq[x]), profile: id(gym.profile) };
    st.profiles = (Array.isArray(doc.profiles) ? doc.profiles : []).filter((p) => isObj(p) && id(p.id)).map((p) => (p.deleted
      ? { id: p.id, deleted: true, updatedAt: numIn(p.updatedAt, 0, 1e14, 0) }
      : { id: p.id, name: str(p.name, 40) || "Gym", equipment: (Array.isArray(p.equipment) ? p.equipment : []).filter((x) => S.eq[x]), updatedAt: numIn(p.updatedAt, 0, 1e14, 0) }));
    if (st.gym.profile && !S.db.presets.some((p) => p.id === st.gym.profile) && !st.profiles.some((p) => p.id === st.gym.profile && !p.deleted)) st.gym.profile = null;
    st.plan = cleanPlan(doc.plan);
    st.next = {};
    for (const [k, v] of Object.entries(isObj(doc.next) ? doc.next : {})) { const n = cleanNext(v); if (n && ID.test(k)) st.next[k] = n; }
    st.active = cleanSession(doc.active, true);
    st.last_deload = DATE.test(doc.last_deload || "") ? doc.last_deload : null;
    st.notes = {};
    for (const [k, v] of Object.entries(isObj(doc.notes) ? doc.notes : {})) if (S.ex[k] && str(v, 300).trim()) st.notes[k] = str(v, 300);
    st.settings = cleanSettings(doc.settings || doc.prefs);
    st.sessions = (Array.isArray(doc.sessions) ? doc.sessions : []).map((s) => cleanSession(s, false)).filter(Boolean);
    st.sessions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.finished || 0) - (b.finished || 0)));
    return st;
  }
  S.digits = digits;

  /* No token of our own (or a borrowed one): use the one To-do, Habits or Calendar saved on this site, and follow it
     when it's replaced there (the same fine-grained token can cover this repo - add ATOMworkout to its list). */
  function borrowToken() {
    if (DEMO || !syncer) return;
    const c = syncer.config || {};
    if (c.token && !c.borrowed) return;
    for (const k of ["todo.config", "hk.config", "cal.config"]) {
      try {
        const o = JSON.parse(localStorage.getItem(k) || "null");
        if (o && o.token) { if (o.token !== c.token) syncer.config = { repo: c.repo || REPO, token: o.token, borrowed: true }; return; }
      } catch (e) { /* */ }
    }
  }

  window.Store = S;
})();

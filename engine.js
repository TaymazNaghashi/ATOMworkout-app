/* ATOM Workout engine - the plan generator, Smart Swap, double progression, PRs, stalls, deload advice and
   weekly volume. A one-for-one port of workout/generator.py, scoring.py and progression.py: the same inputs give
   the same plan on both sides (tests/test_parity.py + tests/parity.js check it against tests/vectors.json).

   Engine.init(db) with the contents of db.json (built from the Python tables by tools/build_db.py), then:
     generate(equipment, days, goal, priority, supersets, {today, uid})   -> plan
     swapOptions(exId, equipment, exclude, limit)                          -> [exercise id]
     planVolume(plan, deload)                                              -> {groups, muscles}
     finishSession(state, session)                                         -> {progressions, prs}
     rebuildDerived(state)          next targets, last deload and PRs recomputed from the logged sessions
     convertUnits(state, "kg")      switch units: targets, the open workout and bodyweight convert
     exerciseHistory(state, exId)                                          -> {sessions, best}
     prescribe(exId, goal)                                                 -> {sets, reps, rir, rest}
     volume(sessions, start, end, extra)                                   -> {muscles, groups, exercises}
     insights(state, today)                                                -> {weeks_since_deload, ...}
   Dates are "YYYY-MM-DD" strings. */
(function (root) {
/* engine.js 1/4: helpers - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  "use strict";

  let DB = null, EXERCISES = [], BY_ID = {}, MUSCLES = {}, GROUPS = {}, ALL_MAIN = [];

  // ---- muscles ---------------------------------------------------------------------------------------
  const groupOf = (m) => MUSCLES[m].group;
  function muscleCredit(ex) {
    const out = {};
    for (const m of ex.secondary || []) out[m] = 0.5;
    for (const m of ex.primary || []) out[m] = 1.0;
    return out;
  }
  function groupCredit(ex) {
    const out = {};
    for (const [m, c] of Object.entries(muscleCredit(ex))) { const g = groupOf(m); out[g] = Math.max(out[g] || 0, c); }
    return out;
  }
  const primaryGroups = (ex) => new Set((ex.primary || []).map(groupOf));
  const available = (ex, have) => ex.equipment.every((alts) => alts.some((a) => have.has(a)));

  // ---- small helpers that behave like Python's ------------------------------------------------------
  /* compare two tuples the way Python does */
  function cmp(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      let x = a[i], y = b[i];
      if (typeof x === "boolean") x = +x;
      if (typeof y === "boolean") y = +y;
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return a.length - b.length;
  }
  const sortBy = (arr, key) => arr.map((v, i) => [key(v), i, v]).sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1]).map((p) => p[2]);
  /* Python's round(x, n): correctly rounded on the exact binary value, exact halves to even */
  function pyRound(x, n) {
    const ax = Math.abs(x), s = ax.toFixed(Math.min(100, n + 60));
    const cut = s.indexOf(".") + (n ? n + 1 : 0), rest = s.slice(cut).replace(".", "");
    if (/^50*$/.test(rest)) {                                     // an exact half: keep the even neighbour
      const down = s.slice(0, cut);
      const last = +down.replace(".", "").slice(-1);
      const v = last % 2 === 0 ? Number(down) : Number(ax.toFixed(n));
      return x < 0 ? -v : v;
    }
    return Number(x.toFixed(n));
  }

  const round1 = (x) => pyRound(x, 1);
  const round2 = (x) => pyRound(x, 2);
  const fmtG = (x) => String(Number(Number(x).toPrecision(6)));       // Python's f"{x:g}" for gym-sized numbers
  const roundMap = (o) => { const r = {}; for (const k of Object.keys(o)) r[k] = round1(o[k]); return r; };

  let uidFn = () => Math.random().toString(16).slice(2, 12).padEnd(10, "0");

/* engine.js 2/4: generator - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- the generator ---------------------------------------------------------------------------------
  const UPPER = ["chest", "lats", "upper_back", "side_delts", "rear_delts", "front_delts", "biceps", "triceps", "traps"];
  const LOWER_FOCUS = ["quads", "hamstrings", "glutes", "calves", "abs", "adductors", "abductors"];
  const DAY_TYPES = {
    full_a: ["Full Body A", null, [
      ["Knee-Dominant", "quads", null], ["Horizontal Push", "chest", null], ["Vertical Pull", "lats", null],
      ["Hip Hinge", "hamstrings", null], ["IS", "side_delts", null], ["IS", "biceps", null],
      ["IS", "triceps", "triceps_long"], ["IS", "calves", null]]],
    full_b: ["Full Body B", null, [
      ["Hip Hinge", "glutes", null], ["Vertical Push", "front_delts", null], ["Horizontal Pull", "upper_back", null],
      ["Knee-Dominant", "quads", null], ["IS", "chest", null], ["IS", "rear_delts", null],
      ["IS", "hamstrings", null], ["IS", "abs", null]]],
    full_c: ["Full Body C", null, [
      ["Horizontal Push", "chest", "chest_upper"], ["Knee-Dominant", "quads", null], ["Vertical Pull", "lats", null],
      ["Hip Hinge", "glutes", null], ["IS", "side_delts", null], ["IS", "biceps", "biceps_long"],
      ["IS", "triceps", null], ["IS", "abs", null]]],
    full_d: ["Full Body D", null, [
      ["Horizontal Pull", "lats", null], ["Knee-Dominant", "quads", null], ["Vertical Push", "front_delts", null],
      ["Hip Hinge", "hamstrings", null], ["IS", "chest", null], ["IS", "side_delts", null],
      ["IS", "biceps", "brachialis"], ["IS", "calves", null]]],
    upper_a: ["Upper A", UPPER, [
      ["Horizontal Push", "chest", null], ["Vertical Pull", "lats", null], ["Vertical Push", "front_delts", null],
      ["Horizontal Pull", "upper_back", null], ["IS", "side_delts", null], ["IS", "triceps", "triceps_long"],
      ["IS", "biceps", null], ["IS", "rear_delts", null]]],
    upper_b: ["Upper B", UPPER, [
      ["Horizontal Pull", "lats", null], ["Horizontal Push", "chest", "chest_upper"], ["Vertical Pull", "lats", null],
      ["Vertical Push", "front_delts", null], ["IS", "chest", null], ["IS", "side_delts", null],
      ["IS", "biceps", "biceps_long"], ["IS", "triceps", null]]],
    lower_a: ["Lower A", LOWER_FOCUS, [
      ["Knee-Dominant", "quads", null], ["Hip Hinge", "hamstrings", null], ["Knee-Dominant", "quads", null],
      ["IS", "hamstrings", null], ["IS", "calves", null], ["IS", "abs", null]]],
    lower_b: ["Lower B", LOWER_FOCUS, [
      ["Hip Hinge", "glutes", null], ["Knee-Dominant", "quads", null], ["IS", "quads", null],
      ["IS", "hamstrings", null], ["IS", "calves", null], ["IS", "abs", null]]],
    push: ["Push", ["chest", "front_delts", "side_delts", "triceps"], [
      ["Horizontal Push", "chest", null], ["Vertical Push", "front_delts", null], ["Horizontal Push", "chest", "chest_upper"],
      ["IS", "chest", null], ["IS", "side_delts", null], ["IS", "triceps", "triceps_long"], ["IS", "triceps", null]]],
    pull: ["Pull", ["lats", "upper_back", "rear_delts", "biceps", "traps", "forearms"], [
      ["Vertical Pull", "lats", null], ["Horizontal Pull", "upper_back", null], ["Horizontal Pull", "lats", null],
      ["IS", "rear_delts", null], ["IS", "biceps", "biceps_long"], ["IS", "biceps", "brachialis"], ["IS", "traps", null]]],
    legs: ["Legs", LOWER_FOCUS, [
      ["Knee-Dominant", "quads", null], ["Hip Hinge", "hamstrings", null], ["Knee-Dominant", "quads", null],
      ["IS", "quads", null], ["IS", "hamstrings", null], ["IS", "calves", null], ["IS", "abs", null]]],
  };
  /* split id: [name, {days: [plan name, day types]}] */
  const SPLIT_TYPES = {
    full_body: ["Full Body", {
      2: ["Full Body A/B", ["full_a", "full_b"]],
      3: ["Full Body A/B/C", ["full_a", "full_b", "full_c"]],
      4: ["Full Body A/B/C/D", ["full_a", "full_b", "full_c", "full_d"]] }],
    upper_lower: ["Upper / Lower", {
      2: ["Upper / Lower", ["upper_a", "lower_a"]],
      4: ["Upper / Lower", ["upper_a", "lower_a", "upper_b", "lower_b"]] }],
    ppl: ["Push / Pull / Legs", {
      3: ["Push / Pull / Legs", ["push", "pull", "legs"]],
      6: ["Push / Pull / Legs x2", ["push", "pull", "legs", "push", "pull", "legs"]] }],
    ulppl: ["Upper / Lower / Push / Pull / Legs", {
      5: ["Upper / Lower / Push / Pull / Legs", ["upper_a", "lower_a", "push", "pull", "legs"]] }],
  };
  const AUTO_SPLIT = { 2: "full_body", 3: "full_body", 4: "upper_lower", 5: "ulppl", 6: "ppl" };
  const splitDays = (split) => Object.keys(SPLIT_TYPES[split][1]).map(Number).sort((a, b) => a - b);
  /* [split id, days]: an unknown split follows the days; days a split can't do snap to the nearest it can */
  function resolveSplit(split, days) {
    days = Math.max(2, Math.min(6, parseInt(days, 10) || 4));
    if (!(split in SPLIT_TYPES)) return [AUTO_SPLIT[days], days];
    let best = null;
    for (const d of splitDays(split)) if (best === null || Math.abs(d - days) < Math.abs(best - days)) best = d;
    return [split, best];
  }
  const ANTAGONISTS = [["biceps", "triceps"], ["chest", "rear_delts"], ["quads", "hamstrings"], ["chest", "upper_back"],
    ["side_delts", "abs"], ["calves", "abs"], ["side_delts", "rear_delts"], ["hamstrings", "abs"]];
  const HYPER = { target: 10, priority_target: 14, session_cap: 8, session_max: 22, session_min: 18, max_sets_iso: 5, max_sets_comp: 4 };
  const STRENGTH = { lift_week_sets: 8, session_max: 20 };

  function score(ex, goal, prefer) {
    let s = ex.stimulus_to_fatigue_ratio * 1.0 + ex.stability_score * 0.7 + ex.stretch_resistance * 0.9;
    if (goal === "strength" && ex.compound) {
      s = ex.skill * 1.3 + ex.stability_score * 0.4 + ex.stimulus_to_fatigue_ratio * 0.4;
      if (ex.equipment.some((alts) => alts.includes("barbell") || alts.includes("trap_bar") || alts.includes("safety_squat_bar"))) s += 3;
    }
    if (prefer && ex.primary.includes(prefer)) s += 3;
    if (ex.unilateral) s -= 0.6;
    return s;
  }

  function candidates(pool, pattern, group, goal) {
    const okReps = (e) => {
      const hi = e.rep_range[1];
      if (e.is_timed) return ["abs", "forearms", "traps"].includes(group);
      if (goal === "hypertrophy") return hi >= 8;
      return pattern === "IS" || e.rep_range[0] < 12;        // strength: a main-pattern slot wants a lift that can go heavy
    };
    const tiers = pattern === "IS" ? [
      pool.filter((e) => e.pattern === "Isolation" && primaryGroups(e).has(group)),
      pool.filter((e) => primaryGroups(e).has(group)),
    ] : [
      pool.filter((e) => e.pattern === pattern && primaryGroups(e).has(group)),
      pool.filter((e) => e.pattern === pattern),
      pool.filter((e) => e.compound && primaryGroups(e).has(group)),
    ];
    for (let t of tiers) {
      t = t.filter(okReps);
      if (t.length) return t;
    }
    if (goal === "strength") {                 // nothing heavy-capable here: high-rep work beats an empty slot
      for (let t of tiers) { t = t.filter((e) => !e.is_timed); if (t.length) return t; }
    }
    return [];
  }

  function pick(pool, pattern, group, prefer, goal, dayIds, weekIds, variety = true) {
    const cands = candidates(pool, pattern, group, goal).filter((e) => !dayIds.has(e.id));
    if (!cands.length) return null;
    let best = null, bk = null;
    for (const e of cands) {
      let s = score(e, goal, prefer);
      if (variety && weekIds.has(e.id)) s -= 4;
      const k = [-s, e.id];
      if (!best || cmp(k, bk) < 0) { best = e; bk = k; }
    }
    return best;
  }

  /* [sets, reps, rir, rest] for one item before volume balancing */
  /* sets, reps, rir, rest for one item before volume balancing; `main` = the day's first heavy lift (strength).
     High-rep work (12+ reps at the bottom) keeps its own range. */
  function prescription(ex, goal, main = false) {
    let [lo, hi] = ex.rep_range;
    if (ex.is_timed) return [3, [lo, hi], [1, 2], 60];
    const light = lo >= 12;
    if (goal === "strength") {
      if (ex.compound && !light) return [4, main ? [3, 5] : [4, 6], main ? [2, 3] : [1, 2], main ? 240 : 180];
      if (light) return [ex.compound ? 3 : 2, [lo, hi], [1, 2], ex.compound ? 120 : 90];
      return [2, lo <= 6 ? [6, 10] : [lo, Math.min(hi, lo + 4)], [1, 2], 120];
    }
    if (light) hi = Math.min(hi, 30);
    else {
      lo = Math.max(lo, 6); hi = Math.min(hi, 15);
      if (hi - lo < 3) lo = Math.max(6, hi - 5);
    }
    if (ex.compound) return [2, [lo, hi], [1, 2], ex.rest_seconds >= 120 ? ex.rest_seconds : 150];
    return [2, [lo, hi], [0, 1], 90];
  }
  /* what an exercise added by hand starts at */
  function prescribe(exId, goal = "hypertrophy") {
    const [sets, reps, rir, rest] = prescription(BY_ID[exId], goal);
    return { sets, reps, rir, rest };
  }

  const itemSets = (it, deload = false) => (deload ? Math.max(1, Math.ceil(it.sets / 2)) : it.sets);

  /* weekly sets per group and per muscle for a plan (primary 1.0, secondary 0.5) */
  function planVolume(plan, deload = false) {
    const groups = {}, muscles = {};
    for (const d of (plan && plan.days) || []) {
      for (const it of d.items) {
        const ex = BY_ID[it.ex];
        if (!ex || ex.conditioning) continue;
        const sets = itemSets(it, deload);
        for (const [g, c] of Object.entries(groupCredit(ex))) groups[g] = (groups[g] || 0) + c * sets;
        for (const [m, c] of Object.entries(muscleCredit(ex))) muscles[m] = (muscles[m] || 0) + c * sets;
      }
    }
    return { groups: roundMap(groups), muscles: roundMap(muscles) };
  }

  function dayGroupVolume(day) {
    const out = {};
    for (const it of day.items) {
      const ex = BY_ID[it.ex];
      if (ex.conditioning) continue;
      for (const [g, c] of Object.entries(groupCredit(ex))) out[g] = (out[g] || 0) + c * it.sets;
    }
    return out;
  }
  const dayTotal = (day) => day.items.reduce((n, it) => n + it.sets, 0);
  /* room in this session for `sets` more sets of ex: under the session total and the per-muscle session cap */
  function canAdd(day, ex, cfg, sets = 1) {
    if (dayTotal(day) + sets > cfg.session_max) return false;
    const vol = dayGroupVolume(day);
    return Object.entries(groupCredit(ex)).every(([g, c]) => (vol[g] || 0) + c * sets <= cfg.session_cap);
  }
  const newItem = (ex, [sets, reps, rir, rest]) => ({ uid: uidFn(), ex: ex.id, sets, reps, rir, rest, superset: null, tempo: false });

  function balanceHypertrophy(plan, pool, priority, notes) {
    const cfg = HYPER;
    const targets = {};
    for (const g of ALL_MAIN) targets[g] = priority.includes(g) ? cfg.priority_target : Math.min(cfg.target, GROUPS[g].target[0]);
    for (const g of priority) if (!(g in targets)) targets[g] = cfg.priority_target;
    const unreachable = new Set();
    const weekIds = new Set(plan.days.flatMap((d) => d.items.map((it) => it.ex)));
    const maxSets = (ex) => (ex.compound ? cfg.max_sets_comp : cfg.max_sets_iso);

    function addOne(g) {
      const volDays = sortBy(plan.days, (d) => [dayGroupVolume(d)[g] || 0]);
      // 1) another set on an exercise that hits g as a primary mover
      const volNow = planVolume(plan).groups;
      const options = [];
      for (const d of volDays) {
        for (const it of d.items) {
          const ex = BY_ID[it.ex];
          if (groupCredit(ex)[g] !== 1.0 || ex.conditioning) continue;
          if (it.sets < maxSets(ex) && canAdd(d, ex, cfg)) {
            let benefit = 0;
            for (const [h, c] of Object.entries(groupCredit(ex))) if (h in targets && (volNow[h] || 0) < targets[h]) benefit += c;
            options.push([[-benefit, ex.compound ? 1 : 0, it.sets, dayGroupVolume(d)[g] || 0], it]);
          }
        }
      }
      if (options.length) {
        sortBy(options, (o) => o[0])[0][1].sets += 1;
        return true;
      }
      // 1b) the session is full: move a set over from a group that stays at or above its own target
      const vol = planVolume(plan).groups;
      for (const d of volDays) {
        let needy = d.items.filter((it) => groupCredit(BY_ID[it.ex])[g] === 1.0 && it.sets < maxSets(BY_ID[it.ex]));
        if (!needy.length) continue;
        needy = sortBy(needy, (it) => [BY_ID[it.ex].compound, it.sets]);
        for (const donor of sortBy(d.items, (it) => [-it.sets])) {
          const dex = BY_ID[donor.ex];
          if (donor === needy[0] || donor.sets <= 2 || groupCredit(dex)[g]) continue;
          if (Object.entries(groupCredit(dex)).filter(([h]) => h in targets).every(([h, c]) => (vol[h] || 0) - c >= targets[h])) {
            donor.sets -= 1;
            if (canAdd(d, BY_ID[needy[0].ex], cfg)) { needy[0].sets += 1; return true; }
            donor.sets += 1;
          }
        }
      }
      // 2) a new isolation for g on the day that trains it least and has room
      for (const d of volDays) {
        if (!d.focus.includes(g)) continue;
        const ex = pick(pool, "IS", g, null, "hypertrophy", new Set(d.items.map((it) => it.ex)), weekIds);
        if (!ex) continue;
        const rx = prescription(ex, "hypertrophy");
        if (!canAdd(d, ex, cfg, rx[0])) continue;
        d.items.push(newItem(ex, rx));
        weekIds.add(ex.id);
        return true;
      }
      return false;
    }

    for (let n = 0; n < 400; n++) {
      const vol = planVolume(plan).groups;
      const deficits = sortBy(Object.keys(targets).filter((g) => !unreachable.has(g) && (vol[g] || 0) < targets[g]),
        (g) => [!priority.includes(g), (vol[g] || 0) - targets[g]]);
      if (!deficits.length) break;
      if (!addOne(deficits[0])) unreachable.add(deficits[0]);
    }

    // sessions under 18 working sets: top up groups still below the top of their range
    for (const d of plan.days) {
      for (let n = 0; n < 40; n++) {
        if (dayTotal(d) >= cfg.session_min) break;
        const vol = planVolume(plan).groups;
        let best = null;
        for (const it of d.items) {
          const ex = BY_ID[it.ex];
          if (ex.conditioning) continue;
          const gs = Object.entries(groupCredit(ex)).filter(([, c]) => c === 1.0).map(([g]) => g);
          if (!gs.length || gs.some((g) => (vol[g] || 0) >= GROUPS[g].target[1])) continue;
          if (it.sets >= maxSets(ex) || !canAdd(d, ex, cfg)) continue;
          const k = [gs.some((g) => priority.includes(g)) ? 0 : 1, Math.min(...gs.map((g) => (vol[g] || 0) / GROUPS[g].target[0])), it.sets];
          if (!best || cmp(k, best[0]) < 0) best = [k, it];
        }
        if (!best) break;
        best[1].sets += 1;
      }
    }

    const vol = planVolume(plan).groups;
    const short = ALL_MAIN.filter((g) => (vol[g] || 0) < GROUPS[g].target[0]).map((g) => GROUPS[g].name);
    if (short.length) {
      notes.push(`Below 10 weekly sets with this many days and the 22-set session cap: ${short.join(", ")}. ` +
        "Add a day or raise sets in the plan editor if you can recover from more.");
    }
  }

  const heavy = (ex) => ex.compound && !ex.is_timed && ex.rep_range[0] < 12;
  /* runs on ordered days: the first two heavy lifts are the day's main lifts (6-12 sets a week each, split over
     their sessions) and the very first is the heavy 3-5 top lift; pulling then gets at least the pressing's sets */
  function balanceStrength(plan) {
    const cfg = STRENGTH;
    const counts = {};
    for (const d of plan.days) for (const it of d.items) if (heavy(BY_ID[it.ex])) counts[it.ex] = (counts[it.ex] || 0) + 1;
    for (const d of plan.days) {
      let n = 0;
      for (const it of d.items) {
        if (!heavy(BY_ID[it.ex])) continue;
        n += 1;
        it.sets = n <= 2 ? Math.max(3, Math.min(5, Math.ceil(cfg.lift_week_sets / counts[it.ex]))) : 3;
        if (n === 1) { it.reps = [3, 5]; it.rir = [2, 3]; it.rest = 240; }
      }
      const pulls = d.items.filter((it) => heavy(BY_ID[it.ex]) && PULL.includes(BY_ID[it.ex].pattern));
      while (pulls.length) {
        const push = d.items.reduce((t, it) => t + (PUSH.includes(BY_ID[it.ex].pattern) ? it.sets : 0), 0);
        const pull = pulls.reduce((t, it) => t + it.sets, 0);
        let low = null;
        for (const it of pulls) if (it.sets < 5 && (!low || it.sets < low.sets)) low = it;      // Python's min(): first of the smallest
        if (pull >= push || !low) break;
        low.sets += 1;
      }
      while (dayTotal(d) > cfg.session_max) {
        const isos = d.items.filter((it) => !BY_ID[it.ex].compound && it.sets > 1);
        const comps = d.items.filter((it) => BY_ID[it.ex].compound && it.sets > 3);
        const list = isos.length ? isos : comps;
        if (!list.length) break;
        let victim = list[0];
        for (const it of list) if (it.sets > victim.sets) victim = it;      // Python's max(): first of the largest
        victim.sets -= 1;
      }
    }
  }

  function orderDay(day, priority) {
    const pri = new Set(priority);
    day.items = sortBy(day.items, (it) => {
      const ex = BY_ID[it.ex];
      return [[...primaryGroups(ex)].some((g) => pri.has(g)) ? 0 : 1, ex.compound && !ex.conditioning ? 0 : 1, -ex.skill];
    });
  }

  /* pair isolations that train opposing muscles; each pair shares one 75 s rest after a round */
  function linkSupersets(day, priority = []) {
    const items = day.items, pri = new Set(priority);
    let lastComp = -1;
    items.forEach((it, i) => { if (BY_ID[it.ex].compound) lastComp = i; });
    const free = items.filter((it, i) => i > lastComp && !BY_ID[it.ex].compound && !BY_ID[it.ex].is_timed
      && ![...primaryGroups(BY_ID[it.ex])].some((g) => pri.has(g)));
    const labels = "ABCDEFGH".split("");
    const used = new Set();
    for (const [g1, g2] of ANTAGONISTS) {
      const a = free.find((it) => !used.has(it.uid) && BY_ID[it.ex].group === g1);
      const b = free.find((it) => !used.has(it.uid) && BY_ID[it.ex].group === g2);
      if (!a || !b) continue;
      const tag = labels.shift();
      for (const it of [a, b]) { it.superset = tag; it.rest = 75; used.add(it.uid); }
      items.splice(items.indexOf(b), 1);
      items.splice(items.indexOf(a) + 1, 0, b);
    }
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function generate(equipment, days = 4, goal = "hypertrophy", priority = [], supersets = false, opts = {}) {
    if (opts.uid) uidFn = opts.uid;
    let split;
    [split, days] = resolveSplit(opts.split, days);
    goal = goal === "strength" ? "strength" : "hypertrophy";
    priority = (priority || []).filter((g) => g in GROUPS);
    const have = new Set([...equipment, "bodyweight"]);
    const pool = EXERCISES.filter((e) => available(e, have) && !e.conditioning);
    const [splitName, types] = SPLIT_TYPES[split][1][days];
    const notes = [];
    const plan = { id: uidFn(), created: opts.today || todayKey(), goal, days_per_week: days, split: splitName, split_id: split, priority,
      supersets: !!supersets, deload: false, days: [], notes };
    const seenTypes = {}, weekIds = new Set();
    for (const t of types) {
      seenTypes[t] = (seenTypes[t] || 0) + 1;
      let [name, focus, slots] = DAY_TYPES[t];
      focus = focus || ALL_MAIN;
      if (["push", "pull", "legs"].includes(t) && types.filter((x) => x === t).length > 1) name = `${name} ${"AB"[seenTypes[t] - 1]}`;
      if ((t === "upper_a" || t === "lower_a") && !types.includes(t.slice(0, -1) + "b")) name = name.slice(0, -2);   // one upper / lower day: no "A"
      const day = { id: uidFn(), name, type: t, focus: [...focus], items: [] };
      const dayIds = new Set(), missing = [];
      for (const [pattern, group, prefer] of slots) {
        const ex = pick(pool, pattern, group, prefer, goal, dayIds, weekIds, !(goal === "strength" && pattern !== "IS"));
        if (!ex) { missing.push(`${pattern !== "IS" ? pattern : "isolation"} for ${GROUPS[group].name.toLowerCase()}`); continue; }
        day.items.push(newItem(ex, prescription(ex, goal)));
        dayIds.add(ex.id); weekIds.add(ex.id);
      }
      if (missing.length) notes.push(`${name}: no equipment for ${missing.join(", ")}.`);
      plan.days.push(day);
    }
    for (const g of priority) {
      if (!plan.days.some((d) => d.focus.includes(g))) for (const d of plan.days) d.focus.push(g);
    }
    if (goal === "hypertrophy") balanceHypertrophy(plan, pool, priority, notes);
    for (const d of plan.days) orderDay(d, priority);
    if (goal === "strength") balanceStrength(plan);     // after ordering: the lift that ends up first gets the heavy top sets
    if (supersets) for (const d of plan.days) linkSupersets(d, priority);
    plan.volume = planVolume(plan);
    return plan;
  }

  /* equipment-compatible alternatives for the same muscles and pattern, best first */
  function swapOptions(exId, equipment, exclude = [], limit = 10) {
    const src = BY_ID[exId];
    if (!src) return [];
    const have = new Set([...equipment, "bodyweight"]), ex0 = new Set(exclude);
    const srcGroups = primaryGroups(src), srcPrim = new Set(src.primary);
    const out = [];
    for (const e of EXERCISES) {
      if (e.id === exId || ex0.has(e.id) || !available(e, have) || e.conditioning !== src.conditioning) continue;
      const gs = primaryGroups(e);
      const shared = [...gs].filter((g) => srcGroups.has(g)).length;
      if (!shared) continue;
      let sim = 4 * (e.pattern === src.pattern) + 2 * e.primary.filter((m) => srcPrim.has(m)).length + 1.5 * shared;
      sim += 2 * (e.is_timed === src.is_timed);
      const quality = score(e, "hypertrophy", null) / 6;
      out.push([-(sim + quality), e.id]);
    }
    return sortBy(out, (o) => o).slice(0, limit).map((o) => o[1]);
  }

/* engine.js 3/4: plan score - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- plan score: 0-100 against the generator's own guidelines (port of workout/scoring.py) -----------
  const FOUNDATIONAL = ["Horizontal Push", "Vertical Push", "Horizontal Pull", "Vertical Pull", "Knee-Dominant", "Hip Hinge"];
  const PUSH = ["Horizontal Push", "Vertical Push"], PULL = ["Horizontal Pull", "Vertical Pull"];
  const names = (xs, n = 3) => xs.slice(0, n).join(", ") + (xs.length > n ? ` +${xs.length - n} more` : "");

  function scorePlan(plan, equipment) {
    const days = (plan && plan.days) || [];
    const items = [];
    for (const d of days) for (const it of d.items) if (BY_ID[it.ex]) items.push([d, it]);
    if (!items.length) return { score: 0, reasons: [{ points: 100, text: "The plan has no exercises yet." }] };
    const strength = (plan.goal || "hypertrophy") === "strength";
    const have = new Set([...equipment, "bodyweight"]);
    const vol = planVolume(plan).groups;
    const priority = new Set(plan.priority || []);
    const out = [];
    const lose = (cap, pts, text) => { pts = round1(Math.min(cap, pts)); if (pts > 0) out.push([pts, out.length, text]); };

    // 1. weekly volume
    if (!strength) {
      const under = [], over = []; let pu = 0, po = 0;
      for (const g of ALL_MAIN) {
        const { name, target: [lo, hi] } = GROUPS[g], v = vol[g] || 0;
        if (v < lo) { pu += v > 0 ? Math.min(5, (lo - v) / lo * 10) : 6; under.push(`${name} ${fmtG(v)}/${lo}`); }
        else if (v > hi) { po += Math.min(3, (v - hi) / hi * 6); over.push(`${name} ${fmtG(v)}/${hi}`); }
      }
      const tight = days.length <= 3 ? ` - ${days.length} days can't fit more under the ~22-set session cap: add a day if you can` : "";
      lose(30, pu, `Under the weekly minimum (sets): ${names(under, 4)}${tight}.`);
      lose(10, po, `Past the useful weekly maximum (sets): ${names(over, 4)}.`);
    } else {
      const pat = {}; for (const p of FOUNDATIONAL) pat[p] = 0;
      for (const [, it] of items) { const ex = BY_ID[it.ex]; if (ex.compound && ex.pattern in pat) pat[ex.pattern] += it.sets; }
      const low = FOUNDATIONAL.filter((p) => pat[p] > 0 && pat[p] < 6);
      lose(20, low.reduce((n, p) => n + Math.min(5, (6 - pat[p]) / 6 * 10), 0),
        `Under 6 weekly sets for a main lift: ${names(low.map((p) => `${p} ${pat[p]}`), 4)}.`);
    }

    // 2. frequency
    if (days.length >= 2) {
      const once = [];
      for (const g of ALL_MAIN) {
        if ((vol[g] || 0) < 4) continue;
        const hit = days.filter((d) => d.items.some((it) => BY_ID[it.ex] && groupCredit(BY_ID[it.ex])[g] === 1.0)).length;
        if (hit <= 1) once.push(GROUPS[g].name);
      }
      lose(15, once.length * (strength ? 1.5 : 2.5), `Trained on one day a week (twice is better): ${names(once, 4)}.`);
    }

    // 3. session load
    const capTotal = strength ? 20 : 22, long = [], heavy = [], short = [];
    let pts = 0;
    for (const d of days) {
      const total = d.items.reduce((n, it) => n + it.sets, 0);
      if (total > capTotal + 3) { pts += Math.min(6, (total - capTotal) * 0.75); long.push(`${d.name} ${total}`); }
      else if (total > 0 && total < 8) { pts += 2; short.push(`${d.name} ${total}`); }
      if (!strength) {
        const gv = {};
        for (const it of d.items) {
          const ex = BY_ID[it.ex];
          if (!ex || ex.conditioning) continue;
          for (const [g, c] of Object.entries(groupCredit(ex))) gv[g] = (gv[g] || 0) + c * it.sets;
        }
        for (const [g, v] of Object.entries(gv)) if (v > 8) { pts += 1.5; heavy.push(`${GROUPS[g].name} on ${d.name} (${fmtG(v)})`); }
      }
    }
    const parts = [];
    if (long.length) parts.push(`sessions past ~${capTotal} sets lose quality (${names(long)})`);
    if (heavy.length) parts.push(`over 8 sets for one muscle in a session (${names(heavy)})`);
    if (short.length) parts.push(`very short sessions (${names(short)})`);
    const text = parts.join("; ");
    lose(15, pts, text.slice(0, 1).toUpperCase() + text.slice(1) + ".");

    // 4. the six foundational patterns
    const pats = new Set(items.map(([, it]) => BY_ID[it.ex].pattern));
    const missing = FOUNDATIONAL.filter((p) => !pats.has(p));
    lose(12, 3 * missing.length, `Missing movement patterns: ${names(missing, 6)}.`);

    // 5. order: compounds before isolations (priority muscles may go first)
    const bad = [];
    for (const d of days) {
      let seenIso = false;
      for (const it of d.items) {
        const ex = BY_ID[it.ex];
        if (!ex) continue;
        if (ex.compound && !ex.conditioning) { if (seenIso) { bad.push(d.name); break; } }
        else if (![...primaryGroups(ex)].some((g) => priority.has(g))) seenIso = true;
      }
    }
    lose(8, 2 * bad.length, `Isolations before compounds on ${names(bad)} - heavy lifts go first while you're fresh.`);

    // 6. reps / RIR / rest
    const flags = [];
    for (const [, it] of items) {
      const ex = BY_ID[it.ex];
      if (ex.is_timed || ex.conditioning) continue;
      const [lo, hi] = it.reps;
      if (strength && ex.compound && hi > 8 && ex.rep_range[0] < 12) flags.push(`${ex.name}: ${lo}-${hi} reps is light for strength`);
      else if (!strength && (lo < 4 || hi > 30)) flags.push(`${ex.name}: ${lo}-${hi} reps`);
      if (it.rir[0] > 3 && !plan.deload) flags.push(`${ex.name}: ${it.rir[0]}+ RIR is too far from failure`);
      if (ex.compound && it.superset && ex.skill >= 8) flags.push(`${ex.name} in a superset - heavy technical lifts need their full rest`);
      else if (ex.compound && !it.superset && it.rest < (strength ? 150 : 120)) flags.push(`${ex.name}: ${it.rest} s rest`);
    }
    lose(10, 1.5 * flags.length, `Check the prescription - ${names(flags, 2)}.`);

    // 7. equipment
    const nogear = [];
    for (const [, it] of items) { const ex = BY_ID[it.ex]; if (!available(ex, have) && !nogear.includes(ex.name)) nogear.push(ex.name); }
    lose(12, 4 * nogear.length, `Needs equipment that isn't in your gym: ${names(nogear)}.`);

    // 8. the same exercise twice in a day
    const dups = [];
    for (const d of days) {
      const ids = d.items.map((it) => it.ex);
      for (const x of [...new Set(ids)].sort()) if (ids.filter((y) => y === x).length > 1 && BY_ID[x]) dups.push(`${BY_ID[x].name} on ${d.name}`);
    }
    lose(6, 2 * dups.length, `Same exercise twice in a day: ${names(dups)}.`);

    // 9. balance
    const push = items.reduce((n, [, it]) => n + (PUSH.includes(BY_ID[it.ex].pattern) ? it.sets : 0), 0);
    const pull = items.reduce((n, [, it]) => n + (PULL.includes(BY_ID[it.ex].pattern) ? it.sets : 0), 0);
    if (push && pull < 0.75 * push) lose(6, 4, `More pressing than pulling (${push} vs ${pull} sets) - shoulders do better with at least as much pulling.`);
    const q = vol.quads || 0, h = vol.hamstrings || 0;
    if (q && h < 0.5 * q) lose(6, 3, `Hamstrings get under half the quads' volume (${fmtG(h)} vs ${fmtG(q)} sets).`);

    out.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const total = out.reduce((n, r) => n + r[0], 0);
    return { score: Math.max(0, pyRound(100 - total, 0)), reasons: out.map(([p, , t]) => ({ points: p, text: t })) };
  }

/* engine.js 4/4: progression - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- progression -----------------------------------------------------------------------------------
  /* A logged set is {w, reps | secs, rir, done, type}; type "work" (default) | "warmup" | "drop" | "failure" | "myo".
     Warm-ups never count; drop sets count as volume but never hold back or earn a bump; failure / myo are RIR 0.
     Logged RIR feeds the e1RM (up to 3) and a 3+ RIR average at the top earns a double jump. Sessions carry the
     units they were logged in; bodyweight lifts add Settings' bodyweight; assisted machines are inverted. */
  const LOWER = new Set(["quads", "glutes", "hamstrings"]);
  const KG = 0.45359237;
  const MAIN_TYPES = ["work", "failure", "myo"];
  const DB_EQ = new Set(["dumbbells", "adjustable_dumbbells", "kettlebells"]);
  const BAR_EQ = new Set(["barbell", "ez_bar", "trap_bar", "safety_squat_bar", "cambered_bar", "swiss_bar", "fixed_barbells",
    "smith_machine", "landmine", "weight_plates"]);
  const NEXT_KEYS = ["weight", "target", "bump", "reason", "miss"];

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return 0;
    const x = +v;
    return Number.isFinite(x) ? x : 0;
  }
  const whole = (v) => Math.trunc(num(v));
  const setType = (s) => (["warmup", "drop", "failure", "myo"].includes(s.type) ? s.type : "work");
  function rirOf(s) {
    const t = setType(s);
    if (t === "failure" || t === "myo") return 0;
    if (s.rir == null || s.rir === "") return null;
    return Math.max(0, Math.min(10, whole(s.rir)));
  }
  const doneSets = (entry) => (entry.sets || []).filter((s) => s.done);
  const counted = (entry) => doneSets(entry).filter((s) => setType(s) !== "warmup");
  const convert = (w, frm, to) => (!w || frm === to ? w : to === "kg" ? w * KG : w / KG);
  const snap = (w, units) => (units === "kg" ? Math.floor(w * 2 + 0.5) / 2 : Math.floor(w + 0.5));
  const bodyweight = (state) => Math.max(0, num((state.settings || {}).bodyweight));

  function loadKind(ex) {
    if (ex.equipment.some((alts) => alts.every((a) => DB_EQ.has(a)))) return "db";
    if (ex.equipment.some((alts) => alts.some((a) => BAR_EQ.has(a)))) return "bar";
    if (ex.bodyweight) return "body";
    return "stack";
  }
  /* weight jump after the top of the rep range on every set: dumbbells and stacks go up in real steps,
     a barbell upper-body lift moves 2.5 lb / 1.25 kg only with fractional plates */
  function bumpFor(ex, units, have = []) {
    const big = ex.compound && ex.primary.some((m) => LOWER.has(groupOf(m)));
    const kind = loadKind(ex), frac = [...have].includes("fractional_plates");
    if (units === "kg") {
      if (big) return 2.5;
      if (kind === "bar") return frac ? 1.25 : 2.5;
      if (kind === "db") return 2.0;
      if (kind === "stack") return 2.5;
      return 1.25;
    }
    if (big) return 5.0;
    if (kind === "bar") return frac ? 2.5 : 5.0;
    if (kind === "db" || kind === "stack") return 5.0;
    return 2.5;
  }
  function e1rm(w, reps, rir = null) {
    if (w <= 0 || reps <= 0) return 0;
    const r = reps + (rir != null ? Math.min(rir, 3) : 0);
    return w * (1 + Math.min(r, 15) / 30);
  }
  /* a set's estimated 1RM of the real load, in the current units (0 when the load can't be known) */
  function metric(ex, s, su, units, bw) {
    const w = convert(num(s.w), su, units);
    const load = ex.assisted ? (bw > 0 ? bw - w : 0) : ex.bodyweight ? (bw > 0 ? w + bw : w) : w;
    return e1rm(load, whole(s.reps), rirOf(s));
  }

  /* where an exercise's next target lives: per day when the plan has it on more than one day */
  function nextKey(plan, dayId, exId) {
    const days = ((plan && plan.days) || []).filter((d) => d.items.some((it) => it.ex === exId));
    return days.length > 1 && days.some((d) => d.id === dayId) ? `${exId}@${dayId}` : exId;
  }
  function nextFor(state, dayId, exId) {
    const nxt = state.next || {};
    return nxt[nextKey(state.plan, dayId, exId)] || nxt[exId] || null;
  }

  function evaluateEntry(entry, item, units, deload = false, have = [], prev = null, su = null) {
    const ex = BY_ID[entry.ex];
    if (!ex) return null;
    const sets = counted(entry);
    if (!sets.length) return null;
    su = su || units;
    let main = sets.filter((s) => MAIN_TYPES.includes(setType(s)));
    if (!main.length) main = sets;
    let [lo, hi] = (entry.target && entry.target.reps) || (item && item.reps) || ex.rep_range;
    if (ex.is_timed && prev && prev.target && prev.target[1] > hi) [lo, hi] = prev.target;
    const planned = (item && item.sets) || main.length;
    const key = ex.is_timed ? "secs" : "reps", conv = su !== units;
    const wOf = (s) => { const w = convert(num(s.w), su, units); return conv ? snap(w, units) : w; };
    const ws = main.map(wOf).sort((a, b) => (ex.assisted ? a - b : b - a));
    const weight = ws[Math.min(planned, ws.length) - 1];
    const at = main.filter((s) => (ex.assisted ? wOf(s) <= weight : wOf(s) >= weight));
    const vals = at.map((s) => whole(s[key]));
    const miss = (prev && prev.miss) || 0;
    const label = ex.assisted ? " assistance" : "";
    const r = (extra) => Object.assign({ ex: ex.id, weight, target: [lo, hi], bump: false, miss: 0 }, extra);
    if (deload) return r({ reason: "Deload session: keep the weight, progress again next week." });
    const allTop = at.length >= planned && vals.every((v) => v >= hi);
    if (ex.is_timed) {
      if (allTop) return r({ target: [lo + 5, hi + 5], bump: true, reason: `Held ${hi}s on every set: aim for ${hi + 5}s next time.` });
      return r({ reason: `Build every set up to ${hi}s.` });
    }
    const rirs = at.map(rirOf).filter((x) => x != null);
    const easy = rirs.length > 0 && rirs.reduce((a, b) => a + b, 0) / rirs.length >= 3;
    if (allTop) {
      const inc = bumpFor(ex, units, have) * (easy ? 2 : 1);
      const spare = easy ? " with 3+ reps to spare" : "";
      if (ex.assisted) {
        if (weight <= 0) return r({ weight: 0, bump: true, reason: `Top of ${lo}-${hi} with no assistance: move to the unassisted version.` });
        return r({ weight: Math.max(0, round2(weight - inc)), bump: true, inc,
          reason: `Hit ${hi} reps on all ${at.length} sets${spare}: ${fmtG(inc)} ${units} less assistance next session.` });
      }
      if (weight <= 0) return r({ weight: 0, bump: true, reason: `Top of ${lo}-${hi} on every set: add load (vest, belt, band) or a harder variation.` });
      return r({ weight: round2(weight + inc), bump: true, inc,
        reason: `Hit ${hi} reps on all ${at.length} sets${spare}: +${fmtG(inc)} ${units} next session, start back at ${lo} reps.` });
    }
    const low = at.filter((s) => whole(s[key]) < lo);
    if (low.length) {
      const grind = low.length >= 2 && low.every((s) => rirOf(s) === 0);
      if (grind && miss >= 1 && weight > 0 && !ex.assisted) {
        const inc = bumpFor(ex, units, have);
        const nw = Math.max(inc, Math.floor(weight * 0.95 / inc + 0.5) * inc);
        return r({ weight: nw, reason: `Missed ${lo} reps at RIR 0 two sessions running: drop to ${fmtG(nw)} ${units} (-5%) and build back up.` });
      }
      return r({ miss: grind ? miss + 1 : 0, reason: `Stay at ${fmtG(weight)} ${units}${label} until every set reaches ${lo}+ reps.` });
    }
    return r({ reason: `Same weight: add a rep per set until all reach ${hi}.` });
  }

  function findItem(plan, dayId, exId) {
    const days = (plan && plan.days) || [];
    for (const d of days) if (d.id === dayId) for (const it of d.items) if (it.ex === exId) return it;
    for (const d of days) for (const it of d.items) if (it.ex === exId) return it;
    return null;
  }

  function bestE1rm(sessions, exId, units = "lb", bw = 0) {
    const ex = BY_ID[exId];
    let best = 0;
    for (const s of sessions) {
      const su = s.units || units;
      for (const e of s.entries || []) if (e.ex === exId) for (const st of counted(e)) best = Math.max(best, metric(ex, st, su, units, bw));
    }
    return best;
  }

  function prFor(ex, entry, su, prior, units, bw) {
    const cur = counted(entry);
    if (!cur.length) return null;
    let top = null, neu = 0;
    for (const s of cur) { const m = metric(ex, s, su, units, bw); if (m > neu) { top = s; neu = m; } }
    const old = bestE1rm(prior, ex.id, units, bw);
    if (neu > 0 || old > 0) {
      if (neu > 0 && old > 0 && neu > old * 1.0001) {
        return { ex: ex.id, name: ex.name, kind: "e1rm", e1rm: round1(neu), prev: round1(old), w: convert(num(top.w), su, units), reps: whole(top.reps) };
      }
      return null;
    }
    // no absolute load (no bodyweight in Settings): compare reps, or assistance for assisted machines
    const past = [];
    for (const p of prior) for (const e of p.entries || []) if (e.ex === ex.id) for (const st of counted(e)) past.push([convert(num(st.w), p.units || units, units), whole(st.reps)]);
    if (!past.length) return null;
    let best = null;
    for (const s of cur) {
      const w = convert(num(s.w), su, units), reps = whole(s.reps);
      if (reps <= 0) continue;
      if (ex.assisted) {
        const ref = past.filter(([, pr]) => pr >= reps).map(([pw]) => pw);
        if (ref.length && w < Math.min(...ref) - 1e-9 && (!best || w < best[0] || (w === best[0] && reps > best[1]))) best = [w, reps, Math.min(...ref)];
      } else {
        const ref = Math.max(...past.map(([, pr]) => pr));
        if (ref > 0 && reps > ref && (!best || reps > best[1])) best = [w, reps, ref];
      }
    }
    if (!best) return null;
    return { ex: ex.id, name: ex.name, kind: ex.assisted ? "assist" : "reps", e1rm: null, prev: best[2], w: best[0], reps: best[1] };
  }

  function apply(state, session, prior) {
    const units = state.units || "lb", plan = state.plan;
    const have = (state.gym && state.gym.equipment) || [];
    const bw = bodyweight(state), su = session.units || units;
    const results = [], prs = [];
    const nxt = state.next = state.next || {};
    for (const entry of session.entries || []) {
      const ex = BY_ID[entry.ex];
      if (!ex) continue;
      const key = nextKey(plan, session.day_id, ex.id);
      const prev = nxt[key] || nxt[ex.id] || null;
      const r = evaluateEntry(entry, findItem(plan, session.day_id, ex.id), units, session.deload, have, prev, su);
      if (r) {
        r.name = ex.name;
        results.push(r);
        const o = {}; for (const k of NEXT_KEYS) o[k] = r[k];
        nxt[key] = o;
      }
      if (!ex.is_timed) {
        const pr = prFor(ex, entry, su, prior, units, bw);
        if (pr && prs.every((p) => p.ex !== pr.ex)) prs.push(pr);
      }
    }
    session.prs = prs.map((p) => p.ex);
    if (session.deload) state.last_deload = session.date;
    return { progressions: results, prs };
  }

  /* store a finished session, update next-session targets, report PRs */
  function finishSession(state, session) {
    if (session.units === undefined) session.units = state.units || "lb";
    const r = apply(state, session, [...(state.sessions || [])]);
    (state.sessions = state.sessions || []).push(session);
    return r;
  }
  const sessionOrder = (s) => [s.date, num(s.finished)];
  const sortSessions = (list) => sortBy(list, sessionOrder);

  /* recompute next targets, the last deload and every session's PRs from the logged history (after a delete, an
     edit, an import or a sync), oldest first */
  function rebuildDerived(state) {
    const sessions = sortSessions(state.sessions || []);
    state.next = {}; state.last_deload = null;
    const done = [];
    for (const s of sessions) { apply(state, s, done); done.push(s); }
    state.sessions = done;
    return state;
  }

  /* lb <-> kg: next targets, the open workout and bodyweight convert (1 lb / 0.5 kg); finished workouts keep theirs */
  function convertUnits(state, to) {
    const frm = state.units || "lb";
    if (to === frm || !["lb", "kg"].includes(to)) return state;
    for (const s of state.sessions || []) if (s.units === undefined) s.units = frm;
    for (const n of Object.values(state.next || {})) {
      if (n.weight) { n.weight = snap(convert(n.weight, frm, to), to); n.reason = `${fmtG(n.weight)} ${to}, converted from ${frm}.`; }
    }
    const act = state.active;
    if (act) {
      for (const e of act.entries || []) for (const s of e.sets || []) if (num(s.w)) s.w = fmtG(snap(convert(num(s.w), frm, to), to));
      act.units = to;
    }
    const st = state.settings || {};
    if (num(st.bodyweight)) st.bodyweight = snap(convert(num(st.bodyweight), frm, to), to);
    state.units = to;
    return state;
  }

  // dates as "YYYY-MM-DD", worked out in UTC so a daylight-saving change never moves a day
  const toUTC = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);
  const addDays = (s, n) => fromUTC(toUTC(s) + n * 864e5);
  /* Monday-start week */
  const weekStart = (s) => addDays(s, -((new Date(toUTC(s)).getUTCDay() + 6) % 7));
  const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5);

  /* hard sets per muscle and group between dates [start, end], plus which exercises did them */
  function volume(sessions, start, end, extra = null) {
    const muscles = {}, groups = {}, exercises = {};
    for (const s of [...(sessions || []), ...(extra ? [extra] : [])]) {
      if (!(start <= s.date && s.date <= end)) continue;
      for (const e of s.entries || []) {
        const ex = BY_ID[e.ex];
        if (!ex || ex.conditioning) continue;
        const n = counted(e).length;
        if (!n) continue;
        for (const [m, c] of Object.entries(muscleCredit(ex))) {
          muscles[m] = (muscles[m] || 0) + c * n;
          const recs = exercises[m] = exercises[m] || {};
          const rec = recs[ex.id] = recs[ex.id] || { ex: ex.id, name: ex.name, sets: 0, credit: c };
          rec.sets += n;
        }
        for (const [g, c] of Object.entries(groupCredit(ex))) groups[g] = (groups[g] || 0) + c * n;
      }
    }
    const exOut = {};
    for (const [m, v] of Object.entries(exercises)) exOut[m] = sortBy(Object.values(v), (r) => [-r.sets]);
    return { muscles: roundMap(muscles), groups: roundMap(groups), exercises: exOut };
  }

  /* lifts in the current plan whose best set hasn't improved over their last `window` non-deload sessions */
  function stalls(state, window = 3) {
    const units = state.units || "lb", bw = bodyweight(state);
    const inPlan = new Set(); for (const d of (state.plan && state.plan.days) || []) for (const it of d.items) inPlan.add(it.ex);
    const hist = {};
    for (const s of state.sessions || []) {
      if (s.deload) continue;
      const su = s.units || units;
      for (const e of s.entries || []) {
        const ex = BY_ID[e.ex];
        if (!ex || ex.is_timed || (inPlan.size && !inPlan.has(e.ex))) continue;
        const best = counted(e).reduce((m, st) => Math.max(m, metric(ex, st, su, units, bw)), 0);
        if (best) (hist[e.ex] = hist[e.ex] || []).push(best);
      }
    }
    const out = [];
    for (const [id, vals] of Object.entries(hist)) {
      if (vals.length > window && Math.max(...vals.slice(-window)) <= vals[vals.length - window - 1]) out.push({ ex: id, name: BY_ID[id].name, sessions: window });
    }
    return out;
  }

  function insights(state, today = todayKey()) {
    const plan = state.plan || {}, settings = state.settings || {};
    const every = parseInt(settings.deload_every ?? 6, 10);
    const anchor = state.last_deload || plan.created;
    const trained = new Set();
    if (anchor) for (const s of state.sessions || []) if (!s.deload && anchor <= s.date && s.date <= today) trained.add(weekStart(s.date));
    const weeks = trained.size;                // weeks you actually trained, not weeks on the calendar
    const st = stalls(state);
    const reasons = [];
    if (weeks >= every) reasons.push(`${weeks} weeks of training since the last deload (every ${every} weeks is the plan).`);
    if (st.length >= 2) reasons.push(`${st.length} lifts have stalled for 3 sessions.`);
    const ws = weekStart(today), history = [];
    for (let i = 7; i >= 0; i--) {
      const a = addDays(ws, -7 * i), b = addDays(a, 6);
      const v = volume(state.sessions || [], a, b);
      let sets = 0;
      for (const s of state.sessions || []) {
        if (!(a <= s.date && s.date <= b)) continue;
        for (const e of s.entries || []) { const ex = BY_ID[e.ex]; if (ex && !ex.conditioning) sets += counted(e).length; }
      }
      history.push({ week: a, sets, credit: round1(ALL_MAIN.reduce((n, g) => n + (v.groups[g] || 0), 0)) });
    }
    return { weeks_since_deload: weeks, deload_every: every, stalls: st, deload_suggested: reasons.length > 0, reasons, history };
  }

  /* every session that logged exId (oldest first, current units) and the all-time bests */
  function exerciseHistory(state, exId) {
    const ex = BY_ID[exId];
    if (!ex) return null;
    const units = state.units || "lb", bw = bodyweight(state);
    const rows = [], best = { e1rm: null, heaviest: null, set_volume: null, reps: null };
    for (const s of sortSessions(state.sessions || [])) {
      const su = s.units || units;
      const sets = [];
      for (const e of s.entries || []) if (e.ex === exId) sets.push(...counted(e));
      if (!sets.length) continue;
      let e1 = 0, vol = 0;
      const out = [];
      for (const st of sets) {
        const w = convert(num(st.w), su, units), reps = whole(st.reps), secs = whole(st.secs);
        const m = metric(ex, st, su, units, bw);
        e1 = Math.max(e1, m);
        vol += ex.is_timed ? secs : w * reps;
        out.push({ w: round2(w), reps, secs, rir: rirOf(st), type: setType(st) });
        if (m > 0 && (!best.e1rm || m > best.e1rm.value)) best.e1rm = { value: round1(m), w: round2(w), reps, date: s.date };
        if (!ex.is_timed && reps > 0 && w > 0) {
          const h = best.heaviest;
          if (!h || (ex.assisted ? w < h.w : w > h.w) || (w === h.w && reps > h.reps)) best.heaviest = { w: round2(w), reps, date: s.date };
          if (!ex.assisted && (!best.set_volume || w * reps > best.set_volume.value)) best.set_volume = { value: round1(w * reps), w: round2(w), reps, date: s.date };
        }
        const val = ex.is_timed ? secs : reps;
        if (val > 0 && (!best.reps || val > best.reps.value)) best.reps = { value: val, w: round2(w), date: s.date };
      }
      rows.push({ id: s.id, date: s.date, e1rm: round1(e1), volume: round1(vol), sets: out });
    }
    return { ex: exId, units, sessions: rows, best };
  }

  function init(db) {
    DB = db; EXERCISES = db.exercises; MUSCLES = db.muscles; GROUPS = db.groups;
    BY_ID = {}; for (const e of EXERCISES) BY_ID[e.id] = e;
    ALL_MAIN = Object.keys(GROUPS).filter((g) => GROUPS[g].main);
  }

  root.Engine = { init, generate, swapOptions, planVolume, itemSets, finishSession, evaluateEntry, volume, stalls, insights,
    weekStart, addDays, todayKey, groupCredit, muscleCredit, primaryGroups, available, e1rm, SPLIT_TYPES, splitDays, resolveSplit, score: scorePlan,
    prescribe, rebuildDerived, convertUnits, exerciseHistory, nextKey, nextFor, bumpFor, loadKind, setType, counted, convert, snap, metric,
    setUid: (f) => { uidFn = f; } };
})(typeof window !== "undefined" ? window : globalThis);

/* ATOM Workout - the app: Today (session + muscle map), Plan (generator + editor), Library, Gym, Progress. */
(() => {
/* app.js 1/4: today and plan - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  "use strict";
  const { $, $$, esc, toast, openSheet, closeSheet, patch, dkey, today, WD, MON, haptic } = Kit;
  const S = Store;

  // ---- icons: the kit's set plus a few for training ---------------------------------------------
  const EXTRA = {
    dumbbell: "M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11",
    body: "M12 3.2a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2zM6 9.5l6 1 6-1M12 10.5v4.5M12 15l-3 6M12 15l3 6",
    book: "M5 5.5A1.5 1.5 0 0 1 6.5 4H19v13H6.5A1.5 1.5 0 0 0 5 18.5zM5 18.5A1.5 1.5 0 0 0 6.5 20H19M9 8h6",
    sparkle: "M12 3.5l1.8 4.9 4.7 1.8-4.7 1.8L12 16.9l-1.8-4.9-4.7-1.8 4.7-1.8zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z",
    swap: "M7 7.5h12M16 4.5l3 3-3 3M17 16.5H5M8 13.5l-3 3 3 3",
    trophy: "M8 4.5h8v5a4 4 0 0 1-8 0zM8 6.5H5.5a2.5 2.5 0 0 0 2.6 3.5M16 6.5h2.5a2.5 2.5 0 0 1-2.6 3.5M12 13.5v3.5M8.5 20h7M10 17h4",
    metronome: "M9.2 4h5.6l3.2 16H6zM12 15.5l4.5-9M8 15.5h8",
    sound: "M5 9.5h3l4-3.5v12l-4-3.5H5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11",
    battery: "M4 8h14v8H4zM18 10.5h2v3h-2M7 11v2",
    rocket: "M12 3.5c3 2 4.5 5 4.5 9l-2 3h-5l-2-3c0-4 1.5-7 4.5-9zM12 9.5v.01M9.5 15.5 7 19.5M14.5 15.5l2.5 4",
    pin: "M9 4h6l-1 5 3 3v1.5H7V12l3-3zM12 13.5V20",
    plates: "M3 12h18M7.5 6.5v11M11 8.5v7M16.5 6.5v11M13 8.5v7",
  };
  function icon(name, cls = "") {
    if (!EXTRA[name]) return Kit.icon(name, cls);
    return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" fill="none" stroke="none"/><path d="${EXTRA[name]}"/></svg>`;
  }

  // ---- formatting ------------------------------------------------------------------------------------
  const PAT_SHORT = { "Horizontal Push": "H-Push", "Vertical Push": "V-Push", "Horizontal Pull": "H-Pull", "Vertical Pull": "V-Pull",
    "Knee-Dominant": "Knee", "Hip Hinge": "Hinge", "Isolation": "Iso" };
  const fmtRest = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`);
  const range = (r) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`);
  const repsText = (ex, r) => (ex.is_timed ? `${range(r)}s` : range(r));
  const units = () => S.state.units;
  const num = (v) => (Math.round(v * 10) / 10).toString();
  const plan = () => S.state.plan;
  const deload = () => !!(plan() && plan().deload);
  const itemSets = (it) => (deload() ? Math.max(1, Math.ceil(it.sets / 2)) : it.sets);
  const itemRir = (it) => (deload() ? [3, 4] : it.rir);
  const uid = () => S.uid();
  const sel = (attr, v) => `[${attr}="${CSS.escape(String(v))}"]`;
  /* a superset needs a partner next to it */
  const fixSupersets = (list) => list.forEach((x, i) => {
    if (x.superset && !(list[i - 1] && list[i - 1].superset === x.superset) && !(list[i + 1] && list[i + 1].superset === x.superset)) x.superset = null;
  });
  const profiles = () => S.state.profiles.filter((p) => !p.deleted);
  const patBadge = (p) => `<span class="badge c-blue">${PAT_SHORT[p] || p}</span>`;
  const mainGroups = () => Object.entries(S.db.groups).filter(([, g]) => g.main).map(([k]) => k);

  // ---- chrome -----------------------------------------------------------------------------------------
  const VIEWS = { today: ["Today", "body"], plan: ["Plan", "list"], library: ["Library", "book"], gym: ["My Gym", "dumbbell"], progress: ["Progress", "chart"] };
  let view = localStorage.getItem("aw.view");
  if (!VIEWS[view]) view = "today";
  const ui = {
    day: null, scope: "today", sel: null, hover: null,
    lib: { q: "", group: "", pattern: "", type: "all", mine: true },
    gymQ: "", vol: { today: null, week: null }, planVol: null, insights: null,
    gen: null, armed: null,
    hist: { q: "", f: "all", n: 30 },
  };

  function renderTabs() {
    const bar = $("#tabbar"), tabs = Object.entries(VIEWS);
    if (bar.children.length !== tabs.length) {
      bar.innerHTML = tabs.map(([id, [n, ic]]) => `<button data-view="${id}">${icon(ic)}${n === "My Gym" ? "Gym" : n}</button>`).join("");
      bar.onclick = (e) => { const b = e.target.closest("button"); if (b) go(b.dataset.view); };
    }
    for (const b of bar.children) {
      const on = b.dataset.view === view;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
  }
  function go(v) {
    if (!VIEWS[v] || v === view) return;
    view = v; localStorage.setItem("aw.view", v);
    scrollTo(0, 0);
    render();
    if (v === "progress") refreshInsights();
  }
  function renderChrome() {
    renderTabs();
    const t = today();
    $("#title").textContent = $("#small").textContent = VIEWS[view][0];
    const p = plan();
    let eb = `${WD[t.getDay()]} ${t.getDate()} ${MON[t.getMonth()]}`;
    if (view === "today" && p) { const d = dayById(ui.day || nextDayId()); if (d) eb += ` · ${d.name}${d.id === nextDayId() ? " is next" : ""}`; }
    if (view === "plan" && p) eb = `${p.split} · ${p.goal === "strength" ? "Strength" : "Hypertrophy"}${p.deload ? " · Deload" : ""}`;
    if (view === "library") { const have = S.have(); eb = `${S.db.exercises.length} exercises · ${S.db.exercises.filter((e) => S.available(e, have)).length} in your gym`; }
    if (view === "gym") eb = `${S.state.gym.equipment.length} of ${S.db.equipment.length} selected`;
    if (view === "progress") eb = `Week of ${weekLabel()}`;
    $("#eyebrow").textContent = eb;
    const trail = $("#trail");
    const want = view === "plan" && p ? `<button class="icon-btn" data-act="add-day" aria-label="Add a day">${icon("plus")}</button>`
      : view === "gym" ? `<button class="icon-btn" data-act="save-profile" aria-label="Save as gym profile">${icon("plus")}</button>` : "";
    if (trail.innerHTML !== want) trail.innerHTML = want;
  }
  function weekLabel() { const d = Kit.startOfWeek(today(), 1); return `${d.getDate()} ${MON[d.getMonth()]}`; }

  // ---- plan helpers -------------------------------------------------------------------------------------
  const dayById = (id) => (plan() ? plan().days.find((d) => d.id === id) : null);
  function nextDayId() {
    const p = plan();
    if (!p || !p.days.length) return null;
    const last = [...S.state.sessions].reverse().find((s) => p.days.some((d) => d.id === s.day_id));
    if (!last) return p.days[0].id;
    const i = p.days.findIndex((d) => d.id === last.day_id);
    return p.days[(i + 1) % p.days.length].id;
  }
  function daySets(d) { return d.items.reduce((n, it) => n + itemSets(it), 0); }

  // ---- data refresh (volume comes from the engine) --------------------------------------------
  /* today's / this week's / the plan's volume and the deload insights - computed on the spot by the engine */
  function derive() {
    if (!S.state) return;
    const day = dkey(new Date());
    // the open workout counts as today's even past midnight (started at 23:40, still going at 00:20)
    const a = S.state.active, extra = a && (a.date === day || Date.now() - a.started < 18 * 3600e3) ? Object.assign({}, a, { date: day }) : null;
    const ws = Engine.weekStart(day);
    ui.vol = { today: Engine.volume(S.state.sessions, day, day, extra), week: Engine.volume(S.state.sessions, ws, Engine.addDays(ws, 6), extra) };
    ui.planVol = plan() ? Engine.planVolume(plan(), deload()) : null;
    ui.insights = Engine.insights(S.state, day);
    ui.score = plan() ? Engine.score(plan(), S.state.gym.equipment) : null;
  }
  let volT = 0;
  /* called while typing in a workout too, so it waits for a pause */
  function refreshVolume() { clearTimeout(volT); volT = setTimeout(() => { derive(); render(); }, 120); }
  function refreshInsights() { refreshVolume(); }

  // ---- muscle map ------------------------------------------------------------------------------------------
  /* tone per muscle. Today: coral = worked as a primary mover today, gold = only as a secondary (0.5) - what today's
     session did, nothing else. This week: mint = trained as a primary and its group's weekly target is met, purple =
     past the top of the weekly range, else coral / gold as above. Periwinkle = planned (nothing logged yet today). */
  function looks(scope) {
    const out = {};
    const week = ui.vol.week || { groups: {} };
    const v = scope === "week" ? ui.vol.week : ui.vol.today;
    let planned = false, muscles = v ? v.muscles : {}, exs = v ? v.exercises : {};
    if (scope === "today" && (!v || !Object.keys(v.muscles).length)) {
      const d = dayById(ui.day || nextDayId());
      if (d) { planned = true; ({ muscles, exs } = plannedVolume(d)); }
    }
    for (const [m, sets] of Object.entries(muscles)) {
      const g = S.db.muscles[m].group, tgt = S.db.groups[g].target, wk = week.groups[g] || 0;
      const prim = (exs[m] || []).some((r) => r.credit === 1);
      if (planned) { out[m] = { tone: "plan", o: 0.35 + 0.65 * Math.min(1, sets / 6) }; continue; }
      if (scope === "week" && wk > tgt[1]) out[m] = { tone: "over", o: 1 };
      else if (scope === "week" && prim && wk >= tgt[0]) out[m] = { tone: "hit", o: 0.55 + 0.45 * Math.min(1, sets / tgt[0]) };
      else out[m] = { tone: prim ? "p" : "s", o: 0.35 + 0.65 * Math.min(1, sets / (scope === "week" ? tgt[0] : 6)) };
    }
    return { looks: out, planned };
  }
  function plannedVolume(d) {
    const muscles = {}, exs = {};
    for (const it of d.items) {
      const ex = S.ex[it.ex];
      if (!ex || ex.conditioning) continue;
      const n = itemSets(it);
      const add = (m, c) => { muscles[m] = (muscles[m] || 0) + c * n; (exs[m] = exs[m] || []).push({ ex: ex.id, name: ex.name, sets: n, credit: c }); };
      ex.secondary.forEach((m) => add(m, 0.5)); ex.primary.forEach((m) => add(m, 1));
    }
    return { muscles, exs };
  }
  function muscleDetail(m, scope, planned) {
    if (!m) return `<div class="mdetail empty-d"><span class="faint">Tap or hover a muscle to see its sets and the exercises hitting it.</span></div>`;
    const g = S.db.muscles[m].group, tgt = S.db.groups[g].target;
    const tv = ui.vol.today || { muscles: {}, exercises: {} }, wv = ui.vol.week || { groups: {}, exercises: {} };
    const todaySets = tv.muscles[m] || 0, wk = wv.groups[g] || 0;
    const pct = Math.min(1, wk / tgt[1]), lo = tgt[0] / tgt[1];
    const tone = wk > tgt[1] ? "c-violet" : wk >= tgt[0] ? "c-teal" : "c-red";
    let list = (scope === "week" ? wv.exercises[m] : tv.exercises[m]) || [];
    if (planned && !list.length) { const d = dayById(ui.day || nextDayId()); if (d) list = plannedVolume(d).exs[m] || []; }
    return `<div class="mdetail ${tone}">
      <div class="md-head"><b>${esc(S.muscleName(m))}</b><span class="faint mono">${esc(S.groupName(g))}</span></div>
      <div class="md-stats">
        <div><span class="k">Today</span><span class="v mono">${num(todaySets)}<small> sets</small></span></div>
        <div><span class="k">This week (${esc(S.groupName(g))})</span><span class="v mono">${num(wk)}<small> / ${tgt[0]}–${tgt[1]}</small></span></div>
      </div>
      <div class="vbar" style="--p:${pct.toFixed(3)};--lo:${lo.toFixed(3)}"><i></i></div>
      ${list.length ? `<div class="md-ex">${list.map((r) => `<div><span class="dot ${r.credit === 1 ? "p" : "s"}"></span>${esc(r.name)}<span class="mono faint">${r.sets} × ${r.credit === 1 ? "1.0" : "0.5"}</span></div>`).join("")}</div>`
        : `<div class="faint md-none">${planned ? "Not in this session." : `Not trained ${scope === "week" ? "this week" : "today"} yet.`}</div>`}
    </div>`;
  }
  function bodyCard() {
    const { looks: L, planned } = looks(ui.scope);
    const sel = ui.sel || ui.hover;
    return `<div class="section-label">Muscles worked <span class="grow"></span>
        <div class="seg sm" id="scope"><button data-scope="today" class="${ui.scope === "today" ? "on" : ""}">Today</button><button data-scope="week" class="${ui.scope === "week" ? "on" : ""}">This week</button></div></div>
      <div class="card bodycard">
        ${window.Body ? Body.svg(L, sel, (m) => S.muscleName(m)) : `<div class="faint body-wait">Loading the muscle map…</div>`}
        <div class="legend">${planned && ui.scope === "today" ? `<span><i class="lg plan"></i>Planned today</span>` : `<span><i class="lg p"></i>Primary</span><span><i class="lg s"></i>Secondary (0.5)</span>`}${ui.scope === "week" ? `<span><i class="lg hit"></i>Weekly target hit</span><span><i class="lg over"></i>Past the weekly max</span>` : ""}</div>
        <div id="mdetail">${muscleDetail(sel, ui.scope, planned)}</div>
      </div>`;
  }

  // ---- Today ---------------------------------------------------------------------------------------------
  function renderToday() {
    const p = plan(), a = S.state.active;
    let h = "";
    if (a) {
      const work = (s) => (s.type || "work") !== "warmup", done = a.entries.reduce((n, e) => n + e.sets.filter((s) => s.done && work(s)).length, 0), total = a.entries.reduce((n, e) => n + e.sets.filter(work).length, 0);
      h += `<button class="card live c-red" data-act="resume"><span class="pulse"></span><div class="grow"><b>${esc(a.day_name)} in progress</b>
        <div class="meta"><span>${done}/${total} sets</span><span id="live-clock">${Timers.fmt((Date.now() - a.started) / 1000)}</span></div></div><span class="btn sm">Resume</span></button>`;
    }
    if (!p) {
      h += `<div class="card hero c-violet"><div class="ibox">${icon("sparkle")}</div><h2 class="h2">Build your plan</h2>
        <p class="help">Tick the equipment you have, pick days per week and a goal - the generator builds an evidence-based split you can then edit freely.</p>
        <div class="hero-actions"><button class="btn ghost" data-go="gym">${icon("dumbbell", "sm")} My Gym</button><button class="btn accent" data-go="plan">${icon("sparkle", "sm")} Generate plan</button></div></div>`;
      h += bodyCard();
      return h;
    }
    h += hud();
    const next = nextDayId();
    if (!ui.day || !dayById(ui.day)) ui.day = next;
    const d = dayById(ui.day);
    h += `<div class="daychips" role="tablist">${p.days.map((x) => `<button class="chip${x.id === ui.day ? " on" : ""}" data-day="${esc(x.id)}" role="tab" aria-selected="${x.id === ui.day}">${x.id === next ? `<span class="nextdot"></span>` : ""}${esc(x.name)}</button>`).join("")}</div>`;
    const ins = ui.insights;
    if (ins && ins.deload_suggested && !p.deload) {
      h += `<div class="nudge">${icon("battery")}<div class="grow"><b>Deload week?</b> ${esc(ins.reasons.join(" "))}<div class="nudge-act"><button class="btn sm ghost" data-act="deload-on">Turn on deload</button></div></div></div>`;
    }
    if (d) {
      const sets = daySets(d), mins = Math.round(dayMinutes(d));
      h += `<div class="section-label">${esc(d.name)}<span class="sub">${sets} sets · ~${mins} min${p.deload ? " · deload" : ""}</span></div>`;
      h += `<div class="list session">${d.items.map((it, i) => sessionRow(it, i, d)).join("") || `<div class="empty"><p>No exercises on this day yet.</p></div>`}</div>`;
      if (!a) h += `<button class="btn block ${p.deload ? "c-amber gold" : "accent"} start" data-act="start" data-arg="${esc(d.id)}">${icon("play", "sm")} Start ${esc(d.name)}${p.deload ? " (deload)" : ""}</button>`;
    }
    h += bodyCard();
    return h;
  }
  /* week streak, sessions this week, PRs and XP; then the weekly goal bar and this week's seven days */
  function hud() {
    const st = S.state, wk = Duo.streak(st), prs = Duo.prTotal(st), xp = Duo.xpTotal(st);
    const p = Math.min(1, wk.thisWeek / wk.goal), t = today(), ws = Kit.startOfWeek(t, 1);
    const trained = new Set(st.sessions.filter((x) => Duo.setsOf(x)).map((x) => x.date));
    if (st.active) trained.add(dkey(t));
    let days = "";
    for (let i = 0; i < 7; i++) {
      const d = Kit.addDays(ws, i), k = dkey(d), on = trained.has(k), isT = k === dkey(t);
      days += `<div class="daypill${on ? " perfect" : ""}${isT ? " today" : ""}${d > t ? " fut" : ""}"><span>${WD[d.getDay()].slice(0, 1)}</span><b>${on ? icon("check", "sm") : d.getDate()}</b><i style="--p:${on ? 1 : 0}"></i></div>`;
    }
    const tierName = wk.n ? Duo.TIERS[Duo.tier(wk.n) - 1][1] : "";
    return `<div class="stats">
        <div class="stat c-red">${icon("flame", "glyph")}<div class="k">Week streak${wk.risk ? ` <span class="risk-dot" title="Hit this week's goal to keep it"></span>` : ""}</div><div class="v">${wk.n}<small>wk</small></div>${tierName ? `<div class="tier-name">${tierName}</div>` : ""}</div>
        <div class="stat c-amber">${icon("trophy", "glyph")}<div class="k">Personal records</div><div class="v">${prs}</div></div>
      </div>
      <div class="card goalcard c-teal${wk.met ? " met" : ""}">
        <div class="gc-head"><div class="grow"><div class="gc-t">${wk.met ? "Weekly goal met" : wk.risk ? `Keep your ${wk.n}-week streak` : "Weekly goal"}</div></div>
          <span class="gc-n mono">${wk.thisWeek}/${wk.goal} · ${xp} XP</span></div>
        <div class="pbar" role="progressbar" aria-label="Weekly goal" aria-valuemin="0" aria-valuemax="${wk.goal}" aria-valuenow="${wk.thisWeek}"><i style="--p:${p.toFixed(3)}"></i></div>
      </div>
      <div class="days">${days}</div>`;
  }
  /* minutes for a day: each set's work (45 s, or the hold) plus its rest - a superset rests once per round */
  function dayMinutes(d) {
    let secs = 0;
    d.items.forEach((it, i) => {
      const ex = S.ex[it.ex];
      if (!ex) return;
      const work = ex.is_timed ? it.reps[1] * (ex.unilateral ? 2 : 1) : 45;
      const nxt = d.items[i + 1], restsHere = !(it.superset && nxt && nxt.superset === it.superset);
      secs += itemSets(it) * (work + (restsHere ? it.rest : 15));
    });
    return secs / 60;
  }
  function sessionRow(it, i, d) {
    const ex = S.ex[it.ex];
    if (!ex) return "";
    const nx = Engine.nextFor(S.state, d.id, ex.id);
    return `<div class="row srow" data-id="${esc(it.uid)}" data-info="${esc(ex.id)}">
      <span class="idx mono">${it.superset ? `<b class="ss">${esc(it.superset)}</b>` : i + 1}</span>
      <div class="row-body"><div class="row-title">${esc(ex.name)}</div>
        <div class="meta"><span>${itemSets(it)} × ${repsText(ex, it.reps)}</span><span class="gold-t">RIR ${range(itemRir(it))}</span><span>${icon("timer")}${fmtRest(it.rest)}</span>
        ${nx && nx.bump && nx.weight ? `<span class="mint-t">${icon("up")}${num(nx.weight)} ${units()}</span>` : ""}</div></div>
      ${patBadge(ex.pattern)}</div>`;
  }

  // ---- Plan ------------------------------------------------------------------------------------------------
  const SPLITS = [["full_body", "Full Body"], ["upper_lower", "Upper / Lower"], ["ppl", "Push / Pull / Legs"], ["ulppl", "Upper / Lower / PPL"]];
  /* how often each muscle is trained a week with this split and day count */
  const freq = (split, days) => (split === "full_body" ? days : split === "ulppl" ? 2 : split === "ppl" ? days / 3 : days / 2);
  function genCard() {
    const g = ui.gen;
    const p = plan();
    const allowed = Engine.splitDays(g.split);
    const f = freq(g.split, g.days);
    return `<div class="card gen c-violet">
      <div class="gen-head"><div class="ibox">${icon("sparkle")}</div><div><h2 class="h2">Generate Workout Plan</h2>
        <div class="help">${S.state.gym.equipment.length} pieces of equipment · <button class="link" data-go="gym">edit gym</button></div></div></div>
      <div class="gen-label">Split</div>
      <div class="chips" id="g-split">${SPLITS.map(([id, name]) => `<button class="chip${g.split === id ? " on" : ""}" data-split="${id}">${name}<small class="faint"> ${Engine.splitDays(id).join("/")} days</small></button>`).join("")}</div>
      <div class="gen-row"><span>Days per week</span><div class="seg" id="g-days">${[2, 3, 4, 5, 6].map((n) => `<button data-n="${n}" class="${g.days === n ? "on" : ""}"${allowed.includes(n) ? "" : " disabled"}>${n}</button>`).join("")}</div></div>
      <div class="gen-split mono">${Engine.SPLIT_TYPES[g.split][1][g.days][0]} · every muscle ${f}×/week${f < 2 ? " (2× is better)" : ""}</div>
      <div class="gen-row"><span>Goal</span><div class="seg" id="g-goal"><button data-goal="hypertrophy" class="${g.goal !== "strength" ? "on" : ""}">Hypertrophy</button><button data-goal="strength" class="${g.goal === "strength" ? "on" : ""}">Strength</button></div></div>
      <div class="gen-sub">${g.goal === "strength" ? "Main lifts 3–6 reps at 1–3 RIR, 3–5 min rest, 6–12 sets per lift a week." : "10–20 hard sets per muscle a week (starts at 10), 6–15 reps at 0–2 RIR, ≤ 8 sets per muscle and 18–22 sets per session."}</div>
      <div class="gen-label">Priority muscles <span class="faint">(up to 3 · trained first, 14 sets)</span></div>
      <div class="chips" id="g-prio">${mainGroups().map((k) => `<button class="chip${g.priority.includes(k) ? " on" : ""}" data-prio="${k}">${esc(S.groupName(k))}</button>`).join("")}</div>
      <div class="gen-row"><span>Antagonist supersets <span class="faint">(75 s rest)</span></span><button class="toggle${g.supersets ? " on" : ""}" id="g-ss" role="switch" aria-checked="${g.supersets}"><i></i></button></div>
      <button class="btn ${ui.armed === "regen" ? "danger" : "accent"} block" data-act="generate">${icon("sparkle", "sm")} ${ui.armed === "regen" ? "Tap again to replace your plan" : p ? "Regenerate plan" : "Generate plan"}</button>
    </div>`;
  }
  /* the plan's 0-100 score against the generator's own guidelines, and what it lost points for */
  function scoreCard() {
    const r = ui.score;
    if (!r) return "";
    const tone = r.score >= 90 ? "c-teal" : r.score >= 70 ? "c-amber" : "c-red";
    const R = 25, C = 2 * Math.PI * R;
    return `<div class="card score ${tone}" data-id="plan-score">
      <div class="score-head"><div class="score-ring"><svg viewBox="0 0 60 60" aria-hidden="true"><circle class="sr-track" cx="30" cy="30" r="${R}"/>
          <circle class="sr-prog" cx="30" cy="30" r="${R}" style="stroke-dasharray:${C.toFixed(2)};stroke-dashoffset:${(C * (1 - r.score / 100)).toFixed(2)}"/></svg>
          <span class="mono">${r.score}</span></div>
        <div><h2 class="h2">Plan score</h2><div class="help">${r.score >= 100 ? "Meets every guideline: volume, frequency, order, balance." : r.score >= 90 ? "Close - small things below." : "Why it isn't 100:"}</div></div></div>
      ${r.reasons.length ? `<div class="score-why">${r.reasons.map((x) => `<div class="sw"><span class="sw-p mono">−${num(x.points)}</span><span>${esc(x.text)}</span></div>`).join("")}</div>` : ""}
    </div>`;
  }
  function volumeBars(groups, title) {
    const keys = mainGroups();
    return `<div class="vbars">${keys.map((k) => {
      const v = groups[k] || 0, t = S.db.groups[k].target, max = Math.max(t[1], 22);
      const tone = v > t[1] ? "c-violet" : v >= t[0] ? "c-teal" : "c-red";
      return `<div class="vb ${tone}"><span class="vb-k">${esc(S.groupName(k))}</span>
        <span class="vb-bar" style="--p:${(Math.min(v, max) / max).toFixed(3)};--a:${(t[0] / max).toFixed(3)};--b:${(t[1] / max).toFixed(3)}"><i></i></span>
        <span class="vb-v mono">${num(v)}</span></div>`;
    }).join("")}<div class="vb-legend faint mono">${title} · band = weekly target · secondary = 0.5</div></div>`;
  }
  function renderPlan() {
    const p = plan();
    if (!p) return genCard();
    let h = scoreCard() + genCard();
    h += `<div class="section-label">Weekly sets<span class="grow"></span>
      <span class="faint mono dl-lab">Deload</span><button class="toggle${p.deload ? " on" : ""} gold-toggle" data-act="deload-toggle" role="switch" aria-checked="${!!p.deload}"><i></i></button></div>`;
    h += `<div class="card pad">${ui.planVol ? volumeBars(ui.planVol.groups, p.deload ? "Deload (sets halved)" : "Planned") : `<div class="faint">…</div>`}</div>`;
    (p.notes || []).forEach((n) => { h += `<div class="nudge">${icon("bell")}<div>${esc(n)}</div></div>`; });
    for (const d of p.days) {
      const did = esc(d.id);
      h += `<div class="dayblock" data-day-block="${did}">
        <div class="section-label dayhead"><button class="dayname" data-act="rename-day" data-arg="${did}">${esc(d.name)}</button><span class="sub">${daySets(d)} sets · ~${Math.round(dayMinutes(d))} min</span><span class="grow"></span>
          <button class="icon-btn" data-act="add-ex" data-arg="${did}" aria-label="Add exercise to ${esc(d.name)}">${icon("plus")}</button>
          <button class="icon-btn" data-act="day-menu" data-arg="${did}" aria-label="${esc(d.name)} options">${icon("more")}</button></div>
        <div class="list plan-list" data-day="${did}">${d.items.map((it) => planRow(it, d)).join("")}</div>
        ${d.items.length ? "" : `<button class="btn ghost block sm" data-act="add-ex" data-arg="${did}">${icon("plus", "sm")} Add an exercise</button>`}
      </div>`;
    }
    h += `<button class="btn ghost block add-day" data-act="add-day">${icon("plus", "sm")} Add a day</button>`;
    return h;
  }
  function planRow(it, d) {
    const ex = S.ex[it.ex];
    if (!ex) return "";
    const i = d.items.indexOf(it), nxt = d.items[i + 1], prv = d.items[i - 1];
    const linkUp = it.superset && prv && prv.superset === it.superset, linkDown = it.superset && nxt && nxt.superset === it.superset;
    return `<div class="row prow${it.superset ? " in-ss" : ""}${linkUp ? " ss-up" : ""}${linkDown ? " ss-down" : ""}" data-id="${esc(it.uid)}">
      <button class="grip" aria-label="Move ${esc(ex.name)}: drag, or arrow keys">${icon("grip")}</button>
      <div class="row-body" data-act="edit-item" data-day-id="${esc(d.id)}" data-uid="${esc(it.uid)}"><div class="row-title">${esc(ex.name)}</div>
        <div class="meta"><span>${itemSets(it)} × ${repsText(ex, it.reps)}</span><span class="gold-t">RIR ${range(itemRir(it))}</span><span>${icon("timer")}${fmtRest(it.rest)}</span>${it.tempo ? `<span class="gold-t">${icon("metronome")}tempo</span>` : ""}</div></div>
      <div class="tail">${it.superset ? `<span class="badge c-violet">SS ${esc(it.superset)}</span>` : ""}${patBadge(ex.pattern)}
        <button class="icon-btn swapbtn" data-act="quick-swap" data-day-id="${esc(d.id)}" data-uid="${esc(it.uid)}" aria-label="Smart swap ${esc(ex.name)}">${icon("swap")}</button></div>
    </div>`;
  }

  async function generate() {
    const g = ui.gen, prev = plan();
    // replacing a plan you've built up takes a second tap (and can still be undone from the toast)
    if (prev && ui.armed !== "regen") {
      ui.armed = "regen"; render();
      clearTimeout(ui._arm); ui._arm = setTimeout(() => { if (ui.armed === "regen") { ui.armed = null; render(); } }, 3500);
      return;
    }
    ui.armed = null;
    try {
      const st = await S.generate({ days: g.days, goal: g.goal, priority: g.priority, supersets: g.supersets, split: g.split });
      S.adopt(st);
      ui.day = null; ui.planVol = null;
      refreshVolume();
      haptic(12);
      toast(`${st.plan.split} ready`, prev ? () => { S.commit((s) => { s.plan = prev; }); refreshVolume(); } : null);
    } catch (e) { toast(`Couldn't generate: ${e.message}`); }
  }

/* app.js 2/4: plan editing and gym - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- plan editing --------------------------------------------------------------------------------------------
  function findItem(dayId, id) { const d = dayById(dayId); return d ? [d, d.items.find((x) => x.uid === id)] : [null, null]; }
  function changed() { S.commit(); refreshVolume(); }
  function stepper(key, label, val, sub = "") {
    return `<div class="stepper" data-key="${key}"><span class="st-l">${label}${sub ? `<small>${sub}</small>` : ""}</span>
      <button class="st-b" data-d="-1" aria-label="Less ${label}">${icon("minus")}</button><span class="st-v mono">${val}</span><button class="st-b" data-d="1" aria-label="More ${label}">${icon("plus")}</button></div>`;
  }
  function editItem(dayId, id) {
    const [d, it] = findItem(dayId, id);
    if (!it) return;
    const ex = S.ex[it.ex];
    const body = () => {
      const i = d.items.indexOf(it), nxt = d.items[i + 1];
      return `<div class="stack">
        <div class="card steppers">
          ${stepper("sets", "Sets", it.sets, deload() ? `deload: ${itemSets(it)}` : "")}
          ${stepper("lo", ex.is_timed ? "Seconds (low)" : "Reps (low)", it.reps[0])}
          ${stepper("hi", ex.is_timed ? "Seconds (high)" : "Reps (high)", it.reps[1])}
          ${stepper("rlo", "RIR (low)", it.rir[0])}
          ${stepper("rhi", "RIR (high)", it.rir[1])}
          ${stepper("rest", "Rest", fmtRest(it.rest))}
        </div>
        <div class="card">
          <div class="kv"><span>${icon("metronome")} Tempo pacer</span><button class="toggle${it.tempo ? " on" : ""}" data-t="tempo" role="switch" aria-checked="${!!it.tempo}"><i></i></button></div>
          <div class="kv"><span>${icon("link")}<span class="kv-two">Superset with next${nxt ? `<small class="faint">${esc(S.ex[nxt.ex].name)}</small>` : ""}</span></span><button class="toggle${it.superset && nxt && nxt.superset === it.superset ? " on" : ""}" data-t="ss" role="switch" ${nxt ? "" : "disabled"}><i></i></button></div>
        </div>
        <div class="section-label">${icon("swap")} Smart Swap<span class="sub">same muscles, your equipment</span></div>
        <div class="list" id="swaps"><div class="row"><span class="faint">Finding alternatives…</span></div></div>
        <button class="btn ghost block sm" data-x="lib-swap">${icon("search", "sm")} Swap from the full directory</button>
        ${S.state.plan.days.length > 1 ? `<div class="section-label">Move to</div><div class="chips">${S.state.plan.days.filter((x) => x !== d).map((x) => `<button class="chip" data-move="${esc(x.id)}">${esc(x.name)}</button>`).join("")}</div>` : ""}
        ${exInfo(ex)}
        ${liftAnalytics(ex.id)}
        <button class="btn danger block" data-x="remove">${icon("trash", "sm")} Remove from ${esc(d.name)}</button>
      </div>`;
    };
    const mount = (s) => {
      const host = s.querySelector(".sheet-body");
      const redraw = () => { patch(host, body()); loadSwaps(); };
      async function loadSwaps() {
        const box = host.querySelector("#swaps");
        if (!box || box.dataset.for === it.ex) return;
        box.dataset.for = it.ex;
        try {
          const { options } = await S.swap(it.ex, d.items.map((x) => x.ex));
          patch(box, options.map((xid) => { const o = S.ex[xid]; return `<button class="row swaprow" data-swap="${esc(xid)}"><div class="row-body"><div class="row-title">${esc(o.name)}</div>
            <div class="meta"><span>${o.primary.map((m) => esc(S.muscleName(m))).join(", ")}</span><span>SFR ${o.stimulus_to_fatigue_ratio} · stretch ${o.stretch_resistance}</span></div></div>${patBadge(o.pattern)}</button>`; }).join("")
            || `<div class="row"><span class="faint">No alternatives with your equipment.</span></div>`);
        } catch (e) { patch(box, `<div class="row"><span class="faint">Couldn't load alternatives.</span></div>`); }
      }
      host.addEventListener("click", (e) => {
        const st = e.target.closest(".st-b");
        if (st) {
          const k = st.closest(".stepper").dataset.key, dd = +st.dataset.d;
          if (k === "sets") it.sets = Kit.clamp(it.sets + dd, 1, 10);
          if (k === "lo") { it.reps[0] = Kit.clamp(it.reps[0] + dd * (ex.is_timed ? 5 : 1), 1, it.reps[1]); }
          if (k === "hi") { it.reps[1] = Kit.clamp(it.reps[1] + dd * (ex.is_timed ? 5 : 1), it.reps[0], ex.is_timed ? 600 : 50); }
          if (k === "rlo") it.rir[0] = Kit.clamp(it.rir[0] + dd, 0, it.rir[1]);
          if (k === "rhi") it.rir[1] = Kit.clamp(it.rir[1] + dd, it.rir[0], 5);
          if (k === "rest") it.rest = Kit.clamp(it.rest + dd * 15, 15, 600);
          haptic(4); changed(); redraw(); return;
        }
        const t = e.target.closest("[data-t]");
        if (t && !t.disabled) {
          if (t.dataset.t === "tempo") it.tempo = !it.tempo;
          if (t.dataset.t === "ss") toggleSuperset(d, it);
          changed(); redraw(); return;
        }
        const sw = e.target.closest("[data-swap]");
        if (sw) { doSwap(d, it, sw.dataset.swap); redraw(); return; }
        const mv = e.target.closest("[data-move]");
        if (mv) {
          const to = dayById(mv.dataset.move);
          d.items.splice(d.items.indexOf(it), 1); it.superset = null; to.items.push(it);
          fixSupersets(d.items);
          changed(); closeSheet(); toast(`Moved to ${to.name}`); return;
        }
        const x = e.target.closest("[data-x]");
        if (x && x.dataset.x === "remove") { closeSheet(); removeItem(d, it); }
        if (x && x.dataset.x === "lib-swap") {
          pickExercise({ title: `Swap ${ex.name}`, group: ex.group, onPick: (xid) => { doSwap(d, it, xid); } });
        }
      });
      loadSwaps();
    };
    openSheet(ex.name, body(), mount);
  }
  function doSwap(d, it, xid) {
    const was = { ...it, reps: [...it.reps], rir: [...it.rir] }, o = S.ex[xid];
    it.ex = xid;
    // a different kind of lift gets its own reps and rest (squat 3-5 -> leg extension isn't 3-5)
    if (o.is_timed !== S.ex[was.ex].is_timed || o.compound !== S.ex[was.ex].compound || o.rep_range[0] >= 12 || S.ex[was.ex].rep_range[0] >= 12) {
      const rx = Engine.prescribe(xid, plan().goal);
      Object.assign(it, { reps: rx.reps, rir: rx.rir, rest: it.superset ? it.rest : rx.rest });
    }
    if (o.is_timed) it.tempo = false;
    changed(); haptic(8);
    toast(`Swapped for ${o.name}`, () => { Object.assign(it, was); changed(); });
  }
  /* the swap button on a plan row: just the alternatives, nothing else in the way */
  function quickSwap(dayId, id) {
    const [d, it] = findItem(dayId, id);
    if (!it) return;
    const ex = S.ex[it.ex];
    openSheet(`Swap ${ex.name}`, `<div class="stack"><div class="help">Same muscles, your equipment, best first.</div>
      <div class="list" id="qswaps"><div class="row"><span class="faint">Finding alternatives…</span></div></div>
      <button class="btn ghost block sm" id="qlib">${icon("search", "sm")} Pick from the full directory</button></div>`, async (sh) => {
      const pick = (xid) => { closeSheet(); doSwap(d, it, xid); };
      sh.querySelector("#qlib").onclick = () => pickExercise({ title: `Swap ${ex.name}`, group: ex.group, onPick: (xid) => doSwap(d, it, xid) });
      const { options } = await S.swap(it.ex, d.items.map((x) => x.ex));
      const box = sh.querySelector("#qswaps");
      if (!box) return;
      patch(box, options.map((xid) => { const o = S.ex[xid]; return `<button class="row swaprow" data-swap="${esc(xid)}"><div class="row-body"><div class="row-title">${esc(o.name)}</div>
        <div class="meta"><span>${o.primary.map((m) => esc(S.muscleName(m))).join(", ")}</span><span>SFR ${o.stimulus_to_fatigue_ratio} · stretch ${o.stretch_resistance}</span></div></div>${patBadge(o.pattern)}</button>`; }).join("")
        || `<div class="row"><span class="faint">No alternatives with your equipment.</span></div>`);
      box.onclick = (e) => { const b = e.target.closest("[data-swap]"); if (b) pick(b.dataset.swap); };
    });
  }
  /* supersets are pairs: linking with the next exercise, or unlinking the pair */
  function toggleSuperset(d, it) {
    const i = d.items.indexOf(it), nxt = d.items[i + 1];
    if (!nxt) return;
    if (it.superset && nxt.superset === it.superset) {
      it.superset = nxt.superset = null;
      fixSupersets(d.items);
      return;
    }
    if (it.superset || nxt.superset) { toast("One of these is already in a superset - unlink that pair first"); return; }
    const used = new Set(d.items.map((x) => x.superset).filter(Boolean));
    const tag = "ABCDEFGHIJ".split("").find((c) => !used.has(c));
    it.superset = nxt.superset = tag;
    it.rest = nxt.rest = Math.min(90, Math.max(60, it.rest > 90 ? 75 : it.rest));
  }
  function removeItem(d, it) {
    const i = d.items.indexOf(it), before = d.items.map((x) => x.superset);
    d.items.splice(i, 1);
    fixSupersets(d.items);
    changed();
    toast(`Removed ${S.ex[it.ex].name}`, () => { d.items.splice(i, 0, it); d.items.forEach((x, j) => { x.superset = before[j]; }); changed(); });
  }
  function addExercise(dayId, xid) {
    const d = dayById(dayId), ex = S.ex[xid];
    const rx = Engine.prescribe(xid, plan().goal);
    d.items.push({ uid: uid(), ex: xid, sets: 3, reps: rx.reps, rir: rx.rir, rest: rx.rest, superset: null, tempo: false });
    changed(); haptic(8);
    toast(`Added ${ex.name} to ${d.name}`);
  }
  function dayMenu(dayId) {
    const d = dayById(dayId);
    openSheet(d.name, `<div class="menu">
      <button data-m="rename">${icon("edit")} Rename</button>
      <button data-m="dup">${icon("layers")} Duplicate day</button>
      <button data-m="up">${icon("up")} Move earlier</button><button data-m="down">${icon("down")} Move later</button>
      <button data-m="del" class="red">${icon("trash")} Delete day</button></div>`, (s) => {
      s.querySelector(".menu").onclick = (e) => {
        const b = e.target.closest("[data-m]"); if (!b) return;
        const days = plan().days, i = days.indexOf(d);
        if (b.dataset.m === "rename") { renameDay(dayId); return; }
        closeSheet();
        if (b.dataset.m === "dup") { const c = JSON.parse(JSON.stringify(d)); c.id = uid(); c.name = `${d.name} (copy)`; c.items.forEach((x) => { x.uid = uid(); }); days.splice(i + 1, 0, c); }
        if (b.dataset.m === "up" && i > 0) days.splice(i - 1, 0, days.splice(i, 1)[0]);
        if (b.dataset.m === "down" && i < days.length - 1) days.splice(i + 1, 0, days.splice(i, 1)[0]);
        if (b.dataset.m === "del") {
          days.splice(i, 1); changed();
          toast(`Deleted ${d.name}`, () => { days.splice(i, 0, d); changed(); });
          return;
        }
        changed();
      };
    });
  }
  function renameDay(dayId) {
    const d = dayById(dayId);
    openSheet("Rename day", `<div class="stack"><input class="input" id="dn" value="${esc(d.name)}" maxlength="40" autofocus>
      <button class="btn accent block" id="dn-save">Save</button></div>`, (s) => {
      const inp = s.querySelector("#dn");
      const save = () => { const v = inp.value.trim(); if (v) { d.name = v; changed(); } closeSheet(); };
      s.querySelector("#dn-save").onclick = save;
      inp.onkeydown = (e) => { if (e.key === "Enter") save(); };
      setTimeout(() => inp.focus(), 80);
    });
  }
  function addDay() {
    const p = plan();
    if (!p) return;
    const d = { id: uid(), name: `Day ${p.days.length + 1}`, type: "custom", focus: mainGroups(), items: [] };
    p.days.push(d); changed();
    setTimeout(() => { const el = $(sel("data-day-block", d.id)); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }); }, 60);
  }

  // ---- exercise info + picker -----------------------------------------------------------------------------
  function exInfo(ex) {
    const have = S.have();
    const eq = ex.equipment.map((alts) => {
      const ok = alts.some((a) => have.has(a));
      return `<span class="chip eqneed ${ok ? "c-blue on" : ""}">${alts.map((a) => esc(S.eq[a] ? S.eq[a].name : a)).join(" <i>or</i> ")}</span>`;
    }).join("");
    const meter = (k, v) => `<div class="meter"><span>${k}</span><span class="mt"><i style="--p:${v / 10}"></i></span><span class="mono">${v}</span></div>`;
    // heavy pulls and hinges: grip usually quits before the back does
    const grip = ex.compound && !ex.is_timed && (ex.pattern === "Hip Hinge" || /Pull/.test(ex.pattern)) && !ex.assisted && !ex.bodyweight;
    return `<div class="exinfo">
      <div class="badges">${patBadge(ex.pattern)}<span class="badge c-gray">${ex.compound ? "Compound" : "Isolation"}</span>${ex.is_timed ? `<span class="badge c-amber">Timed</span>` : ""}${ex.unilateral ? `<span class="badge c-gray">One side</span>` : ""}${ex.assisted ? `<span class="badge c-gray">Assisted · less is harder</span>` : ""}${ex.conditioning ? `<span class="badge c-gray">Conditioning · no set credit</span>` : ""}</div>
      <div class="gen-label">Primary <span class="faint">1.0 set</span></div><div class="chips">${ex.primary.map((m) => `<span class="chip c-red on">${esc(S.muscleName(m))}</span>`).join("")}</div>
      ${ex.secondary.length ? `<div class="gen-label">Secondary <span class="faint">0.5 set</span></div><div class="chips">${ex.secondary.map((m) => `<span class="chip c-amber on">${esc(S.muscleName(m))}</span>`).join("")}</div>` : ""}
      <div class="gen-label">Equipment</div><div class="chips">${eq}</div>
      <div class="meters">${meter("Stimulus : fatigue", ex.stimulus_to_fatigue_ratio)}${meter("Stability", ex.stability_score)}${meter("Stretch loading", ex.stretch_resistance)}${meter("Skill demand", ex.skill)}</div>
      <div class="meta"><span>Default ${repsText(ex, ex.rep_range)}${ex.is_timed ? "" : " reps"}</span><span>${icon("timer")}${fmtRest(ex.rest_seconds)} rest</span></div>
      ${grip ? `<div class="help">${icon("bell", "sm")} Grip giving out before the target muscle? ${have.has("lifting_straps") ? "Use your lifting straps on the heavy sets." : "Lifting straps fix that - tick them in My Gym if you have a pair."}</div>` : ""}
    </div>`;
  }
  /* a lift's logged history: best marks, a trend of its best set per session, the last few sessions */
  function liftAnalytics(xid) {
    const h = Engine.exerciseHistory(S.state, xid), ex = S.ex[xid];
    if (!h || !h.sessions.length) return `<div class="section-label">History</div><div class="help">Not logged yet - your best sets and a trend chart show up here after the first workout.</div>`;
    const u = h.units, b = h.best, rows = h.sessions;
    const tiles = [];
    if (b.e1rm && !ex.is_timed) tiles.push(["Best e1RM", `${num(b.e1rm.value)}<small> ${ex.assisted ? "rel" : u}</small>`, `${num(b.e1rm.w)} × ${b.e1rm.reps}`]);
    if (b.heaviest) tiles.push([ex.assisted ? "Least assist" : "Heaviest", `${num(b.heaviest.w)}<small> ${u}</small>`, `× ${b.heaviest.reps}`]);
    if (b.set_volume) tiles.push(["Best set", `${num(b.set_volume.value)}<small> ${u}</small>`, `${num(b.set_volume.w)} × ${b.set_volume.reps}`]);
    if (b.reps) tiles.push([ex.is_timed ? "Longest" : "Most reps", `${b.reps.value}<small>${ex.is_timed ? " s" : ""}</small>`, ex.is_timed || !b.reps.w ? "" : `@ ${num(b.reps.w)}`]);
    const last = rows.slice(-12), pts = last.map((r) => r.e1rm), vols = last.map((r) => r.volume);
    const lo = Math.min(...pts), hi = Math.max(...pts), vlo = Math.min(...vols), vhi = Math.max(...vols), W = 300, H = 92, P = 8;
    const x = (i) => (last.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (last.length - 1));
    const yy = (v, a, b) => (b === a ? H / 2 : H - P - ((v - a) * (H - 2 * P)) / (b - a));
    const y = (v) => yy(v, lo, hi);
    const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const vline = vols.map((v, i) => `${x(i).toFixed(1)},${yy(v, vlo, vhi).toFixed(1)}`).join(" ");
    const what = (ex.is_timed ? "Longest hold per session (s)" : ex.assisted || ex.bodyweight ? "Best set per session (bodyweight counted)" : `Estimated 1-rep max per session (${u})`) + (rows.length > 12 ? " · last 12" : "");
    return `<div class="section-label">History<span class="count">${rows.length}</span></div>
      <div class="tiles">${tiles.map(([k, v, s]) => `<div class="tile"><span class="k">${k}</span><span class="v mono">${v}</span>${s ? `<span class="s mono faint">${s}</span>` : ""}</div>`).join("")}</div>
      <div class="card pad chart"><div class="help">${what}</div>
        <svg viewBox="0 0 ${W} ${H}" class="trend" role="img" aria-label="${esc(what)}: from ${num(pts[0])} to ${num(pts[pts.length - 1])}">
          ${ex.is_timed ? "" : `<polyline class="vol" points="${vline}" fill="none"/>`}<polyline points="${line}" fill="none"/>${pts.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${i === pts.length - 1 ? 3.6 : 2.2}"${i === pts.length - 1 ? ' class="last"' : ""}/>`).join("")}</svg>
        <div class="chart-axis mono faint"><span>${esc(last[0].date.slice(5))}</span><span>${num(lo)}–${num(hi)}</span><span>${esc(last[last.length - 1].date.slice(5))}</span></div>
        ${ex.is_timed ? "" : `<div class="chart-key"><span><i></i>${ex.assisted || ex.bodyweight ? "Best set" : "e1RM"}</span><span><i class="vol"></i>Session volume (${num(vlo)}–${num(vhi)} ${u})</span></div>`}</div>
      <div class="section-label">Every session</div>
      <div class="list">${rows.slice(-40).reverse().map((r) => `<div class="row"><div class="row-body"><div class="row-title mono">${esc(r.date)}</div>
        <div class="setlog mono">${r.sets.map((s) => `<span class="t-${s.type}">${ex.is_timed ? `${s.secs}s` : `${num(s.w)}×${s.reps}`}${s.rir != null ? ` <i>@${s.rir}</i>` : ""}</span>`).join("")}</div></div></div>`).join("")}</div>`;
  }
  function openExInfo(xid) {
    const ex = S.ex[xid], p = plan();
    if (!ex) return;
    const body = () => {
      const cue = S.state.notes[xid];
      const add = p ? `<div class="section-label">Add to</div><div class="chips">${p.days.map((d) => `<button class="chip c-violet" data-add="${esc(d.id)}">${icon("plus", "sm")} ${esc(d.name)}</button>`).join("")}</div>` : "";
      return `<div class="stack">${exInfo(ex)}
        <div class="section-label">${icon("pin", "sm")} Your cue</div>
        <textarea class="input" id="xi-cue" rows="2" maxlength="300" placeholder="Seat 4, pad 2, pause at the stretch…" aria-label="Pinned cue for ${esc(ex.name)}">${esc(cue || "")}</textarea>
        <div class="help">Shows on ${esc(ex.name)} in every workout. Synced.</div>
        ${liftAnalytics(xid)}${add}</div>`;
    };
    openSheet(ex.name, body(), (s) => {
      const host = s.querySelector(".sheet-body");
      host.onclick = (e) => { const b = e.target.closest("[data-add]"); if (b) { addExercise(b.dataset.add, xid); closeSheet(); } };
      host.addEventListener("change", (e) => {
        if (e.target.id !== "xi-cue") return;
        const v = e.target.value.trim().slice(0, 300);
        S.commit((st) => { if (v) st.notes[xid] = v; else delete st.notes[xid]; });
        toast(v ? "Cue pinned" : "Cue removed");
      });
    });
  }
  function filterEx(f) {
    const q = (f.q || "").trim().toLowerCase().split(/\s+/).filter(Boolean), have = S.have();
    return S.db.exercises.filter((e) => {
      if (f.mine && !S.available(e, have)) return false;
      if (f.group && !e.primary.some((m) => S.db.muscles[m].group === f.group)) return false;
      if (f.pattern && e.pattern !== f.pattern) return false;
      if (f.type === "timed" && !e.is_timed) return false;
      if (f.type === "reps" && e.is_timed) return false;
      return q.every((w) => e._q.includes(w));
    });
  }
  /* what's missing to do it: every equipment slot you can't fill, with its alternatives */
  function missing(e, have) {
    const gaps = e.equipment.filter((alts) => !alts.some((a) => have.has(a)));
    return gaps.map((alts) => alts.map((a) => (S.eq[a] ? S.eq[a].name : a)).join(" or ")).join(" + ");
  }
  function libRow(e, have, opts = {}) {
    const ok = S.available(e, have), cue = S.state.notes[e.id];
    return `<button class="row lrow" data-ex="${esc(e.id)}"><div class="row-body"><div class="row-title">${esc(e.name)}</div>
      <div class="meta"><span>${esc(S.groupName(e.group))}</span>${e.is_timed ? `<span class="gold-t">${icon("timer")}timed</span>` : ""}${cue ? `<span class="gold-t">${icon("pin", "sm")}cue</span>` : ""}${ok ? "" : `<span class="faint">needs ${esc(missing(e, have))}</span>`}</div></div>
      ${patBadge(e.pattern)}${opts.add ? `<span class="addic">${icon("plus")}</span>` : ""}</button>`;
  }
  function filters(f, id) {
    const groups = Object.keys(S.db.groups);
    return `<div class="filters" id="${id}">
      <div class="searchbar">${icon("search")}<input class="search-in" type="search" placeholder="Search ${S.db.exercises.length} exercises" value="${esc(f.q)}" autocomplete="off" spellcheck="false" aria-label="Search exercises"></div>
      <div class="hscroll"><button class="chip${!f.group ? " on" : ""}" data-fg="">All muscles</button>${groups.map((g) => `<button class="chip${f.group === g ? " on" : ""}" data-fg="${esc(g)}">${esc(S.groupName(g))}</button>`).join("")}</div>
      <div class="hscroll"><button class="chip c-blue${!f.pattern ? " on" : ""}" data-fp="">All patterns</button>${S.db.patterns.map((p) => `<button class="chip c-blue${f.pattern === p ? " on" : ""}" data-fp="${esc(p)}">${esc(p)}</button>`).join("")}</div>
      <div class="filter-row"><div class="seg" data-ft>${["all", "reps", "timed"].map((t) => `<button data-t="${t}" class="${f.type === t ? "on" : ""}">${t === "all" ? "All" : t === "reps" ? "Reps" : "Timed"}</button>`).join("")}</div>
        <label class="mine"><span>In my gym</span><button class="toggle${f.mine ? " on" : ""}" data-fm role="switch" aria-checked="${f.mine}"><i></i></button></label></div>
    </div>`;
  }
  function bindFilters(root, f, redraw) {
    root.addEventListener("input", (e) => { if (e.target.matches(".filters .search-in")) { f.q = e.target.value; redraw(); } });
    root.addEventListener("click", (e) => {
      if (!e.target.closest(".filters")) return;
      const g = e.target.closest("[data-fg]"), p = e.target.closest("[data-fp]"), t = e.target.closest("[data-ft] [data-t]"), m = e.target.closest("[data-fm]");
      if (g) f.group = g.dataset.fg; else if (p) f.pattern = p.dataset.fp; else if (t) f.type = t.dataset.t; else if (m) f.mine = !f.mine; else return;
      haptic(4); redraw();
    });
  }
  function renderLibrary() {
    const f = ui.lib, list = filterEx(f), have = S.have();
    return `${filters(f, "libf")}<div class="section-label">${list.length} exercise${list.length === 1 ? "" : "s"}</div>
      <div class="list lib">${list.map((e) => libRow(e, have)).join("")}</div>
      ${list.length ? "" : `<div class="empty">${icon("search")}<h3>Nothing matches</h3><p>Loosen a filter or turn off "In my gym".</p></div>`}`;
  }
  /* pickExercise({title, group, onPick}) - the directory in a sheet: search, filter, tap to choose */
  function pickExercise({ title, group, onPick }) {
    const f = { q: "", group: group || "", pattern: "", type: "all", mine: true };
    const body = () => { const have = S.have(), list = filterEx(f).slice(0, 160); return `${filters(f, "pickf")}<div class="list lib">${list.map((e) => libRow(e, have, { add: true })).join("")}</div>${list.length ? "" : `<div class="empty"><p>Nothing matches.</p></div>`}`; };
    openSheet(title, body(), (s) => {
      const host = s.querySelector(".sheet-body");
      bindFilters(host, f, () => patch(host, body()));
      host.addEventListener("click", (e) => { const r = e.target.closest("[data-ex]"); if (r) { closeSheet(); onPick(r.dataset.ex); } });
    });
  }

  // ---- My Gym -------------------------------------------------------------------------------------------------
  const PLATE_GEAR = ["barbell", "ez_bar", "trap_bar", "safety_squat_bar", "swiss_bar", "cambered_bar", "landmine", "dip_belt"];
  function renderGym() {
    const sel = new Set(S.state.gym.equipment), q = ui.gymQ.trim().toLowerCase();
    const total = S.db.equipment.length, n = sel.size;
    const presets = [...S.db.presets.map((p) => ({ ...p, builtin: true })), ...profiles()];
    let h = `<div class="card gymstat c-blue"><div class="ring" style="--p:${(n / total).toFixed(3)}"><b class="mono">${n}</b></div>
      <div><b>${n} of ${total}</b> selected<div class="help">The generator, Smart Swap and the library only use what's ticked here.</div></div></div>`;
    // a bar or a plate-loaded machine with no plates ticked can't be loaded: half the barbell lifts would vanish
    const needPlates = !sel.has("weight_plates") && S.db.equipment.filter((e) => sel.has(e.id) && (PLATE_GEAR.includes(e.id) || e.category === "plate"));
    if (needPlates && needPlates.length) {
      h += `<div class="nudge">${icon("bell")}<div><b>No weight plates ticked.</b> ${esc(needPlates.slice(0, 3).map((e) => e.name).join(", "))}${needPlates.length > 3 ? "…" : ""} need${needPlates.length === 1 ? "s" : ""} plates, so lifts on ${needPlates.length === 1 ? "it" : "them"} are left out.
        <button class="link" data-eq="weight_plates">Tick Weight plates</button></div></div>`;
    }
    h += `<div class="section-label">Presets &amp; profiles</div><div class="chips presets">${presets.map((p) => `<button class="chip c-violet${S.state.gym.profile === p.id ? " on" : ""}" data-preset="${esc(p.id)}">${esc(p.name)}${p.builtin ? "" : `<span class="x" data-delprofile="${esc(p.id)}" role="button" aria-label="Delete ${esc(p.name)}">${icon("x", "sm")}</span>`}</button>`).join("")}
      <button class="chip" data-act="save-profile">${icon("plus", "sm")} Save current</button></div>`;
    h += `<div class="searchbar">${icon("search")}<input class="search-in" id="gym-q" type="search" placeholder="Search ${total} machines, bars, benches…" value="${esc(ui.gymQ)}" autocomplete="off" aria-label="Search equipment"></div>`;
    for (const c of S.db.categories) {
      const items = S.db.equipment.filter((e) => e.category === c.id && (!q || e.name.toLowerCase().includes(q)));
      if (!items.length) continue;
      const on = items.filter((e) => sel.has(e.id)).length;
      h += `<div class="section-label">${esc(c.name)}<span class="count">${on}/${items.length}</span><span class="grow"></span>
        <button class="link" data-cat-all="${esc(c.id)}">All</button><button class="link" data-cat-none="${esc(c.id)}">None</button></div>
        <div class="eqgrid">${items.map((e) => `<button class="eq${sel.has(e.id) ? " on" : ""}" data-eq="${esc(e.id)}" data-squircle aria-pressed="${sel.has(e.id)}"><span class="eqck">${icon("check")}</span>${esc(e.name)}</button>`).join("")}</div>`;
    }
    return h;
  }
  function setGym(ids, profile) { S.commit((s) => { s.gym.equipment = [...new Set(ids)]; s.gym.profile = profile || null; }); }
  function saveProfile() {
    openSheet("Save gym profile", `<div class="stack"><input class="input" id="pn" placeholder="e.g. Work gym" maxlength="40" autofocus>
      <div class="help">Saves the ${S.state.gym.equipment.length} items ticked now. Switch between profiles with one tap.</div>
      <button class="btn accent block" id="pn-save">Save profile</button></div>`, (s) => {
      const inp = s.querySelector("#pn");
      const save = () => {
        const name = inp.value.trim(); if (!name) return inp.focus();
        const id = `p-${uid()}`;
        S.commit((st) => { st.profiles.push({ id, name, equipment: [...st.gym.equipment], updatedAt: DocSync.stampAfter() }); st.gym.profile = id; });
        closeSheet(); toast(`Saved "${name}"`);
      };
      s.querySelector("#pn-save").onclick = save;
      inp.onkeydown = (e) => { if (e.key === "Enter") save(); };
      setTimeout(() => inp.focus(), 80);
    });
  }
  /* a profile is deleted with a tombstone, so the other device drops it too instead of bringing it back */
  function deleteProfile(id) {
    const prof = S.state.profiles.find((p) => p.id === id);
    if (!prof) return;
    const was = { ...prof };
    S.commit((s) => {
      const p = s.profiles.find((x) => x.id === id);
      Object.keys(p).forEach((k) => { if (k !== "id") delete p[k]; });
      Object.assign(p, { deleted: true, updatedAt: DocSync.stampAfter(was.updatedAt) });
      if (s.gym.profile === id) s.gym.profile = null;
    });
    toast(`Deleted "${was.name}"`, () => S.commit((s) => {
      const p = s.profiles.find((x) => x.id === id);
      if (p) { Object.keys(p).forEach((k) => delete p[k]); Object.assign(p, was, { updatedAt: DocSync.stampAfter(p.updatedAt) }); }
    }));
  }

/* app.js 3/4: progress and render - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- Progress -------------------------------------------------------------------------------------------------
  const doneSets = (s) => s.entries.reduce((n, e) => n + e.sets.filter((x) => x.done && (x.type || "work") !== "warmup").length, 0);
  /* the last 18 weeks, a square per day, brighter the more sets that day */
  function heatmap() {
    const per = {};
    S.state.sessions.forEach((s) => { per[s.date] = (per[s.date] || 0) + doneSets(s); });
    const end = Kit.startOfWeek(today(), 1), weeks = 18, max = Math.max(1, ...Object.values(per));
    let cols = "", trained = 0;
    for (let w = weeks - 1; w >= 0; w--) {
      let col = "";
      for (let d = 0; d < 7; d++) {
        const day = Kit.addDays(end, -7 * w + d), k = dkey(day), n = per[k] || 0, future = day > today();
        if (n) trained++;
        col += `<i class="hm${n ? " on" : ""}${future ? " fut" : ""}"${n ? ` style="--o:${(0.35 + 0.65 * n / max).toFixed(2)}"` : ""} title="${k}${n ? ` · ${n} sets` : ""}"></i>`;
      }
      cols += `<span class="hm-col">${col}</span>`;
    }
    return `<div class="card pad"><div class="heat" role="img" aria-label="${trained} training days in the last ${weeks} weeks">${cols}</div>
      <div class="help">${trained} training day${trained === 1 ? "" : "s"} in the last ${weeks} weeks</div></div>`;
  }
  function historyList() {
    const h = ui.hist, q = h.q.trim().toLowerCase();
    const all = [...S.state.sessions].reverse().filter((s) => {
      if (h.f === "pr" && !(s.prs || []).length) return false;
      if (h.f === "deload" && !s.deload) return false;
      if (!q) return true;
      const dd = Kit.parseKey(s.date);
      const words = [s.day_name, s.note, s.date, Kit.MONTHS[dd.getMonth()], MON[dd.getMonth()], ...s.entries.map((e) => (S.ex[e.ex] ? S.ex[e.ex].name : e.ex))].join(" ").toLowerCase();
      return q.split(/\s+/).every((w) => words.includes(w));
    });
    const shown = all.slice(0, h.n);
    return `<div class="searchbar">${icon("search")}<input class="search-in" id="hist-q" type="search" placeholder="Search workouts, lifts, notes" value="${esc(h.q)}" autocomplete="off" aria-label="Search history"></div>
      <div class="seg sm hist-f" id="hist-f">${[["all", "All"], ["pr", "With PRs"], ["deload", "Deloads"]].map(([k, n]) => `<button data-hf="${k}" class="${h.f === k ? "on" : ""}">${n}</button>`).join("")}</div>
      ${shown.length ? `<div class="list">${shown.map((s) => {
        const d = Kit.parseKey(s.date);
        return `<button class="row hrow" data-session="${esc(s.id)}"><div class="row-body"><div class="row-title">${esc(s.day_name || "Workout")}${s.deload ? ` <span class="badge c-amber">Deload</span>` : ""}</div>
          <div class="meta"><span>${WD[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}${d.getFullYear() !== today().getFullYear() ? ` ${d.getFullYear()}` : ""}</span><span>${doneSets(s)} sets</span>${s.finished && s.started ? `<span>${Math.round((s.finished - s.started) / 60000)} min</span>` : ""}${s.note ? `<span class="faint">${esc(s.note.slice(0, 40))}</span>` : ""}</div></div>
          ${(s.prs || []).length ? `<span class="badge c-teal">${icon("trophy", "sm")} ${(s.prs || []).length} PR</span>` : ""}</button>`;
      }).join("")}</div>${all.length > shown.length ? `<button class="btn ghost block sm" data-hmore>Show ${Math.min(30, all.length - shown.length)} more</button>` : ""}`
        : `<div class="empty"><p>${S.state.sessions.length ? "No workouts match." : "Finished sessions, PRs and progressions show up here."}</p></div>`}`;
  }
  function renderProgress() {
    const ins = ui.insights, p = plan(), wk = ui.vol.week;
    let h = "";
    h += `<div class="card deload ${p && p.deload ? "c-amber" : "c-teal"}">
      <div class="dl-head"><div class="ibox">${icon("battery")}</div><div class="grow"><b>Deload mode</b>
        <div class="help">Halves working sets and targets 3–4 RIR. Take one every 4–8 weeks of training, or when lifts stall.</div></div>
        <button class="toggle gold-toggle${p && p.deload ? " on" : ""}" data-act="deload-toggle" role="switch" aria-checked="${!!(p && p.deload)}" aria-label="Deload mode" ${p ? "" : "disabled"}><i></i></button></div>
      ${ins ? `<div class="dl-stats"><div><span class="k">Trained since last deload</span><span class="v mono">${ins.weeks_since_deload}<small> wk</small></span></div>
        <div><span class="k">Deload every</span><div class="seg sm" id="dl-every">${[4, 5, 6, 7, 8].map((n) => `<button data-n="${n}" class="${ins.deload_every === n ? "on" : ""}">${n}</button>`).join("")}</div></div></div>
        ${ins.deload_suggested ? `<div class="nudge">${icon("bell")}<div>${esc(ins.reasons.join(" "))}</div></div>` : `<div class="help mint-t">${icon("check", "sm")} Recovered - keep progressing.</div>`}
        ${ins.stalls.length ? `<div class="gen-label">Stalled lifts in your plan <span class="faint">(no e1RM gain in 3 sessions)</span></div><div class="chips">${ins.stalls.map((x) => `<button class="chip c-amber on" data-info="${esc(x.ex || x.id || "")}">${esc(x.name)}</button>`).join("")}</div>` : ""}` : ""}
    </div>`;
    h += `<div class="section-label">This week<span class="sub">logged hard sets · secondary = 0.5</span></div>
      <div class="card pad">${wk ? volumeBars(wk.groups, "Logged") : "…"}</div>`;
    if (ins) {
      const max = Math.max(1, ...ins.history.map((x) => x.sets));
      h += `<div class="section-label">Last 8 weeks<span class="sub">working sets done / week</span></div>
        <div class="card pad"><div class="hist">${ins.history.map((x, i) => `<div class="hb${i === ins.history.length - 1 ? " now" : ""}" title="${x.sets} sets · ${num(x.credit)} muscle-set credit"><span class="mono">${x.sets ? Math.round(x.sets) : ""}</span><i style="--p:${(x.sets / max).toFixed(3)}"></i><small class="mono">${+x.week.slice(8)}/${+x.week.slice(5, 7)}</small></div>`).join("")}</div></div>`;
    }
    h += `<div class="section-label">Consistency</div>${heatmap()}`;
    // lift progress: any lift you've logged, its best marks and trend
    const logged = [...new Set(S.state.sessions.flatMap((s) => s.entries.filter((e) => Engine.counted(e).length).map((e) => e.ex)))].filter((id) => S.ex[id]);
    if (logged.length) {
      const q = (ui.liftQ || "").trim().toLowerCase();
      const hits = logged.filter((id) => !q || S.ex[id].name.toLowerCase().includes(q)).sort((a, b) => S.ex[a].name.localeCompare(S.ex[b].name));
      h += `<div class="section-label">Lift progress<span class="count">${logged.length}</span></div>
        <div class="searchbar">${icon("search")}<input class="search-in" id="lift-q" type="search" placeholder="Find a lift" value="${esc(ui.liftQ || "")}" autocomplete="off" aria-label="Find a lift"></div>
        <div class="chips lifts">${hits.slice(0, q ? 40 : 12).map((id) => `<button class="chip c-blue" data-info="${esc(id)}">${esc(S.ex[id].name)}</button>`).join("")}${!q && hits.length > 12 ? `<span class="faint">+${hits.length - 12} more - search</span>` : ""}</div>`;
    }
    h += `<div class="section-label">History<span class="count">${S.state.sessions.length}</span></div><div id="histbox">${historyList()}</div>`;
    return h;
  }
  /* a finished workout: see it, fix it (date, name, deload, note, every set) or delete it - PRs and next targets
     are recomputed from the whole history afterwards */
  function openSession(id, draft = null) {
    const orig = S.state.sessions.find((x) => x.id === id);
    if (!orig) return;
    const s = draft || JSON.parse(JSON.stringify(orig));
    let editing = !!draft;
    const TY = ["work", "warmup", "drop", "failure", "myo"], TL = { work: "", warmup: "W", drop: "D", failure: "F", myo: "M" };
    const view = () => `<div class="stack">
      <div class="meta"><span>${esc(s.date)}</span><span>${doneSets(s)} sets</span>${s.units ? `<span>${esc(s.units)}</span>` : ""}${s.deload ? `<span class="badge c-amber">Deload</span>` : ""}</div>
      ${s.note ? `<div class="card pad note-card">${esc(s.note)}</div>` : ""}
      ${s.entries.map((e) => {
        const ex = S.ex[e.ex]; if (!ex) return "";
        const done = e.sets.filter((x) => x.done);
        return `<div class="card pad"><div class="row-title">${esc(ex.name)}${(s.prs || []).includes(e.ex) ? ` <span class="badge c-teal">PR</span>` : ""}</div>
          <div class="setlog mono">${done.map((x) => `<span class="t-${esc(x.type || "work")}">${TL[x.type || "work"] ? `<b>${TL[x.type]}</b> ` : ""}${ex.is_timed ? `${x.secs || 0}s` : `${num(+x.w || 0)} × ${x.reps || 0}`}${x.rir !== "" && x.rir != null ? ` <i>@${esc(x.rir)}</i>` : ""}</span>`).join("") || `<span class="faint">no sets done</span>`}</div></div>`;
      }).join("")}
      <div class="btnrow"><button class="btn ghost sm" id="ed-s">${icon("edit", "sm")} Edit</button><button class="btn danger sm" id="del-s">${icon("trash", "sm")} Delete</button></div></div>`;
    const edit = () => `<div class="stack">
      <label class="field"><span>Name</span><input class="input" data-e="day_name" value="${esc(s.day_name || "")}" maxlength="60"></label>
      <label class="field"><span>Date</span><input class="input mono" type="date" data-e="date" value="${esc(s.date)}"></label>
      <div class="kv"><span>Deload session</span><button class="toggle gold-toggle${s.deload ? " on" : ""}" data-e-toggle="deload" role="switch" aria-checked="${!!s.deload}" aria-label="Deload session"><i></i></button></div>
      <label class="field"><span>Note</span><textarea class="input" data-e="note" rows="2" maxlength="600">${esc(s.note || "")}</textarea></label>
      ${s.entries.map((e, ei) => {
        const ex = S.ex[e.ex]; if (!ex) return "";
        return `<div class="card pad"><div class="row-title edit-ex"><span class="grow">${esc(ex.name)}</span><button class="icon-btn" data-exdel="${ei}" aria-label="Remove ${esc(ex.name)} from this workout">${icon("trash")}</button></div>
          <div class="sets edit-sets">${e.sets.map((x, k) => `<div class="setrow wr t-${esc(x.type || "work")}${x.done ? " done" : ""}">
            <button class="sn mono" data-et="${ei}:${k}" aria-label="Set ${k + 1} type">${TL[x.type || "work"] || k + 1}</button>
            <input class="si" data-es="${ei}:${k}:w" inputmode="decimal" value="${esc(x.w || "")}" aria-label="Weight">
            <input class="si" data-es="${ei}:${k}:${ex.is_timed ? "secs" : "reps"}" inputmode="numeric" value="${esc(ex.is_timed ? x.secs || "" : x.reps || "")}" aria-label="${ex.is_timed ? "Seconds" : "Reps"}">
            <button class="check c-teal${x.done ? " on" : ""}" data-ed="${ei}:${k}" aria-pressed="${!!x.done}" aria-label="Counted">${icon("check")}</button></div>`).join("")}</div>
          <div class="wc-foot"><button class="btn ghost sm" data-eadd="${ei}">${icon("plus", "sm")} Set</button>${e.sets.length > 1 ? `<button class="btn ghost sm" data-edel="${ei}">${icon("minus", "sm")} Set</button>` : ""}</div></div>`;
      }).join("")}
      <button class="btn ghost block sm" id="ex-add">${icon("plus", "sm")} Add an exercise</button>
      <div class="btnrow"><button class="btn accent sm" id="sv-s">Save changes</button><button class="btn ghost sm" id="cx-s">Cancel</button></div></div>`;
    openSheet(s.day_name || "Workout", view(), (sh) => {
      const host = sh.querySelector(".sheet-body");
      const redraw = () => patch(host, editing ? edit() : view());
      host.addEventListener("input", (e) => {
        const f = e.target.dataset.e, es = e.target.dataset.es;
        if (f) { s[f] = e.target.value; return; }
        if (es) {
          const [ei, k, key] = es.split(":"), v = S.digits(e.target.value, key === "w");
          if (v !== e.target.value) e.target.value = v;
          s.entries[+ei].sets[+k][key] = key === "rir" ? (v === "" ? null : +v.slice(0, 2)) : +v || 0;
        }
      });
      host.addEventListener("click", (e) => {
        const t = e.target;
        if (t.closest("#ed-s")) { editing = true; redraw(); return; }
        if (t.closest("#cx-s")) { Object.assign(s, JSON.parse(JSON.stringify(orig))); editing = false; redraw(); return; }
        const tg = t.closest("[data-e-toggle]");
        if (tg) { s.deload = !s.deload; redraw(); return; }
        const et = t.closest("[data-et]"), ed = t.closest("[data-ed]"), ea = t.closest("[data-eadd]"), el = t.closest("[data-edel]");
        if (et) { const [ei, k] = et.dataset.et.split(":").map(Number), x = s.entries[ei].sets[k]; x.type = TY[(TY.indexOf(x.type || "work") + 1) % TY.length]; if (x.type === "failure" || x.type === "myo") x.rir = 0; redraw(); return; }
        if (ed) { const [ei, k] = ed.dataset.ed.split(":").map(Number); s.entries[ei].sets[k].done = !s.entries[ei].sets[k].done; redraw(); return; }
        if (ea) { const sets = s.entries[+ea.dataset.eadd].sets, l = sets[sets.length - 1]; sets.push({ type: "work", done: true, w: l ? l.w : 0, reps: 0, secs: 0, rir: null }); redraw(); return; }
        if (el) { s.entries[+el.dataset.edel].sets.pop(); redraw(); return; }
        const xd = t.closest("[data-exdel]");
        if (xd) { s.entries.splice(+xd.dataset.exdel, 1); redraw(); return; }
        if (t.closest("#ex-add")) {
          // the picker takes the sheet; the draft comes back with the new exercise in it
          pickExercise({ title: "Add to this workout", onPick: (xid) => {
            s.entries.push({ ex: xid, sets: [{ type: "work", done: true, w: 0, reps: 0, secs: 0, rir: null }] });
            setTimeout(() => openSession(id, s), 380);
          } });
          return;
        }
        if (t.closest("#sv-s")) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date)) { toast("Pick a date"); return; }
          if (!s.entries.length) { toast("Keep at least one exercise - or delete the workout"); return; }
          s.day_name = (s.day_name || "").trim() || orig.day_name; s.note = (s.note || "").trim();
          const before = JSON.parse(JSON.stringify(orig));
          S.commit((st) => { const i = st.sessions.findIndex((x) => x.id === id); if (i >= 0) st.sessions[i] = s; st.sessions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.started || 0) - (b.started || 0))); S.rebuild(); });
          closeSheet(); refreshVolume();
          toast("Workout updated", () => { S.commit((st) => { const i = st.sessions.findIndex((x) => x.id === id); if (i >= 0) st.sessions[i] = before; S.rebuild(); }); refreshVolume(); });
          return;
        }
        if (t.closest("#del-s")) {
          const i = S.state.sessions.findIndex((x) => x.id === id);
          S.commit((st) => { st.sessions.splice(i, 1); S.rebuild(); });
          closeSheet(); refreshVolume();
          toast("Workout deleted", () => { S.commit((st) => { st.sessions.splice(i, 0, orig); S.rebuild(); }); refreshVolume(); });
        }
      });
    });
  }

  // ---- settings -------------------------------------------------------------------------------------------------
  let settingsOpen = false;
  const behind = () => [$(".shell"), $(".tabbar")].filter(Boolean);
  function openSettings() {
    const pg = $("#settings-page");
    clearTimeout(pg._t);
    pg.hidden = false; pg.setAttribute("aria-hidden", "false"); pg.scrollTop = 0;
    settingsOpen = true;
    drawSettings();
    void pg.offsetWidth; pg.classList.add("on");
    document.documentElement.classList.add("page-open");
    behind().forEach((el) => { el.inert = true; });
    setTimeout(() => { const c = $("#settings-close"); if (c) c.focus(); }, 60);
  }
  function drawSettings() {
    const st = S.state.settings, t = st.tempo, u = units();
    const notif = !("Notification" in window) ? "unsupported" : Notification.permission;
    const big = u === "kg" ? "2.5 kg" : "5 lb", small = u === "kg" ? "1.25 kg" : "2.5 lb";
    patch($("#settings-body"), `<div class="stack">
      <div class="card"><div class="kv"><span>Units</span><div class="seg sm" id="s-units"><button data-u="lb" class="${u === "lb" ? "on" : ""}">lb</button><button data-u="kg" class="${u === "kg" ? "on" : ""}">kg</button></div></div>
        <div class="kv"><span>Bodyweight <span class="faint">(for pull-ups, dips, assisted lifts)</span></span><input class="input mono bw-in" id="s-bw" inputmode="decimal" value="${st.bodyweight ? esc(st.bodyweight) : ""}" placeholder="${u}" aria-label="Bodyweight in ${u}"></div>
        <div class="kv"><span>${icon("sound")} Sounds</span><button class="toggle${st.sound ? " on" : ""}" data-s="sound" role="switch" aria-checked="${!!st.sound}" aria-label="Sounds"><i></i></button></div>
        <div class="kv"><span>Haptics</span><button class="toggle${st.haptics ? " on" : ""}" data-s="haptics" role="switch" aria-checked="${!!st.haptics}" aria-label="Haptics"><i></i></button></div>
        <div class="kv"><span>${icon("timer")} Start rest timer when a set is done</span><button class="toggle${st.auto_rest ? " on" : ""}" data-s="auto_rest" role="switch" aria-checked="${!!st.auto_rest}" aria-label="Auto rest timer"><i></i></button></div>
        <div class="kv"><span>Keep the screen on during a workout</span><button class="toggle${st.wake_lock ? " on" : ""}" data-s="wake_lock" role="switch" aria-checked="${!!st.wake_lock}" aria-label="Keep the screen on"><i></i></button></div>
        <div class="kv"><span>${icon("bell")} Notify me when rest is over</span>${notif === "granted" ? `<span class="v mint-t">On</span>` : notif === "denied" ? `<span class="v faint">Blocked in browser settings</span>` : notif === "unsupported" ? `<span class="v faint">Not supported here</span>` : `<button class="btn ghost sm" id="s-notif">Allow</button>`}</div></div>
      <div class="help">Switching units converts every logged weight and target. Progression jumps: +${big} on lower-body compounds; barbell upper-body lifts +${big} (+${small} with Fractional plates ticked in My Gym); dumbbells and stacks one step; everything else +${small}. Hitting the top of the range with 3+ reps in reserve jumps twice; two misses in a row drop the weight 5%.</div>
      <div class="section-label">${icon("metronome")} Tempo pacer</div>
      <div class="card steppers" id="s-tempo">${stepper("0", "Lower", `${t[0]}s`, "eccentric")}${stepper("1", "Pause", `${t[1]}s`, "stretched")}${stepper("2", "Lift", `${t[2]}s`, "concentric")}${stepper("3", "Top", `${t[3]}s`)}</div>
      ${syncSection()}
      <div class="section-label">Your data</div>
      <div class="btnrow"><button class="btn ghost sm" id="s-export">${icon("download", "sm")} Export JSON</button>
        <label class="btn ghost sm">${icon("upload", "sm")} Import JSON<input type="file" id="s-import" accept="application/json" hidden></label></div>
      <button class="btn danger block" id="s-reset">${ui.armed === "reset" ? "Tap again to erase everything" : "Erase all workout data"}</button>
      <button class="btn ghost sm block" id="s-reload">${icon("repeat", "sm")} Reload app</button>
      <div class="help" style="text-align:center">${esc(Kit.appVersion())}</div>
    </div>`);
  }
  /* Sync: this device's copy + workout.json on the private repo's data branch */
  function syncState() {
    const st = S.status, c = S.config;
    if (!S.connected) return { dot: "", text: "On this device only" };
    if (st.state === "ok") return { dot: "ok", text: S.lastSync ? `Synced ${new Date(S.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Synced" };
    return { dot: st.state === "syncing" ? "syncing" : st.state === "error" ? "error" : st.state === "offline" ? "offline" : "", text: st.text || (c.borrowed ? "Using the token from your other ATOM apps" : "Idle") };
  }
  function syncSection() {
    const c = S.config, st = syncState();
    return `<div class="section-label">${icon("cloud")} Sync</div>
      <div class="list"><div class="kv"><span style="display:flex;align-items:center;gap:10px"><span class="dot-state ${st.dot}" id="s-dot"></span>GitHub</span><span class="v" id="s-status">${esc(st.text)}</span></div></div>
      <label class="field"><span>Repo</span><input class="input mono" id="s-repo" value="${esc(c.repo || S.REPO)}" autocapitalize="off" spellcheck="false"></label>
      <label class="field"><span>Token</span><input class="input mono" id="s-token" type="password" placeholder="${S.connected ? (c.borrowed ? "Borrowed from To-do / Habits / Calendar" : "Saved on this device") : "github_pat_…"}" autocapitalize="off" spellcheck="false"></label>
      <div class="help">Your workouts, plan and gym sync between your phone and laptop through <b>workout.json</b> on the private repo's <b>data</b> branch. Use a fine-grained token (GitHub → Settings → Developer settings) with <b>Contents: read and write</b> on ATOMworkout - you can add the repo to the token your other ATOM apps use. The token stays on this device.</div>
      <div class="err" id="s-err"></div>
      <div class="btnrow"><button class="btn sm" id="s-connect">${S.connected ? "Save" : "Connect"}</button>
        ${S.connected ? `<button class="btn ghost sm" id="s-sync">${icon("repeat", "sm")} Sync now</button><button class="btn ghost sm" id="s-disc">Disconnect</button>` : ""}</div>`;
  }
  function paintSync() {
    const d = $("#s-dot"), t = $("#s-status");
    if (!d || !t) return;
    const st = syncState();
    d.className = `dot-state ${st.dot}`; t.textContent = st.text;
  }
  function closeSettings() {
    const pg = $("#settings-page");
    if (!settingsOpen) return;
    settingsOpen = false; ui.armed = null;
    pg.classList.remove("on"); pg.setAttribute("aria-hidden", "true");
    clearTimeout(pg._t); pg._t = setTimeout(() => { if (!settingsOpen) pg.hidden = true; }, 420);
    document.documentElement.classList.remove("page-open");
    // the workout page may still be open underneath
    if (!(window.Workout && Workout.isOpen)) behind().forEach((el) => { el.inert = false; });
    const b = $("#btn-settings"); if (b) b.focus();
  }
  function bindSettings() {
    $("#settings-close").innerHTML = icon("x");
    $("#settings-close").onclick = closeSettings;
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && settingsOpen && !Kit.sheetOpen) closeSettings(); });
    const body = $("#settings-body");
    body.addEventListener("click", async (e) => {
      const u = e.target.closest("[data-u]");
      if (u) {
        if (u.dataset.u === units()) return;
        S.setUnits(u.dataset.u); drawSettings();
        toast(`Switched to ${u.dataset.u} - logged weights and targets converted`); return;
      }
      const tg = e.target.closest("[data-s]");
      if (tg) { const k = tg.dataset.s; S.commit((s) => { s.settings[k] = !s.settings[k]; }); drawSettings(); return; }
      const st = e.target.closest("#s-tempo .st-b");
      if (st) { const i = +st.closest(".stepper").dataset.key; S.commit((s) => { s.settings.tempo[i] = Kit.clamp(s.settings.tempo[i] + +st.dataset.d, i === 3 || i === 1 ? 0 : 1, 6); }); drawSettings(); return; }
      if (e.target.closest("#s-notif")) { try { await Notification.requestPermission(); } catch (err) { /* */ } drawSettings(); return; }
      if (e.target.closest("#s-export")) Kit.exportJSON(S.exportState(), "atom-workout");
      if (e.target.closest("#s-reload")) { Kit.hardReload(); return; }
      if (e.target.closest("#s-sync")) { const b = e.target.closest("#s-sync"); b.disabled = true; await S.flush(); b.disabled = false; paintSync(); toast(S.status.state === "ok" ? "Synced" : S.status.text); return; }
      if (e.target.closest("#s-disc")) { S.disconnect(); drawSettings(); toast("Disconnected - your data stays in the repo and on this device"); return; }
      if (e.target.closest("#s-connect")) {
        const repo = $("#s-repo").value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
        const token = $("#s-token").value.trim() || S.config.token, err = $("#s-err");
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { err.textContent = "The repo looks like owner/name."; return; }
        if (!token) { err.textContent = "Paste a token to connect."; return; }
        err.textContent = "";
        await S.connect(repo, token);
        drawSettings();
        if (S.status.state === "ok") toast("Connected - syncing"); else $("#s-err").textContent = S.status.text;
        return;
      }
      if (e.target.closest("#s-reset")) {
        if (ui.armed !== "reset") { ui.armed = "reset"; drawSettings(); clearTimeout(ui._arm); ui._arm = setTimeout(() => { ui.armed = null; if (settingsOpen) drawSettings(); }, 3500); return; }
        ui.armed = null;
        if (window.Workout && Workout.isOpen) Workout.close();
        Timers.hide();
        S.commit((s) => {
          Object.assign(s, { plan: null, sessions: [], next: {}, notes: {}, active: null, last_deload: null });
          s.profiles.forEach((p) => { const was = p.updatedAt; Object.keys(p).forEach((k) => { if (k !== "id") delete p[k]; }); Object.assign(p, { deleted: true, updatedAt: DocSync.stampAfter(was) }); });
          s.gym.profile = null;
        });
        Object.assign(ui, { day: null, sel: null, hover: null, gen: null, liftQ: "", hist: { q: "", f: "all", n: 30 } });
        closeSettings(); refreshVolume(); toast("All workout data erased");
      }
    });
    body.addEventListener("input", (e) => {
      if (e.target.id !== "s-bw") return;
      const v = S.digits(e.target.value, true);
      if (v !== e.target.value) e.target.value = v;
      S.commit((s) => { s.settings.bodyweight = Math.min(1000, +v || 0); }, { quiet: true });
    });
    body.addEventListener("change", async (e) => {
      if (e.target.id === "s-bw") { S.commit((s) => { S.rebuild(); }); return; }
      if (e.target.id !== "s-import" || !e.target.files[0]) return;
      try {
        const doc = JSON.parse(await e.target.files[0].text());
        S.importState(doc);
        refreshVolume(); toast("Backup imported");
      } catch (err) { toast(`Import failed: ${err.message}`); }
      e.target.value = "";
    });
  }

  // ---- render + events ------------------------------------------------------------------------------------------
  function render() {
    if (!S.state) return;
    if (!ui.gen) {
      ui.gen = { ...{ days: 4, goal: "hypertrophy", priority: [], supersets: false }, ...(S.state.settings.generator || {}) };
      ui.gen.priority = [...(ui.gen.priority || [])];
      [ui.gen.split, ui.gen.days] = Engine.resolveSplit(ui.gen.split || (plan() && plan().split_id), ui.gen.days);
    }
    renderChrome();
    const html = view === "today" ? renderToday() : view === "plan" ? renderPlan() : view === "library" ? renderLibrary()
      : view === "gym" ? renderGym() : renderProgress();
    patch($("#page"), html);
  }
  function pickMuscle(m) { ui.sel = ui.sel === m ? null : m; haptic(4); render(); }

  function bindPage() {
    const page = $("#page");
    page.addEventListener("click", (e) => {
      const t = e.target;
      const goBtn = t.closest("[data-go]");
      if (goBtn) { e.preventDefault(); go(goBtn.dataset.go); Kit.enterView(); return; }
      const dayChip = t.closest("[data-day]");
      if (dayChip && view === "today" && dayChip.classList.contains("chip")) { ui.day = dayChip.dataset.day; render(); return; }
      const sc = t.closest("[data-scope]");
      if (sc) { ui.scope = sc.dataset.scope; render(); return; }
      const mus = t.closest(".mus");
      if (mus) { pickMuscle(mus.dataset.m); return; }
      const info = t.closest("[data-info]");
      if (info && info.dataset.info) { openExInfo(info.dataset.info); return; }
      // plan generator controls
      const dn = t.closest("#g-days [data-n]");
      if (dn) { if (!dn.disabled) ui.gen.days = +dn.dataset.n; render(); return; }
      const sp = t.closest("#g-split [data-split]");
      if (sp) { [ui.gen.split, ui.gen.days] = Engine.resolveSplit(sp.dataset.split, ui.gen.days); render(); return; }
      const gg = t.closest("#g-goal [data-goal]");
      if (gg) { ui.gen.goal = gg.dataset.goal; render(); return; }
      const pr = t.closest("[data-prio]");
      if (pr) {
        const k = pr.dataset.prio, arr = ui.gen.priority;
        if (arr.includes(k)) arr.splice(arr.indexOf(k), 1);
        else if (arr.length >= 3) { toast("Up to 3 priority muscles - tap one to remove it first"); return; }
        else arr.push(k);
        render(); return;
      }
      if (t.closest("#g-ss")) { ui.gen.supersets = !ui.gen.supersets; render(); return; }
      const ev = t.closest("#dl-every [data-n]");
      if (ev) { S.commit((s) => { s.settings.deload_every = +ev.dataset.n; }); refreshInsights(); return; }
      // history
      const hf = t.closest("[data-hf]");
      if (hf) { ui.hist.f = hf.dataset.hf; ui.hist.n = 30; render(); return; }
      if (t.closest("[data-hmore]")) { ui.hist.n += 30; render(); return; }
      // library
      const lr = t.closest(".lrow[data-ex]");
      if (lr && view === "library") { openExInfo(lr.dataset.ex); return; }
      // gym
      const delp = t.closest("[data-delprofile]");
      if (delp) { e.stopPropagation(); deleteProfile(delp.dataset.delprofile); return; }
      const eq = t.closest("[data-eq]");
      if (eq) {
        const id = eq.dataset.eq, cur = new Set(S.state.gym.equipment);
        if (cur.has(id)) cur.delete(id); else cur.add(id);
        haptic(4); setGym([...cur], null); return;
      }
      const pre = t.closest("[data-preset]");
      if (pre) {
        const p = [...S.db.presets, ...profiles()].find((x) => x.id === pre.dataset.preset);
        if (!p) return;
        const prev = [...S.state.gym.equipment], prevProf = S.state.gym.profile;
        setGym(p.equipment, p.id); haptic(8);
        toast(`${p.name}: ${p.equipment.length} items`, () => setGym(prev, prevProf));
        return;
      }
      const ca = t.closest("[data-cat-all]"), cn = t.closest("[data-cat-none]");
      if (ca || cn) {
        const cat = (ca || cn).dataset[ca ? "catAll" : "catNone"], cur = new Set(S.state.gym.equipment);
        S.db.equipment.filter((x) => x.category === cat).forEach((x) => (ca ? cur.add(x.id) : cur.delete(x.id)));
        setGym([...cur], null); return;
      }
      const ses = t.closest("[data-session]");
      if (ses) { openSession(ses.dataset.session); return; }
      const a = t.closest("[data-act]");
      if (!a) return;
      const arg = a.dataset.arg || "", dayId = a.dataset.dayId, itemId = a.dataset.uid;
      switch (a.dataset.act) {
        case "generate": generate(); break;
        case "start": Workout.start(arg); break;
        case "resume": Workout.open(); break;
        case "deload-on": case "deload-toggle":
          if (!plan()) break;
          S.commit((s) => { s.plan.deload = a.dataset.act === "deload-on" ? true : !s.plan.deload; });
          refreshVolume(); toast(plan().deload ? "Deload on: half the sets, RIR 3–4" : "Deload off"); break;
        case "edit-item": editItem(dayId, itemId); break;
        case "quick-swap": quickSwap(dayId, itemId); break;
        case "add-ex": { const d = dayById(arg); if (d) pickExercise({ title: `Add to ${d.name}`, onPick: (xid) => addExercise(arg, xid) }); break; }
        case "day-menu": dayMenu(arg); break;
        case "rename-day": renameDay(arg); break;
        case "add-day": addDay(); break;
        case "save-profile": saveProfile(); break;
      }
    });
    // the muscle map from the keyboard: each muscle is a button
    page.addEventListener("keydown", (e) => {
      const m = e.target.closest && e.target.closest(".mus");
      if (!m || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      const id = m.dataset.m;
      pickMuscle(id);
      requestAnimationFrame(() => { const again = page.querySelector(`.mus${sel("data-m", id)}`); if (again) again.focus(); });
    });
    $("#trail").addEventListener("click", (e) => {
      const a = e.target.closest("[data-act]"); if (!a) return;
      if (a.dataset.act === "add-day") addDay();
      if (a.dataset.act === "save-profile") saveProfile();
    });
    page.addEventListener("input", (e) => {
      if (e.target.id === "gym-q") { ui.gymQ = e.target.value; render(); }
      if (e.target.id === "lift-q") { ui.liftQ = e.target.value; render(); }
      if (e.target.id === "hist-q") { ui.hist.q = e.target.value; ui.hist.n = 30; const box = $("#histbox"); if (box) patch(box, historyList()); }
    });
    bindFilters(page, ui.lib, () => { if (view === "library") render(); });
    // hovering a muscle on a desktop previews it without pinning
    page.addEventListener("pointerover", (e) => {
      if (e.pointerType !== "mouse") return;
      const m = e.target.closest && e.target.closest(".mus");
      const v = m ? m.dataset.m : null;
      if (v === ui.hover) return;
      ui.hover = v;
      if (!ui.sel) { const host = $("#mdetail"); if (host) { const { planned } = looks(ui.scope); patch(host, muscleDetail(v, ui.scope, planned)); } $$(".mus.sel").forEach((x) => x.classList.remove("sel")); if (v) $$(`.mus${sel("data-m", v)}`).forEach((x) => x.classList.add("sel")); }
    });
    Dnd.bind(page, {
      handle: ".grip", row: ".prow",
      onDrop(list, from, to) {
        const d = dayById(list.dataset.day);
        if (!d) return;
        const [it] = d.items.splice(from, 1);
        d.items.splice(to, 0, it);
        fixSupersets(d.items);         // a superset only means anything while its members sit next to each other
        changed();
      },
    });
  }

/* app.js 4/4: boot - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- boot -----------------------------------------------------------------------------------------------------
  async function boot() {
    $("#btn-settings").innerHTML = icon("settings");
    $("#btn-settings").onclick = openSettings;
    try { await S.boot(); }
    catch (e) {
      $("#page").innerHTML = `<div class="empty">${icon("cloud")}<h3>Couldn't load the exercise library</h3><p>${esc(e.message)}. Check your connection and reload.</p></div>`;
      return;
    }
    Timers.setPrefs(() => ({ sound: S.state.settings.sound, haptics: S.state.settings.haptics }));
    S.on(() => { derive(); render(); if (settingsOpen) paintSync(); });
    S.onStatus(() => { if (settingsOpen) paintSync(); });
    bindPage(); bindSettings();
    derive(); render();
    Kit.registerSW();
    setInterval(() => { const c = $("#live-clock"); if (c && S.state.active) c.textContent = Timers.fmt((Date.now() - S.state.active.started) / 1000); }, 1000);
  }

  window.App = { icon, fmtRest, repsText, range, num, units, plan, deload, itemSets, itemRir, dayById, uid, patBadge, exInfo,
    openExInfo, pickExercise, sel, refreshVolume, refreshInsights, render, go, get view() { return view; } };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", boot); else boot();
})();

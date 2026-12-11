/* Active workout: log weight / reps / RIR per set (working, warm-up, drop, failure and myo-rep sets), a rest timer on
   every completed set, timed holds (one-sided ones run left then right), the tempo pacer, the warm-up ramp and the
   plate calculator, Smart Swap / remove / reorder mid-session, pinned cues, a session note, and the finish summary
   (PRs + double progression). The screen stays awake while it's open, and the running timer survives a reload. */
(() => {
  "use strict";
  const { $, esc, toast, openSheet, closeSheet, patch, dkey, haptic } = Kit;
  const S = Store, A = () => App;
  let pageOpen = false, clockT = 0, armDiscard = false, wake = null, pendingDraw = false, noteOpen = null;
  const pacers = {};

  const act = () => S.state.active;
  const save = () => { S.commit(null, { quiet: true }); A().refreshVolume(); };
  const TYPES = ["work", "warmup", "drop", "failure", "myo"];
  const TAG = { warmup: "W", drop: "D", failure: "F", myo: "M" };
  const TYPE_NAME = { work: "working set", warmup: "warm-up", drop: "drop set", failure: "set to failure", myo: "myo-rep set" };
  const typeOf = (s) => s.type || "work";
  const blank = (w = "", type = "work") => ({ w: w === "" || w == null ? "" : String(w), reps: "", rir: "", secs: "", done: false, type });
  const sel = (attr, v) => `[${attr}="${CSS.escape(String(v))}"]`;

  /* the last time this exercise was logged: its counted sets and the units they were in */
  function lastSets(exId) {
    for (let i = S.state.sessions.length - 1; i >= 0; i--) {
      const s = S.state.sessions[i], sets = s.entries.filter((x) => x.ex === exId).flatMap((e) => Engine.counted(e));
      if (sets.length) return { sets, units: s.units || S.state.units };
    }
    return null;
  }
  const inUnits = (w, from) => { const u = S.state.units; return from === u ? w : Engine.snap(Engine.convert(w, from, u), u); };
  /* what goes in the weight box: the next-session target, else the heaviest working weight last time */
  function startWeight(exId, dayId) {
    const nx = Engine.nextFor(S.state, dayId, exId), last = lastSets(exId);
    if (nx && nx.weight) return nx.weight;
    if (!last) return "";
    const m = Math.max(...last.sets.filter((s) => typeOf(s) !== "drop").map((s) => +s.w || 0), 0);
    return m > 0 ? inUnits(m, last.units) : "";
  }
  function entryFor(exId, { dayId, sets, reps, rir, rest, superset = null, tempo = false, uid }) {
    const ex = S.ex[exId], nx = Engine.nextFor(S.state, dayId, exId), w = startWeight(exId, dayId);
    return { uid: uid || S.uid(), ex: exId, superset, tempo,
      target: { sets, reps: [...(nx && ex.is_timed && nx.target ? nx.target : reps)], rir: [...rir], rest },
      sets: Array.from({ length: sets }, () => blank(w)) };
  }
  /* a superset needs a partner next to it */
  function fixSupersets(list) {
    list.forEach((x, i) => { if (x.superset && !(list[i - 1] && list[i - 1].superset === x.superset) && !(list[i + 1] && list[i + 1].superset === x.superset)) x.superset = null; });
  }

  function start(dayId) {
    if (act()) return open();
    const d = A().dayById(dayId);
    if (!d || !d.items.length) return toast("Add exercises to this day first");
    const deload = A().deload();
    const entries = d.items.filter((it) => S.ex[it.ex]).map((it) => entryFor(it.ex, { dayId: d.id, sets: A().itemSets(it), reps: it.reps,
      rir: A().itemRir(it), rest: it.rest, superset: it.superset, tempo: !!it.tempo, uid: it.uid }));
    S.commit((s) => { s.active = { id: S.uid(), day_id: d.id, day_name: d.name, date: dkey(new Date()), started: Date.now(), deload, units: s.units, note: "", entries }; });
    A().refreshVolume();
    open();
  }

  // ---- the page: open / close, keep the screen awake -----------------------------------------------------
  const behind = () => [document.querySelector(".shell"), document.querySelector(".tabbar")].filter(Boolean);
  async function lock() {
    if (!pageOpen || !S.state.settings.wake_lock || !("wakeLock" in navigator) || (wake && !wake.released) || document.visibilityState !== "visible") return;
    try { wake = await navigator.wakeLock.request("screen"); } catch (e) { wake = null; }
  }
  function unlock() { if (wake) { wake.release().catch(() => {}); wake = null; } }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") lock(); });

  function open() {
    if (!act()) return;
    const pg = $("#workout-page");
    clearTimeout(pg._t);
    pg.hidden = false; pg.setAttribute("aria-hidden", "false");
    pageOpen = true;
    if (noteOpen === null) noteOpen = !!act().note;
    draw();
    void pg.offsetWidth; pg.classList.add("on");
    document.documentElement.classList.add("page-open", "wk-open");
    behind().forEach((el) => { el.inert = true; });
    Timers.refreshPlacement();
    clearInterval(clockT);
    clockT = setInterval(tickClock, 1000); tickClock();
    lock();
    resumeTimer();
  }
  function close() {
    const pg = $("#workout-page");
    pageOpen = false;
    Object.keys(pacers).forEach(stopPacer);
    pg.classList.remove("on"); pg.setAttribute("aria-hidden", "true");
    clearTimeout(pg._t); pg._t = setTimeout(() => { if (!pageOpen) pg.hidden = true; }, 420);
    document.documentElement.classList.remove("page-open", "wk-open");
    behind().forEach((el) => { el.inert = false; });
    Timers.refreshPlacement();
    clearInterval(clockT);
    unlock();
    if (!act()) noteOpen = null;
    A().render();
  }
  function tickClock() { const a = act(); if (a) $("#wk-clock").textContent = `${Timers.fmt((Date.now() - a.started) / 1000)} · ${doneCount()}/${totalCount()} sets`; }
  const doneCount = () => act().entries.reduce((n, e) => n + e.sets.filter((s) => s.done && typeOf(s) !== "warmup").length, 0);
  const totalCount = () => act().entries.reduce((n, e) => n + e.sets.filter((s) => typeOf(s) !== "warmup").length, 0);

  // ---- timers that outlive a reload --------------------------------------------------------------------------
  const indexOf = (uid) => (act() ? act().entries.findIndex((x) => x.uid === uid) : -1);
  const holdDone = (uid, k) => (held) => {
    const ei = indexOf(uid);
    if (ei < 0 || !act().entries[ei].sets[k]) return;
    act().entries[ei].sets[k].secs = String(held);
    setDone(ei, k, true);
  };
  function resumeTimer() {
    const t = act() && act().timer;
    if (t && !Timers.running()) Timers.resume(t, t.kind === "rest" ? null : holdDone(t.uid, t.k));
  }

  // ---- drawing -----------------------------------------------------------------------------------------
  /* what the weight column means for this lift */
  function weightLabel(ex) {
    const u = A().units();
    if (ex.assisted) return `${u} assist`;
    if (ex.bodyweight) return `+${u}`;
    if (Engine.loadKind(ex) === "db" || (ex.unilateral && Engine.loadKind(ex) === "stack")) return `${u}/hand`;
    return u;
  }
  function setLabel(e, k) {
    const t = typeOf(e.sets[k]);
    return t === "work" ? String(e.sets.slice(0, k + 1).filter((s) => typeOf(s) === "work").length) : TAG[t];
  }
  function card(e, i) {
    const ex = S.ex[e.ex], t = e.target, a = act(), nx = Engine.nextFor(S.state, a.day_id, e.ex), last = lastSets(e.ex);
    const allDone = e.sets.length && e.sets.every((s) => s.done);
    const wl = weightLabel(ex), cue = S.state.notes[ex.id];
    const hint = [];
    if (last) {
      hint.push(`<span>Last: ${last.sets.map((s) => (ex.is_timed ? `${s.secs || 0}s`
        : `${A().num(inUnits(+s.w || 0, last.units))}×${s.reps || 0}`)).join(", ")}</span>`);
    }
    if (nx) hint.push(`<span class="${nx.bump ? "mint-t" : ""}">${nx.bump ? A().icon("up", "sm") : ""}${esc(nx.reason)}</span>`);
    const head = ex.is_timed ? ["Set", wl, "Secs", "", ""] : ["Set", wl, "Reps", ""];
    const rows = e.sets.map((s, k) => {
      const ty = typeOf(s);
      return `<div class="setrow${ex.is_timed ? "" : " wr"} t-${ty}${s.done ? " done" : ""}" data-k="${k}">
        <button class="sn mono" data-type="${k}" aria-label="Set ${k + 1}, ${TYPE_NAME[ty]} - change the set type">${setLabel(e, k)}</button>
        <input class="si" data-f="w" inputmode="decimal" enterkeyhint="next" value="${esc(s.w)}" placeholder="${ex.is_timed ? "-" : "0"}" aria-label="Set ${k + 1} weight, ${esc(wl)}">
        ${ex.is_timed
          ? `<input class="si" data-f="secs" inputmode="numeric" value="${esc(s.secs)}" placeholder="${t.reps[1]}" aria-label="Set ${k + 1} seconds"><button class="tplay c-red" data-hold="${k}" aria-label="Start a ${+s.secs || t.reps[1]} second timer${ex.unilateral ? " for each side" : ""}">${A().icon("play")}</button>`
          : `<input class="si" data-f="reps" inputmode="numeric" enterkeyhint="done" value="${esc(s.reps)}" placeholder="${ty === "warmup" ? "" : t.reps[0]}" aria-label="Set ${k + 1} reps">`}
        <button class="check c-teal${s.done ? " on" : ""}" data-done="${k}" aria-label="Set ${k + 1} done" aria-pressed="${s.done}">${A().icon("check")}</button></div>`;
    }).join("");
    const p = pacers[e.uid];
    const work = Math.max(0, ...e.sets.filter((s) => typeOf(s) === "work").map((s) => +s.w || 0));
    const canWarm = ex.compound && !ex.is_timed && !ex.conditioning && !e.sets.some((s) => typeOf(s) === "warmup") && !e.sets.some((s) => s.done)
      && work > (Plates.loads(ex) ? Plates.barFor(ex, A().units()).w : 0);
    return `<div class="card wcard${allDone ? " complete" : ""}${e.superset ? " in-ss" : ""}" data-id="${esc(e.uid)}">
      <div class="wc-head"><button class="grip wgrip" aria-label="Move ${esc(ex.name)}: drag, or arrow keys">${A().icon("grip")}</button>
        <span class="wc-n mono">${e.superset ? `<b class="ss">${esc(e.superset)}</b>` : i + 1}</span>
        <div class="grow"><button class="wc-name" data-info="${esc(ex.id)}">${esc(ex.name)}</button>
          <div class="meta"><span>${t.sets} × ${A().repsText(ex, t.reps)}</span><span>${A().icon("timer")}${A().fmtRest(t.rest)}</span></div></div>
        ${Plates.loads(ex) ? `<button class="icon-btn" data-plates aria-label="Plate calculator">${A().icon("plates")}</button>` : ""}
        ${ex.is_timed ? "" : `<button class="icon-btn${e.tempo ? " on" : ""}" data-tempo aria-label="Tempo pacer" aria-pressed="${e.tempo}">${A().icon("metronome")}</button>`}
        <button class="icon-btn" data-wswap aria-label="Swap ${esc(ex.name)}">${A().icon("swap")}</button></div>
      ${cue ? `<button class="wc-cue" data-cue>${A().icon("pin", "sm")}<span>${esc(cue)}</span></button>` : ""}
      ${hint.length ? `<div class="wc-hint meta">${hint.join("")}</div>` : ""}
      ${e.tempo && !ex.is_timed ? `<div class="pacer c-amber" data-pacer="${esc(e.uid)}"${p ? " data-live" : ""}><i class="pc-fill"></i><span class="pc-label">Tempo ${S.state.settings.tempo.join("-")}</span><span class="pc-reps mono">0</span>
        <button class="pc-btn" data-pace aria-label="${p ? "Stop" : "Start"} pacer">${A().icon(p ? "pause" : "play")}</button></div>` : ""}
      <div class="sets"><div class="sethead${ex.is_timed ? "" : " wr"}">${head.map((x) => `<span>${esc(x)}</span>`).join("")}</div>${rows}</div>
      <div class="wc-foot"><button class="btn ghost sm" data-addset>${A().icon("plus", "sm")} Set</button>${e.sets.length > 1 ? `<button class="btn ghost sm" data-delset>${A().icon("minus", "sm")} Set</button>` : ""}
        ${canWarm ? `<button class="btn ghost sm gold-t" data-warm>${A().icon("plus", "sm")} Warm-up</button>` : ""}
        <span class="grow"></span>${cue ? "" : `<button class="icon-btn" data-cue aria-label="Pin a cue for ${esc(ex.name)}">${A().icon("pin")}</button>`}
        <button class="icon-btn" data-wremove aria-label="Remove ${esc(ex.name)} from this workout">${A().icon("trash")}</button></div>
    </div>`;
  }
  function draw() {
    const a = act();
    if (!a) return;
    pendingDraw = false;
    $("#wk-title").textContent = a.day_name + (a.deload ? " · Deload" : "");
    patch($("#wk-body"), `${a.deload ? `<div class="nudge">${A().icon("battery")}<div><b>Deload session.</b> Half the sets, stop 3–4 reps short of failure.</div></div>` : ""}
      <div class="wk-note${noteOpen ? " on" : ""}" data-id="wk-note"><button class="link" data-note-toggle aria-expanded="${!!noteOpen}">${A().icon("edit", "sm")} Session note${a.note && !noteOpen ? `<span class="faint"> · ${esc(a.note.slice(0, 40))}</span>` : ""}</button>
        ${noteOpen ? `<textarea class="input" data-f="note" rows="2" maxlength="600" placeholder="Sleep, bodyweight, gym, anything that hurt…" aria-label="Session note">${esc(a.note || "")}</textarea>` : ""}</div>
      <div class="wlist">${a.entries.map(card).join("")}</div>
      <button class="btn ghost block" data-addex>${A().icon("plus", "sm")} Add exercise</button>
      <button class="btn danger block sm discard" data-discard>${armDiscard ? "Tap again to discard this workout" : "Discard workout"}</button>`);
    Object.keys(pacers).forEach((id) => { if (!$(sel("data-pacer", id))) stopPacer(id); });
  }
  /* a change from elsewhere (another tab, the other device, a finish or discard there) */
  function onStore() {
    if (!pageOpen) return;
    if (!act()) { Object.keys(pacers).forEach(stopPacer); Timers.hide(); close(); toast("This workout was finished or discarded on another device"); return; }
    if (Dnd.dragging) return;
    const f = document.activeElement;
    if (f && f.closest && f.closest("#wk-body") && /^(INPUT|TEXTAREA)$/.test(f.nodeName)) { pendingDraw = true; return; }   // never mid-keystroke
    draw();
  }

  // ---- what happens next ----------------------------------------------------------------------------------
  function nextUp(ei) {
    const a = act();
    for (let j = 0; j < a.entries.length; j++) {
      const e = a.entries[(ei + j) % a.entries.length], k = e.sets.findIndex((s) => !s.done);
      if (k >= 0) return { e, k };
    }
    return null;
  }
  const rounds = (e) => e.sets.filter((s) => s.done && typeOf(s) !== "warmup").length;
  function afterSet(ei, k) {
    const a = act(), e = a.entries[ei], s = e.sets[k];
    // a superset: straight on to any partner still behind this round (whichever you started on); rest once it's complete
    if (e.superset && typeOf(s) !== "warmup") {
      const mates = a.entries.map((x, i) => [x, i]).filter(([x]) => x.superset === e.superset);
      const pos = mates.findIndex(([, i]) => i === ei), round = rounds(e);
      const partner = [...mates.slice(pos + 1), ...mates.slice(0, pos)]
        .find(([x]) => rounds(x) < round && x.sets.filter((y) => typeOf(y) !== "warmup").length >= round);
      if (partner) { toast(`Now ${S.ex[partner[0].ex].name} (superset ${e.superset})`); return; }
    }
    const nx = nextUp(ei);
    if (!nx) { Timers.hide(); toast("All sets done - tap Finish"); return; }
    const rest = typeOf(s) === "warmup" ? Math.min(60, e.target.rest) : e.target.rest;      // warm-ups need a breather, not a full rest
    if (S.state.settings.auto_rest) Timers.rest(rest, `Next: ${S.ex[nx.e.ex].name} · set ${nx.k + 1}`);
  }
  function setDone(ei, k, on) {
    const e = act().entries[ei], ex = S.ex[e.ex], s = e.sets[k];
    const btn = $(`.wcard[data-id="${CSS.escape(e.uid)}"] [data-done="${k}"]`), at = btn ? Duo.centre(btn) : null;
    s.done = on;
    if (on) {
      // a bare tick logs the bottom of the range: only reps you actually type can earn a weight bump
      if (ex.is_timed) { if (s.secs === "") s.secs = String(e.target.reps[0]); }
      else if (s.reps === "") s.reps = String(e.target.reps[0]);
      if (typeOf(s) === "failure" || typeOf(s) === "myo") s.rir = "0";
      haptic(10);
    }
    save(); draw(); tickClock();
    if (on && at) Duo.set(at, e.sets.every((x) => x.done));
    if (on) afterSet(ei, k);
  }
  function cycleType(ei, k) {
    const s = act().entries[ei].sets[k];
    s.type = TYPES[(TYPES.indexOf(typeOf(s)) + 1) % TYPES.length];
    if (s.type === "failure" || s.type === "myo") s.rir = "0";
    haptic(4); save(); draw();
    toast(`Set ${k + 1}: ${TYPE_NAME[s.type]}`);
  }

  function stopPacer(id) { if (pacers[id]) { pacers[id].stop(); delete pacers[id]; } }

  // ---- warm-ups and plates --------------------------------------------------------------------------------
  function addWarmups(ei) {
    const en = act().entries[ei], ex = S.ex[en.ex];
    const work = Math.max(0, ...en.sets.filter((s) => typeOf(s) === "work").map((s) => +s.w || 0));
    const ramp = Plates.warmups(work, ex, A().units(), S.have());
    if (!ramp.length) return toast("Light enough to start straight in");
    en.sets.unshift(...ramp.map((r) => Object.assign(blank(r.w, "warmup"), { reps: String(r.reps) })));
    save(); draw();
    toast(`${ramp.length} warm-up set${ramp.length === 1 ? "" : "s"}: ${ramp.map((r) => `${A().num(r.w)}×${r.reps}`).join(", ")}`);
  }
  const PLATE_TONES = ["c-red", "c-blue", "c-amber", "c-teal", "c-violet", "c-gray", "c-gray", "c-gray"];
  function plateSheet(ei) {
    const en = act().entries[ei], ex = S.ex[en.ex], u = A().units(), frac = S.have().has("fractional_plates");
    const set = Plates.plateSet(u, frac);
    let bar = Plates.barFor(ex, u);
    const firstOpen = en.sets.find((s) => !s.done && typeOf(s) === "work") || en.sets[0];
    let target = +(firstOpen && firstOpen.w) || bar.w;
    const body = () => {
      const r = Plates.calc(target, bar.w, u, frac);
      return `<div class="stack">
        <div class="gen-label">Bar</div><div class="chips">${Plates.bars(u).map((b) => `<button class="chip${b.id === bar.id ? " on" : ""}" data-bar="${b.id}">${esc(b.name)}<small class="faint"> ${b.w}</small></button>`).join("")}</div>
        <label class="field"><span>Target (${u})</span><input class="input mono" id="pc-t" inputmode="decimal" value="${esc(target)}"></label>
        <div class="card plates-card" data-id="pc-card"><div class="pc-bar"><i class="pc-sleeve"></i>${r.perSide.map((p) => { const i = set.indexOf(p);
          return `<span class="plate ${PLATE_TONES[i] || "c-gray"}" style="--h:${(1 - i * 0.1).toFixed(2)}">${A().num(p)}</span>`; }).join("") || `<span class="faint pc-empty">Just the bar</span>`}</div>
          <div class="help">Per side, heaviest on first · <b class="mono">${A().num(r.total)} ${u}</b> loaded${r.exact ? "" : ` - closest under ${A().num(target)}`}${frac ? "" : " · tick Fractional plates in My Gym for smaller jumps"}</div></div>
        <div class="btnrow">${[...new Set([r.under, r.over])].map((w) => `<button class="btn sm${w === r.under ? " accent" : " ghost"}" data-fill="${w}">Fill ${A().num(w)} ${u}</button>`).join("")}</div>
      </div>`;
    };
    openSheet("Plate calculator", body(), (sh) => {
      const host = sh.querySelector(".sheet-body");
      host.addEventListener("input", (ev) => { if (ev.target.id !== "pc-t") return; const v = S.digits(ev.target.value); if (v !== ev.target.value) ev.target.value = v; target = +v || 0; patch(host, body()); });
      host.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-bar]");
        if (b) { bar = Plates.bars(u).find((x) => x.id === b.dataset.bar); patch(host, body()); return; }
        const f = ev.target.closest("[data-fill]");
        if (f) {
          const e2 = act() && act().entries.find((x) => x.uid === en.uid);
          if (e2) e2.sets.forEach((s) => { if (!s.done && typeOf(s) === "work") s.w = String(+f.dataset.fill); });
          save(); draw(); closeSheet(); haptic(8);
        }
      });
    });
  }
  /* a pinned cue: seat height, grip, a form reminder - shown every time this exercise comes up */
  function cueSheet(exId) {
    const ex = S.ex[exId], cur = S.state.notes[exId] || "";
    openSheet(`Cue · ${ex.name}`, `<div class="stack"><textarea class="input" id="cue-t" rows="3" maxlength="300" placeholder="Seat 4, pad 2, pause 1 s at the stretch" autofocus>${esc(cur)}</textarea>
      <div class="help">Shows under ${esc(ex.name)} in every workout and in the library. Synced.</div>
      <div class="btnrow"><button class="btn accent sm" id="cue-save">Save</button>${cur ? `<button class="btn ghost sm" id="cue-del">Remove</button>` : ""}</div></div>`, (sh) => {
      const t = sh.querySelector("#cue-t");
      const put = (v) => { S.commit((s) => { if (v) s.notes[exId] = v; else delete s.notes[exId]; }); closeSheet(); };
      sh.querySelector("#cue-save").onclick = () => put(t.value.trim().slice(0, 300));
      const del = sh.querySelector("#cue-del"); if (del) del.onclick = () => put("");
      setTimeout(() => t.focus(), 80);
    });
  }

  // ---- swap / add / remove -----------------------------------------------------------------------------------
  const goal = () => (A().plan() && A().plan().goal) || "hypertrophy";
  function swapIn(ei) {
    const e = act().entries[ei], ex = S.ex[e.ex];
    openSheet(`Swap ${ex.name}`, `<div class="stack"><div class="help">Alternatives for the same muscles with your equipment. This changes today's session only; sets you've already done stay with ${esc(ex.name)}.</div>
      <div class="list" id="wswaps"><div class="row"><span class="faint">Finding alternatives…</span></div></div>
      <button class="btn ghost block sm" id="wlib">${A().icon("search", "sm")} Pick from the full directory</button></div>`, async (sh) => {
      const apply = (xid) => {
        const a = act(), at = a.entries.findIndex((x) => x.uid === e.uid);
        if (at < 0) return closeSheet();
        const rx = Engine.prescribe(xid, goal());
        const done = e.sets.filter((s) => s.done), left = e.sets.filter((s) => !s.done && typeOf(s) !== "warmup").length || 1;
        const fresh = entryFor(xid, { dayId: a.day_id, sets: left, reps: rx.reps, rir: a.deload ? [3, 4] : rx.rir, rest: rx.rest });
        stopPacer(e.uid);
        if (done.length) {            // what's done stays logged against the old lift; the rest moves to the new one
          e.sets = done; e.target.sets = done.filter((s) => typeOf(s) !== "warmup").length || done.length; e.superset = null;
          a.entries.splice(at + 1, 0, fresh);
        } else {
          Object.assign(fresh, { uid: e.uid, superset: e.superset, tempo: e.tempo && !S.ex[xid].is_timed });
          a.entries[at] = fresh;
        }
        fixSupersets(a.entries);
        save(); draw(); closeSheet(); toast(`Swapped for ${S.ex[xid].name}`);
      };
      sh.querySelector("#wlib").onclick = () => A().pickExercise({ title: `Swap ${ex.name}`, group: ex.group, onPick: apply });
      try {
        const { options } = await S.swap(e.ex, act().entries.map((x) => x.ex));
        const box = sh.querySelector("#wswaps");
        if (!box) return;
        patch(box, options.map((xid) => `<button class="row swaprow" data-swap="${esc(xid)}"><div class="row-body"><div class="row-title">${esc(S.ex[xid].name)}</div>
          <div class="meta"><span>${S.ex[xid].primary.map((m) => esc(S.muscleName(m))).join(", ")}</span></div></div>${A().patBadge(S.ex[xid].pattern)}</button>`).join("")
          || `<div class="row"><span class="faint">No alternatives with your equipment.</span></div>`);
        box.onclick = (ev) => { const b = ev.target.closest("[data-swap]"); if (b) apply(b.dataset.swap); };
      } catch (err) { /* */ }
    });
  }
  function addEntry(xid) {
    const a = act(), rx = Engine.prescribe(xid, goal());
    a.entries.push(entryFor(xid, { dayId: a.day_id, sets: a.deload ? 2 : 3, reps: rx.reps, rir: a.deload ? [3, 4] : rx.rir, rest: rx.rest }));
    save(); draw();
  }
  function removeEntry(ei) {
    const a = act(), [gone] = a.entries.splice(ei, 1);
    stopPacer(gone.uid);
    fixSupersets(a.entries);
    save(); draw();
    toast(`Removed ${S.ex[gone.ex].name}`, () => { if (!act()) return; act().entries.splice(Math.min(ei, act().entries.length), 0, gone); save(); draw(); });
  }

  // ---- finish ---------------------------------------------------------------------------------------------
  function finishSheet() {
    const a = act(), done = doneCount();
    if (!done) return toast("Log at least one working set first - or discard the workout");
    const left = totalCount() - done;
    openSheet("Finish workout?", `<div class="stack">
      <div class="card fin-stats"><div><span class="k">Sets</span><span class="v mono">${done}</span></div><div><span class="k">Time</span><span class="v mono">${Timers.fmt((Date.now() - a.started) / 1000)}</span></div>
        <div><span class="k">Exercises</span><span class="v mono">${a.entries.filter((e) => e.sets.some((s) => s.done)).length}</span></div></div>
      ${left ? `<div class="nudge">${A().icon("bell")}<div>${left} planned set${left === 1 ? "" : "s"} not done - they won't count.</div></div>` : ""}
      <button class="btn accent block" id="fin-go">${A().icon("check", "sm")} Finish and save</button></div>`, (sh) => {
      sh.querySelector("#fin-go").onclick = async (ev) => {
        ev.currentTarget.disabled = true;
        const session = { id: a.id, day_id: a.day_id, day_name: a.day_name, date: a.date, started: a.started, deload: !!a.deload,
          units: a.units || S.state.units, note: (a.note || "").trim(), finished: Date.now(),
          entries: a.entries.map((e) => ({ ex: e.ex, target: { reps: [...e.target.reps] }, sets: e.sets.map((s) => ({ type: typeOf(s), done: !!s.done,
            w: +s.w || 0, reps: parseInt(s.reps, 10) || 0, secs: parseInt(s.secs, 10) || 0, rir: s.rir === "" || s.rir == null ? null : parseInt(s.rir, 10) || 0 })) })) };
        try {
          const before = Duo.streak(S.state).n;
          const r = await S.finish(session);
          Object.keys(pacers).forEach(stopPacer);
          Timers.hide();
          closeSheet();
          S.adopt(r.state);
          noteOpen = null;
          close();
          A().refreshVolume(); A().refreshInsights();
          const wk = Duo.streak(S.state), sets = Duo.setsOf(session);
          Duo.complete({ sets, mins: Math.max(1, Math.round((session.finished - session.started) / 60000)), prs: r.prs, name: session.day_name });
          if (wk.n > before) Duo.streakUp(before, wk.n, wk);
          Duo.then(() => summary(r, session, true));
        } catch (err) { ev.currentTarget.disabled = false; toast(`Couldn't save: ${err.message}`); }
      };
    });
  }
  function prLine(p) {
    const u = A().units();
    if (p.kind === "reps") return `<span>${p.reps} reps</span><span>best was ${p.prev}</span>`;
    if (p.kind === "assist") return `<span>${A().num(p.w)} ${u} assist × ${p.reps}</span><span>least before ${A().num(p.prev)}</span>`;
    return `<span>${A().num(p.w)} ${u} × ${p.reps}</span><span>e1RM ${A().num(p.prev)} → <b class="mint-t">${A().num(p.e1rm)}</b></span>`;
  }
  function summary(r, session, quiet = false) {
    const sets = session.entries.reduce((n, e) => n + e.sets.filter((s) => s.done && s.type !== "warmup").length, 0);
    if (!quiet) { Timers.beep(784, 120, 0.15); Timers.beep(1046, 200, 0.15, 0.12); }
    openSheet("Workout saved", `<div class="stack">
      <div class="card fin-stats c-teal"><div><span class="k">Sets</span><span class="v mono">${sets}</span></div><div><span class="k">Time</span><span class="v mono">${Timers.fmt((session.finished - session.started) / 1000)}</span></div><div><span class="k">PRs</span><span class="v mono">${r.prs.length}</span></div></div>
      ${r.prs.length ? `<div class="section-label">${A().icon("trophy")} New personal records</div><div class="list">${r.prs.map((p) => `<div class="row"><div class="row-body"><div class="row-title">${esc(p.name)}</div>
        <div class="meta">${prLine(p)}</div></div><span class="badge c-teal">PR</span></div>`).join("")}</div>` : ""}
      <div class="section-label">Next session</div>
      <div class="list">${r.progressions.map((p) => `<div class="row"><div class="row-body"><div class="row-title">${esc(p.name)}</div><div class="meta"><span>${esc(p.reason)}</span></div></div>
        ${p.bump ? `<span class="badge c-teal">${A().icon("up", "sm")}${p.weight ? `${A().num(p.weight)}` : "up"}</span>` : `<span class="badge c-gray">hold</span>`}</div>`).join("")}</div>
      <button class="btn accent block" data-close-sum>Done</button></div>`, (sh) => { sh.querySelector("[data-close-sum]").onclick = () => closeSheet(); });
  }

  // ---- events ---------------------------------------------------------------------------------------------
  function bind() {
    $("#wk-min").innerHTML = A().icon("down");
    $("#wk-min").onclick = close;
    $("#wk-finish").onclick = finishSheet;
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pageOpen && !Kit.sheetOpen) close(); });
    const body = $("#wk-body");
    const where = (el) => { const c = el.closest(".wcard"); return c && act() ? act().entries.findIndex((x) => x.uid === c.dataset.id) : -1; };
    body.addEventListener("input", (e) => {
      const f = e.target.dataset.f;
      if (!f || !act()) return;
      if (f === "note") { act().note = e.target.value.slice(0, 600); S.commit(null, { quiet: true }); return; }
      const ei = where(e.target);
      if (ei < 0) return;
      const k = +e.target.closest(".setrow").dataset.k, en = act().entries[ei];
      let v = S.digits(e.target.value, f === "w");          // digits and one dot for weight, whole numbers otherwise
      if (f === "rir") v = v.slice(0, 2);
      if (v !== e.target.value) e.target.value = v;
      const prev = en.sets[k][f];
      en.sets[k][f] = v;
      // a weight carries into later sets of the same kind that are still empty or still show the old weight -
      // a pyramid or back-off weight you typed yourself stays
      if (f === "w") {
        const rows = e.target.closest(".sets").querySelectorAll(".setrow");
        en.sets.forEach((s, j) => {
          if (j <= k || s.done || typeOf(s) !== typeOf(en.sets[k]) || (s.w !== "" && s.w !== prev)) return;
          s.w = v;
          const inp = rows[j] && rows[j].querySelector("[data-f=w]");
          if (inp && inp !== document.activeElement) inp.value = v;
        });
      }
      S.commit(null, { quiet: true });
    });
    body.addEventListener("change", (e) => { if (e.target.dataset.f === "w") draw(); });
    body.addEventListener("focusout", () => { setTimeout(() => { if (pendingDraw && pageOpen && !(document.activeElement && document.activeElement.closest && document.activeElement.closest("#wk-body input, #wk-body textarea"))) draw(); }, 0); });
    body.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !e.target.matches(".si")) return;
      e.preventDefault();
      const ins = [...body.querySelectorAll(".si:not([disabled])")], i = ins.indexOf(e.target);
      if (ins[i + 1]) ins[i + 1].focus(); else e.target.blur();
    });
    body.addEventListener("click", (e) => {
      const t = e.target;
      if (!act()) return;
      if (t.closest("[data-note-toggle]")) { noteOpen = !noteOpen; draw(); if (noteOpen) { const ta = body.querySelector("[data-f=note]"); if (ta) ta.focus(); } return; }
      if (t.closest("[data-addex]")) { A().pickExercise({ title: "Add to today", onPick: addEntry }); return; }
      if (t.closest("[data-discard]")) {
        if (!armDiscard) { armDiscard = true; draw(); setTimeout(() => { armDiscard = false; if (pageOpen) draw(); }, 3500); return; }
        armDiscard = false;
        const keep = act();
        Object.keys(pacers).forEach(stopPacer); Timers.hide();
        S.commit((s) => { s.active = null; });
        close(); A().refreshVolume();
        toast("Workout discarded", () => { S.commit((s) => { s.active = keep; }); A().refreshVolume(); });
        return;
      }
      const ei = where(t);
      if (ei < 0) return;
      const en = act().entries[ei], ex = S.ex[en.ex];
      const d = t.closest("[data-done]");
      if (d) { const k = +d.dataset.done; setDone(ei, k, !en.sets[k].done); return; }
      const ty = t.closest("[data-type]");
      if (ty) { cycleType(ei, +ty.dataset.type); return; }
      const h = t.closest("[data-hold]");
      if (h) {
        const k = +h.dataset.hold, secs = +en.sets[k].secs || en.target.reps[1];
        Timers.timed({ secs, label: ex.name, sides: ex.unilateral ? 2 : 1, next: `${ex.name} · set ${k + 1} · ${secs}s${ex.unilateral ? " each side" : ""}`,
          meta: { uid: en.uid, k }, onDone: holdDone(en.uid, k) });
        return;
      }
      if (t.closest("[data-tempo]")) { en.tempo = !en.tempo; if (!en.tempo) stopPacer(en.uid); save(); draw(); return; }
      if (t.closest("[data-pace]")) {
        if (pacers[en.uid]) { stopPacer(en.uid); draw(); return; }
        draw();
        const el = $(sel("data-pacer", en.uid)), p = el && Timers.pacer(el, S.state.settings.tempo);
        if (!p) { toast("Set a tempo in Settings first"); return; }
        pacers[en.uid] = p;
        const b = el.querySelector("[data-pace]"); b.innerHTML = A().icon("pause"); b.setAttribute("aria-label", "Stop pacer");
        return;
      }
      if (t.closest("[data-plates]")) { plateSheet(ei); return; }
      if (t.closest("[data-warm]")) { addWarmups(ei); return; }
      if (t.closest("[data-cue]")) { cueSheet(en.ex); return; }
      if (t.closest("[data-wswap]")) { swapIn(ei); return; }
      if (t.closest("[data-wremove]")) { removeEntry(ei); return; }
      const info = t.closest("[data-info]");
      if (info) { A().openExInfo(info.dataset.info); return; }
      if (t.closest("[data-addset]")) {
        const l = [...en.sets].reverse().find((s) => typeOf(s) === "work") || en.sets[en.sets.length - 1];
        en.sets.push(blank(l ? l.w : "")); save(); draw(); return;
      }
      if (t.closest("[data-delset]")) {
        if (en.sets.length < 2) return;
        const gone = en.sets.pop(); save(); draw();
        if (gone.done) toast("Removed a logged set", () => { en.sets.push(gone); save(); draw(); });
      }
    });
    Dnd.bind(body, { handle: ".wgrip", row: ".wcard", onDrop(list, from, to) {
      const a = act(); if (!a) return;
      const [x] = a.entries.splice(from, 1); a.entries.splice(to, 0, x);
      fixSupersets(a.entries); save(); draw();
    } });
  }

  function boot() {
    if (!window.App || !Store.state) return setTimeout(boot, 50);
    bind();
    S.on(onStore);
    // the running timer is written into the workout, so a reload or the other device picks it up
    Timers.setPersist((t) => {
      const a = act();
      if (!a || JSON.stringify(a.timer || null) === JSON.stringify(t)) return;
      if (t) a.timer = t; else delete a.timer;
      S.commit(null, { quiet: true });
    });
  }
  boot();
  window.Workout = { start, open, close, get isOpen() { return pageOpen; } };
})();

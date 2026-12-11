/* Timers: the rest timer (periwinkle ring), the timed-exercise timer (gold 3-2-1 lead-in, then a coral ring; one-sided
   holds run left, a 5 s switch, then right), the tempo pacer (gold lowering / pause, mint lifting), and the small
   sounds, taps and notifications that go with them.
   Times come from the clock (Date.now), not from counting frames, so a backgrounded tab is never late; the running
   timer is handed to setPersist's callback on every change so a reload (or the other device) picks it up again. */
(() => {
  "use strict";
  const { $, esc, icon, haptic } = Kit;
  const R = 24, C = 2 * Math.PI * R;
  let prefs = () => ({ sound: true, haptics: true });
  let persist = () => {};
  const TITLE = document.title;

  // ---- sound: a soft sine blip, made on the spot (no files) --------------------------------------
  let ctx = null;
  const unlock = () => { try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === "suspended") ctx.resume(); } catch (e) { /* */ } };
  addEventListener("pointerdown", unlock, { once: false, passive: true });
  function beep(freq = 880, ms = 110, vol = 0.18, at = 0) {
    if (!prefs().sound || !ctx) return;
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + ms / 1000 + 0.02);
  }
  const buzz = (p) => { if (prefs().haptics) haptic(p); };
  const done = () => { beep(988, 140, 0.2); beep(1319, 220, 0.2, 0.16); buzz([70, 40, 90]); };

  // ---- the dock --------------------------------------------------------------------------------------
  let cur = null;          // { kind, end, total, secs, label, next, sides, side, meta, raf, to, onDone }
  /* what survives a reload: plain data, no callbacks */
  const snapshot = () => (cur ? { kind: cur.kind, end: cur.end, total: cur.total, secs: cur.secs || 0, next: cur.next || "", label: cur.label || "",
    side: cur.side || 0, ...(cur.meta || {}) } : null);
  const changed = () => persist(snapshot());
  function schedule() {
    clearTimeout(cur.to);
    cur.to = setTimeout(() => { if (cur && Date.now() >= cur.end) finish(); }, Math.max(0, cur.end - Date.now()) + 60);
  }
  const fmt = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  function draw() {
    const el = $("#timer");
    if (!cur) return;
    const now = Date.now(), left = (cur.end - now) / 1000;
    const p = cur.total > 0 ? Math.min(1, Math.max(0, left / cur.total)) : 0;
    const ring = el.querySelector(".tm-prog"), t = el.querySelector(".tm-t");
    if (ring) ring.style.strokeDashoffset = String(C * (1 - p));
    if (t) t.textContent = fmt(left);
    if (document.hidden) document.title = `${fmt(left)} · ${cur.kind === "rest" ? "Rest" : cur.label || "Hold"}`;
    if (cur.kind !== "rest" && cur.lastSec !== Math.ceil(left) && left > 0 && left <= 3) { beep(660, 80, 0.12); buzz(10); }
    cur.lastSec = Math.ceil(left);
    if (left <= 0) return finish();
    cur.raf = requestAnimationFrame(draw);
  }
  function render() {
    const el = $("#timer");
    const k = cur.kind;
    const tone = k === "rest" ? "c-blue" : k === "lead" ? "c-amber" : "c-red";
    const sideName = cur.sides === 2 ? (cur.side === 2 ? " · right side" : " · left side") : "";
    const title = k === "rest" ? "Rest" : k === "lead" ? (cur.side === 2 ? "Switch sides" : `Get ready${sideName}`) : esc(cur.label || "Hold") + sideName;
    el.className = `timer-dock ${tone} on${document.documentElement.classList.contains("wk-open") ? " in-wk" : ""}`;
    el.hidden = false;
    el.innerHTML = `
      <div class="tm-ring"><svg viewBox="0 0 56 56" aria-hidden="true"><circle class="tm-track" cx="28" cy="28" r="${R}"/>
        <circle class="tm-prog" cx="28" cy="28" r="${R}" style="stroke-dasharray:${C};stroke-dashoffset:0"/></svg><span class="tm-t mono">${fmt(cur.total)}</span></div>
      <div class="tm-body"><div class="tm-k">${title}</div><div class="tm-next">${esc(cur.next || "")}</div></div>
      ${k === "rest" ? `<button class="tm-btn" data-tm="-15" aria-label="15 seconds less">−15</button><button class="tm-btn" data-tm="15" aria-label="15 seconds more">+15</button>`
        : `<button class="tm-btn" data-tm="cancel" aria-label="Cancel - don't log this set">${icon("x")}</button>`}
      <button class="tm-btn tm-skip" data-tm="skip" aria-label="${k === "rest" ? "Skip rest" : "Stop and log the set"}">${k === "rest" ? icon("skip") : icon("check")}</button>`;
    el.querySelectorAll("[data-tm]").forEach((b) => { b.onclick = () => act(b.dataset.tm); });
    cancelAnimationFrame(cur.raf);
    cur.raf = requestAnimationFrame(draw);
    schedule();
    changed();
  }
  function act(a) {
    if (!cur) return;
    if (a === "cancel") return hide();          // an accidental start: nothing gets logged
    if (a === "skip") {
      if (cur.kind === "rest") return hide();
      if (cur.kind === "lead") { cur.end = Date.now(); return finish(); }      // skip the countdown, start holding
      const held = Math.round(cur.total - Math.max(0, (cur.end - Date.now()) / 1000));
      const cb = cur.onDone;
      hide();
      if (cb) cb(held);
      return;
    }
    // ±15 s: never past zero (that would ding late), and the ring's whole stays at least what's left
    const now = Date.now(), left = Math.max(0, cur.end - now) / 1000;
    const nl = Math.max(1, left + +a);
    cur.end = now + nl * 1000;
    cur.total = Math.max(nl, cur.total + +a);
    buzz(6);
    schedule();
    changed();
  }
  function finish() {
    if (!cur) return;
    const c = cur;
    cancelAnimationFrame(c.raf); clearTimeout(c.to);
    if (c.kind === "lead") {                     // 3-2-1 over: the hold itself starts
      beep(1046, 160, 0.2); buzz(30);
      cur = { ...c, kind: "timed", end: Date.now() + c.secs * 1000, total: c.secs, side: c.side || (c.sides === 2 ? 1 : 0) };
      render();
      return;
    }
    if (c.kind === "timed" && c.sides === 2 && c.side !== 2) {      // left side done: 5 s to switch, then the right
      beep(784, 120, 0.18); buzz([40, 30, 40]);
      cur = { ...c, kind: "lead", end: Date.now() + 5000, total: 5, side: 2 };
      render();
      return;
    }
    done();
    notify(c.kind === "rest" ? "Rest over" : `${c.label || "Hold"} done`, c.next || "");
    const el = $("#timer");
    el.classList.add("ding");
    const t = el.querySelector(".tm-t"); if (t) t.textContent = c.kind === "rest" ? "Go" : "Done";
    cur = null;
    changed();
    document.title = TITLE;
    if (c.onDone) c.onDone(c.total);
    clearTimeout(finish.t); finish.t = setTimeout(() => { if (!cur) hide(); }, 1600);
  }
  function hide() {
    if (cur) { cancelAnimationFrame(cur.raf); clearTimeout(cur.to); }
    cur = null;
    changed();
    document.title = TITLE;
    const el = $("#timer");
    el.classList.remove("on");
    clearTimeout(hide.t); hide.t = setTimeout(() => { if (!cur) { el.hidden = true; el.innerHTML = ""; el.className = "timer-dock"; } }, 380);
  }

  /* the first rest asks once for permission to notify (it runs inside the set-done tap, which browsers require) */
  function ask() {
    try {
      if (!("Notification" in window) || Notification.permission !== "default" || localStorage.getItem("wk.notif-asked")) return;
      localStorage.setItem("wk.notif-asked", "1");
      Notification.requestPermission().catch(() => {});
    } catch (e) { /* */ }
  }
  /* rest(seconds, nextLabel) - starts (or restarts) the rest countdown */
  function rest(secs, next, meta) {
    if (!secs || secs <= 0) return;
    ask();
    if (cur) { cancelAnimationFrame(cur.raf); clearTimeout(cur.to); }
    cur = { kind: "rest", end: Date.now() + secs * 1000, total: secs, next, meta };
    buzz(8);
    render();
  }
  /* timed({secs, label, next, sides, meta, onDone(heldSeconds)}) - gold 3-2-1, then the coral hold;
     sides: 2 runs the hold on the left, a 5 s switch, then the right */
  function timed({ secs, label, next, sides, meta, onDone }) {
    if (cur) { cancelAnimationFrame(cur.raf); clearTimeout(cur.to); }
    cur = { kind: "lead", end: Date.now() + 3000, total: 3, secs, label, sides: sides === 2 ? 2 : 1, side: sides === 2 ? 1 : 0,
      next: next || `${secs}s ${label || ""}`, meta, onDone };
    render();
  }
  /* resume(snapshot, onDone) - a timer that was running before a reload; one that ran out meanwhile just ends */
  /* back from the background with a rest that ran out while the page was frozen: end it now (sound + notice) */
  addEventListener("visibilitychange", () => { if (!document.hidden && cur && Date.now() >= cur.end) finish(); });
  function resume(t, onDone) {
    if (!t || !t.kind || cur) return;
    const { kind, end, total, secs, next, label, side, ...meta } = t;
    if (end <= Date.now() && kind === "rest") { persist(null); return; }
    cur = { kind, end, total, secs, next, label, side, sides: side ? 2 : 1, meta, onDone };
    render();
  }
  /* a notification when a timer ends - in the background and with the app open alike */
  function notify(title, body) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const opts = { body, tag: "atom-workout-timer", renotify: true, icon: "icon-192.png", silent: false };
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.ready.then((r) => r.showNotification(title, opts)).catch(() => {});
    else try { new Notification(title, opts); } catch (e) { /* */ }
  }
  addEventListener("visibilitychange", () => { if (!document.hidden) document.title = TITLE; });
  const running = () => cur && cur.kind;
  const refreshPlacement = () => { const el = $("#timer"); if (el && !el.hidden) el.classList.toggle("in-wk", document.documentElement.classList.contains("wk-open")); };

  // ---- tempo pacer ----------------------------------------------------------------------------------
  /* pacer(el, [lower, pause, lift, top]) - loops the phases on el (.pacer) until stopped */
  function pacer(el, tempo) {
    const phases = [["Lower", tempo[0], "ecc"], ["Pause", tempo[1], "pause"], ["Lift", tempo[2], "con"], ["Top", tempo[3], "top"]].filter((p) => p[1] > 0);
    if (!phases.length) return null;          // an all-zero tempo has nothing to pace
    el.dataset.live = "1";
    let i = 0, t0 = performance.now(), raf = 0, reps = 0, stopped = false;
    const bar = el.querySelector(".pc-fill"), lab = el.querySelector(".pc-label"), cnt = el.querySelector(".pc-reps");
    const step = (now) => {
      if (stopped) return;
      const [name, secs, cls] = phases[i];
      const p = Math.min(1, (now - t0) / (secs * 1000));
      el.dataset.phase = cls;
      lab.textContent = `${name} ${Math.max(1, Math.ceil(secs - (now - t0) / 1000))}s`;
      // lowering drains the bar, lifting fills it: the bar moves the way the weight does
      const fill = cls === "ecc" ? 1 - p : cls === "con" ? p : cls === "pause" ? 0 : 1;
      bar.style.transform = `scaleX(${fill})`;
      if (p >= 1) {
        i = (i + 1) % phases.length; t0 = now;
        if (i === 0) { reps++; cnt.textContent = `${reps}`; }
        const nx = phases[i][2];
        beep(nx === "con" ? 1046 : nx === "ecc" ? 523 : 784, 70, 0.1); buzz(nx === "con" ? 12 : 6);
      }
      raf = requestAnimationFrame(step);
    };
    beep(523, 70, 0.1);
    raf = requestAnimationFrame(step);
    return { get reps() { return reps; },
      stop() { stopped = true; cancelAnimationFrame(raf); delete el.dataset.live; el.dataset.phase = ""; bar.style.transform = "scaleX(0)"; lab.textContent = "Tempo"; } };
  }

  window.Timers = { rest, timed, resume, hide, running, pacer, beep, notify, refreshPlacement, fmt,
    setPrefs: (f) => { prefs = f; }, setPersist: (f) => { persist = f; }, get current() { return snapshot(); } };
})();

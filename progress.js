/* ATOM Workout - progress layer: weekly streak + flame tiers, XP, bursts, short chimes and the full-screen
   celebrations (workout complete, streak grew, flame evolved), drawn in the kit's Apple style. No data of its own:
   everything is read from the sessions the app already stores. Colours are the five accents only. */
(() => {
  "use strict";
  const HEX = { blue: "#8692D6", violet: "#9B86D6", amber: "#C8AE6E", teal: "#78B8A8", red: "#D46A6A" };
  const ALL5 = [HEX.red, HEX.teal, HEX.violet, HEX.amber, HEX.blue];
  const XP_PER = 10;


  const FLAME = (cls = "") => icon("flame", cls);
  const TROPHY = `<svg class="i trophy" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10v5a5 5 0 0 1-10 0zM7 5.5H4v1.5a3 3 0 0 0 3 3M17 5.5h3v1.5a3 3 0 0 1-3 3M12 13.5v3.5M8 20.5h8l-1-3.5H9z"/></svg>`;

  /* the flame evolves with the week streak */
  const TIERS = [[1, "Spark"], [2, "Flame"], [4, "Blaze"], [12, "Inferno"], [26, "Legend"]];
  const tier = (n) => TIERS.reduce((t, [min], i) => (n >= min ? i + 1 : t), 0);

  // ---- the numbers: a week counts when you hit your plan's sessions; XP is 10 per working set ----------------------
  const work = (s) => (s.type || "work") !== "warmup";
  const setsOf = (s) => s.entries.reduce((n, e) => n + e.sets.filter((x) => x.done && work(x)).length, 0);
  function goal(st) { const p = st.plan; return p && p.days && p.days.length ? p.days.length : 3; }
  function weeks(st) {
    const per = {};
    for (const s of st.sessions) if (setsOf(s)) { const w = Engine.weekStart(s.date); per[w] = (per[w] || 0) + 1; }
    return per;
  }
  /* weeks in a row that met the goal; this week counts once it's met, and until then the streak from last week
     still stands (at risk) */
  function streak(st, todayKey = Kit.dkey(new Date())) {
    const per = weeks(st), g = goal(st);
    let w = Engine.weekStart(todayKey), n = 0;
    const thisWeek = per[w] || 0, met = thisWeek >= g;
    if (met) n = 1;
    w = Engine.addDays(w, -7);
    while ((per[w] || 0) >= g) { n++; w = Engine.addDays(w, -7); }
    return { n, thisWeek, goal: g, met, risk: !met && n > 0 };
  }
  const xpTotal = (st) => st.sessions.reduce((n, s) => n + setsOf(s), 0) * XP_PER;
  const prTotal = (st) => st.sessions.reduce((n, s) => n + (s.prs || []).length, 0);

  // ---- sound: a few sine notes, only when the app's sound setting is on --------------------------------------------
  let ctx = null;
  function chime(notes, gap = 0.075) {
    try { if (window.Store && Store.state && Store.state.settings && Store.state.settings.sound === false) return; } catch (e) { /* */ }
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") ctx.resume();
      const t0 = ctx.currentTime + 0.01;
      notes.forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * gap;
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.24);
      });
    } catch (e) { /* no audio here */ }
  }
  const SND = { set: [523.25, 783.99], ex: [523.25, 659.25, 783.99, 1046.5], goal: [523.25, 659.25, 783.99, 1046.5, 1318.5] };
  const buzz = (p) => { try { if (Store.state.settings.haptics === false) return; } catch (e) { /* */ } Kit.haptic && Kit.haptic(p); };

  // ---- particles ----------------------------------------------------------------------------------------------
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  let layer = null;
  const host = () => {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement("div"); layer.id = "fx-layer"; layer.setAttribute("aria-hidden", "true");
    document.body.appendChild(layer); return layer;
  };
  const add = (cls, x, y) => { const n = document.createElement("i"); n.className = cls; n.style.left = x + "px"; n.style.top = y + "px"; host().appendChild(n); return n; };
  function burst(x, y, colors, n = 12, power = 1, ms = 620) {
    if (calm()) return;
    for (let i = 0; i < n; i++) {
      const c = colors[i % colors.length], a = (i / n) * Math.PI * 2 + Math.random() * 0.5, v = (70 + Math.random() * 70) * power;
      const vx = Math.cos(a) * v, vy = Math.sin(a) * v - 60 * power, spin = (Math.random() - 0.5) * 540;
      const p = add(`fx-p ${["pill", "spark", "dot"][i % 3]}`, x, y); p.style.background = c;
      const frames = [];
      for (let s = 0; s <= 6; s++) {
        const f = s / 6, drag = 1 - Math.pow(1 - f, 2.2);
        frames.push({ transform: `translate(${vx * drag}px, ${vy * drag + 140 * power * f * f}px) rotate(${spin * f}deg) scale(${1 - f * 0.55})`, opacity: f < 0.6 ? 1 : 1 - (f - 0.6) / 0.4 });
      }
      p.animate(frames, { duration: ms + Math.random() * 160, easing: "linear", fill: "forwards" }).onfinish = () => p.remove();
    }
  }
  function ring(x, y, color) {
    if (calm()) return;
    const r = add("fx-ring", x, y); r.style.borderColor = color;
    r.animate([{ transform: "translate(-50%,-50%) scale(.4)", opacity: 0.9 }, { transform: "translate(-50%,-50%) scale(2.1)", opacity: 0 }],
      { duration: 520, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" }).onfinish = () => r.remove();
  }
  function float(x, y, text, cls = "") {
    const f = add(`fx-xp ${cls}`, x, y); f.textContent = text;
    f.animate([{ transform: "translate(-50%,-50%) scale(.6)", opacity: 0 }, { transform: "translate(-50%,-50%) translateY(-14px) scale(1.08)", opacity: 1, offset: 0.25 },
      { transform: "translate(-50%,-50%) translateY(-28px)", opacity: 0 }], { duration: 1000, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }).onfinish = () => f.remove();
  }
  const centre = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };

  /* a set went in: burst + "+10 XP"; the exercise's last set: a ring and a bigger burst */
  function set(at, exDone) {
    const [x, y] = at;
    burst(x, y, [HEX.teal, HEX.amber, HEX.teal], exDone ? 18 : 11, exDone ? 1.3 : 1);
    ring(x, y, exDone ? HEX.amber : HEX.teal);
    float(x, y - 26, exDone ? "Exercise done" : `+${XP_PER} XP`, exDone ? "gold" : "");
    chime(exDone ? SND.ex : SND.set, 0.07);
    buzz(exDone ? [12, 40, 18] : [10, 30, 14]);
  }

  // ---- full-screen celebrations: queued, one at a time, CONTINUE moves on -------------------------------------------
  const q = [];
  function push(item) { q.push(item); if (q.length === 1) next(); }
  function next() {
    const item = q[0]; if (!item) return;
    if (typeof item === "function" && !item.screen) { q.shift(); item(); next(); return; }
    const el = document.createElement("div");
    el.className = "celebrate"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true");
    const opts = item(el) || {};
    if (opts.id) el.id = opts.id;
    el.insertAdjacentHTML("beforeend", `<div class="cel-foot"><button class="btn block accent" data-full-go>Continue</button></div>`);
    document.body.appendChild(el);
    const btn = el.querySelector("[data-full-go]");
    let gone = false;
    const key = (e) => { if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); close(); } };
    const close = () => {
      if (gone) return; gone = true; removeEventListener("keydown", key, true);
      el.classList.remove("on"); el.classList.add("off");
      setTimeout(() => { el.remove(); q.shift(); next(); }, calm() ? 0 : 260);
    };
    btn.onclick = close; addEventListener("keydown", key, true);
    requestAnimationFrame(() => { el.classList.add("on"); btn.focus({ preventScroll: true }); if (opts.play) opts.play(el); });
  }
  const screen = (fn) => { fn.screen = true; return fn; };
  function countUp(node, a, b, ms = 700, suffix = "") {
    if (!node) return;
    if (calm() || a === b) { node.textContent = b + suffix; return; }
    const t0 = performance.now();
    const tick = (now) => {
      const f = Math.min(1, (now - t0) / ms), v = Math.round(a + (b - a) * (1 - Math.pow(1 - f, 3)));
      if (node.textContent !== v + suffix) { node.textContent = v + suffix; node.animate([{ transform: "scale(1.12)" }, { transform: "none" }], { duration: 160, easing: "ease-out" }); }
      if (f < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const icon = (n, c) => (window.App ? App.icon(n, c) : Kit.icon(n, c));

  /* after Finish: trophy, three tiles counting up, the PRs */
  function complete({ sets, mins, prs, name }) {
    push(screen((el) => {
      el.innerHTML = `<div class="cel-body c-amber">
        <div class="cel-icon">${TROPHY}</div>
        <h2 class="cel-h">Workout complete</h2>
        <p class="cel-p">${Kit.esc(name || "Session")} is in the books.</p>
        <div class="stats three">
          <div class="stat c-amber"><div class="k">XP</div><div class="v"><b data-n="${sets * XP_PER}">0</b></div></div>
          <div class="stat c-teal"><div class="k">Time</div><div class="v"><b data-n="${mins}" data-s="m">0</b></div></div>
          <div class="stat c-violet"><div class="k">PRs</div><div class="v"><b data-n="${prs.length}">0</b></div></div>
        </div>
        ${prs.length ? `<div class="list cel-list">${prs.slice(0, 4).map((p) => `<div class="kv"><span>${Kit.esc(p.name)}</span><span class="badge c-teal">PR</span></div>`).join("")}${prs.length > 4 ? `<div class="kv faint">+${prs.length - 4} more</div>` : ""}</div>` : ""}
        </div>`;
      return {
        id: "cel-done",
        play: (e) => {
          const w = innerWidth, h = innerHeight;
          [[w * 0.15, h * 0.3], [w * 0.5, h * 0.2], [w * 0.85, h * 0.3]].forEach(([x, y], i) => setTimeout(() => burst(x, y, ALL5, 18, 1.5, 900), i * 110));
          chime(SND.goal, 0.09); buzz([14, 40, 14, 40, 24]);
          e.querySelectorAll(".stat b[data-n]").forEach((n, i) => setTimeout(() => countUp(n, 0, +n.dataset.n, 650, n.dataset.s || ""), 420 + i * 140));
        },
      };
    }));
  }
  /* the week streak grew: big flame, number rolls up, the last weeks fill in; crossing a tier evolves the flame */
  function streakUp(from, to, wk) {
    const t0 = tier(from), t1 = tier(to), evolved = t1 > t0 && t0 > 0;
    const cells = [];
    for (let i = 5; i >= 0; i--) cells.push({ lit: i < to, now: i === 0, label: i === 0 ? "This" : `-${i}` });
    push(screen((el) => {
      el.innerHTML = `<div class="cel-body c-red">
        <div class="cel-icon">${FLAME()}</div>
        <div class="cel-num"><b>${from}</b></div>
        <h2 class="cel-h">Week streak</h2>
        <p class="cel-p cel-evo ${evolved ? "pending" : ""}">${evolved ? `Your flame evolved into <b>${TIERS[t1 - 1][1]}</b>`
          : `${TIERS[t1 - 1][1]}${t1 < TIERS.length ? ` · ${TIERS[t1][0] - to} more week${TIERS[t1][0] - to === 1 ? "" : "s"} to <b>${TIERS[t1][1]}</b>` : ""}`}</p>
        <div class="days cel-days six">${cells.map((c) => `<div class="daypill ${c.lit ? "lit" : ""} ${c.now ? "today" : ""}"><span>${c.now ? "Now" : `${c.label}w`}</span><b>${c.lit ? FLAME() : "–"}</b></div>`).join("")}</div>
        <p class="cel-p small">${wk.thisWeek} of ${wk.goal} sessions this week - goal met.</p>
        </div>`;
      return {
        play: (e) => {
          const hero = e.querySelector(".cel-icon"), num = e.querySelector(".cel-num b");
          chime([392, 523.25, 659.25], 0.09); buzz([10, 30, 18]);
          setTimeout(() => { countUp(num, from, to, 420); const [x, y] = centre(num); burst(x, y, [HEX.red, HEX.red, "#FFFFFF"], 14, 1.1, 700); }, 650);
          if (evolved) setTimeout(() => {
            hero.classList.add("evolve");
            const [x, y] = centre(hero); ring(x, y, HEX.red); burst(x, y, [HEX.red, "#FFFFFF", HEX.amber], 22, 1.6, 900);
            chime([523.25, 783.99, 1046.5, 1318.5], 0.08); buzz([20, 40, 30]);
            e.querySelector(".cel-evo").classList.add("on");
          }, 1300);
        },
      };
    }));
  }
  const then = (fn) => push(fn);
  const busy = () => q.length > 0;

  window.Duo = { HEX, ALL5, XP_PER, FLAME, TROPHY, TIERS, tier, streak, xpTotal, prTotal, setsOf, goal, chime, burst, ring, float, centre, set, complete, streakUp, then, busy };
})();

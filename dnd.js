/* Drag to reorder. The row stays glued to the finger from where it was grabbed (1:1, no snapping to the
   centre), its neighbours glide out of the way, the edges rubber-band, the page scrolls when you hold near
   the top or bottom, and on release the row springs into its slot carrying the finger's velocity.
   From the keyboard, ArrowUp / ArrowDown on a focused handle moves its row one place. */
(() => {
  "use strict";
  const { spring, rubber, haptic } = Kit;
  let dragging = 0;

  /* bind(root, {handle, row, onDrop(listEl, fromIndex, toIndex)}) - delegated, survives re-renders */
  function bind(root, opts) {
    root.addEventListener("pointerdown", (e) => {
      const h = e.target.closest(opts.handle);
      if (!h || e.button > 0 || !root.contains(h)) return;
      const row = h.closest(opts.row), list = row && row.parentElement;
      if (!row || [...list.children].filter((r) => r.matches(opts.row)).length < 2) return;     // nothing to reorder
      e.preventDefault();
      start(e, h, row, list, opts);
    });
    root.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const h = e.target.closest(opts.handle), row = h && h.closest(opts.row), list = row && row.parentElement;
      if (!row || !root.contains(h)) return;
      const rows = [...list.children].filter((r) => r.matches(opts.row)), from = rows.indexOf(row), to = from + (e.key === "ArrowUp" ? -1 : 1);
      e.preventDefault();
      if (to < 0 || to >= rows.length) return;
      const id = row.dataset.id;
      haptic(4);
      opts.onDrop(list, from, to);
      // the list re-rendered: put focus back on the same row's handle
      requestAnimationFrame(() => { const r = id && root.querySelector(`${opts.row}[data-id="${CSS.escape(id)}"]`), nh = r && r.querySelector(opts.handle); if (nh) nh.focus(); });
    });
  }

  function start(e, handle, row, list, opts) {
    const rows = [...list.children].filter((r) => r.matches(opts.row));
    const from = rows.indexOf(row);
    const tops = rows.map((r) => r.offsetTop), hs = rows.map((r) => r.offsetHeight);
    const h = hs[from];
    const scroll0 = scrollY, y0 = e.clientY;
    let y = e.clientY, to = from, raf = 0, done = false, hist = [[e.timeStamp, e.clientY + scrollY]];
    handle.setPointerCapture(e.pointerId);
    dragging++;
    row.classList.add("dragging");
    list.classList.add("reordering");
    rows.forEach((r) => { if (r !== row) r.style.transition = "transform 320ms var(--spring-smooth)"; });
    haptic(6);

    const offset = () => (y - y0) + (scrollY - scroll0);
    const place = () => {
      let dy = offset();
      const min = -tops[from], max = tops[rows.length - 1] + hs[rows.length - 1] - tops[from] - h;
      if (dy < min) dy = min + rubber(dy - min, 200);          // past the list's ends: resist, don't stop dead
      if (dy > max) dy = max + rubber(dy - max, 200);
      row.style.transform = `translateY(${dy}px) scale(1.02)`;
      const centre = tops[from] + dy + h / 2;
      let t = 0;
      rows.forEach((r, i) => { if (i !== from && tops[i] + hs[i] / 2 < centre) t++; });
      if (t !== to) { to = t; haptic(4); }
      rows.forEach((r, i) => {
        if (i === from) return;
        let s = 0;
        if (from < to && i > from && i <= to) s = -h;
        if (from > to && i >= to && i < from) s = h;
        r.style.transform = s ? `translateY(${s}px)` : "";
      });
      return dy;
    };
    const tick = () => {          // hold near an edge of the screen: the page scrolls under the row
      if (done) return;
      const edge = 90, v = y < edge ? -(edge - y) / 6 : y > innerHeight - edge - 60 ? (y - (innerHeight - edge - 60)) / 6 : 0;
      if (v) { scrollBy(0, v); place(); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const move = (ev) => {
      y = ev.clientY;
      hist.push([ev.timeStamp, ev.clientY + scrollY]); if (hist.length > 6) hist.shift();
      place();
    };
    const up = (ev) => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      const [t0, p0] = hist[0], dt = (ev.timeStamp - t0) / 1000;
      const v = dt > 0 ? (ev.clientY + scrollY - p0) / dt : 0;
      const at = place();
      let target = 0;                                      // where the row's top lands, relative to where it started
      if (to > from) for (let i = from + 1; i <= to; i++) target += hs[i];
      if (to < from) for (let i = to; i < from; i++) target -= hs[i];
      spring({ from: at, to: target, velocity: v, response: 0.3, damping: 0.86,
        onUpdate: (x) => { row.style.transform = `translateY(${x}px) scale(${1 + 0.02 * Math.min(1, Math.abs(x - target) / 12)})`; },
        onDone: () => {
          rows.forEach((r) => { r.style.transform = ""; r.style.transition = ""; });
          row.classList.remove("dragging");
          list.classList.remove("reordering");
          dragging = Math.max(0, dragging - 1);
          // the list was redrawn under the finger (a sync arrived): drop nothing rather than the wrong row
          if (to !== from && row.isConnected && list.isConnected) { haptic(8); opts.onDrop(list, from, to); }
        } });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }

  window.Dnd = { bind, get dragging() { return dragging > 0; } };
})();

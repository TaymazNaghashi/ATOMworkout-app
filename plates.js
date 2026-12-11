/* Plates: what goes on each side of the bar, the nearest weights you can actually load, and a warm-up ramp up to
   a working weight - rounded to the plates (or dumbbell / pin steps) a gym really has.
     Plates.bars(units)                        -> [{id, name, w}]
     Plates.barFor(ex, units)                  -> the usual bar for an exercise (EZ, trap, sled / belt = 0)
     Plates.loads(ex)                          -> true when the plate calculator makes sense for it
     Plates.calc(target, bar, units, frac)     -> {perSide: [plate...], total, under, over}
     Plates.warmups(work, ex, units, have)     -> [{w, reps}] */
(() => {
  "use strict";
  const PLATES = { lb: [45, 35, 25, 10, 5, 2.5], kg: [25, 20, 15, 10, 5, 2.5, 1.25] };
  const FRACTIONAL = { lb: 1.25, kg: 0.5 };
  const BARS = {
    lb: [["olympic", "Olympic", 45], ["womens", "Women's", 35], ["ez", "EZ-bar", 25], ["trap", "Trap / safety bar", 55], ["none", "Sled / belt", 0]],
    kg: [["olympic", "Olympic", 20], ["womens", "Women's", 15], ["ez", "EZ-bar", 10], ["trap", "Trap / safety bar", 25], ["none", "Sled / belt", 0]],
  };
  const BAR_EQ = ["barbell", "ez_bar", "trap_bar", "safety_squat_bar", "cambered_bar", "swiss_bar", "landmine", "weight_plates", "dip_belt"];
  const r2 = (x) => Math.round(x * 100) / 100;

  const bars = (units) => BARS[units].map(([id, name, w]) => ({ id, name, w }));
  const flat = (ex) => ex.equipment.flat();
  const loads = (ex) => !ex.is_timed && !ex.assisted && flat(ex).some((a) => BAR_EQ.includes(a)) && !flat(ex).every((a) => a === "bodyweight");
  function barFor(ex, units) {
    const eq = ex.equipment, has = (a) => eq.some((alts) => alts.includes(a));
    const only = (a) => eq.some((alts) => alts.length === 1 && alts[0] === a);
    if (only("ez_bar")) return bars(units).find((b) => b.id === "ez");
    if (only("trap_bar") || only("safety_squat_bar")) return bars(units).find((b) => b.id === "trap");
    if (!has("barbell") && !has("swiss_bar") && !has("cambered_bar")) return bars(units).find((b) => b.id === "none");   // plate-loaded machine, dip belt
    return bars(units)[0];
  }
  const plateSet = (units, frac) => [...PLATES[units], ...(frac ? [FRACTIONAL[units]] : [])];

  /* greedy per side, heaviest first: exact for every standard plate set */
  function perSide(load, units, frac) {
    let left = r2(load / 2);
    const out = [];
    for (const p of plateSet(units, frac)) while (left >= p - 1e-9) { out.push(p); left = r2(left - p); }
    return { plates: out, rest: left };
  }
  function calc(target, bar, units, frac) {
    const t = Math.max(0, +target || 0), b = Math.max(0, +bar || 0);
    const { plates } = perSide(Math.max(0, t - b), units, frac);
    const under = r2(b + 2 * plates.reduce((n, p) => n + p, 0));
    const over = under < t - 1e-9 ? r2(under + 2 * Math.min(...plateSet(units, frac))) : under;
    return { perSide: plates, total: under, under, over, exact: Math.abs(under - t) < 1e-9 };
  }

  /* a ramp to the working weight: bar x10, ~50% x6, ~70% x3, ~85% x1 - steps that would repeat a weight, sit at or
     above the working weight, or come too close to it are dropped; light work gets a shorter ramp */
  function warmups(work, ex, units, have) {
    const w = +work || 0;
    if (w <= 0) return [];
    const frac = have.has("fractional_plates");
    let round, start;
    if (loads(ex)) {
      const bar = barFor(ex, units).w;
      round = (x) => calc(x, bar, units, frac).under;
      start = bar > 0 ? [{ w: bar, reps: 10 }] : [];
    } else {
      const step = units === "kg" ? 2.5 : 5;
      round = (x) => Math.floor(x / step) * step;
      start = [];
    }
    const steps = w <= (units === "kg" ? 40 : 95) ? [[0.6, 6]] : [[0.5, 6], [0.7, 3], [0.85, 1]];
    const out = [...start];
    for (const [pct, reps] of steps) {
      const x = round(w * pct);
      if (x <= 0 || x >= w * 0.95 || out.some((s) => s.w >= x)) continue;
      out.push({ w: x, reps });
    }
    return out.filter((s) => s.w < w);
  }

  window.Plates = { bars, barFor, loads, calc, warmups, plateSet };
})();

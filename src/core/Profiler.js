/**
 * Per-section CPU time of the frame update, for `?prof=1`.
 *
 * The frame governor reads the whole frame; this says which part of the
 * update a millisecond went to -- the twin models added to the field
 * (energy, localization, safety, perception, charging, routes) each run
 * every frame or on a schedule, and a headset's budget is a few
 * milliseconds. Rolling windows of the last `window` samples per section;
 * `report()` gives mean, p95 and max in ms and the share of frames it ran in.
 */
export class Profiler {
  constructor(window = 900) {
    this.window = window;
    this.samples = new Map();
    this.frames = 0;
  }

  time(name, fn) {
    const t0 = performance.now();
    const out = fn();
    const ms = performance.now() - t0;
    let s = this.samples.get(name);
    if (!s) this.samples.set(name, (s = []));
    s.push(ms);
    if (s.length > this.window) s.shift();
    return out;
  }

  tick() {
    this.frames++;
  }

  reset() {
    this.samples.clear();
    this.frames = 0;
  }

  report() {
    const out = {};
    for (const [name, s] of this.samples) {
      const sorted = [...s].sort((a, b) => a - b);
      const mean = s.reduce((a, b) => a + b, 0) / s.length;
      out[name] = {
        mean: Math.round(mean * 1000) / 1000,
        p95: Math.round(sorted[Math.floor(0.95 * (sorted.length - 1))] * 1000) / 1000,
        max: Math.round(sorted.at(-1) * 1000) / 1000,
        n: s.length,
      };
    }
    return out;
  }
}

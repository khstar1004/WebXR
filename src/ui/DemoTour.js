/**
 * A presentation walk-through of the 양평 twin: weather, season and hour,
 * the twin's analysis layers, the EW drill and lost comms, moving actors and
 * proximity, at night -- one after another, captioned, then everything put
 * back the way it was.
 *
 *   ?demo=1            start once the field has loaded
 *   AAF.demo.start()   from the console; AAF.demo.stop() to end early
 *
 * Driven by `update(dt)` from the frame loop rather than timers, so a test
 * can run the whole tour in a few hundred ticks. Camera moves are desktop
 * only: in a headset the visitor's head is theirs, and the tour changes the
 * world around them instead.
 */

export const DEMO_SCENES = [
  {
    id: 'morning',
    ko: '양평 훈련장 · 가을 아침',
    en: 'DIGITAL TWIN · NGII DEM 513² + ORTHOPHOTO · OCT 07:30',
    seconds: 9,
    clock: { date: '2026-10-15', minute: 450 },
    weather: 'clear',
    view: { bay: 1, back: 6, pitch: -0.12 },
  },
  {
    id: 'mobility',
    ko: '기동성 분석 · 차륜형 UGV',
    en: 'TWIN MOBILITY MODEL · GO / SLOW-GO / NO-GO',
    seconds: 9,
    clock: { date: '2026-10-15', minute: 690 },
    weather: 'clear',
    layer: 'mob:UGV',
    // Bay 06 is on the range slope: SLOW-GO ground in view, nothing in front.
    view: { bay: 6, back: 8, pitch: -0.4 },
  },
  {
    id: 'comms',
    ko: '중계소 통신 커버리지',
    en: 'DEYGOUT DIFFRACTION + P.833 FOLIAGE · RELAY LINK',
    seconds: 9,
    weather: 'clear',
    layer: 'comms',
    view: { bay: 3, back: 8, pitch: -0.4 },
  },
  {
    id: 'rain',
    ko: '우천 · 비포장 진흙화',
    en: 'RAIN · SURFACE TO MUD · UGV MOBILITY RECOMPUTED',
    seconds: 9,
    weather: 'rain',
    layer: 'mob:UGV',
    view: { bay: 6, back: 8, pitch: -0.4 },
  },
  {
    id: 'snow',
    ko: '1월 적설 · 순찰 사족로봇',
    en: 'JAN SNOW · COVER BY TEMPERATURE · PATROL ROBOT',
    seconds: 10,
    clock: { date: '2026-01-15', minute: 720 },
    weather: 'snow',
    view: { follow: 'quadruped', back: 4, pitch: -0.2 },
  },
  {
    id: 'ew',
    ko: '전자전 훈련 · 집중 방해 → 통신 두절',
    en: 'EW BARRAGE · NOISE RISE · LOST-COMMS CONTINGENCY',
    seconds: 12,
    clock: { date: '2026-10-15', minute: 690 },
    weather: 'clear',
    ew: 2,
    layer: 'ew',
    view: { bay: 3, back: 2, pitch: -0.3 },
  },
  {
    id: 'proximity',
    ko: '근접 안전 · 지원 차량',
    en: 'CLEARANCE + TIME-TO-COLLISION · ACTOR DECONFLICTION',
    seconds: 9,
    weather: 'clear',
    ew: 0,
    view: { follow: 'vehicle', ahead: 14, pitch: -0.08 },
  },
  {
    id: 'night',
    ko: '1월 야간 · 열영상 전환 조건',
    en: 'JAN 22:00 · EO NO-GO · LWIR CHANNEL IN SYNTHETIC DATA',
    seconds: 9,
    clock: { date: '2026-01-15', minute: 1320 },
    weather: 'clear',
    view: { bay: 2, back: 6, pitch: -0.1 },
  },
];

export class DemoTour {
  /**
   * @param {object} o
   * @param {object} o.terrain TerrainSite
   * @param {object} o.engine
   * @param {object} [o.desktop] DesktopControls (camera moves; skipped in XR)
   * @param {object} [o.factory] stations
   * @param {() => object|null} [o.actors]
   * @param {(ko:string, en:string) => void} [o.caption]
   * @param {(name:string, data:object) => void} [o.event]
   */
  constructor({ terrain, engine, desktop = null, factory = null, actors = () => null, caption = () => {}, event = () => {}, scenes = DEMO_SCENES }) {
    Object.assign(this, { terrain, engine, desktop, factory, actors, caption, event, scenes });
    this.active = false;
    this.index = -1;
    this.t = 0;
    this.visited = [];
  }

  start() {
    const T = this.terrain;
    // What to put back afterwards.
    this._restore = { preset: T.weather.preset, clock: { ...T.clock }, layer: T.layer?.id ?? null, ew: T.ewLevel };
    this.active = true;
    this.index = -1;
    this.visited = [];
    this.event('demo_start', { scenes: this.scenes.length });
    this._next();
    return true;
  }

  stop(reason = 'stopped') {
    if (!this.active) return false;
    const T = this.terrain;
    const r = this._restore;
    this.active = false;
    T.setJammer(r.ew);
    T.setClock({ date: r.clock.date, minute: r.clock.minute }, { source: 'demo' });
    T.setConditions(r.preset, { source: 'demo', reason: 'demo:restore' });
    T.setLayer(r.layer);
    this.event('demo_end', { reason, visited: this.visited.length });
    this.caption('시연 종료', `TOUR ${reason.toUpperCase()} · ${this.visited.length} SCENES`);
    return true;
  }

  _next() {
    this.index++;
    if (this.index >= this.scenes.length) {
      this.stop('complete');
      return;
    }
    this.t = 0;
    this._apply(this.scenes[this.index]);
  }

  _apply(sc) {
    const T = this.terrain;
    if (sc.clock) T.setClock(sc.clock, { source: 'demo' });
    if (sc.weather) T.setConditions(sc.weather, { source: 'demo', reason: `demo:${sc.id}` });
    if (sc.ew !== undefined) T.setJammer(sc.ew, { source: 'demo' });
    T.setLayer(sc.layer ?? null);
    this._view(sc.view);
    this.visited.push(sc.id);
    this.caption(`${this.index + 1}/${this.scenes.length} · ${sc.ko}`, sc.en);
    this.event('demo_scene', { id: sc.id, index: this.index });
  }

  /** Put the desktop camera where the scene wants it (no-op in a headset). */
  _view(v) {
    if (!v || !this.desktop || this.engine.mode === 'xr') return;
    let x;
    let z;
    let lx;
    let lz;
    if (v.bay) {
      const st = this.factory?.stations?.[v.bay - 1];
      if (!st) return;
      const sp = st.standPoint;
      const p = st.position;
      const dx = sp.x - p.x;
      const dz = sp.z - p.z;
      const len = Math.hypot(dx, dz) || 1;
      x = sp.x + (dx / len) * (v.back ?? 2);
      z = sp.z + (dz / len) * (v.back ?? 2);
      lx = p.x;
      lz = p.z;
    } else if (v.follow) {
      const a = this.actors?.()?.actors.find((k) => k.kind === v.follow);
      if (!a) return;
      const fx = Math.sin(a.yaw);
      const fz = Math.cos(a.yaw);
      if (v.ahead) {
        // In its path, looking back at it.
        x = a.x + fx * v.ahead;
        z = a.z + fz * v.ahead;
      } else {
        x = a.x - fx * (v.back ?? 6) + fz * 2;
        z = a.z - fz * (v.back ?? 6) - fx * 2;
      }
      lx = a.x;
      lz = a.z;
    } else return;
    this.desktop.teleport(x, z, lx, lz);
    if (v.pitch !== undefined) this.desktop.pitch = v.pitch;
  }

  update(dt) {
    if (!this.active) return;
    this.t += dt;
    // A followed actor keeps moving (and an out-and-back one turns round):
    // stay where the scene put the camera, and keep it on the actor.
    const v = this.scenes[this.index]?.view;
    if (v?.follow && this.desktop && this.engine.mode !== 'xr') {
      const a = this.actors?.()?.actors.find((k) => k.kind === v.follow);
      if (a) {
        const r = this.engine.rig.position;
        this.desktop.teleport(r.x, r.z, a.x, a.z);
        if (v.pitch !== undefined) this.desktop.pitch = v.pitch;
      }
    }
    if (this.t >= this.scenes[this.index].seconds) this._next();
  }
}

import * as THREE from 'three';

/**
 * Frame budget management for standalone headsets.
 *
 * The desktop preview runs one eye at whatever rate the monitor asks for, and
 * the worst viewpoint in this building measured 9.4 ms. A Quest 2 has to draw
 * *two* eyes inside 13.9 ms at 72 Hz, on a mobile GPU. Nothing about the scene
 * as tuned for the monitor fits that, so the headset gets its own profile.
 *
 * Three levers, in the order Meta's own guidance recommends reaching for them:
 *
 *   1. framebuffer scale   the cheapest real win; resolution is quadratic
 *   2. foveation           free pixels in the periphery, nearly invisible
 *   3. what we draw        shadows, antialiasing, how far bays keep their props
 *
 * The profile is applied on entering XR and undone on leaving, so the monitor
 * preview keeps its quality -- the same build serves both, and the exhibition
 * machine is not going to be reconfigured between visitors.
 *
 * ## Why the device is guessed rather than asked
 *
 * WebXR exposes no model string. The user agent does name the headset on Meta
 * browsers, which is enough to separate a Quest 2 from a Quest 3 (roughly twice
 * the GPU), and any *mobile* browser left unrecognised is treated as the weaker
 * device: being conservative costs some sharpness, being optimistic costs the
 * frame rate, and a dropped frame in VR is the one failure a visitor feels in
 * their body. A desktop browser is the exception -- a headset tethered to a PC
 * is drawn by the PC, and that GPU already runs the full scene for the monitor.
 */

/**
 * @typedef {object} Profile
 * @property {string} name
 * @property {number} scale      XR framebuffer scale; resolution cost is quadratic
 * @property {number} foveation  0 none .. 1 strongest
 * @property {boolean} shadows   draw the key light's shadow map at all
 * @property {number} shadowMap  map edge in texels while this profile is in force
 * @property {'soft'|'pcf'} shadowFilter  PCFSoft is ~3x the taps of plain PCF
 * @property {number} detail     metres within which bays keep their small props
 */

/** @type {Record<string, Profile>} */
export const PROFILES = {
  quest2: {
    name: 'Quest 2',
    scale: 0.8,
    foveation: 1.0,
    shadows: false,
    shadowMap: 1024,
    shadowFilter: 'pcf',
    detail: 4.0,
    // Console windows are 2D canvases uploaded as textures. The annotation
    // bench is 1400 px wide and repaints while its ghost replays; at full
    // size that upload alone was a frame's worth of a mobile GPU.
    panelPx: 0.5,
  },
  quest3: {
    name: 'Quest 3',
    scale: 1.0,
    foveation: 0.7,
    shadows: true,
    // The monitor build tunes the key light to 2048 PCFSoft. Soft PCF is the
    // filter that made desktop shadows read as real, and it is also the one
    // whose cost is all texture taps -- the exact resource a tile-based mobile
    // GPU has least of. Half the map and plain PCF is the version of the same
    // shadow that fits, and because the box follows the operator the texels
    // still land where they are looked at.
    shadowMap: 1024,
    shadowFilter: 'pcf',
    detail: 5.6,
    panelPx: 0.65,
  },
  desktop: {
    name: 'desktop',
    scale: 1,
    foveation: 0,
    shadows: true,
    shadowMap: 2048,
    shadowFilter: 'soft',
    detail: 5.6,
    panelPx: 1,
  },
};

/** Best guess at the headset from the user agent. */
export function detectHeadset(ua = navigator.userAgent) {
  if (/Quest 3|Quest Pro/i.test(ua)) return 'quest3';
  if (/Quest/i.test(ua)) return 'quest2';
  // OculusBrowser without a model, or any other standalone: assume the weaker.
  if (/OculusBrowser|Pico|Wolvic|Android|Mobile/i.test(ua)) return 'quest2';
  // Nothing mobile about it at all: a PC browser driving a tethered headset
  // (Link, SteamVR, Virtual Desktop). The frame is drawn on the PC's GPU, the
  // same one the monitor preview already runs on, so cutting it to the mobile
  // profile only throws away sharpness and shadows for nothing.
  return 'desktop';
}

export class QuestProfile {
  /**
   * @param {import('./Engine.js').Engine} engine
   * @param {(p: Profile) => void} [onApply] called with the profile in force
   */
  constructor(engine, onApply) {
    this.engine = engine;
    this.onApply = onApply;
    this.active = PROFILES.desktop;
    this._saved = null;

    // ---- the governor ---------------------------------------------------
    // The profile is a guess from the user agent. The frame time is a fact.
    // Whatever the guess, if frames are being missed the visitor feels it in
    // their body, so `tick()` watches the measured frame time and steps the
    // scene down a level at a time until it fits -- foveation first, then the
    // prop distance, then the shadow map -- and back up when there is room.
    /** 0 = the profile as chosen; each level above trades one more thing. */
    this.level = 0;
    this.maxLevel = 2;
    /** Frame budget in seconds; set from the session's refresh rate. */
    this.budget = 1 / 72;
    /** @type {((level: number, label: string) => void) | null} */
    this.onLevel = null;
    this._win = []; // recent frame times
    this._winSum = 0;
    this._over = 0; // seconds spent over budget
    this._under = 0; // seconds spent comfortably under
    this._cool = 0; // seconds until the next change is allowed
    this._sinceUp = Infinity; // seconds since the last step up

    // A query override for tuning on the exhibition machine without a rebuild:
    // `?vr=quest3` to force the richer profile, `?vr=desktop` to disable the
    // cuts entirely and see what the headset actually does with the full scene.
    const q = new URLSearchParams(location.search).get('vr');
    this.forced = q && PROFILES[q] ? q : null;

    // Framebuffer scale is the one lever that cannot wait for `modechange`.
    // That event fires from `sessionstart`, and by then three's WebXRManager
    // refuses the change outright -- it warns "Cannot change framebuffer scale
    // while presenting" and keeps the old value. So the headset drew both eyes
    // at full resolution no matter which profile was chosen, which is the
    // cheapest lever we have and the first one to lose. It is also the one
    // lever that needs no session to set: the device guess is off the user
    // agent, which is readable the moment this module runs.
    //
    // Foveation and shadows stay in `enter()`; those do take effect mid-session.
    const key = this.forced || detectHeadset();
    const p = PROFILES[key] || PROFILES.quest2;
    engine.renderer.xr.setFramebufferScaleFactor?.(p.scale);

    engine.on('modechange', (m) => (m === 'xr' ? this.enter() : this.leave()));
  }

  enter() {
    const key = this.forced || detectHeadset();
    const p = PROFILES[key] || PROFILES.quest2;
    const r = this.engine.renderer;

    this._saved = {
      shadows: r.shadowMap.enabled,
      shadowFilter: r.shadowMap.type === THREE.PCFSoftShadowMap ? 'soft' : 'pcf',
      shadowMap: this._shadowMapSize(),
      foveation: r.xr.getFoveation?.() ?? 0,
      pixelRatio: r.getPixelRatio(),
    };

    // Scale was set in the constructor; repeating it here would only earn the
    // "while presenting" warning. Foveation does apply mid-session.
    r.xr.setFoveation?.(p.foveation);
    // Shadows are the largest single item after the office geometry itself --
    // measured at 3.0 ms of a 7.9 ms desktop frame, and that is one eye.
    this._setShadows(p.shadows, p.shadowFilter, p.shadowMap);
    this.active = p;
    this.level = 0;
    this._resetGovernor();
    const rate = r.xr.getSession?.()?.frameRate;
    if (rate) this.budget = 1 / rate;
    this.onApply?.(p);
    console.info(
      `[xr] ${p.name}: scale ${p.scale}, foveation ${p.foveation}, ` +
      `shadows ${p.shadows ? 'on' : 'off'}, detail ${p.detail} m, ` +
      `budget ${(this.budget * 1000).toFixed(1)} ms`,
    );
    return p;
  }

  /* ---- governor ------------------------------------------------------ */

  _resetGovernor() {
    this._win.length = 0;
    this._winSum = 0;
    this._over = 0;
    this._under = 0;
    this._cool = 2; // let the session settle before judging it
    this._sinceUp = Infinity;
    this._lockedDown = false;
  }

  /** The profile as it stands with the current level applied. */
  get effective() {
    const p = this.active;
    if (this.level <= 0) return p;
    return {
      ...p,
      foveation: 1.0,
      detail: Math.max(2.5, p.detail - 1.2),
      shadows: this.level >= 2 ? false : p.shadows,
    };
  }

  /**
   * Feed every frame's `dt` while in XR. Steps the level when the last
   * half-second of frames says the scene does not fit the budget, and steps it
   * back after a long enough stretch of headroom -- with enough hysteresis
   * that it does not saw between the two.
   */
  tick(dt) {
    if (this.engine.mode !== 'xr' || !(dt > 0)) return;
    this._cool = Math.max(0, this._cool - dt);
    this._sinceUp += dt;

    this._win.push(dt);
    this._winSum += dt;
    while (this._winSum > 0.5 && this._win.length > 1) this._winSum -= this._win.shift();
    if (this._win.length < 8) return;
    const avg = this._winSum / this._win.length;

    // 12 % over is a frame missed every eight -- the point where reprojection
    // becomes visible as judder. 80 % under is the same margin the other way.
    if (avg > this.budget * 1.12) {
      this._over += dt;
      this._under = 0;
    } else if (avg < this.budget * 0.8) {
      this._under += dt;
      this._over = 0;
    } else {
      this._over = 0;
      this._under = 0;
    }
    if (this._cool > 0) return;

    if (this._over > 1.0 && this.level < this.maxLevel) {
      // Stepping down right after stepping up means the step up was wrong:
      // stay down for good rather than oscillate on the boundary.
      if (this._sinceUp < 12) this._lockedDown = true;
      this._setLevel(this.level + 1);
    } else if (this._under > 8 && this.level > 0 && !this._lockedDown) {
      this._setLevel(this.level - 1);
      this._sinceUp = 0;
    }
  }

  _setLevel(level) {
    this.level = Math.max(0, Math.min(this.maxLevel, level));
    this._over = 0;
    this._under = 0;
    this._cool = 3;
    const e = this.effective;
    const r = this.engine.renderer;
    r.xr.setFoveation?.(e.foveation);
    this._setShadows(e.shadows, e.shadowFilter, e.shadowMap);
    this.onApply?.(e);
    const label = ['기본', '주변부 축소 · 근거리 프롭', '그림자 끔'][this.level] || String(this.level);
    console.info(`[xr] governor -> level ${this.level} (${label})`);
    this.onLevel?.(this.level, label);
  }

  /** Edge length of the first shadow-casting light's map, or 0 if none. */
  _shadowMapSize() {
    let size = 0;
    this.engine.scene.traverse((o) => {
      if (!size && o.isLight && o.castShadow && o.shadow) size = o.shadow.mapSize.x;
    });
    return size;
  }

  /**
   * Apply a shadow setting: on/off, filter, map size.
   *
   * Flipping `shadowMap.enabled` or `.type` alone is not enough: the shaders
   * already compiled carry the old setting baked in, so half the hall keeps
   * sampling a shadow map that is no longer being drawn and the rest does
   * not -- which reads in the headset as surfaces flashing against each other
   * rather than as "shadows turned off". Three requires the materials be
   * marked stale. A map resize likewise only takes once the old render target
   * is thrown away; three reallocates on the next shadow pass.
   */
  _setShadows(on, filter = 'soft', size = 0) {
    const r = this.engine.renderer;
    // Since three r185 'soft' draws as PCF: three replaces PCFSoft with PCF on
    // the next shadow pass, so setting it only cost every material a second
    // recompile on entering the headset. Both filters set PCF.
    void filter;
    const type = THREE.PCFShadowMap;
    let recompile = false;
    if (r.shadowMap.enabled !== on) {
      r.shadowMap.enabled = on;
      recompile = true;
    }
    if (r.shadowMap.type !== type) {
      r.shadowMap.type = type;
      recompile = true;
    }
    if (size) {
      this.engine.scene.traverse((o) => {
        if (!o.isLight || !o.castShadow || !o.shadow) return;
        if (o.shadow.mapSize.x === size) return;
        o.shadow.mapSize.set(size, size);
        o.shadow.map?.dispose();
        o.shadow.map = null;
      });
    }
    if (recompile) {
      this.engine.scene.traverse((o) => {
        if (!o.material) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (m) m.needsUpdate = true;
        }
      });
    }
    r.shadowMap.needsUpdate = true;
  }

  leave() {
    if (!this._saved) return;
    this._setShadows(this._saved.shadows, this._saved.shadowFilter, this._saved.shadowMap);
    this.level = 0;
    this._lockedDown = false;
    this.active = PROFILES.desktop;
    this.onApply?.(this.active);
    this._saved = null;
  }
}

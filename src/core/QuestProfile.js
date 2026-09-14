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
 * the GPU), and anything unrecognised is treated as the weaker device: being
 * conservative costs some sharpness, being optimistic costs the frame rate,
 * and a dropped frame in VR is the one failure a visitor feels in their body.
 */

/** @typedef {{name: string, scale: number, foveation: number, shadows: boolean, msaa: boolean, detail: number}} Profile */

/** @type {Record<string, Profile>} */
export const PROFILES = {
  quest2: {
    name: 'Quest 2',
    scale: 0.8,
    foveation: 1.0,
    shadows: false,
    msaa: false,
    detail: 4.0,
  },
  quest3: {
    name: 'Quest 3',
    scale: 1.0,
    foveation: 0.7,
    shadows: true,
    msaa: false,
    detail: 5.6,
  },
  desktop: {
    name: 'desktop',
    scale: 1,
    foveation: 0,
    shadows: true,
    msaa: true,
    detail: 5.6,
  },
};

/** Best guess at the headset from the user agent. */
export function detectHeadset(ua = navigator.userAgent) {
  if (/Quest 3|Quest Pro/i.test(ua)) return 'quest3';
  if (/Quest/i.test(ua)) return 'quest2';
  // OculusBrowser without a model, or any other standalone: assume the weaker.
  if (/OculusBrowser|Pico|Wolvic/i.test(ua)) return 'quest2';
  return 'quest2';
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

    // A query override for tuning on the exhibition machine without a rebuild:
    // `?vr=quest3` to force the richer profile, `?vr=desktop` to disable the
    // cuts entirely and see what the headset actually does with the full scene.
    const q = new URLSearchParams(location.search).get('vr');
    this.forced = q && PROFILES[q] ? q : null;

    engine.on('modechange', (m) => (m === 'xr' ? this.enter() : this.leave()));
  }

  enter() {
    const key = this.forced || detectHeadset();
    const p = PROFILES[key] || PROFILES.quest2;
    const r = this.engine.renderer;

    this._saved = {
      shadows: r.shadowMap.enabled,
      foveation: r.xr.getFoveation?.() ?? 0,
      pixelRatio: r.getPixelRatio(),
    };

    r.xr.setFramebufferScaleFactor?.(p.scale);
    r.xr.setFoveation?.(p.foveation);
    // Shadows are the largest single item after the office geometry itself --
    // measured at 3.0 ms of a 7.9 ms desktop frame, and that is one eye.
    r.shadowMap.enabled = p.shadows;
    this.active = p;
    this.onApply?.(p);
    console.info(
      `[xr] ${p.name}: scale ${p.scale}, foveation ${p.foveation}, ` +
      `shadows ${p.shadows ? 'on' : 'off'}, detail ${p.detail} m`,
    );
    return p;
  }

  leave() {
    if (!this._saved) return;
    const r = this.engine.renderer;
    r.shadowMap.enabled = this._saved.shadows;
    this.active = PROFILES.desktop;
    this.onApply?.(this.active);
    this._saved = null;
  }
}

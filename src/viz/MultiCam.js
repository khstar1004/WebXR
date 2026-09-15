import * as THREE from 'three';

/**
 * The robot's own camera rig.
 *
 * A teleoperation record is not one video, it is a bundle of synchronised
 * streams -- head RGB, head depth, a wrist camera per hand, and a third-person
 * witness view -- and that bundle is the thing an imitation-learning pipeline
 * actually trains on. Rendering them for real, off the same scene the operator
 * is standing in, is what makes the collection console read as a rig instead of
 * a mock-up: the crate you just lifted moves in all five feeds at once.
 *
 * Cost is controlled by round-robin: one feed is redrawn per tick at a low
 * resolution, so five streams cost one extra scene pass every ~1/8 s, and none
 * at all while the panel showing them is closed.
 */

const DEPTH_NEAR = 0.25;
const DEPTH_FAR = 6.0;

/** Depth as a turbo-ish ramp, which is how every RGB-D viewer draws it. */
const depthMaterial = new THREE.ShaderMaterial({
  uniforms: {
    near: { value: DEPTH_NEAR },
    far: { value: DEPTH_FAR },
  },
  vertexShader: /* glsl */ `
    #include <common>
    #include <skinning_pars_vertex>
    varying float vDepth;
    void main() {
      #include <skinbase_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      #include <project_vertex>
      vDepth = -mvPosition.z;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform float near;
    uniform float far;
    varying float vDepth;
    vec3 ramp(float t) {
      vec3 c0 = vec3(0.18, 0.05, 0.45);
      vec3 c1 = vec3(0.05, 0.45, 0.95);
      vec3 c2 = vec3(0.10, 0.90, 0.65);
      vec3 c3 = vec3(0.95, 0.85, 0.20);
      vec3 c4 = vec3(0.95, 0.22, 0.18);
      if (t < 0.25) return mix(c0, c1, t / 0.25);
      if (t < 0.5)  return mix(c1, c2, (t - 0.25) / 0.25);
      if (t < 0.75) return mix(c2, c3, (t - 0.5) / 0.25);
      return mix(c3, c4, (t - 0.75) / 0.25);
    }
    void main() {
      float t = clamp((vDepth - near) / (far - near), 0.0, 1.0);
      gl_FragColor = vec4(ramp(1.0 - t), 1.0);
    }
  `,
});

export class MultiCam {
  /**
   * @param {import('../core/Engine.js').Engine} engine
   * @param {import('../core/Hands.js').HandSystem} hands
   * @param {object} [opts]  {hide: Object3D[] kept out of every feed}
   */
  constructor(engine, hands, opts = {}) {
    this.engine = engine;
    this.hands = hands;
    this.hide = opts.hide || [];
    this.enabled = false;
    this.rate = opts.rate ?? 1 / 8;
    // In a headset every extra scene pass lands on a frame that already has
    // two eyes in it, and at 1/8 s that was a visible hitch nine times a
    // second. The feeds are a console readout, not the picture the visitor is
    // standing in; three a second is plenty for them and leaves the frame.
    this.xrRate = opts.xrRate ?? 1 / 3;
    this._acc = 0;
    this._i = 0;
    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._target = new THREE.Vector3();

    const [w, h] = opts.size || [256, 160];
    const mk = (name, label, kind, pose) => {
      const rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
      });
      rt.texture.colorSpace = THREE.SRGBColorSpace;
      const cam = new THREE.PerspectiveCamera(kind === 'wrist' ? 78 : 62, w / h, 0.04, 60);
      return { name, label, kind, pose, rt, cam, fresh: false };
    };

    this.feeds = [
      mk('head_rgb', '헤드 RGB', 'head', (c) => this._head(c)),
      mk('head_depth', '헤드 Depth', 'depth', (c) => this._head(c)),
      mk('left_rgb', '왼손목 RGB', 'wrist', (c) => this._wrist(c, 'left')),
      mk('right_rgb', '오른손목 RGB', 'wrist', (c) => this._wrist(c, 'right')),
      mk('third_rgb', '3인칭 뷰', 'third', (c) => this._third(c)),
    ];
    this.byName = Object.fromEntries(this.feeds.map((f) => [f.name, f]));
  }

  /* ---- camera poses --------------------------------------------------- */

  _head(cam) {
    this.engine.camera.updateWorldMatrix(true, false);
    this.engine.camera.getWorldPosition(cam.position);
    this.engine.camera.getWorldQuaternion(cam.quaternion);
  }

  _wrist(cam, side) {
    const h =
      this.engine.mode === 'xr'
        ? this.hands.xrHands.find((x) => x.id === side && x.active)
        : this.hands.desktopHand;
    if (!h?.active) return false;
    cam.position.copy(h.position);
    cam.quaternion.copy(h.quaternion);
    // A wrist camera looks down the back of the hand at what it is holding,
    // not straight out along the forearm.
    cam.rotateX(-0.9);
    cam.translateZ(0.06);
    return true;
  }

  _third(cam) {
    const head = this.engine.headPosition(this._target);
    this.engine.camera.getWorldQuaternion(this._q);
    this._v.set(0, 0, 1).applyQuaternion(this._q).setY(0).normalize();
    cam.position.copy(head).addScaledVector(this._v, 2.1);
    cam.position.y = head.y + 0.85;
    cam.lookAt(head.x, head.y - 0.25, head.z);
  }

  /* ---- rendering ------------------------------------------------------ */

  update(dt) {
    if (!this.enabled) return;
    this._acc += dt;
    if (this._acc < (this.engine.mode === 'xr' ? this.xrRate : this.rate)) return;
    this._acc = 0;
    const feed = this.feeds[this._i % this.feeds.length];
    this._i++;
    this._render(feed);
  }

  _render(feed) {
    if (feed.pose(feed.cam) === false) return;
    const r = this.engine.renderer;
    const scene = this.engine.scene;

    // WebXR owns `render()` while a session is live, so it has to be switched
    // off for the duration of an off-screen pass or the headset's own camera
    // is used and the target comes back as one eye of the main view.
    const xrWas = r.xr.enabled;
    r.xr.enabled = false;
    const hidden = this.hide.filter((o) => o && o.visible);
    for (const o of hidden) o.visible = false;
    if (feed.kind === 'depth') scene.overrideMaterial = depthMaterial;

    // Put back whatever target was bound, not null. Inside a session three
    // binds the headset's framebuffer as the current target at the top of
    // every XR frame, before our loop runs; resetting to null after this pass
    // sent the main render to the canvas instead, so with the camera window
    // open the headset lost one frame in every eight -- an 8 Hz flicker that
    // read as a tracking fault.
    const prevTarget = r.getRenderTarget();
    // The main pass has already drawn this frame's shadow map; a second
    // `render()` would draw it again for a 256-pixel feed. Reuse it. With
    // shadows on that pass is the biggest single item in the frame, so this
    // is most of the feed's cost gone.
    const shadowsWere = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(feed.rt);
    r.clear();
    r.render(scene, feed.cam);
    r.setRenderTarget(prevTarget);
    r.shadowMap.autoUpdate = shadowsWere;

    scene.overrideMaterial = null;
    for (const o of hidden) o.visible = true;
    r.xr.enabled = xrWas;
    feed.fresh = true;
  }

  dispose() {
    for (const f of this.feeds) f.rt.dispose();
  }
}

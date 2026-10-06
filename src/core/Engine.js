import * as THREE from 'three';
import { TUNING } from '../config.js';

/**
 * Renderer / scene / camera / player-rig / render-loop.
 *
 * Rig layout (works identically in desktop and XR):
 *   rig            -- world position of the operator's feet, yaw rotation
 *     camera       -- desktop: we drive eye height + pitch.
 *                     XR: the WebXR manager overwrites camera.matrix each frame,
 *                         so our desktop writes are simply ignored.
 *     ctrl0 / ctrl1 -- XR controller spaces (targetRay)
 *     grip0 / grip1 -- XR grip spaces (where a held object sits)
 *
 * `camera` is the operator's *eye*, and stays the eye whatever the view is
 * doing: hands hang off it, picking rays leave it, and the logger's head pose
 * comes from it. `viewCamera` is merely what the frame is drawn through, so a
 * third-person boom can take over the picture without a single interaction
 * having to know about it. In XR they are always the same object, because the
 * WebXR manager derives its per-eye cameras from whatever it is handed.
 */
export class Engine {
  constructor(mount) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    // Not PCFSoft: three r185 deprecated it and swaps it for PCF on the first
    // shadow pass. Every program the boot precompile built carried the old
    // type, so each one was compiled a second time the first time it was
    // drawn -- the whole hall on frame one, every bay on the first walk past.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setFoveation(0.6);
    mount.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x141c25);
    this.scene.fog = new THREE.Fog(0x141c25, 34, 96);

    this.camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.05, 180);
    this.camera.position.set(0, TUNING.eyeHeight, 0);

    this.rig = new THREE.Group();
    this.rig.name = 'playerRig';
    this.rig.add(this.camera);
    this.scene.add(this.rig);

    // What the frame is rendered through. Defaults to the eye.
    this.viewCamera = this.camera;

    this.clock = new THREE.Clock();
    this._updaters = [];
    /** fn(renderer) called after the frame is drawn -- overlays that need the picture underneath. */
    this._afterRender = [];
    this.mode = 'desktop'; // 'desktop' | 'xr'
    this.running = false;

    addEventListener('resize', () => this._resize());

    const xr = this.renderer.xr;
    /** A captured sky to draw behind everything, on an outdoor site; null indoors. */
    this.skyBackground = null;
    xr.addEventListener('sessionstart', () => {
      this.mode = 'xr';
      this.setViewCamera(null); // you are already inside the operator's head
      this.scene.background = this.skyBackground;
      this._emit('modechange', 'xr');
    });
    xr.addEventListener('sessionend', () => {
      this.mode = 'desktop';
      this.scene.background = this.skyBackground || new THREE.Color(0x141c25);
      this.camera.position.set(0, TUNING.eyeHeight, 0);
      this.camera.rotation.set(0, 0, 0);
      this._emit('modechange', 'desktop');
    });

    this._listeners = {};
  }

  on(evt, fn) {
    (this._listeners[evt] ||= []).push(fn);
    return this;
  }
  _emit(evt, ...a) {
    (this._listeners[evt] || []).forEach((f) => f(...a));
  }

  /**
   * Draw the frame through `cam` instead of the eye. Pass null to go back.
   * XR ignores this outright -- the headset owns the projection.
   */
  setViewCamera(cam) {
    this.viewCamera = cam || this.camera;
    this._resize();
    this._emit('viewchange', this.viewCamera);
  }

  get thirdPerson() {
    return this.viewCamera !== this.camera;
  }

  _resize() {
    const aspect = innerWidth / innerHeight;
    for (const c of new Set([this.camera, this.viewCamera])) {
      c.aspect = aspect;
      c.updateProjectionMatrix();
    }
    this.renderer.setSize(innerWidth, innerHeight);
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(innerWidth, innerHeight);
    }
  }

  /** fn(dt, elapsed) called every frame */
  add(fn) {
    this._updaters.push(fn);
    return fn;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.renderer.setAnimationLoop((t, frame) => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this.frame = frame;
      for (const u of this._updaters) u(dt, this.clock.elapsedTime, frame);
      this.renderFrame();
    });
  }

  /** fn(renderer) runs after each frame is drawn; desktop only in practice. */
  afterRender(fn) {
    this._afterRender.push(fn);
    return fn;
  }

  /** One frame through whatever pipeline the view currently uses. */
  renderFrame() {
    if (this.composer && this.mode !== 'xr') this.composer.render();
    else this.renderer.render(this.scene, this.mode === 'xr' ? this.camera : this.viewCamera);
    if (this.mode !== 'xr') for (const f of this._afterRender) f(this.renderer);
  }

  /**
   * Desktop-only post-processing: ground-truth ambient occlusion.
   *
   * A shadow map cannot resolve the darkening where a battery meets a bench
   * or a cable meets a socket, and without it every small object reads as
   * pasted onto its surface. Screen-space AO puts it back for every pixel
   * at once. It is never used in a headset -- two eyes at 72 Hz do not have
   * the budget, and the composer bypasses the XR layer anyway -- so the
   * frame loop falls through to a plain render whenever a session is on.
   */
  async enablePostFX({ ao = true, aoStrength = 0.9 } = {}) {
    if (this.composer) return this.composer;
    const [{ EffectComposer }, { RenderPass }, { GTAOPass }, { OutputPass }] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/GTAOPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
    ]);
    // The composer's own target has no multisampling; without it the frame
    // would lose the antialiasing the canvas was created with.
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.viewCamera);
    composer.addPass(this.renderPass);
    if (ao) {
      const gtao = new GTAOPass(this.scene, this.viewCamera, innerWidth, innerHeight);
      gtao.output = GTAOPass.OUTPUT.Default;
      gtao.blendIntensity = aoStrength;
      // Radius in metres: contact-scale, so a hand-held part darkens the bench
      // under it without the whole room going muddy in the corners.
      gtao.updateGtaoMaterial({
        radius: 0.24,
        distanceExponent: 1.4,
        thickness: 1.0,
        scale: 1.0,
        samples: 12,
        distanceFallOff: 1.0,
        screenSpaceRadius: false,
      });
      gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 12 });
      composer.addPass(gtao);
      this.gtao = gtao;
    }
    composer.addPass(new OutputPass());
    this.composer = composer;
    this.on('viewchange', (cam) => {
      this.renderPass.camera = cam;
      if (this.gtao) this.gtao.camera = cam;
    });
    this._resize();
    return composer;
  }

  disablePostFX() {
    if (!this.composer) return;
    this.composer.dispose?.();
    this.composer = null;
    this.gtao = null;
  }

  /** World-space position of the operator's head. */
  headPosition(out = new THREE.Vector3()) {
    return this.camera.getWorldPosition(out);
  }
  headQuaternion(out = new THREE.Quaternion()) {
    return this.camera.getWorldQuaternion(out);
  }

  async supportsVR() {
    if (!navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      return false;
    }
  }

  async enterVR() {
    const session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
    });
    // Every budget in QuestProfile is 13.9 ms -- two eyes at 72 Hz. Newer
    // headsets come up at 90 or 120 and would hand us 11.1 or 8.3 ms instead,
    // and a scene that fits 72 exactly then drops to reprojection at the
    // higher rate, which is worse than a steady 72 ever looks. Ask for the
    // rate the scene was tuned for; the call is optional and a headset that
    // cannot offer it simply keeps its own.
    const rates = session.supportedFrameRates;
    if (session.updateTargetFrameRate && rates && Array.from(rates).includes(72)) {
      session.updateTargetFrameRate(72).catch(() => {});
    }
    await this.renderer.xr.setSession(session);
    return session;
  }
}

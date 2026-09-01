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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
    this.mode = 'desktop'; // 'desktop' | 'xr'
    this.running = false;

    addEventListener('resize', () => this._resize());

    const xr = this.renderer.xr;
    xr.addEventListener('sessionstart', () => {
      this.mode = 'xr';
      this.setViewCamera(null); // you are already inside the operator's head
      this.scene.background = null;
      this._emit('modechange', 'xr');
    });
    xr.addEventListener('sessionend', () => {
      this.mode = 'desktop';
      this.scene.background = new THREE.Color(0x141c25);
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
      this.renderer.render(this.scene, this.mode === 'xr' ? this.camera : this.viewCamera);
    });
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
    await this.renderer.xr.setSession(session);
    return session;
  }
}

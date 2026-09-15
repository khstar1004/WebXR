import * as THREE from 'three';

/**
 * A tunnelling vignette for stick locomotion.
 *
 * Sliding the view while the inner ear reports standing still is the single
 * biggest cause of sickness in VR, and an exhibition queue is nothing but
 * first-time users -- the population least able to tell "I feel ill" from "this
 * is what VR is like" and walk away rather than persevere.
 *
 * Narrowing the field of view while moving fixes most of it. The effect works
 * because peripheral vision is what drives vection; cover it and the conflict
 * largely goes away. It is deliberately understated -- a hard black tunnel is
 * itself unpleasant, so this closes to a generous aperture with a soft edge and
 * opens again the moment the stick is released.
 *
 * Implemented as a mesh on the camera rather than a post-process: there is no
 * render target to spare on a Quest 2, and a ring drawn at the near plane with
 * depth off costs one draw call and no bandwidth beyond its own pixels.
 */

const OPEN = 1.6;   // aperture scale when standing still (offscreen)
const CLOSED = 0.62;
// Tighter still when the head is inside a wall: the room is not meant to be
// seen from in there, and the tunnel is what says "step back".
const BLOCKED = 0.4;

export class Comfort {
  /**
   * @param {import('./Engine.js').Engine} engine
   * @param {{strength?: number}} [opts] 0 disables, 1 is the full effect.
   */
  constructor(engine, { strength = 1 } = {}) {
    this.engine = engine;
    this.strength = THREE.MathUtils.clamp(strength, 0, 1);
    this.moving = false;
    this.blocked = false;
    this._k = OPEN;

    // A ring: transparent in the middle, opaque at the rim, faded across a band
    // so the edge never reads as a hard circle.
    const geo = new THREE.RingGeometry(0.5, 1.9, 64, 1);
    const n = geo.attributes.position.count;
    const alpha = new Float32Array(n);
    const pos = geo.attributes.position;
    for (let i = 0; i < n; i++) {
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      // 0 at the inner edge, 1 by the outer: a soft gradient, not a stencil
      alpha[i] = THREE.MathUtils.smoothstep(r, 0.5, 1.15);
    }
    geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uOpacity: { value: 0 } },
      vertexShader: `
        attribute float alpha;
        varying float vA;
        void main() {
          vA = alpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float uOpacity;
        varying float vA;
        void main() {
          gl_FragColor = vec4(0.0, 0.0, 0.0, vA * uOpacity);
        }`,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'comfortVignette';
    // Parked just past the near plane so nothing in the world can be in front
    // of it, and never culled: its bounding sphere is meaningless on the camera.
    this.mesh.position.z = -0.12;
    this.mesh.renderOrder = 9999;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    engine.camera.add(this.mesh);

    // The blink: a plain black sheet over the whole view that a cut -- a
    // teleport, a snap turn -- can drop and then lift. It goes on at full
    // strength in the same frame the view jumps and fades over the next few,
    // so the jump itself is never seen; only the room coming back is. No
    // lead-in fade, because that would put latency between the stick and the
    // move, and latency is its own kind of discomfort.
    this.blinkMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.blinkMesh.name = 'comfortBlink';
    this.blinkMesh.position.z = -0.11;
    this.blinkMesh.renderOrder = 10000;
    this.blinkMesh.frustumCulled = false;
    this.blinkMesh.visible = false;
    engine.camera.add(this.blinkMesh);
    this._blink = 0; // seconds of fade remaining
    this._blinkLen = 0;
  }

  /**
   * Black out now and fade back in over `seconds`. Cheap enough to fire on
   * every snap turn; long enough on a teleport to cover the room re-settling.
   */
  blink(seconds = 0.16) {
    if (this.strength <= 0 || this.engine.mode !== 'xr') return;
    this._blink = seconds;
    this._blinkLen = seconds;
    this.blinkMesh.material.opacity = 1;
    this.blinkMesh.visible = true;
  }

  /** Called every frame the head is somewhere it may not stand. */
  setBlocked(on) {
    this.blocked = on;
  }

  /** Called by whatever is driving artificial locomotion, every frame it moves. */
  setMoving(on) {
    this.moving = on;
  }

  update(dt) {
    // Only artificial locomotion needs this. Walking with your own legs, or
    // moving the mouse on a monitor, produces no conflict to suppress.
    const xr = this.engine.mode === 'xr';
    const want = xr && this.blocked ? BLOCKED : xr && this.moving ? CLOSED : OPEN;
    // Asymmetric: close briskly so the aperture is already narrow by the time
    // the view has built up speed, open gently so releasing the stick does not
    // flash the periphery back.
    const rate = want < this._k ? 9 : 3.5;
    this._k += (want - this._k) * Math.min(1, dt * rate);

    const on = this.strength > 0 && this._k < OPEN - 0.01;
    this.mesh.visible = on;
    if (on) {
      this.mesh.scale.setScalar(this._k);
      const t = Math.min(1, (OPEN - this._k) / (OPEN - CLOSED));
      this.mesh.material.uniforms.uOpacity.value = t * this.strength;
    }
    // Consumed: the mover must assert it again next frame.
    this.moving = false;
    this.blocked = false;

    if (this._blink > 0) {
      this._blink = Math.max(0, this._blink - dt);
      const k = this._blinkLen > 0 ? this._blink / this._blinkLen : 0;
      // Ease-in: stays dark for the first frames, then clears quickly.
      this.blinkMesh.material.opacity = k * k;
      this.blinkMesh.visible = this._blink > 0;
    }
  }
}

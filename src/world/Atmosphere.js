import * as THREE from 'three';
import { LAYOUT } from '../config.js';

/**
 * The cheap half of "looks real": image-based lighting so metal stops looking
 * like flat paint, and dust in the air so the hall has depth.
 *
 * Both are deliberately light on the GPU -- the environment map is generated
 * once into a small cubemap, and the motes are a single Points draw that
 * follows the operator so only a few hundred are ever needed.
 */
export class Atmosphere {
  constructor(engine) {
    this.engine = engine;
    this.scene = engine.scene;
    this._t = 0;
  }

  /** Generate an IBL probe from a simple room. One-time cost at startup. */
  async addEnvironment(intensity = 0.10) {
    const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
    const pmrem = new THREE.PMREMGenerator(this.engine.renderer);
    pmrem.compileEquirectangularShader();
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = env.texture;
    // Keep the hall's own moody key light dominant; the probe only supplies
    // the specular response that flat MeshStandardMaterial otherwise lacks.
    this.scene.environmentIntensity = intensity;
    pmrem.dispose();
    return env.texture;
  }

  /**
   * A sky to look up into.
   *
   * The office was modelled open-top for a cinematic camera and we deliberately
   * left it that way, so the ceiling is the background -- and a flat colour
   * there reads as a rendering bug rather than as outside. This is a vertex-
   * coloured inverted sphere: no texture, no shader, one draw call, and it
   * renders before everything else with depth writes off so it can never
   * occlude the building.
   */
  addSky({ top = 0x2f6ba8, horizon = 0xc6d7e6, ground = 0x9aa3a8, radius = 0 } = {}) {
    // Inside the far plane, or the whole dome is clipped away and the sky is
    // whatever the renderer clears to -- black, in our case. It rides with the
    // operator anyway, so it only has to out-reach the building.
    radius = radius || Math.min(this.engine.camera.far * 0.75, 100);
    const geo = new THREE.SphereGeometry(radius, 24, 16);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cTop = new THREE.Color(top);
    const cHor = new THREE.Color(horizon);
    const cGnd = new THREE.Color(ground);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const h = pos.getY(i) / radius; // -1 below, +1 overhead
      // Two ramps rather than one: the band right at the horizon is what sells
      // it, and a single lerp from ground to zenith washes it out.
      if (h >= 0) c.copy(cHor).lerp(cTop, Math.pow(h, 0.65));
      else c.copy(cHor).lerp(cGnd, Math.min(1, -h * 3));
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const sky = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    sky.name = 'sky';
    sky.renderOrder = -1;
    sky.frustumCulled = false;
    this.engine.scene.add(sky);
    this.engine.scene.background = null;
    this.sky = sky;
    this.setSky({ top, horizon, ground });
    return sky;
  }

  /** Repaint the existing dome when the field director changes conditions. */
  setSky({ top = 0x2f6ba8, horizon = 0xc6d7e6, ground = 0x9aa3a8 } = {}) {
    if (!this.sky) return;
    const pos = this.sky.geometry.attributes.position;
    const colors = this.sky.geometry.attributes.color;
    const radius = this.sky.geometry.parameters?.radius || 100;
    const cTop = new THREE.Color(top);
    const cHor = new THREE.Color(horizon);
    const cGnd = new THREE.Color(ground);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const h = pos.getY(i) / radius;
      if (h >= 0) c.copy(cHor).lerp(cTop, Math.pow(h, 0.65));
      else c.copy(cHor).lerp(cGnd, Math.min(1, -h * 3));
      colors.setXYZ(i, c.r, c.g, c.b);
    }
    colors.needsUpdate = true;
  }

  /**
   * @param {number} count
   * @param {number} height how high the motes drift. The hall's ceiling by
   *   default; on an open-topped site it has to be capped by hand, or dust
   *   spawns ten metres up and reads as litter blowing across the sky.
   */
  addDust(count = 420, height = 0) {
    const { hallW: W, hallD: D, hallH: H0 } = LAYOUT;
    const H = height || H0;
    const pos = new Float32Array(count * 3);
    this._drift = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 14;
      pos[i * 3 + 1] = Math.random() * (H - 1) + 0.3;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 14;
      this._drift[i * 3] = (Math.random() - 0.5) * 0.05;
      this._drift[i * 3 + 1] = -0.012 - Math.random() * 0.02;
      this._drift[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));

    const mat = new THREE.PointsMaterial({
      color: 0xcfe0f2,
      size: 0.022,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.dust = new THREE.Points(geo, mat);
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
    this._dustBox = 14;
    return this.dust;
  }

  update(dt) {
    // The dome rides with the operator. At 220 m it would take a very long walk
    // to reach the edge, but riding costs one vector copy and removes the
    // question entirely.
    if (this.sky) this.engine.headPosition(this.sky.position);
    if (!this.dust) return;
    this._t += dt;

    // The cloud rides with the operator, so a few hundred motes cover a hall
    // that would otherwise need tens of thousands.
    const head = this.engine.headPosition(_v);
    this.dust.position.set(head.x, 0, head.z);

    const p = this.dust.geometry.attributes.position;
    const a = p.array;
    const half = this._dustBox / 2;
    for (let i = 0; i < a.length; i += 3) {
      a[i] += this._drift[i] * dt;
      a[i + 1] += this._drift[i + 1] * dt;
      a[i + 2] += this._drift[i + 2] * dt;
      // gentle sideways sway so it does not read as falling rain
      a[i] += Math.sin(this._t * 0.6 + i) * 0.004 * dt * 60;
      if (a[i + 1] < 0.2) a[i + 1] = LAYOUT.hallH - 0.6;
      if (a[i] > half) a[i] -= this._dustBox;
      else if (a[i] < -half) a[i] += this._dustBox;
      if (a[i + 2] > half) a[i + 2] -= this._dustBox;
      else if (a[i + 2] < -half) a[i + 2] += this._dustBox;
    }
    p.needsUpdate = true;
  }
}

const _v = new THREE.Vector3();

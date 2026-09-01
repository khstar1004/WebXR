import * as THREE from 'three';

/**
 * The line that says which thing in the room a window is talking about.
 *
 * A floating console is only impressive until you have three of them and no
 * idea which one belongs to what. A tether fixes that in the most literal way
 * available: a curve from the window's lower edge to its subject -- the ghost
 * being labelled, the hand being recorded -- with light running along it toward
 * the window, so the direction of the flow reads as "this is being collected
 * into that" without a word of explanation.
 *
 * One `Line` with a two-uniform shader; no geometry is rebuilt, only the 29
 * positions are rewritten when either end moves.
 */

const SEG = 28;

const vert = /* glsl */ `
  attribute float a;
  varying float vA;
  void main() {
    vA = a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform vec3 color;
  uniform float time;
  uniform float opacity;
  varying float vA;
  void main() {
    // Two packets in flight at any moment, travelling from the subject (a=0)
    // toward the window (a=1).
    float pulse = fract(vA * 2.0 - time);
    float head = smoothstep(0.62, 1.0, pulse);
    // Fade both ends so the line is never seen to start or stop.
    float fade = smoothstep(0.0, 0.10, vA) * smoothstep(1.0, 0.90, vA);
    float alpha = (0.14 + head * 0.86) * fade * opacity;
    gl_FragColor = vec4(color * (0.55 + head * 0.8), alpha);
  }
`;

export class Tether {
  constructor(scene, color = 0xffb02e) {
    const pos = new Float32Array((SEG + 1) * 3);
    const a = new Float32Array(SEG + 1);
    for (let i = 0; i <= SEG; i++) a[i] = i / SEG;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('a', new THREE.BufferAttribute(a, 1));

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        color: { value: new THREE.Color(color) },
        time: { value: 0 },
        opacity: { value: 0 },
      },
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    this.line = new THREE.Line(geo, this.mat);
    this.line.frustumCulled = false;
    this.line.renderOrder = 17;
    this.line.visible = false;

    // A ring breathing around the anchor end, so the subject is marked as well
    // as connected.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.038, 0.05, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    );
    this.ring.renderOrder = 17;
    this.ring.visible = false;

    scene.add(this.line, this.ring);
    this._t = 0;
    this._k = 0; // eased visibility
    this.wanted = false;
  }

  setColor(hex) {
    this.mat.uniforms.color.value.set(hex);
    this.ring.material.color.set(hex);
  }

  /**
   * @param {THREE.Vector3} from  the subject in the room
   * @param {THREE.Vector3} to    where it lands on the window
   * @param {THREE.Camera} [cam]  billboards the anchor ring
   */
  aim(from, to, cam) {
    this.wanted = true;
    const pos = this.line.geometry.attributes.position;
    // A quadratic bezier bowed away from the straight line, so the tether reads
    // as a cable rather than as a laser.
    _mid.addVectors(from, to).multiplyScalar(0.5);
    const d = from.distanceTo(to);
    _dir.subVectors(to, from).normalize();
    _side.crossVectors(_dir, _up).normalize().multiplyScalar(d * 0.08);
    _mid.add(_side).y += d * 0.06;
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      const it = 1 - t;
      _p.set(0, 0, 0)
        .addScaledVector(from, it * it)
        .addScaledVector(_mid, 2 * it * t)
        .addScaledVector(to, t * t);
      pos.setXYZ(i, _p.x, _p.y, _p.z);
    }
    pos.needsUpdate = true;
    this.ring.position.copy(from);
    if (cam) this.ring.lookAt(cam.getWorldPosition(_p));
  }

  update(dt) {
    this._t += dt;
    this._k += ((this.wanted ? 1 : 0) - this._k) * Math.min(1, dt * 5);
    const on = this._k > 0.01;
    this.line.visible = on;
    this.ring.visible = on;
    if (on) {
      this.mat.uniforms.time.value = this._t * 0.55;
      this.mat.uniforms.opacity.value = this._k;
      const breathe = 1 + Math.sin(this._t * 2.4) * 0.09;
      this.ring.scale.setScalar(breathe);
      this.ring.material.opacity = this._k * (0.45 + 0.25 * Math.sin(this._t * 2.4));
    }
    this.wanted = false; // re-asserted by whoever still wants it, every frame
  }

  dispose() {
    this.line.geometry.dispose();
    this.mat.dispose();
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.line.removeFromParent();
    this.ring.removeFromParent();
  }
}

const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _side = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

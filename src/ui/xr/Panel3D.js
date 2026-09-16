import * as THREE from 'three';
import { Draw, C, rgba, dtg } from './ui2d.js';
import { BRAND } from '../../config.js';

/**
 * A floating window in the room.
 *
 * One canvas on one slightly curved plane -- curved the way a Vision Pro window
 * is, barely enough to notice, enough that the edges face you instead of
 * skating away into perspective.
 *
 * The glass is a small shader rather than a plain textured quad, because three
 * things that sell a floating window cost nothing there and would cost a canvas
 * repaint every frame anywhere else: a fresnel rim that lights the bevel as you
 * move past it, a specular sheen that slides across the surface with your head,
 * and the materialise sweep that runs down the panel as it opens. A blurred
 * copy of the same canvas rides behind it as a bloom halo, which is what stops
 * bright UI from looking like a sticker on the room.
 *
 * Subclasses implement `paint(d)` and, usually, `onSelect(id, hit)`. Everything
 * else -- chrome, hit testing, open/close animation, drag and resize handles --
 * is handled here, so a new panel is a paint routine and a switch statement.
 */

const M = 20; // canvas margin reserved for the drop shadow
const HEAD = 84; // title bar height, canvas px

const glassVertex = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = -mv.xyz;
    vN = normalMatrix * normal;
    gl_Position = projectionMatrix * mv;
  }
`;

const glassFragment = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 accent;
  uniform float opacity;
  uniform float anim;   // 0 closed .. 1 open
  uniform float focus;  // 0 .. 1, brightens the rim of the focused window
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;

  void main() {
    vec4 c = texture2D(map, vUv);
    vec3 N = normalize(vN);
    vec3 V = normalize(vV);
    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.2);

    // Sheen: a soft band that slides across the glass as the head moves past
    // it, driven purely by the view vector so it never costs a repaint.
    float s = clamp(V.x * 1.35 + 0.5, -0.4, 1.4);
    float band = exp(-pow((vUv.x - s) * 2.6, 2.0));

    // Materialise sweep -- a bright edge running top to bottom as it opens.
    float p = 1.0 - vUv.y;
    float f = anim * 1.18;
    float reveal = 1.0 - smoothstep(f - 0.14, f, p);
    float edge = exp(-pow((p - f) * 13.0, 2.0)) * (1.0 - step(0.998, anim));

    vec3 col = c.rgb;
    col += accent * fres * (0.30 + 0.45 * focus);
    col += vec3(0.055) * band * c.a;
    col += accent * edge * 0.9;

    float a = c.a;
    a += fres * 0.12 * step(0.03, c.a);
    a = min(a, 1.0) * reveal + edge * 0.35 * step(0.03, c.a);

    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0) * opacity);
    #include <colorspace_fragment>
  }
`;

export class Panel3D {
  /**
   * @param {object} o
   * @param {string} o.id            stable key, used by the host and wrist menu
   * @param {number} [o.width]       metres
   * @param {number} [o.aspect]      height / width
   * @param {number} [o.res]         canvas width in px
   */
  constructor(o = {}) {
    this.id = o.id || 'panel';
    this.title = o.title || '';
    this.sub = o.sub || '';
    this.accent = o.accent || C.accent;
    this.width = o.width ?? 1.15;
    this.aspect = o.aspect ?? 0.66;
    this.closable = o.closable !== false;
    this.resizable = o.resizable !== false;
    // A bare panel has no title bar, close button or drag rail -- for the
    // wrist menu, which is pinned to your arm and cannot be moved anywhere.
    this.bare = !!o.bare;
    // Stamped on the case: what this panel is, and what it is bolted to.
    this.serial = o.serial || `PNL-${this.id.slice(0, 3).toUpperCase()}`;
    this.callsign = o.callsign || `${BRAND.code} / AR-07`;
    this.scale = 1;
    this.height = this.width * this.aspect;

    const W = (this.W = o.res ?? 1100);
    const H = (this.H = Math.round(W * this.aspect));
    this.cv = document.createElement('canvas');
    this.cv.width = W;
    this.cv.height = H;
    this.g = this.cv.getContext('2d');
    this.d = new Draw(this.g, W, H);
    /** Physical pixels per logical canvas pixel; see `setPixelScale`. */
    this.px = 1;

    // Content box: everything inside the shadow margin and below the title bar.
    this.x0 = M + (this.bare ? 12 : 22);
    this.x1 = W - M - (this.bare ? 12 : 22);
    this.cw = this.x1 - this.x0;
    this.y0 = M + (this.bare ? 12 : HEAD);
    this.y1 = H - M - (this.bare ? 12 : 54); // the drag rail lives in the strip below

    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;

    // `?glass=flat` drops back to a plain textured quad. The shader is the
    // whole look, but a window you cannot read is worse than a plain one, so
    // there is a way out on a driver that refuses to compile it.
    this.flat = new URLSearchParams(location.search).get('glass') === 'flat';
    this.mat = this.flat
      ? new THREE.MeshBasicMaterial({
          map: this.tex,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        })
      : new THREE.ShaderMaterial({
          uniforms: {
            map: { value: this.tex },
            accent: { value: new THREE.Color(this.accent) },
            opacity: { value: 1 },
            anim: { value: 0 },
            focus: { value: 0 },
          },
          vertexShader: glassVertex,
          fragmentShader: glassFragment,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        });

    this.group = new THREE.Group();
    this.group.name = `panel:${this.id}`;
    const geo = curvedPlane(this.width, this.height);
    this.surface = new THREE.Mesh(geo, this.mat);
    this.surface.userData.panel = this;
    this.surface.renderOrder = 20;

    // ---- bloom halo ---------------------------------------------------
    // A quarter-scale blurred copy of the same canvas, blended additively just
    // behind the glass. One extra draw call and one small blit per repaint buys
    // light spilling off the bright parts of the UI onto the room.
    const gw = Math.max(64, Math.round(W / 4));
    this.gcv = document.createElement('canvas');
    this.gcv.width = gw;
    this.gcv.height = Math.max(48, Math.round(H / 4));
    this.gg = this.gcv.getContext('2d');
    this.gtex = new THREE.CanvasTexture(this.gcv);
    this.gtex.colorSpace = THREE.SRGBColorSpace;
    this.gtex.minFilter = THREE.LinearFilter;
    this.gtex.generateMipmaps = false;
    this.glow = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        map: this.gtex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        opacity: 0.5,
      }),
    );
    this.glow.scale.set(1.055, 1.075, 1);
    this.glow.position.z = -0.004;
    this.glow.renderOrder = 18;

    // Seen from behind a window is an opaque slab, not a mirrored UI.
    this.back = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: 0x070b10,
        transparent: true,
        opacity: 0.82,
        side: THREE.BackSide,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.back.renderOrder = 19;

    this.group.add(this.glow, this.back, this.surface);
    this.group.visible = false;
    this.visible = false;
    this.focused = false;
    this._focusK = 0;
    this._anim = 0; // 0 closed .. 1 open
    this._lift = 0; // 1 while the window is in hand
    this._dirty = true;
    this._blink = 0;
    this.hover = null; // hit id under any pointer
    this.pressId = null;
  }

  /* ---- lifecycle ---------------------------------------------------- */

  open() {
    if (this.visible) return this;
    this.visible = true;
    this.group.visible = true;
    this.onOpen?.();
    this.markDirty();
    return this;
  }

  close() {
    if (!this.visible) return this;
    this.visible = false;
    this.onClose?.();
    return this;
  }

  toggle() {
    return this.visible ? this.close() : this.open();
  }

  markDirty() {
    this._dirty = true;
  }

  setTitle(t, sub) {
    if (t === this.title && sub === this.sub) return;
    this.title = t;
    if (sub !== undefined) this.sub = sub;
    this.markDirty();
  }

  setAccent(hex) {
    this.accent = hex;
    this.mat.uniforms?.accent.value.set(hex);
    this.markDirty();
  }

  /** Face the panel at a point, keeping it upright. */
  faceAt(target) {
    const p = this.group.position;
    _v.set(target.x, target.y, target.z).sub(p);
    this.group.rotation.set(0, Math.atan2(_v.x, _v.z), 0);
    // A window above eye level tips its face down toward you; one below tips up.
    const dist = Math.hypot(_v.x, _v.z);
    this.group.rotateX(THREE.MathUtils.clamp(Math.atan2(_v.y, dist) * 0.85, -0.55, 0.55));
    return this;
  }

  setPose(pos, lookAt) {
    this.group.position.copy(pos);
    if (lookAt) this.faceAt(lookAt);
    return this;
  }

  /* ---- geometry helpers --------------------------------------------- */

  /** Multiplies every window's size: the visitor's "bigger, please". */
  static uiScale = 1;
  /** Opaque glass, for the visitor who cannot read text over a room. */
  static highContrast = false;

  get w() {
    return this.width * this.scale * Panel3D.uiScale;
  }
  get h() {
    return this.height * this.scale * Panel3D.uiScale;
  }

  setScale(s) {
    this.scale = THREE.MathUtils.clamp(s, 0.55, 2.2);
  }

  /**
   * Paint at a fraction of the design resolution. Everything that draws or
   * hit-tests keeps working in logical pixels -- the context is scaled under
   * it -- so this is purely a cost lever: a 0.5 scale is a quarter of the
   * rasterising and a quarter of the texture upload per repaint, which is
   * what a headset needs and a monitor does not.
   */
  setPixelScale(s) {
    const px = THREE.MathUtils.clamp(s || 1, 0.25, 1);
    if (px === this.px) return;
    this.px = px;
    this.cv.width = Math.max(64, Math.round(this.W * px));
    this.cv.height = Math.max(48, Math.round(this.H * px));
    this.gcv.width = Math.max(32, Math.round(this.cv.width / 4));
    this.gcv.height = Math.max(24, Math.round(this.cv.height / 4));
    this.markDirty();
  }

  /** Canvas pixel under a uv hit. */
  uvToPx(uv) {
    return [uv.x * this.W, (1 - uv.y) * this.H];
  }

  /** Where a tether to this window should land on the world. @abstract */
  tetherTarget() {
    return null;
  }

  /* ---- frame -------------------------------------------------------- */

  update(dt, t) {
    const want = this.visible ? 1 : 0;
    if (this._anim !== want) {
      this._anim += (want - this._anim) * Math.min(1, dt * 11);
      if (Math.abs(want - this._anim) < 0.004) this._anim = want;
      if (this._anim === 0) this.group.visible = false;
    }
    if (!this.group.visible) return;

    // Focus and lift are eased rather than switched, so picking a window up is
    // a movement rather than a jump.
    this._focusK += ((this.focused ? 1 : 0) - this._focusK) * Math.min(1, dt * 8);
    const e = this._anim;
    // A little overshoot on the way open only.
    const s = this.scale * (0.9 + 0.1 * e) * (1 + 0.05 * Math.sin(Math.PI * e) * want) * (1 + 0.028 * this._lift);
    this.group.scale.setScalar(s * Panel3D.uiScale);

    const u = this.mat.uniforms;
    if (u) {
      u.opacity.value = e;
      u.anim.value = e;
      u.focus.value = this._focusK;
    } else {
      this.mat.opacity = e;
    }
    this.glow.material.opacity = e * (0.42 + 0.3 * this._focusK + 0.25 * this._lift);
    this.back.material.opacity = (Panel3D.highContrast ? 0.97 : 0.82) * e;

    this._blink = (this._blink + dt) % 1.06;
    this.tick?.(dt, t);
    if (this._dirty) this.render();
  }

  render() {
    this._dirty = false;
    const d = this.d;
    // Resizing the canvas resets its state, so the scale is re-applied per
    // repaint rather than once; it is one call.
    this.g.setTransform(this.px, 0, 0, this.px, 0, 0);
    d.reset();
    d.hover = this.hover;
    d.press = this.pressId;
    this.caret = this._blink < 0.62;
    this.chrome(d);
    this.paint(d);
    this.tex.needsUpdate = true;

    // Refresh the bloom copy. `copy` replaces rather than accumulates, so the
    // halo never smears across repaints.
    const gg = this.gg;
    gg.save();
    gg.globalCompositeOperation = 'copy';
    gg.filter = 'blur(3.5px)';
    gg.clearRect(0, 0, this.gcv.width, this.gcv.height);
    gg.drawImage(this.cv, 0, 0, this.gcv.width, this.gcv.height);
    gg.restore();
    this.gtex.needsUpdate = true;
  }

  /**
   * The case: body plate, stencilled nameplate, bolted corners, handling strip.
   *
   * The window is meant to read as a panel bolted into the robot's own console
   * rather than as a browser card floating in a room -- so it is built the way
   * that hardware is built. Rivets at the corners, a knurled rail you actually
   * grab, a serial plate, and a handling line along the bottom that says what
   * this is and when it was stamped.
   */
  chrome(d) {
    const g = this.g;
    const W = this.W;
    const H = this.H;
    const bw = W - M * 2;
    const bh = H - M * 2;
    const R = 12; // field equipment has small radii, not phone radii

    // drop shadow
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.6)';
    g.shadowBlur = 26;
    g.shadowOffsetY = 9;
    d.fillRR(M, M, bw, bh, R, 'rgba(0,0,0,0.9)');
    g.restore();

    // body: olive gunmetal, lit from above
    const grad = g.createLinearGradient(0, M, 0, H - M);
    grad.addColorStop(0, 'rgba(46,51,42,0.94)');
    grad.addColorStop(0.06, C.glass0);
    grad.addColorStop(0.72, C.glass0);
    grad.addColorStop(1, C.glass1);
    d.fillRR(M, M, bw, bh, R, grad);

    // instrument wash out of the top-left corner
    const rad = g.createRadialGradient(M + 90, M + 40, 10, M + 90, M + 40, bw * 0.85);
    rad.addColorStop(0, rgba(this.accent, 0.13));
    rad.addColorStop(1, rgba(this.accent, 0));
    d.fillRR(M, M, bw, bh, R, rad);

    // machined edge: dark outer, bright inner bevel along the top
    d.strokeRR(M + 0.5, M + 0.5, bw - 1, bh - 1, R, 'rgba(0,0,0,0.55)', 2.4);
    d.strokeRR(
      M + 2, M + 2, bw - 4, bh - 4, R - 2,
      this.focused ? C.rimHot : C.rim,
      this.focused ? 1.8 : 1.2,
    );
    g.save();
    d.rr(M + 2, M + 2, bw - 4, bh - 4, R - 2);
    g.clip();
    d.fillRR(M, M + 3, bw, 1.2, 0, 'rgba(255,250,235,0.14)');

    if (this.bare) {
      g.restore();
      d.rivet(M + 12, M + 12, 4.5);
      d.rivet(W - M - 12, M + 12, 4.5);
      d.rivet(M + 12, H - M - 12, 4.5);
      d.rivet(W - M - 12, H - M - 12, 4.5);
      return;
    }

    // header well, slightly recessed from the body
    d.fillRR(M + 2, M + 2, bw - 4, HEAD - 4, R - 2, 'rgba(0,0,0,0.28)');
    const hair = g.createLinearGradient(M, 0, W - M, 0);
    hair.addColorStop(0, rgba(this.accent, 0.8));
    hair.addColorStop(0.5, rgba(this.accent, 0.22));
    hair.addColorStop(1, 'rgba(150,140,105,0.05)');
    d.fillRR(M + 2, M + HEAD - 2, bw - 4, 1.6, 0, hair);
    g.restore();

    // ---- title bar ---------------------------------------------------
    d.hit('__drag', M, M, bw, HEAD); // the whole bar is the handle
    const cy = M + HEAD / 2;

    d.lamp(this.x0 + 8, cy - (this.sub ? 9 : 0), true, this.accent, 5);
    d.text(this.title, this.x0 + 26, cy - (this.sub ? 10 : 0), {
      size: 25,
      weight: 800,
      color: C.text,
      track: 0.6,
      max: this.cw - 250,
    });
    if (this.sub) {
      d.stencil(this.sub, this.x0 + 26, cy + 15, {
        size: 14,
        color: rgba(this.accent, 0.75),
        track: 2.2,
        max: this.cw - 250,
      });
    }

    // callsign + date-time group, stamped at the right of the header
    const stampW = 176;
    const sx = this.x1 - stampW - (this.closable ? 46 : 0);
    d.plate(sx, cy - 20, stampW, 18, this.callsign || `${BRAND.code} / AR-07`, {
      size: 11, color: C.sand, alpha: 0.75,
    });
    d.text(dtg(), sx + stampW / 2, cy + 12, {
      size: 12, weight: 700, mono: true, track: 1.4, color: C.faint, align: 'center',
    });

    if (this.closable) {
      const bx = this.x1 - 32;
      const hot = d.hit('__close', bx - 8, cy - 20, 44, 40);
      d.fillRR(bx - 4, cy - 15, 34, 30, 4, hot ? rgba(C.bad, 0.85) : 'rgba(0,0,0,0.35)');
      d.strokeRR(bx - 4, cy - 15, 34, 30, 4, hot ? rgba(C.bad, 1) : C.rim, 1.2);
      g.strokeStyle = hot ? '#12100c' : C.dim;
      g.lineWidth = 2.4;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(bx + 5, cy - 6);
      g.lineTo(bx + 19, cy + 6);
      g.moveTo(bx + 19, cy - 6);
      g.lineTo(bx + 5, cy + 6);
      g.stroke();
      g.lineCap = 'butt';
    }

    // ---- bottom rail: handling strip, grab rail, resize corner --------
    const railY = H - M - 40;
    d.fillRR(M + 2, railY - 6, bw - 4, 1, 0, C.line);

    // handling / provenance line. A training rig says so, in the place real
    // equipment carries its handling caveat.
    d.text(`// 훈련 시뮬레이션 · UNCLASSIFIED · ${this.serial || 'PNL'} //`, M + 16, H - M - 14, {
      size: 12, weight: 700, mono: true, track: 1.5, color: 'rgba(160,156,134,0.45)',
    });

    const hotDrag = d.hit('__drag2', M + 40, railY - 4, bw - 80, 34);
    const pw = 150;
    const px = (W - pw) / 2;
    // knurled grab rail: hazard striped when live under the pointer
    if (hotDrag) {
      d.hazard(px, railY + 2, pw, 11, { color: this.accent, alpha: 0.85, pitch: 7, r: 2 });
    } else {
      d.fillRR(px, railY + 2, pw, 11, 2, 'rgba(0,0,0,0.4)');
      g.strokeStyle = 'rgba(232,227,210,0.28)';
      g.lineWidth = 1.4;
      for (let i = 0; i < 9; i++) {
        const gx = Math.round(px + 10 + i * ((pw - 20) / 8)) + 0.5;
        g.beginPath();
        g.moveTo(gx, railY + 4);
        g.lineTo(gx, railY + 11);
        g.stroke();
      }
    }

    if (this.resizable) {
      const rx = this.x1 - 26;
      const ry = railY - 2;
      const hotR = d.hit('__resize', rx - 10, ry - 10, 46, 42);
      g.strokeStyle = hotR ? this.accent : 'rgba(216,194,138,0.35)';
      g.lineWidth = 2.4;
      g.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(rx + 24 - i * 9, ry + 22);
        g.lineTo(rx + 24, ry + 22 - i * 9);
        g.stroke();
      }
      g.lineCap = 'butt';
    }

    // ---- bolted down ---------------------------------------------------
    d.rivet(M + 14, M + 14);
    d.rivet(W - M - 14, M + 14);
    d.rivet(M + 14, H - M - 14);
    d.rivet(W - M - 14, H - M - 14);
  }

  /** @abstract */
  paint(_d) {}

  /**
   * A widget was clicked.
   * @returns {boolean} true if the panel handled it
   */
  onSelect(_id, _hit) {
    return false;
  }

  /** Pointer held down and moving over a hit registered with `data.drag`. */
  onDrag(_id, _px, _py, _hit) {}

  dispose() {
    this.surface.geometry.dispose();
    this.mat.dispose();
    this.glow.material.dispose();
    this.back.material.dispose();
    this.tex.dispose();
    this.gtex.dispose();
    this.group.removeFromParent();
  }
}

const _v = new THREE.Vector3();

/**
 * A plane bowed away from the viewer along x, so a wide window wraps slightly
 * around the head instead of running off into perspective at its edges.
 */
export function curvedPlane(w, h, seg = 20) {
  const geo = new THREE.PlaneGeometry(w, h, seg, 1);
  const pos = geo.attributes.position;
  const depth = w * 0.045;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) / (w / 2);
    pos.setZ(i, -depth * x * x);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

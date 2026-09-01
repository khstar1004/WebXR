import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { JOINT_ORDER } from '../data/ActionLogger.js';
import { gloveDetail, gripDetail, metalDetail } from '../world/textures.js';

/**
 * An articulated gloved hand, built once and used by every input path.
 *
 * Desktop and VR share this rig deliberately: whatever you see gripping the
 * object is also what the logger samples, so a keyboard-and-mouse episode
 * carries the same 25-joint skeleton as a hand-tracked one.
 *
 * Local frame: wrist at the origin, fingers extend along -Z, back of the hand
 * faces +Y. Joint names match the WebXR hand-input spec so XR poses can drive
 * this rig one-to-one.
 *
 * ## Why this is a SkinnedMesh
 *
 * The hand is the only asset always on screen, never further than half a metre
 * from the eye, and drawn twice in a headset. Built the obvious way -- a mesh
 * per phalanx parented to a joint -- it costs ~50 draw calls per hand, which is
 * a serious slice of a Quest's budget spent on two gloves. Skinning collapses
 * that to one geometry with four material groups. The bones stay exactly the
 * hierarchy they always were, so `setPose`, `copyFromXRJoints` and the logger's
 * joint sampling are untouched by the change.
 *
 * It also buys what rigid parenting cannot: vertices near a knuckle are
 * weighted across both bones, so a closing finger creases instead of two
 * capsules pivoting through each other.
 *
 * The skeleton metrics below are what the logger exports and what every task's
 * fingertip test is tuned against. Geometry hangs off them; it never moves them.
 */

const FINGERS = [
  // name,           knuckle x, knuckle z, [metacarpal, proximal, intermediate, distal]
  { key: 'index-finger', x: 0.026, z: -0.040, len: [0.040, 0.042, 0.028, 0.022], r: 0.0086 },
  { key: 'middle-finger', x: 0.008, z: -0.043, len: [0.043, 0.046, 0.031, 0.023], r: 0.0090 },
  { key: 'ring-finger', x: -0.010, z: -0.041, len: [0.041, 0.042, 0.029, 0.022], r: 0.0084 },
  { key: 'pinky-finger', x: -0.027, z: -0.036, len: [0.036, 0.033, 0.022, 0.019], r: 0.0075 },
];

const THUMB_LEN = [0.040, 0.032, 0.024];
const THUMB_R = [0.0112, 0.0100, 0.0088];

const PALM_W = 0.082;
const PALM_H = 0.029;
const PALM_D = 0.068;
const PALM_Z = -0.028;

// Bind lengths of the two arm bones. The arm stretches to reach (see
// `aimForearm`), so these only decide how the sleeve is tessellated.
const BONE_FORE = 0.30;
const BONE_UPPER = 0.30;
const ARM_LEN = BONE_FORE + BONE_UPPER;

const C = {
  shell: 0x4a5541, // knit back-of-hand
  shellDeep: 0x3d4636, // gussets between the fingers
  panel: 0x272e24, // reinforced cuff / sleeve
  grip: 0x2c322a, // moulded palm-side rubber
  plate: 0x424b36, // knuckle armour (moulded TPR)
  sleevePlate: 0x333a2d, // the same part, on the much darker sleeve
  seam: 0x828a6b, // piping and stitching
  metal: 0x99a1ab,
};

// Material slots. Everything in a slot shares one draw call and takes its
// colour from the vertex attribute, so a slot means "surfaces that shade
// alike", not "parts that look alike".
const FABRIC = 0;
const ARMOUR = 1;
const GRIP = 2;
const METAL = 3;

/* ------------------------------------------------------------------ */
/* shared materials -- three rigs exist (desktop + two XR hands) and    */
/* every one of them wants the identical surface                        */
/* ------------------------------------------------------------------ */

let _mats = null;
function mats() {
  if (_mats) return _mats;
  const knit = gloveDetail();
  const grip = gripDetail();
  const metal = metalDetail();
  const make = (roughness, metalness, detail, scale, extra) => {
    const m = new THREE.MeshStandardMaterial({
      color: 0xffffff, // the real colour rides on the vertex attribute
      vertexColors: true,
      roughness,
      metalness,
      ...extra,
    });
    if (detail) {
      m.normalMap = detail.normalMap;
      m.roughnessMap = detail.roughnessMap;
      m.normalScale.set(scale, scale);
    }
    return m;
  };
  const list = [];
  list[FABRIC] = make(0.93, 0.02, knit, 1.0);
  list[ARMOUR] = make(0.50, 0.09, metal, 0.45);
  list[GRIP] = make(0.76, 0.04, grip, 1.15, { side: THREE.DoubleSide });
  list[METAL] = make(0.33, 0.90, metal, 0.6);
  _mats = list;
  return _mats;
}

/* ------------------------------------------------------------------ */
/* geometry helpers                                                     */
/* ------------------------------------------------------------------ */

const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const smooth = THREE.MathUtils.smoothstep;

/**
 * Ring counts, scaled for the device.
 *
 * A headset draws two of these at once, twice over, at 72-90 Hz -- the same
 * geometry that is comfortable on a desktop is not a free lunch there. Rings
 * are the right thing to cut: at arm's length the silhouette is what you read,
 * and the shape work is in the vertex displacement, not the tessellation. The
 * bone count, the joint offsets and every material stay identical, so a Quest
 * episode and a desktop episode are still the same rig producing the same data.
 */
const HEADSET = typeof navigator !== 'undefined' && /OculusBrowser|Quest|Pico/i.test(navigator.userAgent || '');
// `?hand=0.6` forces a tier either way: it is the only way to eyeball the
// headset build without a headset, and the only way to ask a Quest 3 for the
// full one.
const FORCED = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('hand')) : NaN;
const DETAIL = FORCED > 0 ? FORCED : HEADSET ? 0.6 : 1;
const seg = (n, min = 6) => Math.max(min, Math.round(n * DETAIL));

/**
 * One finger bone, running from its joint at z=0 out to z=-len.
 *
 * A plain capsule is a tube: constant radius, circular section, no landmarks.
 * Real fingers taper toward the nail, are wider than they are deep, and pinch
 * in at each crease -- three cheap vertex tweaks that between them do more for
 * the read than any amount of extra subdivision.
 */
function phalanxGeo(len, rBase, rTip) {
  const geo = new THREE.CapsuleGeometry(rBase, Math.max(0.002, len - rBase), seg(6, 4), seg(20, 12));
  const p = geo.attributes.position;
  const half = (len + rBase) / 2; // capsule half-height along its own +Y
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) / half) * 0.5 + 0.5, 0, 1); // 0 = fingertip, 1 = knuckle
    let s = lerp(rTip / rBase, 1, Math.pow(t, 0.75));
    // the soft groove where the glove folds over the joint
    s *= 1 - 0.075 * Math.exp(-Math.pow((t - 0.9) / 0.07, 2));
    p.setX(i, p.getX(i) * s);
    // the capsule's Z becomes the palm-normal axis once this is stood up along
    // -Z below: fingers are flattened front-to-back, not round.
    p.setZ(i, p.getZ(i) * s * 0.86);
  }
  geo.rotateX(Math.PI / 2); // capsule +Y becomes +Z
  // Overhang the joint by half a radius so consecutive phalanges read as one
  // finger instead of a string of beads.
  geo.translate(0, 0, -len / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * A shell hugging one side of a finger bone: grip rubber underneath, armour on
 * top. It reuses the bone's taper and flattening, so it sits *on* the finger
 * instead of hovering off a circle the finger no longer is.
 */
function fingerShellGeo(zFrom, zTo, rFrom, rTo, spread, up, lift = 1.035) {
  const len = Math.abs(zTo - zFrom);
  // theta 0 points at -Y (palm) once rotated; theta PI points at +Y (back)
  const geo = new THREE.CylinderGeometry(
    rFrom * lift,
    rTo * lift,
    len,
    seg(18, 10),
    1,
    true,
    (up ? Math.PI : 0) - spread / 2,
    spread,
  );
  geo.rotateX(Math.PI / 2);
  geo.scale(1, 0.86, 1); // match the flattened bone section
  geo.translate(0, 0, (zFrom + zTo) / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Bend a flat slab around a cylinder whose axis runs along Z, so a moulded pad
 * follows the curve of whatever it is glued to. Negative R curls the edges
 * toward +Y (palm side), positive toward -Y (back of the hand).
 */
function bendAcross(geo, R) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = p.getX(i) / R;
    const r = R + p.getY(i);
    p.setXYZ(i, Math.sin(a) * r, Math.cos(a) * r - R, p.getZ(i));
  }
  geo.computeVertexNormals();
  return geo;
}

/** Superellipse ring following the palm silhouette, for the seam piping. */
function palmOutline(sign, y, inflate) {
  const pts = [];
  const hw = PALM_W / 2 + inflate;
  const hd = PALM_D / 2 + inflate;
  const N = seg(26, 16);
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // n = 3.2 approximates the rounded box the palm is carved from
    const k = Math.pow(Math.pow(Math.abs(c), 3.2) + Math.pow(Math.abs(s), 3.2), -1 / 3.2);
    const pz = s * k * hd;
    const t = clamp((pz / hd) * 0.5 + 0.5, 0, 1);
    pts.push(new THREE.Vector3(sign * 0.002 + c * k * hw * lerp(1.0, 0.8, t), y, PALM_Z + pz));
  }
  return pts;
}

/**
 * mergeGeometries refuses a mix of indexed and non-indexed inputs, and
 * RoundedBoxGeometry is the one primitive here that arrives non-indexed.
 * Welding is the cheap direction to convert: mergeVertices hashes normals and
 * uvs too, so hard edges survive and nothing re-smooths.
 */
function indexed(geo) {
  return geo.index ? geo : mergeVertices(geo);
}

/** Lathe a profile that runs along +Z instead of +Y. */
function latheZ(points, segments) {
  const geo = new THREE.LatheGeometry(points, segments);
  geo.rotateX(Math.PI / 2);
  return geo;
}

/* ------------------------------------------------------------------ */
/* skin builder                                                         */
/* ------------------------------------------------------------------ */

/**
 * Collects loose geometry authored in bone-local space and welds it into one
 * skinned geometry with a material group per slot.
 *
 * `addRigid` is the common case: a part belongs to one bone, with an optional
 * `blend(x, y, z)` giving back how much of each vertex should follow that
 * bone's *parent* instead. That one hook is what makes a knuckle crease -- the
 * cap of a phalanx that overlaps the joint hands itself to the bone behind it.
 */
class SkinBuilder {
  constructor(bones) {
    this.bones = bones;
    this.index = new Map(bones.map((b, i) => [b, i]));
    this.slots = [[], [], [], []];
  }

  /** @param {THREE.BufferGeometry} geo authored in `bone`'s local frame */
  addRigid(geo0, slot, bone, color, blend = null) {
    const bi = this.index.get(bone);
    if (bi === undefined) throw new Error('unknown bone for hand part');
    const pi = this.index.has(bone.parent) ? this.index.get(bone.parent) : bi;
    const geo = indexed(geo0);
    const p = geo.attributes.position;
    this._skin(geo, (i) => {
      const w = blend ? clamp(blend(p.getX(i), p.getY(i), p.getZ(i)), 0, 1) : 0;
      return [bi, 1 - w, pi, w];
    });
    // Bake into the rig's own frame; the bind inverses undo it at draw time.
    geo.applyMatrix4(bone.matrixWorld);
    return this._push(geo, slot, color);
  }

  /**
   * A part authored in the *rig's* frame and shared across bones by a weight
   * function. Used where the bones are siblings rather than a chain, so there
   * is no parent to blend back to.
   */
  addWeighted(geo0, slot, color, weightFn) {
    const geo = indexed(geo0);
    const p = geo.attributes.position;
    this._skin(geo, (i) => weightFn(p.getX(i), p.getY(i), p.getZ(i)));
    return this._push(geo, slot, color);
  }

  _skin(geo, fn) {
    const n = geo.attributes.position.count;
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const [a, wa, b, wb] = fn(i);
      si[i * 4] = a;
      sw[i * 4] = wa;
      si[i * 4 + 1] = b;
      sw[i * 4 + 1] = wb;
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  }

  _push(geo, slot, color) {
    const n = geo.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (!geo.attributes.uv) {
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    }
    this.slots[slot].push(geo);
    return this;
  }

  /** @returns {{geometry: THREE.BufferGeometry, used: number[]}} */
  build(label) {
    const per = [];
    const used = [];
    this.slots.forEach((list, slot) => {
      if (!list.length) return;
      const g = mergeGeometries(list, false);
      if (!g) throw new Error(`${label}: material slot ${slot} failed to merge`);
      per.push(g);
      used.push(slot);
    });
    const geometry = mergeGeometries(per, true);
    if (!geometry) throw new Error(`${label}: geometry failed to merge`);
    geometry.computeBoundingSphere();
    return { geometry, used };
  }
}

/** Bones, not Groups: identical Object3D behaviour, and Skeleton accepts them. */
function bone(name, x = 0, y = 0, z = 0) {
  const b = new THREE.Bone();
  b.name = name;
  b.position.set(x, y, z);
  return b;
}

function skinnedMesh(built, name) {
  const all = mats();
  const mesh = new THREE.SkinnedMesh(built.geometry, built.used.map((s) => all[s]));
  mesh.name = name;
  mesh.castShadow = true;
  // Skinned bounds come from the bind pose and this thing lives on the near
  // plane anyway; culling it is a false economy.
  mesh.frustumCulled = false;
  return mesh;
}

export class HandModel {
  /** @param {'left'|'right'} side */
  constructor(side = 'right') {
    this.side = side;
    this.sign = side === 'left' ? -1 : 1;

    this.root = new THREE.Group();
    this.root.name = `hand_${side}`;

    this.joints = {};
    this.bones = [];
    this._armEnabled = false;

    this._buildSkeleton();
    // The bind pose has to be resolved before any geometry is baked into it.
    this.root.updateMatrixWorld(true);
    this._buildSkin();
    this._buildForearm();

    // pose state
    this.curl = 0; // 0 open, 1 fist
    this.pinch = 0; // 0 none, 1 index+thumb pinch
    this.point = 0; // 0 none, 1 index extended, others curled
    this._applied = -1;
    this.setPose(0);
  }

  /* ---------------------------------------------------------------- */
  /* skeleton                                                          */
  /* ---------------------------------------------------------------- */

  _buildSkeleton() {
    const reg = (b, parent) => {
      parent.add(b);
      this.joints[b.name] = b;
      this.bones.push(b);
      return b;
    };

    const wrist = reg(bone('wrist'), this.root);
    this.wrist = wrist;

    this.chains = [];
    for (const f of FINGERS) {
      const names = [
        `${f.key}-metacarpal`,
        `${f.key}-phalanx-proximal`,
        `${f.key}-phalanx-intermediate`,
        `${f.key}-phalanx-distal`,
      ];
      let parent = wrist;
      const chain = [];
      for (let i = 0; i < 4; i++) {
        const b = reg(
          i === 0
            ? bone(names[i], this.sign * f.x, 0.002, -0.012)
            : bone(names[i], 0, 0, -f.len[i - 1]),
          parent,
        );
        chain.push(b);
        parent = b;
      }
      const tip = reg(bone(`${f.key}-tip`, 0, 0, -f.len[3]), parent);
      this.chains.push({ spec: f, chain, tip });
    }

    const tNames = ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal'];
    let parent = wrist;
    const tChain = [];
    for (let i = 0; i < 3; i++) {
      const b = reg(
        i === 0
          ? bone(tNames[i], this.sign * 0.032, -0.004, -0.010)
          : bone(tNames[i], 0, 0, -THUMB_LEN[i - 1]),
        parent,
      );
      if (i === 0) b.rotation.set(0, this.sign * 0.62, this.sign * -0.28);
      tChain.push(b);
      parent = b;
    }
    const tTip = reg(bone('thumb-tip', 0, 0, -THUMB_LEN[2]), parent);
    this.thumb = { chain: tChain, tip: tTip };
  }

  /* ---------------------------------------------------------------- */
  /* hand geometry                                                     */
  /* ---------------------------------------------------------------- */

  _buildSkin() {
    const sb = new SkinBuilder(this.bones);
    this._palmParts(sb);
    this._fingerParts(sb);
    this._thumbParts(sb);
    this._cuffParts(sb);

    const mesh = skinnedMesh(sb.build(`hand_${this.side}`), `hand_${this.side}_skin`);
    this.root.add(mesh);
    mesh.bind(new THREE.Skeleton(this.bones));
    this.mesh = mesh;
  }

  _palmParts(sb) {
    const sign = this.sign;
    const wrist = this.wrist;

    // A hand is not a brick. Start from a rounded box and pull it into shape:
    // narrower at the wrist, domed across the back, flat across the palm, with
    // the thenar muscle filling out the heel behind the thumb.
    const geo = new RoundedBoxGeometry(PALM_W, PALM_H, PALM_D, seg(5, 3), 0.011);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i);
      let y = p.getY(i);
      const z = p.getZ(i);
      const t = clamp((z / (PALM_D / 2)) * 0.5 + 0.5, 0, 1); // 0 knuckles, 1 wrist
      const xn = (sign * x) / (PALM_W / 2); // -1 pinky edge .. +1 thumb edge
      x *= lerp(1.0, 0.8, t);
      if (y > 0) {
        y *= lerp(1.08, 0.86, t) * (1 - 0.2 * xn * xn); // the back domes both ways
      } else {
        y *= lerp(0.94, 1.0, t) * (1 - 0.18 * Math.exp(-((xn + 0.1) ** 2) / 0.2));
        y -= Math.max(0, xn) ** 2 * t * t * 0.011; // thenar heel
      }
      // The knuckle line is not square across: it runs back toward the pinky,
      // which is most of what stops the silhouette reading as a rectangle.
      const skew = (1 - t) * (Math.max(0, -xn) * 0.012 + Math.max(0, xn) * 0.004);
      p.setXYZ(i, x + sign * Math.max(0, xn) * t * 0.004, y, z + skew);
    }
    geo.computeVertexNormals();
    geo.translate(sign * 0.002, 0, PALM_Z);
    sb.addRigid(geo, FABRIC, wrist, C.shell);

    // ---- palm side: three moulded grip pads, not one flat slab ----------
    const pad = (w, d, x, z, rot, h = 0.0036) => {
      // Bedded just inside the palm's hollow: sat flat underneath it they hang
      // off the middle of the hand with daylight behind them.
      const g = bendAcross(new RoundedBoxGeometry(w, h, d, seg(4, 2), h * 0.45), -0.08);
      g.rotateY(sign * rot);
      g.translate(sign * (0.002 + x), -PALM_H / 2 + 0.0022, PALM_Z + z);
      sb.addRigid(g, GRIP, wrist, C.grip);
    };
    pad(0.056, 0.022, 0, -0.024, 0); // under the knuckles
    pad(0.026, 0.036, 0.019, 0.012, -0.22); // thenar
    pad(0.022, 0.032, -0.021, 0.008, 0.2); // hypothenar

    // ---- one moulded knuckle pad, bent around the back of the hand ------
    // Per-finger tabs were the first thing tried and they read as tiles glued
    // to a mitten: a real guard is a single piece that follows the hand's
    // curvature, and the curvature is what sells it.
    const kzMid = FINGERS.reduce((a, f) => a + (-0.012 - f.len[0]), 0) / FINGERS.length;
    const R = 0.15; // match the palm's own dome or the pad's edges sink into it
    const guard = new RoundedBoxGeometry(0.070, 0.0062, 0.027, seg(5, 3), 0.0026);
    const gp = guard.attributes.position;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i);
      let y = gp.getY(i);
      let z = gp.getZ(i);
      const xn = (sign * x) / (PALM_W / 2);
      // knuckle swells lift the outer face only
      if (y > 0) {
        for (const f of FINGERS) y += 0.0024 * Math.exp(-(((xn * (PALM_W / 2) - f.x) / 0.011) ** 2));
      }
      z += Math.max(0, -xn) * 0.011 + Math.max(0, xn) * 0.004;
      gp.setXYZ(i, x, y, z);
    }
    bendAcross(guard, R);
    guard.rotateX(-0.1);
    guard.translate(sign * 0.002, PALM_H / 2 - 0.0005, kzMid + 0.004);
    sb.addRigid(guard, ARMOUR, wrist, C.plate);

    // ---- piping around the palm silhouette ------------------------------
    sb.addRigid(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(palmOutline(sign, 0.0005, 0.0009), true),
        seg(72, 34),
        0.0011,
        seg(6, 4),
        true,
      ),
      FABRIC,
      wrist,
      C.seam,
    );

    // Web gussets: the darker panels that let the fingers spread.
    for (let i = 0; i < FINGERS.length - 1; i++) {
      const a = FINGERS[i];
      const b = FINGERS[i + 1];
      const g = new RoundedBoxGeometry(0.010, 0.016, 0.020, 2, 0.004);
      g.translate((sign * (a.x + b.x)) / 2, 0, -0.012 - (a.len[0] + b.len[0]) / 2 - 0.008);
      sb.addRigid(g, FABRIC, wrist, C.shellDeep);
    }
  }

  _fingerParts(sb) {
    for (const { spec: f, chain } of this.chains) {
      for (let i = 1; i < 4; i++) {
        const rB = f.r * (1 - (i - 1) * 0.11);
        const rT = f.r * (1 - i * 0.13);
        // Hand the cap that overlaps the joint back to the bone behind it, so
        // a closing finger creases instead of two capsules shearing through
        // each other. This is the whole reason for skinning the thing.
        const blend = (x, y, z) => smooth(z, -rB * 1.15, rB * 0.45);
        sb.addRigid(phalanxGeo(f.len[i], rB, rT), FABRIC, chain[i], C.shell, blend);
        sb.addRigid(
          fingerShellGeo(-0.001, -f.len[i] * 0.92, rB, rT, Math.PI * 0.66, false),
          GRIP,
          chain[i],
          C.grip,
          blend,
        );
        // One plate per finger, on the proximal phalanx, exactly as a real
        // glove has it. Banding every segment reads as a robot linkage.
        if (i === 1) {
          sb.addRigid(
            fingerShellGeo(
              -f.len[i] * 0.12,
              -f.len[i] * 0.58,
              rB * 1.02,
              rT * 1.05,
              Math.PI * 0.34,
              true,
              1.05,
            ),
            ARMOUR,
            chain[i],
            C.plate,
          );
        }
      }
    }
  }

  _thumbParts(sb) {
    const chain = this.thumb.chain;
    for (let i = 0; i < 3; i++) {
      const rB = THUMB_R[i];
      const rT = THUMB_R[i] * 0.88;
      // The metacarpal's parent is the wrist, and blending a thumb root into
      // the palm just smears it -- only the two moving joints get a crease.
      const blend = i === 0 ? null : (x, y, z) => smooth(z, -rB * 1.15, rB * 0.45);
      sb.addRigid(phalanxGeo(THUMB_LEN[i], rB, rT), FABRIC, chain[i], C.shell, blend);
      sb.addRigid(
        fingerShellGeo(-0.001, -THUMB_LEN[i] * 0.9, rB, rT, Math.PI * 0.68, false),
        GRIP,
        chain[i],
        C.grip,
        blend,
      );
      if (i === 1) {
        sb.addRigid(
          fingerShellGeo(-0.005, -THUMB_LEN[i] * 0.62, rB * 1.02, rT * 1.05, Math.PI * 0.34, true, 1.05),
          ARMOUR,
          chain[i],
          C.plate,
        );
      }
    }
  }

  _cuffParts(sb) {
    const sign = this.sign;
    const wrist = this.wrist;

    // Flared gauntlet, sampled from a curve rather than typed as corner points:
    // LatheGeometry interpolates its profile linearly, so a handful of points
    // gives a cuff with visible kinks running around it.
    const L = 0.044;
    const profile = [];
    for (let i = 0; i <= 14; i++) {
      const u = i / 14;
      profile.push(
        new THREE.Vector2(0.0288 + 0.0052 * u * u + 0.0016 * Math.sin(u * Math.PI * 3), u * L),
      );
    }
    profile.push(new THREE.Vector2(0.0300, L + 0.002)); // rolled lip
    const cuff = latheZ(profile, seg(32, 18));
    cuff.scale(1.16, 0.7, 1); // an arm is an ellipse, not a pipe
    sb.addRigid(cuff, FABRIC, wrist, C.panel);

    const strap = new THREE.TorusGeometry(0.0308, 0.0030, seg(8, 5), seg(30, 18));
    strap.scale(1.16, 0.7, 1);
    strap.translate(0, 0, 0.009);
    sb.addRigid(strap, ARMOUR, wrist, C.plate);

    // A buckle and two rivets: the detail that says "gear" rather than "mesh".
    const buckle = new RoundedBoxGeometry(0.016, 0.007, 0.011, 2, 0.002);
    buckle.translate(sign * 0.0345, 0.001, 0.009);
    sb.addRigid(buckle, METAL, wrist, C.metal);

    for (const dz of [-0.005, 0.005]) {
      const r = new THREE.CylinderGeometry(0.0018, 0.0018, 0.002, seg(10, 6));
      r.rotateZ(Math.PI / 2);
      r.translate(sign * 0.032, 0.012, 0.006 + dz);
      sb.addRigid(r, METAL, wrist, C.metal);
    }
  }

  /* ---------------------------------------------------------------- */
  /* forearm                                                           */
  /* ---------------------------------------------------------------- */

  _buildForearm() {
    // Separate from the hand so it can be stretched between a shoulder anchor
    // and wherever the wrist ends up, instead of rigidly following the camera.
    //
    // Two bones, and they are *siblings* rather than a chain. The arm has to
    // stretch to reach -- the hold distance runs from 34 cm out to 1.5 m -- and
    // a z-scaled parent shears every rotated child beneath it. Driving two
    // independent bones from one IK solve sidesteps that, and skinning across
    // the pair rounds the elbow instead of intersecting two cones at an angle.
    this.forearm = new THREE.Group();
    this.forearm.name = `forearm_${this.side}`;

    const bA = bone('arm-fore');
    const bB = bone('arm-upper', 0, 0, BONE_FORE);
    this.forearm.add(bA, bB);
    this.forearm.updateMatrixWorld(true);
    this._armBones = [bA, bB];

    const sb = new SkinBuilder(this._armBones);
    // Parts are authored in the group's frame; the bind inverses put them in
    // the right bone space, so nothing here is baked. The transition zone is
    // deliberately wide -- it is what rounds the joint.
    const weights = (x, y, z) => {
      const w = smooth(z, BONE_FORE - 0.038, BONE_FORE + 0.038);
      return [0, 1 - w, 1, w];
    };

    const profile = [];
    const N = seg(34, 20);
    for (let i = 0; i <= N; i++) {
      const z = (i / N) * ARM_LEN;
      profile.push(new THREE.Vector2(this._sleeveRadius(z), z));
    }
    profile.push(new THREE.Vector2(0.030, ARM_LEN + 0.004)); // closes the far end
    sb.addWeighted(this._sleeveShape(latheZ(profile, seg(26, 16))), FABRIC, C.panel, weights);

    // armour plate along the top of the sleeve
    sb.addWeighted(
      this._sleeveShape(this._sleeveSector(0.09, 0.20, Math.PI * 0.72, Math.PI * 0.56, 8)),
      ARMOUR,
      C.sleevePlate,
      weights,
    );
    // a reinforced patch over the outside of the elbow
    sb.addWeighted(
      this._sleeveSector(BONE_FORE - 0.06, BONE_FORE + 0.06, Math.PI * 0.68, Math.PI * 0.64, 16),
      ARMOUR,
      C.sleevePlate,
      weights,
    );

    const strap = new THREE.TorusGeometry(this._sleeveRadius(0.05) + 0.0012, 0.0031, seg(8, 5), seg(30, 18));
    strap.translate(0, 0, 0.05);
    sb.addWeighted(this._sleeveShape(strap), ARMOUR, C.sleevePlate, weights);

    const mesh = skinnedMesh(sb.build(`forearm_${this.side}`), `forearm_${this.side}_skin`);
    this.forearm.add(mesh);
    mesh.bind(new THREE.Skeleton(this._armBones));
    this._armMesh = mesh;

    this.forearm.visible = false;
    this._sleeve = mesh; // back-compat alias
  }

  /**
   * Squash the sleeve into the cuff's ellipse at the wrist and let it round out
   * along the arm. Without this the round sleeve pokes out of the flattened
   * gauntlet and you can see straight into the cuff.
   *
   * Normals get the inverse scale rather than a recompute: the lathe seam
   * duplicates its vertices, so computeVertexNormals would leave a lit crease
   * running the length of the arm.
   */
  _sleeveShape(geo) {
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const k = smooth(p.getZ(i), 0, 0.11);
      const sx = lerp(1.14, 1, k);
      const sy = lerp(0.70, 1, k);
      p.setX(i, p.getX(i) * sx);
      p.setY(i, p.getY(i) * sy);
      if (n) {
        _nrm.set(n.getX(i) / sx, n.getY(i) / sy, n.getZ(i)).normalize();
        n.setXYZ(i, _nrm.x, _nrm.y, _nrm.z);
      }
    }
    return geo;
  }

  /** Sleeve silhouette: forearm swell, elbow, then the upper arm widening. */
  _sleeveRadius(z) {
    const base = lerp(0.0335, 0.056, z / ARM_LEN);
    const elbow = 0.006 * Math.exp(-(((z - BONE_FORE) / 0.075) ** 2));
    const tuck = z < 0.014 ? -0.004 * (1 - z / 0.014) : 0; // slides inside the cuff
    return base + elbow + tuck;
  }

  /**
   * An open shell hugging the sleeve between two z values.
   *
   * Lathed from the sleeve's own radius function rather than drawn as a cone
   * between the two end radii: the sleeve swells at the elbow, so a straight
   * cone dips inside it through the middle and the intersection shows up as a
   * sawtooth running down the arm.
   */
  _sleeveSector(z0, z1, thetaStart, thetaLength, segs) {
    const profile = [];
    for (let i = 0; i <= segs; i++) {
      const z = lerp(z0, z1, i / segs);
      profile.push(new THREE.Vector2(this._sleeveRadius(z) * 1.006 + 0.0007, z));
    }
    const g = new THREE.LatheGeometry(profile, seg(26, 16), thetaStart, thetaLength);
    g.rotateX(Math.PI / 2);
    g.computeVertexNormals();
    return g;
  }

  /* ---------------------------------------------------------------- */
  /* pose                                                              */
  /* ---------------------------------------------------------------- */

  /**
   * @param {number} curl  0 = flat, 1 = fist
   * @param {number} pinch 0..1 index+thumb toward each other
   * @param {number} point 0..1 index straight, other fingers closed
   */
  setPose(curl, pinch = 0, point = 0) {
    const sig = curl * 1000 + pinch * 31 + point * 7;
    if (Math.abs(sig - this._applied) < 0.4) return;
    this._applied = sig;
    this.curl = curl;
    this.pinch = pinch;
    this.point = point;

    this.chains.forEach(({ chain }, fi) => {
      const isIndex = fi === 0;
      let c = curl;
      if (point > 0) c = isIndex ? curl * (1 - point) : Math.max(curl, point * 0.95);
      if (pinch > 0 && isIndex) c = Math.max(c, pinch * 0.62);
      // Fingers run along -Z and the palm faces -Y, so curling is a *negative*
      // rotation about X. Positive would hyperextend them over the knuckles.
      // Metacarpals barely move; the fold happens at the knuckles.
      chain[0].rotation.x = -c * 0.05 * (fi >= 2 ? 1 : 0.4);
      chain[1].rotation.x = -c * 1.35;
      chain[2].rotation.x = -c * 1.5;
      chain[3].rotation.x = -c * 1.1;
      // splay closes as the hand shuts
      chain[0].rotation.y = this.sign * (0.06 - c * 0.05) * (fi - 1.2);
    });

    const t = this.thumb.chain;
    const tc = Math.max(curl * 0.85, pinch);
    t[0].rotation.set(tc * 0.25, this.sign * (0.62 - tc * 0.42), this.sign * (-0.28 - tc * 0.18));
    t[1].rotation.x = -tc * 0.72;
    t[2].rotation.x = -tc * 0.62;
  }

  /** World positions of all 25 joints, in the logger's canonical order. */
  jointWorldPositions(out = []) {
    out.length = 0;
    for (const name of JOINT_ORDER) {
      const j = this.joints[name];
      if (!j) {
        out.push(null);
        continue;
      }
      const p = j.getWorldPosition(_tmp);
      out.push([r4(p.x), r4(p.y), r4(p.z)]);
    }
    return out;
  }

  /** Drive this rig from a live WebXR hand so the visual matches the data. */
  copyFromXRJoints(xrJoints) {
    let any = false;
    for (const name of JOINT_ORDER) {
      const src = xrJoints[name];
      const dst = this.joints[name];
      if (!src || !dst || !src.visible) continue;
      any = true;
      // XR joints are all siblings in world space; our rig is a chain, so pose
      // it by writing each joint's world transform back through its parent.
      dst.matrixWorld.copy(src.matrixWorld);
      dst.matrix.copy(src.matrixWorld);
      if (dst.parent) {
        _m.copy(dst.parent.matrixWorld).invert();
        dst.matrix.premultiply(_m);
      }
      dst.matrix.decompose(dst.position, dst.quaternion, dst.scale);
    }
    return any;
  }

  setVisible(v) {
    this.root.visible = v;
    this.forearm.visible = v && this._armEnabled;
  }

  /** Run a bent two-bone arm from the wrist back toward a shoulder point. */
  aimForearm(shoulderWorld, wristWorld) {
    this._armEnabled = true;
    this.forearm.visible = this.root.visible;

    _dir.subVectors(shoulderWorld, wristWorld);
    const span = Math.max(0.14, _dir.length());
    _dir.divideScalar(span);

    // Start where the gauntlet ends rather than at the wrist joint, so the
    // sleeve slides into the cuff instead of sprouting from inside the hand.
    // The group keeps identity rotation, which lets both bones below be placed
    // with plain world-space offsets.
    _start.copy(wristWorld).addScaledVector(_dir, 0.030);
    this.forearm.position.copy(_start);
    this.forearm.quaternion.identity();

    // Two equal bones. Inside a real arm's reach they keep their true length,
    // which is what drops the elbow to where an elbow goes -- solving for
    // length instead pins it out sideways at shoulder height. Past full
    // extension they stretch, because the desktop hold distance runs out to
    // 1.5 m and a gap in the sleeve is worse than a slightly long humerus.
    const reach = Math.max(0.06, span - 0.030);
    const half = Math.max(reach * 0.505, BONE_FORE);
    const bend = Math.sqrt(Math.max(0, half * half - (reach * 0.5) ** 2));
    // The elbow hangs below the shoulder-to-wrist line, never above it.
    _perp.set(0, -1, 0).addScaledVector(_dir, _dir.y);
    if (_perp.lengthSq() < 1e-6) _perp.set(1, 0, 0);
    _perp.normalize();
    _elbow.copy(_start).addScaledVector(_dir, reach * 0.5).addScaledVector(_perp, bend);

    const [bA, bB] = this._armBones;
    _v.subVectors(_elbow, _start);
    const l1 = Math.max(0.04, _v.length());
    bA.position.set(0, 0, 0);
    aim(bA.quaternion, _v);
    bA.scale.set(1, 1, l1 / BONE_FORE);

    _v2.subVectors(shoulderWorld, _elbow);
    const l2 = Math.max(0.04, _v2.length());
    bB.position.copy(_v);
    aim(bB.quaternion, _v2);
    bB.scale.set(1, 1, l2 / BONE_UPPER);
  }

  hideForearm() {
    this._armEnabled = false;
    this.forearm.visible = false;
  }

  /** What this rig costs to draw, for the perf readout. */
  static get detail() {
    return { headset: HEADSET, scale: DETAIL };
  }

  stats() {
    const tri = (m) => {
      const g = m.geometry;
      return (g.index ? g.index.count : g.attributes.position.count) / 3;
    };
    return {
      calls: this.mesh.material.length + this._armMesh.material.length,
      triangles: Math.round(tri(this.mesh) + tri(this._armMesh)),
      bones: this.bones.length,
    };
  }
}

const _tmp = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _start = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _aimM = new THREE.Matrix4();
const _origin = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _nrm = new THREE.Vector3();

/**
 * Point a quaternion's +Z down `v`, with roll pinned to world up.
 *
 * setFromUnitVectors would do the aiming in one line but leaves the roll free,
 * and the sleeve carries an armour plate that has to stay on top.
 */
function aim(q, v) {
  _aimM.lookAt(v, _origin, _up);
  q.setFromRotationMatrix(_aimM);
}

const r4 = (n) => Math.round(n * 10000) / 10000;

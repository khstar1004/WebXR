import * as THREE from 'three';
import { TUNING } from '../config.js';

/**
 * The operator you watch in third person: a Unitree G1, from Unitree's own
 * published robot description.
 *
 * This started as a hand-modelled soldier, which was the wrong answer to the
 * question the exhibit asks. The whole point of the session is that a person's
 * hands are producing training data *for a humanoid*; showing that humanoid
 * doing the work closes the loop, and showing the real one -- correct link
 * geometry, correct joint axes, correct limits -- makes the claim honest rather
 * than decorative.
 *
 * The asset is `unitree_ros/robots/g1_description` (BSD-3-Clause), baked from
 * URDF + 36 STLs into one .glb by `tools/bake-humanoid.mjs`. Every movable link
 * survives as a named node carrying its joint axis and limits in `userData`, so
 * everything below drives the robot the way a controller would: by joint angle,
 * inside the manufacturer's stated range.
 *
 * There is exactly one arm in this app. First person and third person are two
 * cameras onto the same robot, not two rigs -- the glove that used to be the
 * first-person hand is still built and still posed, because it is what the
 * logger samples and what supplies the fingertip every interaction tests
 * against, but it is never drawn. What you see reaching into the bay is this
 * arm, from both angles, and the Dex3 fingers close on the same grip value the
 * glove closes on.
 *
 * Two things are deliberately not faithful:
 *
 *   - **Scale.** A real G1 is about 1.32 m. The hall, the benches and every
 *     task's reach are built around a 1.7 m operator with eyes at
 *     `TUNING.eyeHeight`, so the model is scaled to stand where the operator
 *     stands. Scaling the robot is a lie about the robot; scaling the building
 *     would be a lie about all eight tasks. It lands the head almost exactly at
 *     eye height, which is what makes first person work at all.
 *   - **The right arm** is solved to wherever the live hand is, rather than
 *     replayed from a controller. That is the point: the arm you see is the arm
 *     you are driving.
 */

// A real G1 is 1.32 m; this stands it at 1.48.
//
// The height is not a styling choice, it is a reach constraint. Objects are
// held at a point defined off a 1.62 m operator's eye, roughly half a metre
// out in front. For the robot's hand to actually land there its shoulder has
// to be within arm's length of it, and its arm is 46 cm in its own units. Shrunk
// to its true height the shoulder drops to 1.24 m, the hand target sits 27 cm
// beyond its fingertips, and it spends the whole session grasping at air.
//
// The looming-in-first-person problem that shrinking was meant to solve is
// fixed properly instead, by FIRST_PERSON_LINKS below.
const STAND_HEIGHT = 1.48;

// What stays on screen in first person: the working arm, and nothing else. The
// operator is inside this robot, so its torso, head and far arm are all in the
// same place your own body is -- drawing them just fills the lower half of the
// frame with the inside of a chest plate.
const FIRST_PERSON_LINKS = /^right_(shoulder|elbow|wrist|hand)/;
// Rooted at the app base rather than page-relative: the smoke runner serves
// its page from /dev/, where a relative path fetched the SPA fallback HTML
// and the loader choked on '<!doctype'.
const URL = (import.meta.env?.BASE_URL || '/') + 'humanoid/g1.glb';

const clamp = THREE.MathUtils.clamp;

/** One driven revolute joint: the glTF node plus everything the URDF said. */
class Joint {
  constructor(node) {
    this.node = node;
    const e = node.userData || {};
    this.name = e.joint || node.name;
    this.axis = new THREE.Vector3().fromArray(e.axis || [0, 0, 1]).normalize();
    const lim = e.limit;
    this.lo = Number.isFinite(lim?.[0]) ? lim[0] : -Math.PI;
    this.hi = Number.isFinite(lim?.[1]) ? lim[1] : Math.PI;
    // The node's authored rotation is the joint *origin*; motion multiplies on
    // top of it, which is the same order the URDF means.
    this.bind = node.quaternion.clone();
    this.angle = 0;
    this.set(0);
  }

  set(a) {
    this.angle = clamp(a, this.lo, this.hi);
    this.node.quaternion.copy(this.bind).multiply(_q.setFromAxisAngle(this.axis, this.angle));
    return this.angle;
  }

  add(d) {
    return this.set(this.angle + d);
  }
}

export class Operator {
  /**
   * @param {THREE.Object3D} parent normally the player rig
   * @param {THREE.Object3D} model the loaded g1.glb scene
   */
  constructor(parent, model) {
    this.root = new THREE.Group();
    this.root.name = 'operator';
    parent.add(this.root);
    this.root.add(model);
    this.model = model;

    this.joints = new Map();
    this.links = new Map();
    model.traverse((o) => {
      if (o.name) this.links.set(o.name, o);
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        // A 1.3 m robot scaled up still has millimetre-scale panel gaps; the
        // default shadow bias stipples them badly at this size.
        o.frustumCulled = true;
      }
      if (o.userData?.joint && o.userData.joint !== 'base') {
        this.joints.set(o.userData.joint, new Joint(o));
      }
    });

    this._fitToHall();
    // Meshes are toggled, never nodes: hiding `torso_link` would take the arm
    // hanging off it with it.
    this._meshes = [];
    model.traverse((o) => {
      if (!o.isMesh) return;
      let link = o;
      while (link && !this.links.has(link.name)) link = link.parent;
      const name = link?.name || '';
      this._meshes.push({ mesh: o, first: FIRST_PERSON_LINKS.test(name), link: name, cut: false });
    });
    this._buildArm('right');
    this._buildArm('left');
    this._buildHand('right');
    this._buildHand('left');
    this._restPose();
    // Whatever the rest pose leaves the arm at is the seed every solve starts
    // from; capture it once the stance is set.
    for (const arm of [this.armL, this.armR]) arm.seed = arm.chain.map((j) => j.angle);
    this._measureReach();
    // How high the ankle rides above the floor in the rest stance. Crouching
    // folds the legs, which would otherwise drive the boots through the floor;
    // this is the reference the pelvis is dropped against every frame.
    this._ankleRest = this._ankleHeight();
    this.head = this.links.get('head_link') || null;

    this._walk = 0;
    this._speed = 0;
    this._prev = new THREE.Vector3();
    this._lean = 0;
    this._stretch = 0;
    this._third = false;
    // Where the body stands, in the parent's frame. Zero on desktop, where the
    // rig *is* the operator; in a headset the rig is the room and the body has
    // to go where the head actually is -- see `updateXR`.
    this.anchor = new THREE.Vector3();
    // The waist, in URDF order. Logged next to the arms: a lean is part of how
    // the hand got where it got, and a replay without it stands up straight
    // while the arm reaches for a bench it can no longer touch.
    this.waist = ['waist_yaw_joint', 'waist_roll_joint', 'waist_pitch_joint']
      .map((n) => this.joints.get(n))
      .filter(Boolean);
    this._reachL = 0;
    this.setThirdPerson(false);
  }

  /** Load the baked description. Rejects if it is missing -- there is no fallback. */
  static async load(parent, url = URL) {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url);
    return new Operator(parent, gltf.scene);
  }

  /* ---------------------------------------------------------------- */

  /**
   * Stand the robot on the floor at the height the hall was built for.
   *
   * Measured rather than hard-coded: the URDF's pelvis is the base link and
   * sits some way up the legs, so both the scale and the drop to the floor come
   * from the model's own rest-pose bounds.
   */
  _fitToHall() {
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    this.nativeHeight = size.y;
    const s = STAND_HEIGHT / size.y;
    this.model.scale.setScalar(s);
    this.model.position.y = -box.min.y * s;
    this.model.updateMatrixWorld(true);
    this.scaleFactor = s;
  }

  /**
   * How far the arm reaches: the sum of its own link offsets, scaled.
   *
   * Asking the solver instead -- point it five metres away and measure -- looks
   * more honest and is not: for an unreachable target CCD settles wherever it
   * settles, and the same arm answered 59 cm one run and 45 cm the next. The
   * kinematic chain length does not have opinions.
   */
  _measureReach() {
    let total = 0;
    for (const j of this.armR.chain.slice(1)) total += j.node.position.length();
    total += this.armR.palm.position.length();
    // Backed off 7%: the sum is an upper bound the arm cannot actually hit,
    // because the offsets are not colinear and the shoulder roll runs out of
    // travel first. Overstating it delays the lean until after the hand has
    // already fallen behind, which is exactly when it is too late to help.
    this.armReach = total * this.scaleFactor * 0.93;
  }

  /**
   * Cache one arm as an IK chain ending at the palm.
   *
   * The palm sits on a fixed joint the baker folded away, so the end effector is
   * re-created here as an empty at the URDF's `*_hand_palm_joint` offset. Links
   * inside the model are still in the URDF's own frame (x forward, y left,
   * z up) -- only the root was rotated into glTF's -- so that offset can be
   * used exactly as the URDF states it.
   */
  _buildArm(side) {
    const chain = [
      `${side}_shoulder_pitch_joint`,
      `${side}_shoulder_roll_joint`,
      `${side}_shoulder_yaw_joint`,
      `${side}_elbow_joint`,
      `${side}_wrist_roll_joint`,
      `${side}_wrist_pitch_joint`,
      `${side}_wrist_yaw_joint`,
    ].map((n) => this.joints.get(n));
    if (chain.some((j) => !j)) throw new Error(`operator: ${side} arm incomplete in g1.glb`);

    // The palm rides a fixed joint the baker folds away, so the end effector is
    // an empty at the URDF's own `*_hand_palm_joint` offset, pushed out to the
    // middle of the grip. Links inside the model are still in the URDF's frame
    // (x forward, y left, z up) -- only the root was rotated into glTF's -- so
    // the offset is used exactly as the URDF states it.
    const palm = new THREE.Object3D();
    palm.name = `${side}_palm`;
    palm.position.set(0.0415 + 0.045, side === 'left' ? 0.003 : -0.003, 0);
    chain[chain.length - 1].node.add(palm);

    this[side === 'left' ? 'armL' : 'armR'] = { chain, palm, side, seed: null };
    if (side === 'right') this.shoulderNode = chain[0].node;
  }

  /**
   * Cache the Dex3-1 finger joints and work out which way each one closes.
   *
   * The limits are asymmetric and mirrored between hands -- the index curls
   * 0..+1.57 on one side and the thumb runs -1.75..0 -- so rather than hard-code
   * fourteen signs, each joint closes toward whichever of its own limits is
   * further from zero. That reads the direction straight off the manufacturer's
   * description and mirrors itself for free.
   */
  _buildHand(side) {
    const spec = [
      [`${side}_hand_thumb_0_joint`, 0.35],
      [`${side}_hand_thumb_1_joint`, 0.9],
      [`${side}_hand_thumb_2_joint`, 0.75],
      [`${side}_hand_index_0_joint`, 0.42],
      [`${side}_hand_index_1_joint`, 0.75],
      [`${side}_hand_middle_0_joint`, 0.42],
      [`${side}_hand_middle_1_joint`, 0.75],
    ];
    const fingers = [];
    for (const [name, gain] of spec) {
      const j = this.joints.get(name);
      if (!j) continue;
      const closed = (Math.abs(j.hi) >= Math.abs(j.lo) ? j.hi : j.lo) * gain;
      fingers.push({ joint: j, closed });
    }
    this[side === 'left' ? 'handL' : 'handR'] = fingers;
  }

  /** @param {number} grip 0 = open, 1 = closed */
  setGrip(side, grip) {
    const fingers = side === 'left' ? this.handL : this.handR;
    const g = clamp(grip, 0, 1);
    for (const f of fingers) f.joint.set(f.closed * g);
  }

  /**
   * A stance to sit in when nothing is driving the joints.
   *
   * The URDF zero pose has both arms straight down with the elbows folded
   * forward at a right angle, which reads as a robot in its shipping crate.
   */
  _restPose() {
    const set = (n, a) => this.joints.get(n)?.set(a);
    for (const side of ['left', 'right']) {
      const sgn = side === 'left' ? 1 : -1;
      set(`${side}_shoulder_pitch_joint`, 0.22);
      set(`${side}_shoulder_roll_joint`, sgn * 0.18);
      set(`${side}_shoulder_yaw_joint`, 0);
      set(`${side}_elbow_joint`, 0.55);
      set(`${side}_wrist_roll_joint`, 0);
      set(`${side}_wrist_pitch_joint`, 0);
      set(`${side}_wrist_yaw_joint`, 0);
      // A shade of knee bend: locked-straight legs read as a mannequin.
      set(`${side}_hip_pitch_joint`, -0.12);
      set(`${side}_knee_joint`, 0.26);
      set(`${side}_ankle_pitch_joint`, -0.14);
    }
  }

  /* ---------------------------------------------------------------- */
  /* IK                                                                */
  /* ---------------------------------------------------------------- */

  /**
   * Cyclic coordinate descent onto `target`.
   *
   * Analytic IK would need the arm decomposed into a spherical shoulder plus a
   * hinge, and the G1's shoulder is three stacked single-axis joints with
   * asymmetric limits -- the decomposition is fiddly and breaks the moment the
   * limits bite. CCD needs none of it: it only ever asks one joint at a time
   * "rotate about your own axis to bring the palm closer", which is exactly the
   * form the URDF already gives, limits included. Seven joints and a handful of
   * passes is nothing next to the rest of the frame.
   */
  _solveArm(arm, target, iterations = 26) {
    // Out past the arm's length there is no pose that reaches, so spend a
    // fraction of the effort: it is the body's job from here (see the weight
    // shift in `update`), and grinding a full solve every frame to arrive at
    // the same unreachable answer was costing more than the rest of the frame.
    const reachable =
      this.shoulderWorld(arm.side, _reach2).distanceTo(target) < this.armReach;

    // Try continuing from where the arm already is: when the target has barely
    // moved this converges on the first pass for almost nothing, and it keeps
    // the pose temporally stable.
    const near = this._ccd(arm, target, reachable ? iterations : 8, false);
    if (near < 0.012 || !reachable) return near;

    // It did not get there, which usually means the joints have walked into
    // their limits chasing a moving target and pinned -- the classic CCD trap.
    // Measured out of a contorted pose the same arm "reached" 46 cm; out of the
    // rest pose, 59 cm. So try again from the rest stance and keep whichever
    // actually landed closer.
    const held = arm.chain.map((j) => j.angle);
    const fresh = this._ccd(arm, target, iterations, true);
    if (fresh <= near) return fresh;
    for (let i = 0; i < arm.chain.length; i++) arm.chain[i].set(held[i]);
    arm.chain[0].node.updateWorldMatrix(false, true);
    return near;
  }

  /** One CCD run. @param {boolean} reseed start from the rest stance */
  _ccd(arm, target, iterations, reseed) {
    const { chain, palm } = arm;
    const rootNode = chain[0].node;
    if (reseed && arm.seed) for (let i = 0; i < chain.length; i++) chain[i].set(arm.seed[i]);
    for (let pass = 0; pass < iterations; pass++) {
      if (pass > 0 && this._converged(arm, target)) break;
      for (let i = chain.length - 1; i >= 0; i--) {
        const j = chain[i];
        // Only this joint's subtree can have moved since the last refresh --
        // the pass runs tip to root, so everything above it is still current.
        // Refreshing from the arm root instead re-transformed every mesh in
        // the arm, seven times a pass.
        j.node.updateWorldMatrix(false, true);
        palm.getWorldPosition(_end);
        j.node.getWorldPosition(_pivot);
        _axis.copy(j.axis).transformDirection(j.node.matrixWorld).normalize();

        // Both vectors flattened into the plane the joint can actually turn in.
        _toEnd.subVectors(_end, _pivot);
        _toEnd.addScaledVector(_axis, -_axis.dot(_toEnd));
        _toTarget.subVectors(target, _pivot);
        _toTarget.addScaledVector(_axis, -_axis.dot(_toTarget));
        if (_toEnd.lengthSq() < 1e-8 || _toTarget.lengthSq() < 1e-8) continue;
        _toEnd.normalize();
        _toTarget.normalize();

        const cos = clamp(_toEnd.dot(_toTarget), -1, 1);
        const sign = Math.sign(_cross.crossVectors(_toEnd, _toTarget).dot(_axis)) || 1;
        // Damped, ramping up over the passes. Both extremes were tried and both
        // are worse: a hard cap throttles convergence, and no cap at all makes
        // the shoulder overshoot so far that the chain oscillates and settles
        // 14 cm out. Small early steps let the wrist contribute before the
        // shoulder has thrown the arm somewhere it cannot recover from.
        const step = 0.3 + (pass / iterations) * 1.1;
        j.add(clamp(sign * Math.acos(cos), -step, step));
      }
    }
    rootNode.updateWorldMatrix(false, true);
    return palm.getWorldPosition(_end).distanceTo(target);
  }

  /** @returns {boolean} true once the palm is within a few millimetres. */
  _converged(arm, target) {
    return arm.palm.getWorldPosition(_end).distanceTo(target) < 0.004;
  }

  /* ---------------------------------------------------------------- */

  /**
   * World position of a shoulder joint -- the anchor the glove's sleeve runs
   * to in first person.
   */
  shoulderWorld(side, out = new THREE.Vector3()) {
    const j = this.joints.get(`${side}_shoulder_roll_joint`);
    return (j ? j.node : this.root).getWorldPosition(out);
  }

  /**
   * How far in front of the eye the hand can still be placed.
   *
   * The arm reaches `armReach` from the shoulder, the shoulder sits below and
   * behind the eye, and the waist lean buys a little more -- so this is not the
   * arm length, it is what the wheel is allowed to scroll to.
   */
  get workingReach() {
    return this.armReach + 0.22;
  }

  /**
   * Height of the lower ankle above the floor, in the rig's frame.
   *
   * Measured rather than derived: the squat relationship between hip, knee and
   * ankle is easy to write down and easy to get subtly wrong, and being wrong
   * means the boots sink into the floor or hover above it. Reading the joint
   * back and translating the pelvis by the difference is exact in one step,
   * because a translation cannot change the pose it is measuring.
   */
  _ankleHeight() {
    let lowest = Infinity;
    for (const side of ['left', 'right']) {
      const a = this.links.get(`${side}_ankle_roll_link`);
      if (!a) continue;
      a.updateWorldMatrix(true, false);
      a.getWorldPosition(_foot);
      lowest = Math.min(lowest, _foot.y);
    }
    if (!Number.isFinite(lowest)) return 0;
    let base = 0;
    if (this.root.parent) {
      this.root.parent.getWorldPosition(_rigAt);
      base = _rigAt.y;
    }
    return lowest - base - this.root.position.y;
  }

  /** How far the palm is from where it was asked to be, this frame. */
  get reachError() {
    return this._reach || 0;
  }

  /**
   * The point a third-person shot should frame.
   *
   * Not `head_link`'s origin: the URDF hangs the head off a joint 5 cm *below*
   * the torso origin and puts the skull back up inside the mesh, so that node
   * sits around the collarbone. The shoulder midpoint plus a head's height is
   * both stable and actually where you would point a camera.
   */
  headWorld(out = new THREE.Vector3()) {
    this.shoulderWorld('left', out);
    this.shoulderWorld('right', _reach);
    return out.add(_reach).multiplyScalar(0.5).setY(Math.max(out.y, _reach.y) + 0.16);
  }

  /** World position of the palm the live hand is driving. */
  palmWorld(side = 'right', out = new THREE.Vector3()) {
    return (side === 'left' ? this.armL : this.armR).palm.getWorldPosition(out);
  }

  /**
   * Same robot, same arm, both views -- but in first person everything except
   * the working arm is switched off. You are standing inside this machine;
   * its chest is where your chest is.
   */
  setThirdPerson(on) {
    this._third = on;
    for (const m of this._meshes) m.mesh.visible = (on || m.first) && !m.cut;
  }

  /**
   * Take whole links off the robot -- the legs of a machine mounted on a
   * column, say. Meshes only, as everywhere here: the nodes stay so the chain
   * above them keeps its frame. Survives every later visibility toggle.
   * @param {RegExp|null} re matched against the link name
   */
  setLinkFilter(re) {
    for (const m of this._meshes) m.cut = !!re && re.test(m.link);
    this.setThirdPerson(this._third);
  }

  /**
   * Third person in a corner has nowhere to put the boom, and a camera 30 cm
   * behind the head is inside the torso looking at the inside of a shoulder.
   * Dropping the body there degrades to a first-person-ish shot instead of
   * filling the frame with backfaces.
   */
  setOccluding(tooClose) {
    if (!this._third) return; // first person already draws only the arm
    for (const m of this._meshes) m.mesh.visible = (!tooClose || m.first) && !m.cut;
  }

  setVisible(v) {
    this.root.visible = v;
  }

  /**
   * @param {number} dt
   * @param {number} pitch camera pitch, radians
   * @param {THREE.Vector3} rigPos world position of the rig this frame
   * @param {THREE.Vector3|null} handTarget where the live hand is, or null
   * @param {number} grip 0..1, the same value the glove's fingers close on
   * @param {number} crouch 0 standing, 1 fully crouched
   * @param {THREE.Vector3|null} leftTarget where the other hand is, if tracked
   * @param {number} leftGrip 0..1 for the left fingers when `leftTarget` is set
   */
  update(dt, pitch, rigPos, handTarget, grip = 0, crouch = 0, leftTarget = null, leftGrip = 0.25) {
    // Ground speed, smoothed: the gait should not stutter on a dropped frame.
    _v.subVectors(rigPos, this._prev).setY(0);
    this._prev.copy(rigPos);
    const inst = dt > 0 ? _v.length() / dt : 0;
    this._speed += (inst - this._speed) * Math.min(1, dt * 8);

    const moving = clamp(this._speed / TUNING.walkSpeed, 0, 1.6);
    this._walk += dt * (3.2 + this._speed * 0.9) * Math.min(1, moving * 2.4);
    const swing = Math.sin(this._walk) * Math.min(0.5, moving * 0.46);

    // Gait, inside the URDF's own limits. The knee only bends one way, which
    // `Joint.set` enforces for free.
    //
    // The rest stance already encodes the squat relationship: the knee sits at
    // 0.26 with the hip and ankle at half of it, negated. Holding that ratio as
    // the knee folds is what keeps the torso upright instead of pitching the
    // whole machine forward on the way down.
    const set = (n, a) => this.joints.get(n)?.set(a);
    const knee = 0.26 + crouch * 1.45;
    for (const side of ['left', 'right']) {
      const s = side === 'left' ? 1 : -1;
      const ph = swing * s * (1 - crouch * 0.7); // barely any stride when down
      set(`${side}_hip_pitch_joint`, -knee / 2 + ph);
      set(`${side}_knee_joint`, knee + Math.max(0, -ph) * 1.5);
      set(`${side}_ankle_pitch_joint`, -knee / 2 - Math.max(0, -ph) * 0.6);
    }

    // Look and lean. The waist carries a share of the pitch so the machine
    // stoops to the bench rather than craning a fixed torso.
    this._lean += (clamp(pitch, -1.2, 0.7) - this._lean) * Math.min(1, dt * 10);

    // ...and it leans further when the hand is out past the arm's reach. The
    // G1's arm is about 59 cm from shoulder to palm at this scale, while the
    // desktop hold distance runs well beyond that; without this the hand
    // simply stops short of whatever it is meant to be holding. Leaning is
    // both the honest fix and what a body actually does to reach something.
    let stretch = 0;
    if (handTarget) {
      const over = this.shoulderWorld('right', _reach).distanceTo(handTarget) - this.armReach;
      stretch = clamp(over / 0.2, 0, 1);
    }
    this._stretch += (stretch - this._stretch) * Math.min(1, dt * 9);
    set('waist_pitch_joint', -this._lean * 0.45 + this._stretch * 0.5);
    set('waist_roll_joint', 0);
    // Twisting left carries the right shoulder forward -- the other half of how
    // a body reaches something its arm alone cannot.
    set('waist_yaw_joint', this._stretch * 0.45);

    // Weight shift: the pelvis travels toward the work and the stance opens up
    // under it. Kept small deliberately -- there is no foot IK here, so past a
    // few centimetres the boots would visibly skate.
    if (handTarget && this._stretch > 0.001 && this.root.parent) {
      this.root.parent.updateMatrixWorld(true);
      _lean3.copy(handTarget);
      this.root.parent.worldToLocal(_lean3).sub(this.anchor).setY(0);
      if (_lean3.lengthSq() > 1e-6) _lean3.normalize().multiplyScalar(this._stretch * 0.19);
      else _lean3.set(0, 0, 0);
    } else _lean3.set(0, 0, 0);
    const shiftK = Math.min(1, dt * 9);
    this.root.position.x += (this.anchor.x + _lean3.x - this.root.position.x) * shiftK;
    this.root.position.z += (this.anchor.z + _lean3.z - this.root.position.z) * shiftK;

    // Drop the pelvis by exactly as much as folding the legs lifted the feet,
    // so the boots stay on the floor through the whole squat, plus a little
    // walk bob on top.
    this.root.position.y =
      this._ankleRest - this._ankleHeight() + Math.abs(Math.sin(this._walk)) * 0.012 * moving;
    for (const side of ['left', 'right']) {
      const knee = this.joints.get(`${side}_knee_joint`);
      if (knee) knee.set(knee.angle + this._stretch * 0.2);
      const ankle = this.joints.get(`${side}_ankle_pitch_joint`);
      if (ankle) ankle.set(ankle.angle - this._stretch * 0.22);
    }

    // Idle left arm, swinging against the legs -- unless a second hand is
    // tracked, in which case it is driven like the right one.
    if (!leftTarget) {
      set('left_shoulder_pitch_joint', 0.22 - swing * 0.6);
      set('left_elbow_joint', 0.55 + Math.abs(swing) * 0.2);
    }

    // The body was just moved and bent; bring the whole tree up to date before
    // the solver reads a shoulder off it. Otherwise the first CCD pass works
    // from last frame's transforms, which in a headset -- where the anchor and
    // yaw move every frame -- puts the palm a stride behind the hand.
    this.root.updateWorldMatrix(true, true);

    // ...and the arms go wherever the operator's hands are, with the fingers
    // closing on whatever the gloves are doing.
    if (handTarget) this._reach = this._solveArm(this.armR, handTarget);
    else this._reach = 0;
    if (leftTarget) this._reachL = this._solveArm(this.armL, leftTarget);
    else this._reachL = 0;
    this.setGrip('right', grip);
    this.setGrip('left', leftTarget ? leftGrip : 0.25); // a relaxed idle curl, not a flat paddle
  }

  /**
   * The headset version of `update`.
   *
   * On desktop the rig is the operator: the camera hangs off it at eye height
   * and the body stands at its origin. In a headset the rig is the *room* --
   * the reference space -- and the head wanders around inside it, so the body
   * has to be walked under the head and turned to face where it looks before
   * the arms are solved onto the hands. Nothing here is drawn (the robot is
   * hidden in XR: you are standing inside it) but the joint angles it settles
   * on are what the logger writes, and without this pass a headset episode
   * carried the rest pose 30 times a second.
   *
   * @param {THREE.Vector3} headPos world
   * @param {THREE.Quaternion} headQuat world
   * @param {THREE.Vector3|null} rightTarget world grab point of the right hand
   * @param {THREE.Vector3|null} leftTarget world grab point of the left hand
   */
  updateXR(dt, headPos, headQuat, rightTarget, leftTarget, gripR = 0.25, gripL = 0.25) {
    const parent = this.root.parent;
    if (!parent) return;
    parent.updateWorldMatrix(true, false);
    _hl.copy(headPos);
    parent.worldToLocal(_hl);
    this.anchor.set(_hl.x, 0, _hl.z);

    // The body turns with the head's yaw and only its yaw; the pitch goes to
    // the waist through `update`, the way it does on desktop.
    _fwd.set(0, 0, -1).applyQuaternion(headQuat);
    const pitch = Math.asin(clamp(_fwd.y, -1, 1));
    _fwd.transformDirection(_inv.copy(parent.matrixWorld).invert()).setY(0);
    if (_fwd.lengthSq() > 1e-6) {
      const yaw = Math.atan2(-_fwd.x, -_fwd.z);
      let d = yaw - this.root.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.root.rotation.y += d * Math.min(1, dt * 10);
    }

    // A head lower than standing eye height is a bent knee, as on desktop.
    const crouch = clamp(
      (TUNING.eyeHeight - _hl.y) / (TUNING.eyeHeight - TUNING.crouchEyeHeight),
      0,
      1,
    );
    this.update(dt, pitch, headPos, rightTarget, gripR, crouch, leftTarget, gripL);
  }

  stats() {
    let meshes = 0;
    let tri = 0;
    let calls = 0;
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      calls += Array.isArray(o.material) ? o.material.length : 1;
      const g = o.geometry;
      tri += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return {
      meshes,
      calls,
      triangles: Math.round(tri),
      joints: this.joints.size,
      scale: +this.scaleFactor.toFixed(3),
      armReach: +this.armReach.toFixed(3),
      reachError: this._reach !== undefined ? +this._reach.toFixed(3) : null,
    };
  }
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _end = new THREE.Vector3();
const _pivot = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _toEnd = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _reach = new THREE.Vector3();
const _lean3 = new THREE.Vector3();
const _reach2 = new THREE.Vector3();
const _foot = new THREE.Vector3();
const _rigAt = new THREE.Vector3();
const _hl = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _inv = new THREE.Matrix4();

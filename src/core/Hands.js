import * as THREE from 'three';
import { TUNING } from '../config.js';
import { HandModel } from './HandModel.js';

/**
 * Unified "hand" abstraction.
 *
 * One code path serves three very different input devices, so every task and
 * every interactable only ever sees this shape:
 *
 *   hand.active      -- device is tracked this frame
 *   hand.position    -- world grab point (palm / hold point)
 *   hand.quaternion  -- world orientation of the grab frame
 *   hand.tip         -- world poke point (index fingertip / controller tip)
 *   hand.ray         -- {origin, dir} for distance picking (may be null)
 *   hand.grab        -- grab intent held down
 *   hand.grabStart / hand.grabEnd -- rising / falling edge this frame
 *   hand.pressStart  -- discrete "click" (desktop only; VR uses physical poke)
 *   hand.held        -- Grabbable currently carried, or null
 */
export class Hand {
  constructor(id, kind) {
    this.id = id;
    this.kind = kind; // 'desktop' | 'controller' | 'hand'
    this.active = false;
    this.position = new THREE.Vector3();
    this.quaternion = new THREE.Quaternion();
    this.tip = new THREE.Vector3();
    this.ray = null;
    // The one `{origin, dir}` this hand ever publishes as `ray`. Building a
    // fresh pair every frame for every hand was ~350 short-lived vectors a
    // second in a headset, and the collector paying for them is the same
    // thread that has to hand two eyes in before the deadline.
    this._rayStore = { origin: new THREE.Vector3(), dir: new THREE.Vector3() };
    this.grab = false;
    this.grabStart = false;
    this.grabEnd = false;
    this.pressStart = false;
    this.held = null;
    this.hoverTarget = null;
    this.hoverKind = null;
    this.model = null;
    this.velocity = new THREE.Vector3();
    this._prevPos = new THREE.Vector3();
    this._prevGrab = false;
  }

  _edges(dt) {
    this.grabStart = this.grab && !this._prevGrab;
    this.grabEnd = !this.grab && this._prevGrab;
    this._prevGrab = this.grab;
    if (dt > 0) {
      this.velocity.subVectors(this.position, this._prevPos).divideScalar(dt);
    }
    this._prevPos.copy(this.position);
  }
}

const _q2 = new THREE.Quaternion();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
// Controllers are held at a tilt relative to the palm.
const XR_GRIP_TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0, 0));

export class HandSystem {
  /**
   * @param {import('./Engine.js').Engine} engine
   * @param {import('./DesktopControls.js').DesktopControls} desktop
   */
  constructor(engine, desktop) {
    this.engine = engine;
    this.desktop = desktop;
    this.scene = engine.scene;

    // ---- desktop pseudo-hand -------------------------------------------
    this.desktopHand = new Hand('desktop', 'desktop');
    this.holdDist = TUNING.desktopHoldDist;
    // Held items ride on the aiming ray (only nudged down so they do not cover
    // the crosshair). Any lateral offset here becomes aiming error when you try
    // to drop something into a 7 cm socket.
    this._holder = new THREE.Object3D();
    this._holder.position.set(0, -0.035, -this.holdDist);
    engine.camera.add(this._holder);

    // A visible gloved hand, even without a headset: the whole point of the
    // exhibit is watching a hand perform the action, and it doubles as the
    // source of the 25-joint skeleton the logger records.
    this.desktopModel = new HandModel('right');
    this.desktopHand.model = this.desktopModel;
    this.scene.add(this.desktopModel.root, this.desktopModel.forearm);
    // The held object stays on the crosshair (aiming == placing), so the hand
    // grips it from the right instead of sitting between the eye and the
    // object -- otherwise you are looking straight down your own forearm.
    // Roll the palm a quarter turn so it faces the object instead of the
    // floor: fingers still point forward, but they now close leftward around
    // whatever sits on the crosshair.
    // The eye looks straight down the forearm, so a hand pointing forward is
    // pure foreshortening -- a fist-shaped blob. Turning the fingers to point
    // *across* the view puts the hand in profile, where it reads instantly.
    this._gripOffset = new THREE.Vector3(0.058, 0.038, 0.022); // camera space, ready
    this._restOffset = new THREE.Vector3(0.115, -0.155, 0.075); // camera space, idle
    this._ready = 0;
    this._handTilt = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(-0.28, 1.34, -0.18, 'YXZ'),
    );
    // Fallback shoulder, in camera space, for when no body is attached. With
    // an operator present `operator.shoulderWorld` wins: the arm has to leave
    // the joint you can actually see in third person, not an anchor picked to
    // make the first-person composition work.
    this._shoulderLocal = new THREE.Vector3(0.19, -0.20, 0.02);
    /** @type {import('./Operator.js').Operator|null} */
    this.operator = null;
    // Third person swaps the glove out for the robot's own arm, so the two are
    // never drawn at once. The hand still poses and still reports its fingertip
    // either way -- only the drawing stops.
    this.desktopModelVisible = true;

    // ---- XR hands -------------------------------------------------------
    this.xrHands = [];
    this.controllers = [];
    for (let i = 0; i < 2; i++) {
      const hand = new Hand(i === 0 ? 'left' : 'right', 'controller');
      const ctrl = engine.renderer.xr.getController(i);
      const grip = engine.renderer.xr.getControllerGrip(i);
      const xrhand = engine.renderer.xr.getHand(i);
      engine.rig.add(ctrl, grip, xrhand);

      // The same gloved rig the desktop uses -- posed by the trigger when
      // holding a controller, or driven joint-for-joint by hand tracking.
      const model = new HandModel(i === 0 ? 'left' : 'right');
      hand.model = model;
      model.hideForearm();
      model.setVisible(false);
      engine.scene.add(model.root, model.forearm);

      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.021, 0.06, 4, 8),
        new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.6, metalness: 0.3 }),
      );
      body.rotation.x = Math.PI / 2;
      body.position.z = 0.03;
      grip.add(body);

      const rayGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -1),
      ]);
      const rayLine = new THREE.Line(
        rayGeo,
        new THREE.LineBasicMaterial({ color: 0x31c8ff, transparent: true, opacity: 0.5 }),
      );
      rayLine.scale.z = 2.5;
      ctrl.add(rayLine);

      const tipDot = new THREE.Mesh(
        new THREE.SphereGeometry(0.011, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0x39d98a }),
      );
      tipDot.position.set(0, 0, -0.04);
      grip.add(tipDot);

      const c0 = { hand, ctrl, grip, xrhand, rayLine, body, tipDot, model, _gamepad: null };

      ctrl.addEventListener('connected', (e) => {
        c0._gamepad = e.data?.gamepad || null;
        hand.active = true;
        hand.kind = e.data?.hand ? 'hand' : 'controller';
        body.visible = hand.kind === 'controller';
        hand.id = e.data?.handedness || hand.id;
      });
      ctrl.addEventListener('disconnected', () => {
        hand.active = false;
        body.visible = false;
        model.setVisible(false);
      });

      // Trigger and grip both count as "grab" -- forgiving for first-time users.
      ctrl.addEventListener('selectstart', () => (hand._trigger = true));
      ctrl.addEventListener('selectend', () => (hand._trigger = false));
      ctrl.addEventListener('squeezestart', () => (hand._squeeze = true));
      ctrl.addEventListener('squeezeend', () => (hand._squeeze = false));

      this.controllers.push(c0);
      this.xrHands.push(hand);
    }

    // ---- other people's hands -------------------------------------------
    // Hands that belong to a peer in the room, driven by the network rather
    // than a device (see net/Multiplayer.js). They are real `Hand`s and they
    // appear in `active`, so a task asking "is anyone holding the wrench" gets
    // the true answer -- but they are `kind === 'remote'`, and the interaction
    // world never grabs, pokes or hovers on their behalf: their owner already
    // did that and sent the result.
    /** @type {Hand[]} */
    this.remoteHands = [];

    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
  }

  /** Register a network-driven hand. Returns it. */
  addRemoteHand(id) {
    const h = new Hand(id, 'remote');
    h.active = false;
    this.remoteHands.push(h);
    return h;
  }

  removeRemoteHand(h) {
    const i = this.remoteHands.indexOf(h);
    if (i >= 0) this.remoteHands.splice(i, 1);
    if (h.held) {
      h.held.held = null;
      h.held = null;
    }
    if (h.model) {
      h.model.setVisible(false);
      h.model.root.removeFromParent();
      h.model.forearm?.removeFromParent();
    }
  }

  /** Short controller rumble; silently does nothing on hand tracking. */
  pulse(hand, strength = 0.4, ms = 40) {
    const c = this.controllers.find((c) => c.hand === hand);
    const gp = c?.ctrl?.userData?.gamepad || c?._gamepad;
    const act = gp?.hapticActuators?.[0];
    if (act?.pulse) act.pulse(strength, ms);
  }

  /** Hands that are live this frame -- ours first, then the room's. */
  get active() {
    const local = this.engine.mode === 'xr'
      ? this.xrHands.filter((h) => h.active)
      : [this.desktopHand];
    if (!this.remoteHands.length) return local;
    for (const h of this.remoteHands) if (h.active) local.push(h);
    return local;
  }

  /** Only the hands this machine is driving. */
  get local() {
    return this.engine.mode === 'xr'
      ? this.xrHands.filter((h) => h.active)
      : [this.desktopHand];
  }

  /**
   * Wheel-driven reach. Capped at what the operator's arm can actually cover,
   * so scrolling out stops where the machine stops instead of leaving the held
   * object hanging in space beyond its fingertips.
   *
   * Only this path is capped, deliberately. An earlier version watched the
   * arm's reach error every frame and walked the distance back in, which
   * fought anything that set `holdDist` directly -- the task harness sets its
   * own reach and then waits for a placement that could no longer happen.
   */
  setHoldDistance(delta) {
    const [lo, hi] = TUNING.desktopHoldRange;
    const armed = this.operator ? Math.min(hi, this.operator.workingReach) : hi;
    this.holdDist = THREE.MathUtils.clamp(this.holdDist + delta, lo, Math.max(lo, armed));
    this._holder.position.z = -this.holdDist;
  }

  update(dt) {
    if (this.engine.mode === 'xr') {
      this.desktopModel.setVisible(false);
      this.desktopModel.hideForearm();
      this._updateXR(dt);
    } else {
      for (const c of this.controllers) c.model.setVisible(false);
      this._updateDesktop(dt);
    }
  }

  _updateDesktop(dt) {
    const h = this.desktopHand;
    const cam = this.engine.camera;
    h.active = true;
    this._holder.getWorldPosition(h.position);
    // The hold frame turns with the view but stays level. It used to be the
    // camera's full attitude, so looking down at a bin tipped whatever you
    // were carrying forty degrees with it -- a box does not do that in a
    // hand, and no socket with an attitude tolerance could ever be met that
    // way. Yaw only: the object is carried the way it was picked up.
    cam.getWorldQuaternion(this._q);
    _v3.set(0, 0, -1).applyQuaternion(this._q);
    _v3.y = 0;
    if (_v3.lengthSq() > 1e-6) {
      h.quaternion.setFromAxisAngle(_UP, Math.atan2(-_v3.x, -_v3.z));
    }
    h.tip.copy(h.position);

    const ray = h._rayStore;
    cam.getWorldPosition(ray.origin);
    ray.dir.set(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(this._q));
    h.ray = ray;

    // Desktop grabbing is a toggle driven by InteractionWorld, not a held
    // button: you need to keep a tool in hand while operating something else
    // (wrench + bolt), and one mouse button cannot express that otherwise.
    h.pressStart = this.desktop.consumeClick();
    h.grab = !!h.held;
    h._edges(dt);

    this._poseDesktopHand(h, dt);
  }

  /**
   * Place and pose the visible hand. The grab point (h.position) is unchanged
   * -- the hand is fitted around it, so interaction behaviour is identical
   * whether or not the model is drawn.
   */
  _poseDesktopHand(h, dt) {
    const m = this.desktopModel;
    m.setVisible(this.desktopModelVisible);

    // The arm drops to a rest position while walking and lifts as soon as the
    // crosshair finds something -- readable intent, and it stops the glove
    // parking itself in the middle of the view.
    const want = h.held || h.hoverTarget ? 1 : 0;
    this._ready += (want - this._ready) * Math.min(1, dt * 9);
    _v5.lerpVectors(this._restOffset, this._gripOffset, this._ready);

    const camQ = this.engine.camera.getWorldQuaternion(this._q);
    _q2.copy(camQ).multiply(this._handTilt);
    _v3.copy(_v5).applyQuaternion(camQ).add(h.position);

    // Lag the hand slightly behind the aim so it has some apparent mass.
    const k = 1 - Math.exp(-26 * dt);
    m.root.position.lerp(_v3, k);
    m.root.quaternion.slerp(_q2, k);

    // What the hand is about to do reads on the fingers before the click.
    let curl = 0.34; // relaxed, not a flat paddle
    let pinch = 0;
    let point = 0;
    if (h.held) curl = 0.44;
    else if (h.hoverKind === 'button' || h.hoverKind === 'latch') point = 0.9;
    else if (h.hoverKind === 'knob') {
      pinch = 0.55;
      curl = 0.3;
    } else if (h.hoverKind === 'grab') curl = 0.04;
    m.setPose(curl, pinch, point);

    this.engine.camera.updateWorldMatrix(true, false);
    if (this.operator) this.operator.shoulderWorld('right', _v4);
    else _v4.copy(this._shoulderLocal).applyMatrix4(this.engine.camera.matrixWorld);
    m.aimForearm(_v4, m.root.position);

    const tip = m.joints['index-finger-tip'];
    if (tip) tip.getWorldPosition(h.tip);
  }

  _updateXR(dt) {
    for (const c of this.controllers) {
      const { hand, grip, ctrl, xrhand, rayLine } = c;
      const joints = xrhand?.joints;
      const usingHands = !!(joints && joints['index-finger-tip']?.visible);
      hand.kind = usingHands ? 'hand' : 'controller';
      c.body.visible = !usingHands && hand.active;

      if (usingHands) {
        const idx = joints['index-finger-tip'];
        const thumb = joints['thumb-tip'];
        const wrist = joints['wrist'] || joints['middle-finger-metacarpal'];
        hand.active = true;
        idx.getWorldPosition(hand.tip);
        // Grab point = pinch midpoint, which is where people expect to hold things.
        thumb.getWorldPosition(this._v);
        hand.position.copy(hand.tip).add(this._v).multiplyScalar(0.5);
        (wrist || idx).getWorldQuaternion(hand.quaternion);
        const pinchDist = hand.tip.distanceTo(this._v);
        // Hysteresis so a held object does not flicker loose.
        hand.grab = hand.grab ? pinchDist < 0.042 : pinchDist < 0.026;
        hand.ray = null;
        rayLine.visible = false;

        // Mirror the tracked skeleton onto our rig so the glove the player
        // sees and the joints the logger writes are the same thing.
        c.model.root.position.set(0, 0, 0);
        c.model.root.quaternion.identity();
        c.model.root.updateMatrixWorld(true);
        c.model.setVisible(true);
        c.model.hideForearm();
        c.model.copyFromXRJoints(joints);
      } else {
        hand.active = ctrl.visible !== false && (hand._trigger !== undefined || hand.active);
        grip.getWorldPosition(hand.position);
        grip.getWorldQuaternion(hand.quaternion);
        hand.tip
          .set(0, 0, -0.05)
          .applyQuaternion(hand.quaternion)
          .add(hand.position);
        const ray = hand._rayStore;
        ctrl.getWorldPosition(ray.origin);
        ray.dir.set(0, 0, -1).applyQuaternion(ctrl.getWorldQuaternion(this._q));
        hand.ray = ray;
        hand.grab = !!(hand._trigger || hand._squeeze);
        rayLine.visible = !hand.held;

        // Controller in hand: draw the glove wrapped around it.
        c.model.setVisible(hand.active);
        c.model.hideForearm();
        c.model.root.position.copy(hand.position);
        c.model.root.quaternion.copy(hand.quaternion).multiply(XR_GRIP_TILT);
        c.model.setPose(hand.grab ? 0.8 : 0.28, hand._trigger ? 0.5 : 0, 0);
      }
      hand.pressStart = false;
      hand._edges(dt);
    }
  }
}

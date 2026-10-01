import * as THREE from 'three';
import { C } from './ui2d.js';
import { Tether } from './Tether.js';

/**
 * The window manager for the room.
 *
 * It owns every floating panel and the three ways you can touch one:
 *
 *   ray      -- controller laser, or a synthesised ray out of a tracked index
 *               finger; the pointer lands where the ray meets the glass
 *   poke     -- fingertip physically pushed through the surface, which is what
 *               people try first in a headset and what Quest/Vision Pro reward
 *   crosshair-- the desktop eye ray, so the same UI works without a headset
 *
 * All three collapse into one `Pointer` per hand carrying {panel, px, py, id},
 * which is the only thing a panel ever sees. Grabbing the title bar or the
 * bottom rail attaches the window to that hand until it is let go; the window
 * keeps facing the head the whole time, so it can never end up edge-on.
 */

const _toHead = new THREE.Vector3();

const POKE_NEAR = 0.13; // metres: within this the fingertip takes over from the ray
const POKE_IN = 0.008; // press when the tip is this far behind the glass
const POKE_OUT = 0.03; // and release when it comes back out this far

export class SpatialUI {
  constructor(engine, hands, opts = {}) {
    this.engine = engine;
    this.hands = hands;
    this.desktop = hands.desktop;
    this.audio = opts.audio || null;
    this.haptic = opts.haptic || (() => {});

    this.root = new THREE.Group();
    this.root.name = 'spatialUI';
    engine.scene.add(this.root);

    /** @type {import('./Panel3D.js').Panel3D[]} */
    this.panels = [];
    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = 9;

    this.pointers = new Map(); // Hand -> pointer state
    this.drag = null;
    this.focus = null;
    /** Field currently receiving keystrokes: {panel, id, get, set, label}. */
    this.keyTarget = null;
    this.onKeyTargetChange = null;
    this._laser = new Map(); // Hand -> controller record

    for (const c of hands.controllers) this._laser.set(c.hand, c);

    this._cursorGeo = new THREE.RingGeometry(0.006, 0.0105, 20);
    this._dotGeo = new THREE.CircleGeometry(0.0035, 12);

    // Click ripples, recycled: a press anywhere on glass throws a ring out from
    // under the cursor, which is the whole of the tactile feedback a pointer
    // gets when there is nothing to actually push against.
    this._ripples = [];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(0.012, 0.017, 26),
        new THREE.MeshBasicMaterial({
          color: 0xffb02e,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        }),
      );
      m.visible = false;
      m.renderOrder = 41;
      m.frustumCulled = false;
      this.root.add(m);
      this._ripples.push({ mesh: m, life: 0 });
    }

    /** @type {Map<import('./Panel3D.js').Panel3D, Tether>} */
    this.tethers = new Map();

    // Canvas text metrics change the moment a real Korean face finishes
    // loading, so everything drawn before that has to be drawn again.
    document.fonts?.ready?.then(() => this.panels.forEach((p) => p.markDirty()));

    this._installKeyboardHook();

    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._head = new THREE.Vector3();
  }

  /* ------------------------------------------------------------------ */
  /* registry                                                            */
  /* ------------------------------------------------------------------ */

  /** Paint every window at this fraction of its design resolution. */
  setPixelScale(s) {
    for (const p of this.panels) p.setPixelScale?.(s);
  }

  add(panel) {
    panel.host = this;
    this.panels.push(panel);
    this.root.add(panel.group);
    return panel;
  }

  get(id) {
    return this.panels.find((p) => p.id === id) || null;
  }

  get openPanels() {
    return this.panels.filter((p) => p.visible);
  }

  /**
   * Park a panel in front of the operator.
   * @param {number} angle  radians left(-) / right(+) of where they are looking
   */
  place(panel, { angle = 0, dist = 1.35, dy = 0, pitch } = {}) {
    const head = this.engine.headPosition(this._head);
    const yaw = this._headYaw();
    const a = yaw + angle;
    panel.group.position.set(
      head.x - Math.sin(a) * dist,
      head.y + dy,
      head.z - Math.cos(a) * dist,
    );
    panel.faceAt(head);
    if (pitch !== undefined) panel.group.rotation.x = pitch;
    // Use the current view only to choose the initial parking spot. The window
    // is then anchored in the room; continuously following the head makes the
    // close control chase the pointer and is not how spatial windows behave.
    panel._viewPose = { angle, dist, dy, pitch };
    panel.pinned = true;
    return panel;
  }

  /**
   * Whether a room-anchored panel is still in a comfortable opening cone.
   * Pinned windows are respected when they are visible, but an old pinned
   * position must not make a newly opened panel appear behind the operator.
   */
  isReadable(panel, margin = 0.18) {
    if (!panel?.group) return false;
    const head = this.engine.headPosition(this._head);
    const dx = panel.group.position.x - head.x;
    const dz = panel.group.position.z - head.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.42 || dist > 5 || Math.abs(panel.group.position.y - head.y) > 1.55) return false;
    const bearing = Math.atan2(-dx, -dz);
    const d = Math.abs(((bearing - this._headYaw() + Math.PI) % (Math.PI * 2)) - Math.PI);
    // Include the panel's own width so a wide window counts as readable while
    // its centre is a little off-axis, but leave a generous head-turn margin.
    const halfWidth = Math.atan2(panel.w * 0.5, dist);
    return d <= Math.min(1.35, halfWidth + 0.72 + margin);
  }

  /**
   * Fan every open window back into a shelf in front of the operator.
   *
   * Windows are laid out by the angle they actually subtend, not by a fixed
   * step: these are metre-wide sheets a metre and a half away, so two of them
   * spaced "evenly" on a guessed step end up inside each other. Past a
   * comfortable arc the shelf grows a second row above the first rather than
   * wrapping around behind the operator's shoulders.
   */
  recenter(dist = 1.45) {
    const open = this.openPanels.filter((p) => p.anchor !== 'wrist' && p.id !== 'keyboard');
    if (!open.length) return;
    const span = open.map((p) => (p.w * 1.04 + 0.12) / dist);
    const total = span.reduce((a, b) => a + b, 0);
    const rows = total > 2.1 ? 2 : 1;
    const perRow = Math.ceil(open.length / rows);

    for (let r = 0; r < rows; r++) {
      const from = r * perRow;
      const row = open.slice(from, from + perRow);
      if (!row.length) continue;
      const rowSpan = row.reduce((a, _, i) => a + span[from + i], 0);
      let a = -rowSpan / 2;
      row.forEach((p, i) => {
        const s = span[from + i];
        const angle = a + s / 2;
        a += s;
        const dy =
          (rows === 1 ? -0.06 : r === 0 ? -0.34 : 0.44) + (p.dyBias || 0) - p.h * 0.08;
        this.place(p, { angle, dist: dist + Math.abs(angle) * 0.22, dy });
      });
    }
  }

  _headYaw() {
    this.engine.headQuaternion(this._q);
    this._v.set(0, 0, -1).applyQuaternion(this._q);
    this._v.y = 0;
    if (this._v.lengthSq() < 1e-6) return this.engine.rig.rotation.y;
    this._v.normalize();
    return Math.atan2(-this._v.x, -this._v.z);
  }

  /* ------------------------------------------------------------------ */
  /* text entry                                                          */
  /* ------------------------------------------------------------------ */

  /** Give a field the keyboard. Pass null to release it. */
  focusField(target) {
    if (this.keyTarget?.panel) this.keyTarget.panel.markDirty();
    this.keyTarget = target;
    if (target?.panel) target.panel.markDirty();
    this.onKeyTargetChange?.(target);
  }

  typeInto(str) {
    const t = this.keyTarget;
    if (!t) return;
    t.set(t.get() + str);
    t.panel.markDirty();
  }

  backspace() {
    const t = this.keyTarget;
    if (!t) return;
    // Hangul is composed in the keyboard's own buffer; once committed a
    // backspace takes the whole syllable, which is what people expect.
    t.set(t.get().slice(0, -1));
    t.panel.markDirty();
  }

  _installKeyboardHook() {
    addEventListener(
      'keydown',
      (e) => {
        if (!this.keyTarget || this.engine.mode === 'xr') return;
        if (e.key === 'Escape' || e.key === 'Enter') {
          if (e.key === 'Enter' && this.keyTarget.multiline) this.typeInto('\n');
          else this.focusField(null);
        } else if (e.key === 'Backspace') {
          this.backspace();
        } else if (e.key.length === 1) {
          this.typeInto(e.key);
        } else {
          return; // arrows, modifiers: leave them to the game
        }
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );
  }

  /* ------------------------------------------------------------------ */
  /* frame                                                               */
  /* ------------------------------------------------------------------ */

  update(dt, t) {
    const head = this.engine.headPosition(this._head);

    for (const p of this.panels) {
      if (p.anchor === 'wrist') this._poseWrist(p);
      p.update(dt, t);
    }

    const hovered = new Map(); // panel -> hit id
    let anyHit = false;

    for (const hand of this.hands.active) {
      // A peer's hand must not press our windows: their console is theirs.
      if (!hand.active || hand.kind === 'remote') continue;
      const ptr = this._pointer(hand);
      const hit = this._probe(hand, ptr);

      if (hit) {
        anyHit = true;
        hovered.set(hit.panel, hit.id);
        // The pointer is over glass: nothing behind the window may be grabbed
        // through it, or a button press also throws a crate across the room.
        hand.pressStart = false;
        hand.grabStart = false;
      }

      this._cursor(ptr, hit);
      this._buttons(hand, ptr, hit);
    }

    if (this.drag) this._updateDrag(dt, head);
    this._updateTethers(dt);
    this._updateRipples(dt);

    for (const p of this.panels) {
      const id = hovered.get(p) ?? null;
      if (p.hover !== id) {
        p.hover = id;
        p.markDirty();
      }
    }
    this.anyHit = anyHit;
  }

  /** Whether a pointer is currently over any window. */
  get busy() {
    return !!this.anyHit || !!this.drag;
  }

  /* ---- tethers and ripples ------------------------------------------ */

  /**
   * Every open window may name a point in the room it is about; if it does, a
   * line is run from that point to the window's lower edge with light flowing
   * up it. Windows that name nothing let their tether fade out on its own.
   */
  _updateTethers(dt) {
    for (const p of this.panels) {
      let t = null;
      if (p.visible && p._anim > 0.5) {
        try {
          t = p.tetherTarget?.();
        } catch {
          t = null;
        }
      }
      let th = this.tethers.get(p);
      if (t) {
        if (!th) {
          th = new Tether(this.root, p.accent);
          this.tethers.set(p, th);
        }
        // Land on the middle of the window's lower edge, in its own frame, so
        // the cable stays attached while the window is carried around.
        p.group.updateWorldMatrix(true, false);
        this._v.set(0, -p.height / 2 - 0.02, 0.01).applyMatrix4(p.group.matrixWorld);
        th.aim(t, this._v, this.engine.viewCamera || this.engine.camera);
      }
      th?.update(dt);
    }
  }

  _ripple(point, quat, color) {
    const r = this._ripples.find((x) => x.life <= 0) || this._ripples[0];
    r.life = 1;
    r.mesh.visible = true;
    r.mesh.position.copy(point);
    r.mesh.quaternion.copy(quat);
    r.mesh.translateZ(0.005);
    r.mesh.material.color.setHex(color);
  }

  _updateRipples(dt) {
    for (const r of this._ripples) {
      if (r.life <= 0) continue;
      r.life -= dt * 2.6;
      if (r.life <= 0) {
        r.mesh.visible = false;
        continue;
      }
      const e = 1 - r.life; // 0 at the press, 1 as it dies
      r.mesh.scale.setScalar(0.6 + e * 2.6);
      r.mesh.material.opacity = (1 - e) * 0.85;
    }
  }

  /* ---- pointer plumbing --------------------------------------------- */

  _pointer(hand) {
    let p = this.pointers.get(hand);
    if (!p) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      });
      const ring = new THREE.Mesh(this._cursorGeo, mat);
      const dot = new THREE.Mesh(this._dotGeo, mat.clone());
      ring.add(dot);
      ring.renderOrder = 40;
      ring.visible = false;
      ring.frustumCulled = false;
      this.root.add(ring);
      p = { hand, ring, dot, down: false, pokeDown: false, origin: new THREE.Vector3(), dir: new THREE.Vector3() };
      this.pointers.set(hand, p);
    }
    return p;
  }

  /** Where this hand is pointing, as a world ray. */
  _ray(hand, ptr) {
    if (hand.ray) {
      ptr.origin.copy(hand.ray.origin);
      ptr.dir.copy(hand.ray.dir);
      return true;
    }
    // Hand tracking gives no ray, so shoot one down the index finger.
    const j = hand.model?.joints;
    const knuckle = j?.['index-finger-metacarpal'] || j?.['index-finger-phalanx-proximal'];
    const tip = j?.['index-finger-tip'];
    if (!knuckle || !tip) return false;
    knuckle.getWorldPosition(ptr.origin);
    tip.getWorldPosition(this._v);
    ptr.dir.copy(this._v).sub(ptr.origin).normalize();
    return true;
  }

  /**
   * What this hand is touching, if anything.
   * @returns {{panel,px,py,id,hit,point,poke}|null}
   */
  _probe(hand, ptr) {
    // 1. fingertip inside the glass wins -- if you have reached out to touch a
    //    window, you are not also pointing at one across the room.
    let best = null;
    let bestD = POKE_NEAR;
    for (const p of this.panels) {
      if (!p.visible || p._anim < 0.6) continue;
      p.group.updateWorldMatrix(true, false);
      this._v.copy(hand.tip);
      p.group.worldToLocal(this._v);
      const hw = p.w / 2 / p.group.scale.x;
      const hh = p.h / 2 / p.group.scale.y;
      if (Math.abs(this._v.x) > hw || Math.abs(this._v.y) > hh) continue;
      const d = Math.abs(this._v.z);
      if (d < bestD) {
        bestD = d;
        best = { panel: p, local: this._v.clone(), hw, hh };
      }
    }
    if (best && hand.kind !== 'desktop') {
      const p = best.panel;
      const px = (best.local.x / (best.hw * 2) + 0.5) * p.W;
      const py = (0.5 - best.local.y / (best.hh * 2)) * p.H;
      const rec = p.d.pick(px, py);
      p.group.localToWorld(this._v2.set(best.local.x, best.local.y, 0));
      return {
        panel: p,
        px,
        py,
        id: rec?.id ?? null,
        hit: rec,
        point: this._v2.clone(),
        poke: true,
        depth: -best.local.z,
      };
    }

    // 2. otherwise the ray.
    if (!this._ray(hand, ptr)) return null;
    this.raycaster.set(ptr.origin, ptr.dir);
    const targets = this.panels.filter((p) => p.visible && p._anim > 0.6).map((p) => p.surface);
    if (!targets.length) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const h = hits[0];
    const panel = h.object.userData.panel;
    const [px, py] = panel.uvToPx(h.uv);
    const rec = panel.d.pick(px, py);
    return { panel, px, py, id: rec?.id ?? null, hit: rec, point: h.point, poke: false, dist: h.distance };
  }

  _cursor(ptr, hit) {
    const laser = this._laser.get(ptr.hand);
    const wasVisible = ptr.ring.visible;
    ptr.ring.visible = !!hit && ptr.hand.kind !== 'desktop';
    if (hit) {
      // The cursor is sprung to the hit point rather than pinned to it: a ray
      // held by a human hand jitters, and a cursor that jitters with it reads
      // as a fault in the UI rather than as a tremor in the arm.
      if (wasVisible) ptr.ring.position.lerp(hit.point, 0.45);
      else ptr.ring.position.copy(hit.point);
      ptr.ring.quaternion.copy(hit.panel.group.quaternion);
      ptr.ring.translateZ(0.004);
      const col = hit.id ? (ptr.down ? 0xd8ff9a : 0xffb02e) : 0x8d9a5b;
      ptr.ring.material.color.setHex(col);
      ptr.dot.material.color.setHex(col);
      const s = hit.id ? 1.25 : 0.85;
      ptr.ring.scale.setScalar(ptr.down ? s * 0.75 : s);
    }
    if (laser?.rayLine) {
      if (hit && !hit.poke && !ptr.hand.held) {
        laser.rayLine.visible = true;
        laser.rayLine.scale.z = Math.max(0.05, hit.dist ?? 1);
        laser.rayLine.material.color.setHex(hit.id ? 0xffc65e : 0xffb02e);
        laser.rayLine.material.opacity = 0.85;
      } else if (!ptr.hand.held) {
        laser.rayLine.scale.z = 2.5;
        laser.rayLine.material.color.setHex(0xffb02e);
        laser.rayLine.material.opacity = 0.5;
      }
    }
  }

  /** Press / hold / release for one hand, whatever device it is. */
  _buttons(hand, ptr, hit) {
    const desktop = hand.kind === 'desktop';
    let down;
    if (hit?.poke) down = ptr.pokeDown ? hit.depth > -POKE_OUT : hit.depth > POKE_IN;
    else if (desktop) down = this.desktop?.mouseDown || false;
    else down = hand.grab;
    if (hit?.poke) ptr.pokeDown = down;

    const pressEdge = down && !ptr.down;
    const releaseEdge = !down && ptr.down;
    ptr.down = down;

    if (pressEdge && hit) {
      this.focus = hit.panel;
      for (const p of this.panels) {
        const f = p === hit.panel;
        if (p.focused !== f) {
          p.focused = f;
          p.markDirty();
        }
      }
      this._press(hand, ptr, hit);
    } else if (releaseEdge) {
      this._release(hand);
    } else if (down && this.drag?.hand === hand && this.drag.widget) {
      // scrubbing a timeline / slider
      const p = this.drag.panel;
      const probe = hit?.panel === p ? hit : this._probe(hand, ptr);
      if (probe?.panel === p) p.onDrag(this.drag.widget, probe.px, probe.py, this.drag.rec);
    }
  }

  _press(hand, ptr, hit) {
    const panel = hit.panel;
    panel.pressId = hit.id;
    panel.markDirty();
    this.haptic(hand, hit.id ? 0.45 : 0.15, hit.id ? 25 : 10);
    this._ripple(hit.point, panel.group.quaternion, hit.id ? 0xffc65e : 0x8d9a5b);

    if (hit.id === '__close') {
      this.audio?.play('press');
      panel.close();
      return;
    }
    if (hit.id === '__drag' || hit.id === '__drag2') {
      this._beginDrag(hand, panel, 'move');
      return;
    }
    if (hit.id === '__resize') {
      this._beginDrag(hand, panel, 'scale');
      return;
    }
    if (hit.id) {
      this.audio?.play('press');
      if (hit.hit?.data?.drag) {
        this.drag = { hand, panel, mode: 'widget', widget: hit.id, rec: hit.hit };
        panel.onDrag(hit.id, hit.px, hit.py, hit.hit);
      }
      panel.onSelect(hit.id, hit.hit, hit);
      panel.markDirty();
    }
  }

  _release(hand) {
    for (const p of this.panels) {
      if (p.pressId) {
        p.pressId = null;
        p.markDirty();
      }
    }
    if (this.drag?.hand === hand) {
      if (this.drag.mode === 'move') this.drag.panel.pinned = true;
      this.drag.panel._lift = 0;
      this.audio?.play('snap');
      this.haptic(hand, 0.35, 25);
      this.drag = null;
    }
  }

  _beginDrag(hand, panel, mode) {
    panel.group.updateWorldMatrix(true, false);
    const local = panel.group.position.clone().sub(hand.position).applyQuaternion(
      this._q.copy(hand.quaternion).invert(),
    );
    this.drag = {
      hand,
      panel,
      mode,
      local,
      startScale: panel.scale,
      startHand: hand.position.clone(),
      right: new THREE.Vector3(1, 0, 0).applyQuaternion(panel.group.quaternion),
    };
    // The window rises out of the shelf while it is held: a little scale, a
    // brighter halo, and it stops drifting to face you until it is let go.
    panel._lift = 1;
    this.audio?.play('grab');
    this.haptic(hand, 0.6, 40);
  }

  _updateDrag(dt, head) {
    const { hand, panel, mode } = this.drag;
    if (!hand.active) {
      this.drag = null;
      return;
    }
    if (mode === 'move') {
      this._v.copy(this.drag.local).applyQuaternion(hand.quaternion).add(hand.position);
      // Never let a window get shoved into the floor or behind your head.
      this._v.y = Math.max(0.45, this._v.y);
      panel.group.position.lerp(this._v, Math.min(1, dt * 22));
      panel.faceAt(head);
    } else if (mode === 'scale') {
      const d = this._v.copy(hand.position).sub(this.drag.startHand).dot(this.drag.right);
      panel.setScale(this.drag.startScale * (1 + d * 2.6));
    }
  }

  /** Pull a dragged window closer or push it away (wheel / thumbstick). */
  pushPull(delta) {
    if (!this.drag || this.drag.mode !== 'move') return false;
    const l = this.drag.local;
    const len = Math.max(0.35, Math.min(4.5, l.length() * (1 + delta * 0.55)));
    l.setLength(len);
    return true;
  }

  /* ---- wrist anchoring ---------------------------------------------- */

  /**
   * Pin a small panel to the inside of the left wrist and only show it when
   * that wrist is turned toward the face -- the gesture everyone already knows
   * from checking a watch.
   */
  _poseWrist(panel) {
    const hand = this.hands.xrHands.find((h) => h.id === 'left') || this.hands.xrHands[0];
    const j = hand?.model?.joints;
    const wrist = j?.wrist;
    if (this.engine.mode !== 'xr' || !hand?.active || !wrist) {
      panel.wristFacing = false;
      if (panel.visible && panel.auto) panel.close();
      return;
    }
    wrist.updateWorldMatrix(true, false);
    wrist.getWorldPosition(this._v);
    wrist.getWorldQuaternion(this._q);

    const head = this.engine.headPosition(this._head);
    // Palm normal for the left hand points along local -X in this rig; the
    // dot against the eye direction is what "turning your wrist over" means.
    const up = this._v2.set(0, 1, 0).applyQuaternion(this._q);
    const facing = up.dot(_toHead.subVectors(head, this._v).normalize());
    panel.wristFacing = facing > 0.35;
    if (panel.auto) {
      if (panel.wristFacing && !panel.visible) panel.open();
      else if (!panel.wristFacing && panel.visible) panel.close();
    }
    panel.group.position.copy(this._v).addScaledVector(up, 0.055);
    panel.group.quaternion.copy(this._q);
    panel.group.rotateX(-Math.PI / 2);
    panel.group.rotateZ(Math.PI);
    panel.group.translateY(0.03);
  }
}

export { C };

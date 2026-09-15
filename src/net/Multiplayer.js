import * as THREE from 'three';
import { HandModel } from '../core/HandModel.js';
import { makeLabel } from '../world/materials.js';
import { PRIMITIVES as P } from '../config.js';

/**
 * Two operators, one hall.
 *
 * Everyone in the room runs the same scene from the same build, so what has to
 * cross the wire is small: where each person's head and hands are, which
 * objects they are holding and where those are, and the discrete things they
 * did to the bay. There is no server-side simulation. Authority is by touch:
 *
 *   - Your hands are yours. Their poses stream at `POSE_HZ`; nobody else
 *     computes anything from them.
 *   - The object in your hand is yours. Its pose rides in the same packet, and
 *     the snap into a socket happens when *your* machine says it did -- two
 *     clients deciding independently would disagree a centimetre apart.
 *   - Grabs, releases, snaps, presses, latches and knob turns are events. The
 *     originator's InteractionWorld emits them once; here they are sent, and
 *     on the other side replayed through the same world so that the task
 *     engine, the logger and the audio react exactly as if a local hand had
 *     done it. `applyingRemote` keeps a replay from being re-sent.
 *   - A task belongs to whoever pressed START. Their machine runs the step
 *     machine and records the episode; everyone else lays the bay out from
 *     the same seed (`TaskEngine.mirrorStart`), mirrors the signage, and helps
 *     -- a peer's snap is an event on the runner's machine like any other.
 *
 * Peers' hands are real `Hand`s of `kind === 'remote'` registered with the
 * hand system, so a task asking whether anyone is holding the wrench sees
 * them, and the episode written by the runner carries both people's hands.
 *
 * ## Smoothing
 *
 * Poses are not applied as they arrive. Each peer keeps a short history of
 * samples stamped with *our* clock at receipt, and every frame is drawn from
 * that history `INTERP_DELAY` behind the newest sample, interpolating between
 * the two that straddle it. A packet that comes late lands inside the delay
 * and is never noticed; one that is lost is bridged by the pair around it.
 * The alternative, easing toward the newest sample, is what makes a remote
 * hand look like it is being dragged through treacle whenever the link jitters.
 *
 * Late arrivals ask the longest-standing member for a snapshot of every
 * object, knob and latch, plus the task in progress, and lay it in before the
 * pose stream takes over.
 */

const POSE_HZ = 20;
const TASK_HZ = 2;
const STALE_S = 6;
const INTERP_DELAY = 0.1; // s behind the newest sample; two packets at 20 Hz
const HISTORY = 12;
const COLORS = [0xffb02e, 0x31c8ff, 0x8fd45f, 0xe8503a, 0xd8c28a, 0xc8703a];

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _p2 = new THREE.Vector3();
const _q2 = new THREE.Quaternion();
const _pa = new THREE.Vector3();
const _pb = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const r3 = (n) => Math.round(n * 1000) / 1000;
const arr3 = (v) => [r3(v.x), r3(v.y), r3(v.z)];
const arr4 = (q) => [r3(q.x), r3(q.y), r3(q.z), r3(q.w)];

/** Lerp a position and slerp a rotation out of two array samples. */
function mixPose(outP, outQ, a, b, k) {
  if (!a) a = b;
  if (!b) b = a;
  if (!a) return false;
  _pa.fromArray(a.p);
  _pb.fromArray(b.p);
  outP.lerpVectors(_pa, _pb, k);
  _qa.fromArray(a.q);
  _qb.fromArray(b.q);
  outQ.slerpQuaternions(_qa, _qb, k);
  return true;
}

/** The floating visor, a torso under it, and a name that reads through walls. */
class Avatar {
  constructor(scene, name, color) {
    this.scene = scene;
    this.name = name;
    this.color = color;
    this.group = new THREE.Group();
    this.group.name = 'avatar';
    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(0.19, 0.09, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.55, metalness: 0.35 }),
    );
    this.strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.17, 0.022, 0.006),
      new THREE.MeshBasicMaterial({ color, toneMapped: false }),
    );
    this.strip.position.set(0, 0.004, -0.062);
    this.group.add(shell, this.strip);
    this.group.visible = false;

    // A torso hangs under the head and turns only with its yaw: a visor alone
    // reads as a floating gadget, a body under it reads as a person.
    this.body = new THREE.Group();
    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.16, 0.26, 4, 10),
      new THREE.MeshStandardMaterial({ color: 0x3d4636, roughness: 0.8, metalness: 0.05 }),
    );
    torso.scale.set(1, 1, 0.62);
    torso.position.y = -0.2;
    const chest = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.03, 0.01),
      new THREE.MeshBasicMaterial({ color, toneMapped: false }),
    );
    chest.position.set(0, -0.1, -0.105);
    this.body.add(torso, chest);
    this.body.visible = false;

    this.label = null;
    this._labelKey = '';
    this._setLabel(name, '');
    scene.add(this.group, this.body);

    this._tp = new THREE.Vector3();
    this._tq = new THREE.Quaternion();
    this._has = false;
    this._glow = 0;
    /** Drawn nothing while a spectator's camera sits inside this head. */
    this.hidden = false;
  }

  /** Redraw the nameplate only when its text changes; labels are cached by text. */
  _setLabel(name, extra) {
    const key = `${name}|${extra}`;
    if (key === this._labelKey) return;
    this._labelKey = key;
    const old = this.label;
    this.label = makeLabel(name, {
      width: 0.46,
      height: 0.15,
      color: '#e8e3d2',
      sub: extra || null,
      subColor: '#ffb02e',
      px: 72,
    });
    // Seen through walls: finding your partner in a 70 m office is the
    // whole reason the name is there.
    this.label.material.depthTest = false;
    this.label.material.depthWrite = false;
    this.label.material.transparent = true;
    this.label.renderOrder = 45;
    this.label.visible = !!old?.visible;
    if (old) {
      this.label.position.copy(old.position);
      old.removeFromParent();
      old.geometry.dispose();
    }
    this.scene.add(this.label);
  }

  setTarget(p, q) {
    this._tp.copy(p);
    this._tq.copy(q);
    if (!this._has) {
      this._has = true;
      this.group.position.copy(p);
      this.group.quaternion.copy(q);
    }
  }

  /**
   * @param {number} dt
   * @param {THREE.Vector3} localHead
   * @param {boolean} visible
   * @param {{dist?: number, rec?: boolean, speaking?: number, mic?: 'on'|'muted'|null}} info
   */
  update(dt, localHead, visible, info = {}) {
    // Moving and drawing are separate: a spectator riding inside this head
    // hides the visor but needs the head to keep moving under its camera.
    const live = visible && this._has;
    const on = live && !this.hidden;
    this.group.visible = on;
    this.body.visible = on;
    this.label.visible = on;
    if (!live) return;
    const k = 1 - Math.exp(-14 * dt);
    this.group.position.lerp(this._tp, k);
    this.group.quaternion.slerp(this._tq, k);

    // torso: under the head, facing where the head faces on the horizontal
    this.body.position.copy(this.group.position);
    this.body.position.y -= 0.16;
    _p.set(0, 0, -1).applyQuaternion(this.group.quaternion).setY(0);
    if (_p.lengthSq() > 1e-4) this.body.rotation.set(0, Math.atan2(-_p.x, -_p.z), 0);

    this.label.position.copy(this.group.position);
    this.label.position.y += 0.2;
    this.label.lookAt(localHead);
    const bits = [];
    if (info.rec) bits.push('● REC');
    if (info.mic === 'on') bits.push('MIC');
    else if (info.mic === 'muted') bits.push('MUTED');
    if (info.dist !== undefined && info.dist > 3) bits.push(`${info.dist.toFixed(0)} m`);
    this._setLabel(this.name, bits.join(' · '));

    // the visor strip brightens with the voice behind it
    const want = info.speaking || 0;
    this._glow += (want - this._glow) * Math.min(1, dt * 12);
    this.strip.material.color.setHex(this.color).offsetHSL(0, 0, this._glow * 0.35);
    this.strip.scale.set(1 + this._glow * 0.25, 1 + this._glow * 1.6, 1);
  }

  dispose() {
    for (const o of [this.group, this.body]) {
      o.removeFromParent();
      for (const m of o.children) {
        m.geometry.dispose();
        m.material.dispose();
      }
    }
    this.label.removeFromParent();
    this.label.geometry.dispose();
  }
}

export class Multiplayer {
  /**
   * @param {object} o
   * @param {import('../core/Engine.js').Engine} o.engine
   * @param {import('../core/Hands.js').HandSystem} o.hands
   * @param {import('../core/Interactables.js').InteractionWorld} o.world
   * @param {import('../tasks/TaskEngine.js').TaskEngine} o.tasks
   * @param {import('../world/Factory.js').Factory} o.factory
   * @param {import('../ui/WorldPanel.js').WorldPanel} o.panel
   * @param {import('../ui/Hud.js').Hud} o.hud
   * @param {import('./Party.js').Party} o.party
   * @param {import('./Voice.js').Voice} [o.voice]
   */
  constructor({ engine, hands, world, tasks, factory, panel, hud, party, voice = null }) {
    this.engine = engine;
    this.hands = hands;
    this.world = world;
    this.tasks = tasks;
    this.factory = factory;
    this.panel = panel;
    this.hud = hud;
    this.party = party;
    this.voice = voice;

    /** @type {Map<string, {id:string,name:string,mode:string,color:number,avatar:Avatar,hands:Map<string,any>,seen:number,samples:object[]}>} */
    this.peers = new Map();
    /** Task a peer is running, as last heard: {id, from, seed, tier, steps, hint, time}. */
    this.remoteTask = null;
    /** Events peers contributed to the task this machine is running. */
    this.helperEvents = 0;
    this.onPeersChange = null;
    this._poseAcc = 0;
    this._taskAcc = 0;
    this._now = 0;
    this._colorI = 0;
    this._peerCycle = 0;

    world.onLocalEvent = (evt, payload, ref) => this._onLocalEvent(evt, payload, ref);
    tasks.onTaskStart = (entry) => {
      this.helperEvents = 0;
      this.party.send({ t: 'task_start', id: entry.spec.id, seed: entry.ctx.run.seed, tier: entry.ctx.run.tier });
      this._sendTaskState();
    };
    tasks.onStepChange = () => this._sendTaskState();
    tasks.onTaskEnd = (entry, outcome, result) => {
      this.party.send({
        t: 'task_end',
        id: entry.spec.id,
        outcome,
        result: result
          ? {
              rank: result.rank,
              time: r3(result.time),
              errors: result.errors,
              frames: result.frames,
              best: !!result.best,
              q: result.quality ? { grade: result.quality.grade, score: result.quality.score } : null,
            }
          : null,
      });
    };
    // What the episode header says about the room, and what the terminator
    // says about how much of the run was the other person's doing.
    tasks.partyInfo = () => this.info();
    tasks.runExtra = () => (this.peers.size ? { helperEvents: this.helperEvents } : {});

    party
      .on('welcome', (m) => this._onWelcome(m))
      .on('join', (m) => this._onJoin(m))
      .on('leave', (m) => this._onLeave(m.id))
      .on('disconnect', () => this._onDisconnect())
      .on('mode', (m) => {
        const p = this.peers.get(m.from);
        if (!p) return;
        p.mode = String(m.mode || '');
        // Somebody putting a headset on is what a monitor is waiting for.
        this.onPeersChange?.(this);
      })
      .on('pose', (m) => this._onPose(m))
      .on('grab', (m) => this._apply(() => this._applyGrab(m)))
      .on('release', (m) => this._apply(() => this._applyRelease(m)))
      .on('snap', (m) => this._apply(() => this._applySnap(m)))
      .on('press', (m) => this._apply(() => this._applyPress(m)))
      .on('latch', (m) => this._apply(() => this._applyLatch(m)))
      .on('knob', (m) => this._apply(() => this._applyKnob(m)))
      .on('knob_grab', (m) => this._apply(() => this._applyKnobGrab(m, true)))
      .on('knob_release', (m) => this._apply(() => this._applyKnobGrab(m, false)))
      .on('task_start', (m) => this._onTaskStart(m))
      .on('task_state', (m) => this._onTaskState(m))
      .on('task_end', (m) => this._onTaskEnd(m))
      .on('need_state', (m) => this.party.send({ t: 'state', to: m.from, ...this._buildState() }))
      .on('state', (m) => this._apply(() => this._applyState(m)));
  }

  /** Peers in the room right now (not counting this machine). */
  get count() {
    return this.peers.size;
  }

  /** Where a peer's head is drawn -- the object a voice hangs off. */
  /** Seconds since a peer's last pose; Infinity before the first. */
  ageOf(id) {
    const p = this.peers.get(id);
    return p ? this._now - p.seen : Infinity;
  }

  headOf(id) {
    return this.peers.get(id)?.avatar.group || null;
  }

  /** The room, for an episode header. */
  info() {
    if (!this.party.connected) return null;
    return {
      room: this.party.room,
      me: this.party.name,
      id: this.party.id,
      role: this.party.mode === 'spectator' ? 'spectator' : 'runner',
      peers: [...this.peers.values()].map((p) => ({ id: p.id, name: p.name, mode: p.mode })),
      rtt: this.party.rtt === null ? null : r3(this.party.rtt),
    };
  }

  /* ------------------------------------------------------------------ */
  /* membership                                                          */
  /* ------------------------------------------------------------------ */

  _onWelcome(m) {
    for (const p of m.peers || []) this._addPeer(p, false);
    // The longest-standing member has the truest picture of the room.
    if (m.peers?.length) this.party.send({ t: 'need_state', to: m.peers[0].id });
    this.onPeersChange?.(this);
    if (m.rejoin) {
      this.hud.toast('협업 세션 재접속', 'ok', `ROOM ${this.party.room.toUpperCase()} · ${this.peers.size}명`);
      return;
    }
    this.hud.toast(
      this.peers.size ? `협업 세션 참가 · ${this.peers.size}명 작업 중` : '협업 세션 개설',
      'info',
      `ROOM ${this.party.room.toUpperCase()}`,
    );
  }

  _onJoin(m) {
    this._addPeer(m, true);
    this.onPeersChange?.(this);
  }

  _addPeer(info, announce) {
    if (this.peers.has(info.id)) return;
    const color = COLORS[this._colorI++ % COLORS.length];
    const peer = {
      id: info.id,
      name: info.name || info.id,
      mode: info.mode || '',
      color,
      avatar: new Avatar(this.engine.scene, info.name || info.id, color),
      hands: new Map(),
      seen: this._now,
      samples: [],
      // Inter-arrival statistics of this peer's poses, and the delay drawn
      // behind the newest sample that they justify. Two packets at 20 Hz is
      // right for a LAN; a Funnel that batches and jitters needs more, or
      // the hands stall and leap every time a packet is late.
      delay: INTERP_DELAY,
      _lastAt: -1,
      _iaMean: 1 / POSE_HZ,
      _iaVar: 0,
    };
    this.peers.set(info.id, peer);
    if (announce) {
      if (peer.mode === 'spectator') this.hud.toast(`${peer.name} 관전 접속`, 'info', 'SPECTATOR · 모니터에서 보는 중');
      else this.hud.toast(`${peer.name} 접속`, 'info', `PARTY · ${this.peers.size + 1}명`);
    }
  }

  _onLeave(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    for (const h of peer.hands.values()) this.hands.removeRemoteHand(h);
    peer.avatar.dispose();
    this.peers.delete(id);
    if (this.remoteTask?.from === id) {
      this.tasks.mirrorStop(this.remoteTask.id, 'aborted');
      this.remoteTask = null;
      this.panel.hide();
      this._clearRemoteHud();
    }
    this.hud.toast(`${peer.name} 퇴장`, 'warn', `PARTY · ${this.peers.size + 1}명`);
    this.onPeersChange?.(this);
  }

  _onDisconnect() {
    for (const id of [...this.peers.keys()]) this._onLeave(id);
    // A deliberate move to another room (joining by code) is not a fault.
    if (!this.party.switching) this.hud.toast('협업 세션 끊김 · 재접속 중', 'warn');
  }

  _remoteHand(peer, id) {
    let h = peer.hands.get(id);
    if (h) return h;
    h = this.hands.addRemoteHand(`${peer.id}/${id}`);
    h.peer = peer.id;
    h.side = id === 'left' ? 'left' : 'right';
    h._has = false;
    const model = new HandModel(h.side);
    model.hideForearm();
    model.setVisible(false);
    this.engine.scene.add(model.root, model.forearm);
    h.model = model;
    peer.hands.set(id, h);
    return h;
  }

  /* ------------------------------------------------------------------ */
  /* finding each other                                                   */
  /* ------------------------------------------------------------------ */

  /** Peers who are actually in the hall -- a spectator has no body to walk to. */
  get present() {
    return [...this.peers.values()].filter((p) => p.mode !== 'spectator');
  }

  /** The peer to walk to next, cycling through the room. */
  nextPeer() {
    const list = this.present.filter((p) => p.avatar._has);
    if (!list.length) return null;
    return list[this._peerCycle++ % list.length];
  }

  /**
   * A spot to stand a step in front of a peer, facing them, plus the point to
   * face. Tries the space in front of them first, then around them, and only
   * settles where the walk mask allows.
   */
  standBeside(peer, walkable) {
    const head = peer.avatar.group.position;
    _p.set(0, 0, -1).applyQuaternion(peer.avatar.group.quaternion).setY(0);
    if (_p.lengthSq() < 1e-4) _p.set(0, 0, -1);
    _p.normalize();
    const base = Math.atan2(_p.x, _p.z);
    for (const d of [1.3, 1.8, 2.4]) {
      for (const da of [0, 0.6, -0.6, 1.2, -1.2, Math.PI]) {
        const a = base + da;
        const x = head.x + Math.sin(a) * d;
        const z = head.z + Math.cos(a) * d;
        if (!walkable || walkable(x, z)) return { x, z, faceX: head.x, faceZ: head.z };
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* frame                                                               */
  /* ------------------------------------------------------------------ */

  update(dt) {
    this._now += dt;
    const head = this.engine.headPosition(_p2);
    this.voice?.update();
    if (this.watching && this.remoteTask && this._hudTask) {
      this.hud.setTimer(this.remoteTask.time + (this._now - (this.remoteTask.at ?? this._now)));
    }

    for (const peer of this.peers.values()) {
      const fresh = this._now - peer.seen < STALE_S;
      this._interpolate(peer);
      const dist = peer.avatar._has ? peer.avatar.group.position.distanceTo(head) : undefined;
      peer.avatar.update(dt, head, fresh, {
        dist,
        rec: this.remoteTask?.from === peer.id,
        speaking: this.voice?.levelOf(peer.id) || 0,
        mic: this.voice?.isOn(peer.id) ? (this.voice.peers.get(peer.id)?.muted ? 'muted' : 'on') : null,
      });
      for (const h of peer.hands.values()) {
        if (!h.active) continue;
        if (!fresh) {
          h.active = false;
          h.model.setVisible(false);
          continue;
        }
        h.tip.copy(h.position);
      }
    }

    if (!this.party.connected || !this.peers.size) return;
    // A spectator has no hands and no head anyone should draw; it only listens.
    if (this.party.mode === 'spectator') return;
    this._poseAcc += dt;
    if (this._poseAcc >= 1 / POSE_HZ) {
      this._poseAcc = 0;
      this._sendPose();
    }
    if (this.tasks.active) {
      this._taskAcc += dt;
      if (this._taskAcc >= 1 / TASK_HZ) {
        this._taskAcc = 0;
        this._sendTaskState();
      }
    }
  }

  /** Draw a peer from their sample history, `INTERP_DELAY` behind the newest. */
  _interpolate(peer) {
    const s = peer.samples;
    if (!s.length) return;
    const t = this._now - (peer.delay || INTERP_DELAY);
    let a = s[0];
    let b = s[0];
    for (let i = 0; i < s.length; i++) {
      if (s[i].t <= t) a = s[i];
      if (s[i].t >= t) {
        b = s[i];
        break;
      }
      b = s[i];
    }
    const span = b.t - a.t;
    const k = span > 1e-6 ? THREE.MathUtils.clamp((t - a.t) / span, 0, 1) : 1;

    if (mixPose(_p, _q, a.head, b.head, k)) peer.avatar.setTarget(_p, _q);
    for (const [id, h] of peer.hands) {
      if (!h.active) continue;
      const ha = a.hands.get(id);
      const hb = b.hands.get(id);
      if (!ha && !hb) continue;
      mixPose(h.position, h.quaternion, ha, hb, k);
      const ma = ha?.m;
      const mb = hb?.m;
      if (mixPose(_p, _q, ma, mb, k)) {
        h.model.root.position.copy(_p);
        h.model.root.quaternion.copy(_q);
      }
    }
  }

  _sendPose() {
    const E = this.engine;
    const hs = [];
    const held = [];
    for (const h of this.hands.local) {
      if (!h.active) continue;
      const rec = { id: h.id, k: h.kind, p: arr3(h.position), q: arr4(h.quaternion), g: h.grab ? 1 : 0 };
      const m = h.model;
      if (m) {
        // Where the glove is drawn, which for a tracked hand is its wrist
        // joint (the rig root sits at the origin then) and for a controller or
        // the desktop is wherever the hand system parked the model.
        const w = h.kind === 'hand' ? m.joints.wrist : null;
        if (w) {
          rec.mp = arr3(w.getWorldPosition(_p));
          rec.mq = arr4(w.getWorldQuaternion(_q));
          rec.c = h.grab ? 0.75 : 0.25;
        } else {
          rec.mp = arr3(m.root.getWorldPosition(_p));
          rec.mq = arr4(m.root.getWorldQuaternion(_q));
          rec.c = r3(m.curl);
          rec.pi = r3(m.pinch);
          rec.po = r3(m.point);
        }
      }
      hs.push(rec);
      if (h.held) {
        held.push({
          g: this.world.grabbables.indexOf(h.held),
          hand: h.id,
          p: arr3(h.held.object.getWorldPosition(_p)),
          q: arr4(h.held.object.getWorldQuaternion(_q)),
        });
      }
    }
    this.party.send({
      t: 'pose',
      h: arr3(E.headPosition(_p)),
      hq: arr4(E.headQuaternion(_q)),
      m: E.mode,
      hands: hs,
      held,
    });
  }

  _onPose(m) {
    const peer = this.peers.get(m.from);
    if (!peer) return;
    peer.seen = this._now;
    if (peer._lastAt >= 0) {
      const ia = Math.min(1, this._now - peer._lastAt);
      const d = ia - peer._iaMean;
      peer._iaMean += d * 0.1;
      peer._iaVar += (d * d - peer._iaVar) * 0.1;
      // mean + two sigma of the gap, never below the LAN default, never so far
      // behind that a spectator's picture is a quarter second late
      peer.delay = THREE.MathUtils.clamp(peer._iaMean + 2 * Math.sqrt(peer._iaVar), INTERP_DELAY, 0.3);
    }
    peer._lastAt = this._now;

    // file the sample
    const sample = { t: this._now, head: m.h && m.hq ? { p: m.h, q: m.hq } : null, hands: new Map() };
    const seen = new Set();
    for (const rec of m.hands || []) {
      const h = this._remoteHand(peer, rec.id);
      seen.add(rec.id);
      h.device = rec.k;
      sample.hands.set(rec.id, {
        p: rec.p,
        q: rec.q,
        m: rec.mp ? { p: rec.mp, q: rec.mq || rec.q } : { p: rec.p, q: rec.q },
      });
      if (!h._has) {
        h._has = true;
        h.position.fromArray(rec.p);
        h.quaternion.fromArray(rec.q);
        h.model.root.position.fromArray(rec.mp || rec.p);
        h.model.root.quaternion.fromArray(rec.mq || rec.q);
      }
      h.grab = !!rec.g;
      h.active = true;
      h.model.setPose(rec.c ?? (rec.g ? 0.75 : 0.25), rec.pi ?? 0, rec.po ?? 0);
      h.model.setVisible(true);
    }
    peer.samples.push(sample);
    if (peer.samples.length > HISTORY) peer.samples.shift();
    if (!peer.avatar._has && sample.head) {
      peer.avatar.setTarget(_p.fromArray(sample.head.p), _q.fromArray(sample.head.q));
    }

    for (const [id, h] of peer.hands) {
      if (seen.has(id) || !h.active) continue;
      h.active = false;
      h.model.setVisible(false);
      if (h.held) this._detach(h.held);
    }

    // Held objects: the grab event normally got here first; this keeps the
    // object on the hand even if it did not, and carries the live offset.
    for (const rec of m.held || []) {
      const g = this.world.grabbables[rec.g];
      const h = peer.hands.get(rec.hand);
      const hs = sample.hands.get(rec.hand);
      if (!g || !h || !hs) continue;
      if (g.held !== h) {
        if (g.held) this._detach(g);
        if (h.held && h.held !== g) this._detach(h.held);
        if (g.lockedIn) this._leaveZone(g);
        if (g.object.parent !== this.engine.scene) this.engine.scene.attach(g.object);
        g._tween = null;
        g.held = h;
        h.held = g;
      }
      // offset in the hand's frame, from the authoritative pair of poses
      _q.fromArray(hs.q).invert();
      g._grabOffsetPos.fromArray(rec.p).sub(_p.fromArray(hs.p)).applyQuaternion(_q);
      g._grabOffsetQuat.copy(_q).multiply(_q2.fromArray(rec.q));
    }
  }

  /** Let go of an object with no event -- a yield, not a release. */
  _detach(g) {
    if (g.held) g.held.held = null;
    g.held = null;
    g.highlight(null);
  }

  _leaveZone(g) {
    const z = g.lockedIn;
    z.contents = z.contents.filter((c) => c !== g);
    g.lockedIn = null;
    g.frozen = false;
    g._justLeft = z;
    return z;
  }

  /* ------------------------------------------------------------------ */
  /* events out                                                          */
  /* ------------------------------------------------------------------ */

  _onLocalEvent(evt, payload, ref) {
    if (!this.party.connected || !this.peers.size) return;
    const W = this.world;
    switch (evt) {
      case 'grasp': {
        const g = ref;
        this.party.send({
          t: 'grab',
          g: W.grabbables.indexOf(g),
          hand: payload.hand,
          op: arr3(g._grabOffsetPos),
          oq: arr4(g._grabOffsetQuat),
        });
        break;
      }
      case 'release': {
        const g = ref;
        this.party.send({
          t: 'release',
          g: W.grabbables.indexOf(g),
          hand: payload.hand,
          p: arr3(g.object.getWorldPosition(_p)),
          q: arr4(g.object.getWorldQuaternion(_q)),
          vy: r3(g._vy),
          v: [r3(g._vel.x), r3(g._vel.z)],
        });
        break;
      }
      case 'snap':
        this.party.send({ t: 'snap', g: W.grabbables.indexOf(ref.g), z: W.zones.indexOf(ref.z), slot: ref.slot });
        break;
      case 'press':
        // START is a task message, not a button press: see task_start.
        if (!ref || String(ref.label).startsWith('start_')) break;
        this.party.send({ t: 'press', b: ref.label });
        break;
      case 'latch':
        this.party.send({ t: 'latch', l: ref.label, open: !!ref.open });
        break;
      case 'knob_turn':
        this.party.send({ t: 'knob', k: ref.label, a: r3(ref.angle) });
        break;
      case 'knob_grab':
      case 'knob_release':
        this.party.send({ t: evt, k: ref.label, hand: payload.hand });
        break;
      default:
        break; // extract rides inside grab; task-level events are local
    }
  }

  /* ------------------------------------------------------------------ */
  /* events in                                                           */
  /* ------------------------------------------------------------------ */

  _apply(fn) {
    const W = this.world;
    W.applyingRemote = true;
    try {
      fn();
      if (this.tasks.active) this.helperEvents++;
    } catch (e) {
      console.warn('[party] failed to apply a peer event', e);
    } finally {
      W.applyingRemote = false;
    }
  }

  _peerHand(m) {
    const peer = this.peers.get(m.from);
    return peer ? this._remoteHand(peer, m.hand) : null;
  }

  _applyGrab(m) {
    const W = this.world;
    const g = W.grabbables[m.g];
    const h = this._peerHand(m);
    if (!g || !h) return;
    if (g.held && g.held !== h) this._detach(g); // whoever touched it last has it
    if (h.held && h.held !== g) this._detach(h.held);
    g._tween = null;
    g._vy = 0;
    g._travel = 0;
    if (g.lockedIn) {
      const z = this._leaveZone(g);
      W.emit('extract', { object: g.tag, zone: z.label, primitive: P.EXTRACT });
    }
    if (g.object.parent !== this.engine.scene) this.engine.scene.attach(g.object);
    g.held = h;
    h.held = g;
    h.active = true;
    g._grabOffsetPos.fromArray(m.op);
    g._grabOffsetQuat.fromArray(m.oq);
    g.highlight(0x31c8ff, 0.4);
    g.opts.onGrab?.(g, h);
    W.emit('grasp', {
      object: g.tag,
      label: g.label,
      hand: h.id,
      primitive: P.GRASP,
      pos: g.position.toArray().map(r3),
    });
  }

  _applyRelease(m) {
    const W = this.world;
    const g = W.grabbables[m.g];
    const h = this._peerHand(m);
    if (!g || !h) return;
    if (g.held && g.held.kind !== 'remote') return; // ours now; ignore the stale release
    if (g.held) g.held.held = null;
    g.held = null;
    g.highlight(null);
    if (g.object.parent !== this.engine.scene) this.engine.scene.attach(g.object);
    g.object.position.fromArray(m.p);
    g.object.quaternion.fromArray(m.q);
    g._vy = m.vy || 0;
    g._vel.set(m.v?.[0] || 0, 0, m.v?.[1] || 0);
    g._grounded = false;
    g.opts.onRelease?.(g, h);
    W.emit('release', {
      object: g.tag,
      hand: h.id,
      primitive: P.RELEASE,
      travel: r3(g._travel),
      pos: g.position.toArray().map(r3),
    });
  }

  _applySnap(m) {
    const W = this.world;
    const g = W.grabbables[m.g];
    const z = W.zones[m.z];
    if (!g || !z || g.lockedIn === z) return;
    if (g.held && g.held.kind !== 'remote') this._detach(g);
    if (g.lockedIn) this._leaveZone(g);
    g._justLeft = null;
    W._doSnap(g, z, z.slotPose(Math.min(m.slot ?? z.contents.length, z.contents.length)));
  }

  _applyPress(m) {
    const b = this.world.buttons.find((x) => x.label === m.b);
    if (b && b.press()) this.world.emit('press', { id: b.label, primitive: P.PRESS });
  }

  _applyLatch(m) {
    const l = this.world.latches.find((x) => x.label === m.l);
    if (!l || l.open === !!m.open) return;
    if (l.toggle()) {
      this.world.emit('latch', { id: l.label, state: l.open ? 'open' : 'closed', primitive: P.LATCH });
    }
  }

  _applyKnob(m) {
    const k = this.world.knobs.find((x) => x.label === m.k);
    if (!k) return;
    const d = (m.a - k.angle) / (k.gain || 1);
    if (Math.abs(d) < 1e-5) return;
    if (k.addAngle(d)) {
      this.world.emit('knob_turn', { id: k.label, angle: r3(k.angle), norm: r3(k.normalized), primitive: P.KNOB_TURN });
    }
  }

  _applyKnobGrab(m, on) {
    const k = this.world.knobs.find((x) => x.label === m.k);
    if (!k) return;
    k.highlight(on ? 0x31c8ff : null, 0.5);
    this.world.emit(on ? 'knob_grab' : 'knob_release', { id: k.label, hand: `${m.from}/${m.hand}` });
  }

  /* ------------------------------------------------------------------ */
  /* tasks                                                               */
  /* ------------------------------------------------------------------ */

  _sendTaskState() {
    const T = this.tasks;
    if (!T.active) return;
    // The runner's live counts ride along so spectators (and the platform's
    // monitor console) can show the recording growing without recording
    // themselves -- only the runner's machine writes frames.
    const st = this.tasks.logger?.stats;
    this.party.send({
      t: 'task_state',
      id: T.active.spec.id,
      seed: T.active.ctx.run.seed,
      tier: T.active.ctx.run.tier,
      steps: T.steps.map((s) => ({ label: s.label, state: s.state })),
      hint: T.steps[T.stepIndex]?.hint || '',
      time: r3(T.time),
      stats: st ? { frames: st.frames, events: st.events, tracked: st.tracked } : undefined,
    });
  }

  _entry(id) {
    return this.tasks.tasks.get(id) || null;
  }

  _onTaskStart(m) {
    const entry = this._entry(m.id);
    if (!entry) return;
    const peer = this.peers.get(m.from);
    if (!this.tasks.mirrorStart(m.id, m.seed, m.tier)) return;
    this.remoteTask = {
      id: m.id,
      from: m.from,
      seed: m.seed,
      tier: m.tier,
      steps: (entry.instance.steps || []).map((s) => ({ label: s.label, state: 'todo' })),
      hint: '',
      time: 0,
      stats: null,
    };
    this._drawRemoteTask(entry);
    this.hud.toast(`${peer?.name || '동료'} · ${entry.spec.title} 시작`, 'info', 'PARTY · 함께 작업 가능');
  }

  _onTaskState(m) {
    const entry = this._entry(m.id);
    if (!entry || this.tasks.active === entry) return;
    // Heard mid-run (late join, or the start went by before we were here).
    if (this.tasks.mirrored !== entry) {
      if (!this.tasks.mirrorStart(m.id, m.seed, m.tier)) return;
    }
    // A step going green on their machine is a tick heard on this one --
    // the same cue the runner hears, so a monitor sounds like the run it shows.
    const doneBefore = this.remoteTask?.id === m.id ? this.remoteTask.steps.filter((s) => s.state === 'done').length : -1;
    const doneAfter = (m.steps || []).filter((s) => s.state === 'done').length;
    if (doneBefore >= 0 && doneAfter > doneBefore) this.tasks.audio?.play('step');
    this.remoteTask = { id: m.id, from: m.from, seed: m.seed, tier: m.tier, steps: m.steps, hint: m.hint, time: m.time, stats: m.stats || null };
    this._drawRemoteTask(entry);
  }

  /** A spectator's own HUD is idle; the runner's task goes on it instead. */
  get watching() {
    return this.party.mode === 'spectator';
  }

  _drawRemoteTask(entry) {
    const rt = this.remoteTask;
    if (!rt) return;
    this.panel.attachTo(entry.station);
    this.panel.update(entry.spec, rt.steps.map((s) => ({ ...s })), rt.hint, rt.time);
    // The clock runs on between reports (they come at TASK_HZ).
    rt.at = this._now;
    if (this.watching) {
      if (!this._hudTask) this.hud.showTask(entry.spec, rt.steps);
      else this.hud.updateSteps(rt.steps, rt.hint);
      this._hudTask = entry;
      this.hud.setTimer(rt.time);
    }
  }

  _clearRemoteHud() {
    if (!this._hudTask) return;
    this._hudTask = null;
    this.hud.hideTask();
  }

  _onTaskEnd(m) {
    const entry = this._entry(m.id);
    if (!entry) return;
    const peer = this.peers.get(m.from);
    this.tasks.mirrorStop(m.id, m.outcome);
    if (this.remoteTask?.id === m.id) this.remoteTask = null;
    this._clearRemoteHud();
    if (m.result) {
      this.tasks.audio?.play('complete');
      this.panel.attachTo(entry.station);
      this.panel.showResult(entry.spec, { ...m.result, spec: entry.spec });
      this.hud.toast(`${peer?.name || '동료'} · ${entry.spec.title} 완료`, 'ok', `RANK ${m.result.rank} · ${m.result.time.toFixed(1)}s`);
      if (this.watching) {
        // The monitor gets the result card too; it clears itself, since
        // nobody is sitting at that keyboard to dismiss it.
        this.hud.showResult({ ...m.result, spec: entry.spec, primitives: entry.spec.primitives || [], quality: m.result.q || null });
        clearTimeout(this._resultTimer);
        this._resultTimer = setTimeout(() => this.hud.hideResult(), 8000);
      }
    } else {
      this.panel.hide();
      this.hud.toast(`${peer?.name || '동료'} · ${entry.spec.title} 중단`, 'warn');
    }
  }

  /* ------------------------------------------------------------------ */
  /* snapshot for late arrivals                                          */
  /* ------------------------------------------------------------------ */

  _buildState() {
    const W = this.world;
    const objects = [];
    W.grabbables.forEach((g, i) => {
      if (g.held) return; // rides in the pose stream
      objects.push({
        i,
        p: arr3(g.object.getWorldPosition(_p)),
        q: arr4(g.object.getWorldQuaternion(_q)),
        z: g.lockedIn ? W.zones.indexOf(g.lockedIn) : -1,
        slot: g.lockedIn ? g.lockedIn.contents.indexOf(g) : -1,
        f: g.frozen ? 1 : 0,
      });
    });
    const T = this.tasks;
    let task = null;
    if (T.active) {
      task = {
        id: T.active.spec.id,
        seed: T.active.ctx.run.seed,
        tier: T.active.ctx.run.tier,
        steps: T.steps.map((s) => ({ label: s.label, state: s.state })),
        hint: T.steps[T.stepIndex]?.hint || '',
        time: r3(T.time),
        from: this.party.id,
      };
    } else if (this.remoteTask) {
      task = { ...this.remoteTask };
    }
    return {
      objects,
      knobs: W.knobs.map((k) => [k.label, r3(k.angle)]),
      latches: W.latches.map((l) => [l.label, l.open ? 1 : 0]),
      task,
    };
  }

  _applyState(m) {
    const W = this.world;
    // The task first: laying it out resets its props, and the object poses
    // below have to land on top of that, not under it.
    if (m.task) {
      const entry = this._entry(m.task.id);
      if (entry && this.tasks.active !== entry && this.tasks.mirrorStart(m.task.id, m.task.seed, m.task.tier)) {
        this.remoteTask = { ...m.task, from: m.task.from || m.from };
        this._drawRemoteTask(entry);
      }
    }
    for (const z of W.zones) z.contents = [];
    const placed = new Map(); // zone -> [{slot, g}]
    for (const rec of m.objects || []) {
      const g = W.grabbables[rec.i];
      if (!g || g.held) continue;
      g._tween = null;
      g._vy = 0;
      g.lockedIn = null;
      g._justLeft = null;
      g.frozen = !!rec.f;
      if (g.object.parent !== this.engine.scene) this.engine.scene.attach(g.object);
      g.object.position.fromArray(rec.p);
      g.object.quaternion.fromArray(rec.q);
      const z = rec.z >= 0 ? W.zones[rec.z] : null;
      if (z) {
        z.anchor.attach(g.object);
        g.lockedIn = z;
        if (!placed.has(z)) placed.set(z, []);
        placed.get(z).push({ slot: rec.slot, g });
      }
    }
    for (const [z, list] of placed) {
      list.sort((a, b) => a.slot - b.slot);
      z.contents = list.map((x) => x.g);
    }
    for (const [label, a] of m.knobs || []) {
      const k = W.knobs.find((x) => x.label === label);
      if (k) k.addAngle((a - k.angle) / (k.gain || 1));
    }
    for (const [label, open] of m.latches || []) {
      const l = W.latches.find((x) => x.label === label);
      if (l && l.open !== !!open) l.toggle();
    }
  }

  /** What the room looks like, for a status line. */
  describe() {
    const names = [...this.peers.values()].map((p) => (p.mode === 'spectator' ? `${p.name} (관전)` : p.name));
    return names.length ? names.join(' · ') : '';
  }
}

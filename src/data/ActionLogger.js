import * as THREE from 'three';
import { TUNING } from '../config.js';

const r4 = (n) => Math.round(n * 10000) / 10000;
const poseArr = (p, q) => [r4(p.x), r4(p.y), r4(p.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)];

/**
 * The "data factory" side of the exhibit.
 *
 * Records a synchronized stream of
 *   - head pose
 *   - hand / controller poses (plus all 25 hand-tracking joints when available)
 *   - the operator robot's joint angles, when one is present
 *   - every tracked object's pose and held-state
 *   - discrete task events (grasp / snap / press / knob_turn / step_complete ...)
 *
 * and exports it as JSONL -- one episode per task attempt, which is the shape
 * imitation-learning pipelines expect.
 */
export class ActionLogger {
  constructor(engine, hands) {
    this.engine = engine;
    this.hands = hands;
    this.tracked = new Set();
    this.controls = new Set();
    this.frames = [];
    this.events = [];
    this.recording = false;
    this.episode = null;
    this.t = 0;
    this._acc = 0;
    this.interval = 1 / TUNING.logHz;
    this.sink = null; // optional WebSocket
    this.archive = []; // completed episodes this session
    /** Optional `(episodeId) => annotation` used to enrich the export. */
    this.annotate = null;
    // Running session totals -- the wall display reads these every frame, so
    // they are counted as they happen rather than summed over the archive.
    this.totals = { episodes: 0, frames: 0, events: 0, joints: 0, dof: 0, perTask: {} };
    this._listeners = [];

    this._p = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._jointBuf = [];
    /** Optional Unitree G1: see `setOperator`. */
    this.operator = null;
    this._armSpec = null;
  }

  /**
   * Record the operator robot's joint space alongside the human's hands.
   *
   * The 25 hand points say where a person's fingers went. They do not say what
   * a robot should do about it -- that is a retargeting problem, and solving it
   * offline from world-space points is the hard, lossy way round.
   *
   * There is a real Unitree G1 in the scene being driven by IK to follow the
   * operator, with the URDF's own joint names and limits. Logging its angles
   * turns each episode from "a human reached here" into "these are the joint
   * commands that reached here", which is what an imitation-learning policy for
   * this robot actually consumes. It costs 16 numbers a frame.
   */
  setOperator(op) {
    this.operator = op || null;
    this._armSpec = null;
    if (!op?.armL || !op?.armR) return;
    const spec = (arm) => arm.chain.map((j) => ({
      name: j.name,
      limit: [r4(j.lo), r4(j.hi)],
    }));
    this._armSpec = {
      model: 'unitree_g1',
      // Declared once in the episode header rather than repeated 30 times a
      // second: the names and limits never change within a run.
      left: spec(op.armL),
      right: spec(op.armR),
    };
  }

  /**
   * Joint angles + end-effector positions for this frame, or null.
   *
   * The operator is picked up lazily rather than injected: the robot arrives
   * from an async glTF load whose timing is not ours to depend on, and it is
   * optional -- a checkout without `g1.glb` still records everything else.
   */
  _robot() {
    let op = this.operator;
    if (!op && this.hands?.operator?.armL) {
      this.setOperator(this.hands.operator);
      op = this.operator;
    }
    if (!op || !this._armSpec) return null;
    const q = (arm) => arm.chain.map((j) => r4(j.angle));
    const grip = (fingers) => {
      const f = fingers?.[0];
      return f && f.closed ? f.joint.angle / f.closed : 0;
    };
    const ee = (arm) => {
      arm.palm.getWorldPosition(this._p);
      return [r4(this._p.x), r4(this._p.y), r4(this._p.z)];
    };
    return {
      qL: q(op.armL),
      qR: q(op.armR),
      // The grip scalar each hand is being driven with. The finger chain is
      // 30-odd joints but they all move together, so one number per hand is the
      // whole signal. Read back off a finger rather than stored on the way in,
      // so it stays true no matter who moved the hand.
      gL: r4(grip(op.handL)),
      gR: r4(grip(op.handR)),
      eL: ee(op.armL),
      eR: ee(op.armR),
    };
  }

  onEvent(fn) {
    this._listeners.push(fn);
  }

  track(g) {
    this.tracked.add(g);
  }
  untrack(g) {
    this.tracked.delete(g);
  }
  /** Knobs and latches: continuous/discrete control state, sampled per frame. */
  trackControl(c) {
    this.controls.add(c);
  }

  /**
   * Limit sampling to one task's props. Without this every frame carries all
   * 38 objects in the hall, 34 of which never move -- pure noise in the
   * dataset and a much larger export.
   */
  setScope(grabbables, controls) {
    this.scope = grabbables ? new Set(grabbables) : null;
    this.controlScope = controls ? new Set(controls) : null;
  }

  /** Connect to a live data-factory endpoint, e.g. ws://localhost:8787 */
  connect(url) {
    try {
      this.sink = new WebSocket(url);
      this.sink.addEventListener('error', () => (this.sink = null));
      this.sink.addEventListener('close', () => (this.sink = null));
    } catch {
      this.sink = null;
    }
  }
  _send(obj) {
    if (this.sink?.readyState === 1) this.sink.send(JSON.stringify(obj));
  }

  /**
   * @param {string} taskId
   * @param {string} taskTitle
   * @param {{seed?: number, tier?: number, augment?: string, augmentEn?: string}} [variant]
   *   the run's seed, difficulty tier and scene augmentation. All recorded in
   *   the header: the bay's layout is generated from the seed, so without it an
   *   episode cannot be reproduced, and the augmentation is the condition the
   *   episode was collected under.
   */
  start(taskId, taskTitle, variant = {}) {
    this.frames = [];
    this.events = [];
    this.t = 0;
    this._acc = 0;
    this.recording = true;
    this.episode = {
      id: `${taskId}-${Date.now().toString(36)}`,
      task: taskId,
      title: taskTitle,
      started: new Date().toISOString(),
      hz: TUNING.logHz,
      mode: this.engine.mode,
      seed: variant.seed ?? null,
      tier: variant.tier ?? 0,
      // The scene augmentation this run was asked to perform. Recorded because
      // a condition nobody wrote down is not diversity -- see tasks/Augment.js.
      augment: variant.augment ?? null,
      augmentEn: variant.augmentEn ?? null,
      // `action_space`, not `robot`: the annotation layer writes a decorative
      // `robot: 'AR-07'` into the same object on export and was silently
      // clobbering this, which produced a dataset with zero usable frames.
      // The name is also the more accurate one -- this is the definition of the
      // action vector, not a description of the machine.
      action_space: this._armSpec,
      schema: 3,
    };
    // The robot may have finished loading after this logger was constructed.
    if (!this._armSpec && this.hands?.operator?.armL) {
      this.setOperator(this.hands.operator);
      this.episode.action_space = this._armSpec;
    }
    this._send({ t: 'meta', ...this.episode });
    this.event('episode_start', { task: taskId });
  }

  stop(result = 'aborted', extra = {}) {
    if (!this.recording) return null;
    // Record the terminator before closing the stream, or it lands nowhere.
    this.event('episode_end', { result, ...extra });
    this.recording = false;
    const ep = {
      ...this.episode,
      duration: r4(this.t),
      result,
      ...extra,
      frames: this.frames,
      events: this.events,
    };
    this.archive.push(ep);
    this.totals.episodes++;
    this.totals.perTask[ep.task] = (this.totals.perTask[ep.task] || 0) + 1;
    this._send({ t: 'end', ts: r4(this.t), result, ...extra });
    return ep;
  }

  event(name, data = {}) {
    const rec = { t: 'e', ts: r4(this.t), e: name, d: data };
    if (this.recording) {
      this.events.push(rec);
      this.totals.events++;
    }
    this._send(rec);
    this._listeners.forEach((f) => f(name, data, this.t));
  }

  /**
   * Build one frame record from the world as it stands right now.
   *
   * Split out of `update` so that anything wanting to *show* what is being
   * recorded reads the same function that does the recording -- see
   * `viz/SkeletonScope.js`. A second sampler would be a second implementation,
   * free to agree with the display while disagreeing with the file.
   */
  sample(ts = this.t) {
    const head = poseArr(this.engine.headPosition(this._p), this.engine.headQuaternion(this._q));

    const hands = [];
    for (const h of this.hands.active) {
      if (!h.active) continue;
      const rec = {
        id: h.id,
        k: h.kind,
        p: [r4(h.position.x), r4(h.position.y), r4(h.position.z)],
        q: [r4(h.quaternion.x), r4(h.quaternion.y), r4(h.quaternion.z), r4(h.quaternion.w)],
        g: h.grab ? 1 : 0,
        held: h.held?.tag || null,
      };
      const joints = this._joints(h);
      if (joints) rec.j = joints.slice();
      hands.push(rec);
    }

    const obj = {};
    const objs = this.scope || this.tracked;
    for (const g of objs) {
      if (!g.object.visible) continue;
      g.object.getWorldPosition(this._p);
      g.object.getWorldQuaternion(this._q);
      obj[g.tag] = [...poseArr(this._p, this._q), g.held ? 1 : 0];
    }

    const ctrl = {};
    for (const c of this.controlScope || this.controls) {
      ctrl[c.label] = c.normalized !== undefined ? r4(c.normalized) : c.open ? 1 : 0;
    }

    const frame = { t: 'f', ts: r4(ts), head, hands, obj, ctrl };
    const robot = this._robot();
    if (robot) frame.r = robot;
    return frame;
  }

  update(dt) {
    if (!this.recording) return;
    this.t += dt;
    this._acc += dt;
    if (this._acc < this.interval) return;
    this._acc = 0;

    const frame = this.sample();
    this.frames.push(frame);
    this.totals.frames++;
    for (const hd of frame.hands) if (hd.j) this.totals.joints += hd.j.length;
    if (frame.r) this.totals.dof += frame.r.qL.length + frame.r.qR.length + 2;
    this._send(frame);
  }

  /**
   * Full 25-joint hand skeleton. Desktop and VR both drive a HandModel, so
   * every episode carries a skeleton -- a keyboard run and a hand-tracked run
   * produce the same shape of record, only with different fidelity.
   */
  _joints(hand) {
    return hand.model ? hand.model.jointWorldPositions(this._jointBuf) : null;
  }

  get stats() {
    return {
      frames: this.frames.length,
      events: this.events.length,
      tracked: this.tracked.size,
      duration: this.t,
      episodes: this.archive.length,
      live: !!this.sink && this.sink.readyState === 1,
    };
  }

  /**
   * Everything recorded this session, as a JSONL blob.
   *
   * If an annotation source is attached, each episode's meta line carries the
   * language instruction the operator typed and is followed by its labelled
   * segments -- which is what turns the export from a motion log into a
   * supervised sample.
   */
  toJSONL() {
    const lines = [];
    for (const ep of this.archive) {
      const { frames, events, ...meta } = ep;
      const ann = this.annotate?.(ep.id) || null;
      lines.push(JSON.stringify({ t: 'meta', ...meta, ...(ann ? stripSegments(ann) : {}) }));
      if (ann?.segments?.length) {
        lines.push(JSON.stringify({ t: 'ann', episode: ep.id, segments: ann.segments }));
      }
      // Interleave frames and events on the shared timeline.
      const merged = [...frames, ...events].sort((a, b) => a.ts - b.ts);
      for (const m of merged) lines.push(JSON.stringify(m));
    }
    return lines.join('\n');
  }

  download() {
    if (!this.archive.length) return false;
    const blob = new Blob([this.toJSONL()], { type: 'application/x-ndjson' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `action-annotation-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return true;
  }
}

const stripSegments = ({ segments, ...rest }) => rest;

export const JOINT_ORDER = [
  'wrist',
  'thumb-metacarpal',
  'thumb-phalanx-proximal',
  'thumb-phalanx-distal',
  'thumb-tip',
  'index-finger-metacarpal',
  'index-finger-phalanx-proximal',
  'index-finger-phalanx-intermediate',
  'index-finger-phalanx-distal',
  'index-finger-tip',
  'middle-finger-metacarpal',
  'middle-finger-phalanx-proximal',
  'middle-finger-phalanx-intermediate',
  'middle-finger-phalanx-distal',
  'middle-finger-tip',
  'ring-finger-metacarpal',
  'ring-finger-phalanx-proximal',
  'ring-finger-phalanx-intermediate',
  'ring-finger-phalanx-distal',
  'ring-finger-tip',
  'pinky-finger-metacarpal',
  'pinky-finger-phalanx-proximal',
  'pinky-finger-phalanx-intermediate',
  'pinky-finger-phalanx-distal',
  'pinky-finger-tip',
];

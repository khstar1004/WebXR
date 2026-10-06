import * as THREE from 'three';
import { TUNING, BRAND } from '../config.js';
import { scoreEpisode, gradeHistogram } from './Quality.js';
import { cleanEpisode } from './AutoClean.js';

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
    /** Optional `(episode) => card`: the dataset card stamped onto each episode as it is filed. */
    this.cardFor = null;
    /** Optional `() => card`: the session's card, written at the head of the export. */
    this.sessionCard = null;
    /** Optional `(episodeId) => object`: independent human review of incidents. */
    this.incidentReviewFor = null;
    /** Optional `(episodes) => object`: aggregate incident-review status. */
    this.incidentReviewSummary = null;
    /** Optional `(x, z) => [y, slopeDeg, surfaceCode]`: the terrain under each frame. */
    this.terrainAt = null;
    /** (x, z) -> [mobility code per platform..., relay link 0..100, GNSS fix, HDOP x10, sats] on a terrain site. */
    this.fieldAt = null;
    /** () -> [contact state, contingency, commands delivered 0/1] (`LostComms.js`). */
    this.contactAt = null;
    /** () -> [[kind code, x, z, yaw], ...] for every moving actor on the field (`Actors.js`). */
    this.actorsAt = null;
    /** () -> [level, nearest kind, clearance cm, TTC x10] (`Proximity.js`). */
    this.proximityAt = null;
    /** () => [Wh used x100, state of charge % x10, power W, distance m x10] (`world/Energy.js`). */
    this.energyAt = null;
    /** () => [sigma cm, source 0 fused / 1 dead reckoning / 2 none, grade 0 OK / 1 WARN / 2 ERROR, s since fix, dead-reckoned m x10]. */
    this.localizationAt = null;
    /** () => [casualty state 0 reported..3 on scene, m to go x10, ETA s] while a KASROS request is open, else null. */
    this.casualtyAt = null;
    /** () => [patrol robot charge session 0 none / 1 en route / 2 queued / 3 charging / 4 returning, its charge % x10, pack temp C x10]. */
    this.chargeAt = null;
    /** () => [safety posture 0 SAFE / 1 CAUTION / 2 UNSAFE / 3 STOPPED, critical count, warning count, nearest keep-out margin m x10, e-stops so far] (`Safety.js`). */
    this.safetyAt = null;
    /** () => [tracks [[actor kind code, state 0 NEW / 1 TRACKED / 2 COASTING, confidence %, range m x10, bearing deg]], streams [front RGB status, fps, latency ms, LiDAR status]] (`viz/Perception.js`). */
    this.perceptionAt = null;
    /** () => [records still believed, records kept, sightings folded in, furthest detection m x10] (`viz/DetectionMemory.js`). */
    this.memoryAt = null;
    /** () => [critical flags, warning flags, advisory flags, top score or -1, span-of-control load %] (`world/Interventions.js`). */
    this.interventionAt = null;
    /** Optional `() => object`: live weather, visibility and scenario state. */
    this.environmentAt = null;
    // Running session totals -- the wall display reads these every frame, so
    // they are counted as they happen rather than summed over the archive.
    this.totals = { episodes: 0, frames: 0, events: 0, joints: 0, dof: 0, perTask: {} };
    this._listeners = [];

    this._p = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._f = new THREE.Vector3();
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
      // The waist, when the model has one: yaw, roll, pitch. See `qW`.
      waist: (op.waist || []).map((j) => ({ name: j.name, limit: [r4(j.lo), r4(j.hi)] })),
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
    // Where the robot's own frame was: position and heading of its root, in
    // the world. The joint angles are relative to this, so anything that wants
    // to put the recorded motion back into the world -- or, the other way
    // round, take the recorded objects into the robot's frame to play the
    // episode back on a machine standing somewhere else -- needs it. Four
    // numbers; the root never pitches or rolls.
    const base = (root) => {
      root.getWorldPosition(this._p);
      root.getWorldQuaternion(this._q);
      this._f.set(0, 0, -1).applyQuaternion(this._q);
      return [r4(this._p.x), r4(this._p.y), r4(this._p.z), r4(Math.atan2(-this._f.x, -this._f.z))];
    };
    return {
      qL: q(op.armL),
      qR: q(op.armR),
      // Waist yaw / roll / pitch: the lean the arm reached from.
      qW: (op.waist || []).map((j) => r4(j.angle)),
      b: base(op.root),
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
   * @param {{seed?: number, tier?: number, augment?: string, augmentEn?: string, mission?: object, controlMode?: string, scenario?: object}} [variant]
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
      // Where the demonstration was collected. One facility today, but a
      // dataset that cannot say which floor it came from cannot be merged
      // with the next one.
      facility: BRAND.id,
      facility_name: BRAND.en,
      seed: variant.seed ?? null,
      tier: variant.tier ?? 0,
      // The scene augmentation this run was asked to perform. Recorded because
      // a condition nobody wrote down is not diversity -- see tasks/Augment.js.
      augment: variant.augment ?? null,
      augmentEn: variant.augmentEn ?? null,
      // Who else was in the room. A run with a second pair of hands in it is
      // a different kind of demonstration from a solo one, and the header is
      // where that has to be said; the frames carry the hands themselves.
      party: variant.party ?? null,
      // The official mission row is reference metadata. It declares the target
      // sequence/modules/metrics without claiming those modules are live here.
      mission: variant.mission ?? null,
      controlMode: variant.controlMode ?? 'teleoperation_demonstration',
      // Deterministic condition schedule selected before recording began.
      // Runtime observations and operator responses remain in events/frames.
      scenario: variant.scenario ?? null,
      // Conditions are copied again into every frame because the field
      // director may change them halfway through a run.
      environment: this.environmentAt?.() || null,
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
    // Graded now, from these frames, before anything else sees the episode:
    // the header the converter reads and the card the operator reads agree.
    ep.quality = scoreEpisode(ep);
    // The cleaning pass, and the card: both from these frames, both in the
    // header, so the file that leaves here is already packaged.
    ep.clean = cleanEpisode(ep);
    try {
      ep.card = this.cardFor?.(ep) || null;
    } catch (e) {
      console.warn('[logger] card failed', e);
      ep.card = null;
    }
    this.archive.push(ep);
    this.totals.episodes++;
    this.totals.quality = gradeHistogram(this.archive);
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
    // The ground under the head, on a terrain site: [height m, grade deg,
    // surface code]. Three numbers that turn a head path into a locomotion
    // sample -- without them "walked 18 m" says nothing about the hill.
    if (this.terrainAt) frame.g = this.terrainAt(head[0], head[2]);
    // ...and what that ground means to a machine: GO / SLOW-GO / NO-GO for
    // each platform under the weather, and the handset's link to the relay.
    if (this.fieldAt) {
      const m = this.fieldAt(head[0], head[2]);
      if (m) frame.m = m;
    }
    // Whether the robot could hear this frame's command at all.
    if (this.contactAt) frame.lc = this.contactAt();
    // Where everything else that moves was, so a frame's scene can be rebuilt.
    if (this.actorsAt) frame.ac = this.actorsAt();
    if (this.proximityAt) frame.px = this.proximityAt();
    // What the robot's battery has paid for the ground covered so far.
    if (this.energyAt) frame.en = this.energyAt();
    // How far off the robot's own position estimate could be here.
    if (this.localizationAt) {
      const lz = this.localizationAt();
      if (lz) frame.lz = lz;
    }
    // A KASROS request in progress: where it stands and how far is left.
    if (this.casualtyAt) {
      const cs = this.casualtyAt();
      if (cs) frame.cs = cs;
    }
    // The patrol robot's battery and whether it is off charging.
    if (this.chargeAt) frame.ch = this.chargeAt();
    // Where the robot stands against the training area's safety envelope.
    if (this.safetyAt) frame.sf = this.safetyAt();
    // What the robot's perception is tracking, and how its camera streams are faring.
    if (this.perceptionAt) {
      const [tk, ps] = this.perceptionAt();
      frame.tk = tk;
      frame.ps = ps;
    }
    // What the camera has found and still believes, after the tracker let go.
    if (this.memoryAt) frame.dm = this.memoryAt();
    // Which robot needs the operator, and how loaded the operator is.
    if (this.interventionAt) frame.iq = this.interventionAt();
    if (this.environmentAt) frame.env = this.environmentAt();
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
  /**
   * The session as one JSONL stream: a `dataset` line first, describing what
   * follows, then per episode a `meta` line, an `ann` line when it was
   * labelled, and the frames and events interleaved on the shared timeline.
   *
   * Episodes graded X are left out unless `includeRejected` is set: they are
   * not demonstrations, and a file that mixes them in has to be cleaned by
   * hand downstream, which is the step this grade exists to remove.
   */
  toJSONL({ includeRejected = false } = {}) {
    const chosen = this.archive.filter((ep) => includeRejected || ep.quality?.grade !== 'X');
    const excluded = this.archive.length - chosen.length;
    const byTask = {};
    const byPrimitive = {};
    let frames = 0;
    let seconds = 0;
    for (const ep of chosen) {
      byTask[ep.task] = (byTask[ep.task] || 0) + 1;
      frames += ep.frames.length;
      seconds += ep.duration || 0;
      for (const s of this.annotate?.(ep.id)?.segments || []) {
        byPrimitive[s.primitive] = (byPrimitive[s.primitive] || 0) + 1;
      }
    }
    const lines = [
      JSON.stringify({
        t: 'dataset',
        schema: 3,
        exported: new Date().toISOString(),
        episodes: chosen.length,
        excluded,
        frames,
        seconds: Math.round(seconds * 10) / 10,
        hz: TUNING.logHz,
        byTask,
        byPrimitive,
        quality: gradeHistogram(chosen),
        incident_review: this.incidentReviewSummary?.(chosen) || null,
        card: this.sessionCard?.() || null,
      }),
    ];
    for (const ep of chosen) {
      const { frames, events, ...meta } = ep;
      const ann = this.annotate?.(ep.id) || null;
      const incidentReview = this.incidentReviewFor?.(ep.id) || null;
      lines.push(JSON.stringify({
        t: 'meta',
        ...meta,
        ...(ann ? stripSegments(ann) : {}),
        ...(incidentReview ? { incident_review: incidentReview } : {}),
      }));
      if (ann?.segments?.length) {
        lines.push(JSON.stringify({ t: 'ann', episode: ep.id, segments: ann.segments }));
      }
      // Interleave frames and events on the shared timeline.
      const merged = [...frames, ...events].sort((a, b) => a.ts - b.ts);
      for (const m of merged) lines.push(JSON.stringify(m));
    }
    this.lastExport = { written: chosen.length, excluded };
    return lines.join('\n');
  }

  download(opts = {}) {
    if (!this.archive.length) return false;
    const text = this.toJSONL(opts);
    if (!this.lastExport?.written) return false;
    const blob = new Blob([text], { type: 'application/x-ndjson' });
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

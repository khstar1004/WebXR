import * as THREE from 'three';
import { drawAugmentation } from './Augment.js';
import { TUNING } from '../config.js';
import { missionOf } from '../data/Taxonomy.js';

/**
 * Drives one task at a time.
 *
 * A task module builds its props once at load (so the hall is populated and
 * browsable), then exposes a step list. The engine listens to interaction
 * events, advances the step machine, and reports a scored result.
 *
 * Step shape:
 *   {
 *     id, label, hint?,
 *     need?: number,                      // matches required (default 1)
 *     on?: (eventName, data) => boolean,  // event matcher
 *     check?: (dt, ctx) => boolean,       // polled predicate
 *     enter?: (ctx) => void,              // fired when the step becomes active
 *     done?: (ctx) => void,
 *   }
 */
/**
 * Squeeze a bay's outlying props toward its centre line.
 *
 * The bays were laid out for a 34 m hangar, where a bin can sit two metres off
 * to the side. Installed in a real office there is no such room -- an occupancy
 * solve over the Pangyo floor found only five non-overlapping spots at the
 * original width, and eight at this one. Compressing here rather than in each
 * task keeps all eight task files written against a single, generous layout.
 *
 * Anything already within `LIM` of the centre is untouched, so benches and the
 * objects being manipulated never move; only the far furniture comes in.
 */
/**
 * Per-run randomness and difficulty tier.
 *
 * Every task shipped with its answer hard-coded -- the faulty card was always
 * LC-03, the defective items were always the same three. That is fine the first
 * time and worthless the second, and this is an exhibition piece where the
 * queue watches the person in front of them. So each run gets a seed, and the
 * tasks draw their variables from it.
 *
 * Seeded rather than raw Math.random() so a run can be reproduced from its log:
 * the seed goes into the episode header, and replaying it lays out the bay
 * exactly as the operator found it.
 */
export function makeRun(seed, tier = 0) {
  let s = (seed >>> 0) || 1;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const shuffle = (a) => {
    const o = [...a];
    for (let i = o.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [o[i], o[j]] = [o[j], o[i]];
    }
    return o;
  };
  return {
    seed,
    tier,
    /** Second visit to a bay you have already cleared. */
    expert: tier > 0,
    rand: next,
    int,
    pick: (a) => a[int(a.length)],
    shuffle,
    /** k distinct entries, as a Set of indices. */
    some: (n, k) => new Set(shuffle([...Array(n).keys()]).slice(0, k)),
  };
}

const LIM = 1.15;
const LIM_Z = 1.45;
const SQUEEZE = 0.32;
const pull = (v, lim = LIM) =>
  Math.abs(v) <= lim ? v : Math.sign(v) * (lim + (Math.abs(v) - lim) * SQUEEZE);

function compactLayout(station, root, grabbables) {
  for (const child of root.children) {
    child.position.x = pull(child.position.x);
    child.position.z = pull(child.position.z, LIM_Z);
  }
  // Grabbables live in world space, so they have to be squeezed in the bay's
  // frame and written back -- including their home pose, which reset() uses.
  station.group.updateMatrixWorld(true);
  for (const g of grabbables) {
    const local = station.group.worldToLocal(g.object.position.clone());
    local.x = pull(local.x);
    local.z = pull(local.z, LIM_Z);
    g.object.position.copy(station.group.localToWorld(local));
    g.homePos.copy(g.object.position);
  }
}

export class TaskEngine {
  constructor({ world, logger, factory, hud, audio, site = null }) {
    this.world = world;
    this.logger = logger;
    this.factory = factory;
    this.hud = hud;
    this.audio = audio;
    /** The place the bays stand in: a field task reads the ground off it. */
    this.site = site;

    this.tasks = new Map(); // id -> {spec, station, instance}
    this.active = null;
    this.stepIndex = -1;
    this.matches = 0;
    this.time = 0;
    this.errors = 0;
    this.records = JSON.parse(localStorage.getItem('aaf.records') || '{}');
    /**
     * Pin the run variant instead of drawing it.
     *
     * `dev/autotest.js` sets `forceTier = 0`: without it the second pass over
     * the bays runs every task in expert, where the manifests are longer and
     * the hints are gone, and the regression suite starts failing tasks that
     * are working exactly as intended. Setting `forceSeed` as well reproduces
     * one specific run from its episode header.
     */
    this.forceTier = null;
    this.forceSeed = null;
    /** A peer's run laid out here for them -- see `mirrorStart`. */
    this.mirrored = null;
    /** Procedure, order and safety faults in the run so far: {kind, reason, t}. */
    this.violations = [];
    this._parScale = 1;
    this._assistK = 1;

    // Every world event is offered to the active step.
    const evts = [
      'grasp', 'release', 'snap', 'extract', 'press', 'knob_turn',
      'knob_grab', 'knob_release', 'latch', 'inspect', 'classify',
      'plug', 'screw', 'align', 'misalign', 'task_custom',
    ];
    for (const e of evts) world.on(e, (d) => this._onEvent(e, d));
    world.on('misalign', () => this._alignHint());
  }

  /* ---------------------------------------------------------------- */

  register(spec, station) {
    // Keep the old learning-body class, and add the official mission record as
    // a second axis. UI, logs and cards now resolve the same definition.
    spec.mission = missionOf(spec);
    const ctx = {
      THREE,
      world: this.world,
      root: station.root,
      station,
      spec,
      site: this.site,
      engine: this.world.engine,
      state: {},
      api: this._api(spec),
    };
    // Everything the task registers while building is its own scope, which is
    // what the logger records and what the replay ghost draws.
    const g0 = this.world.grabbables.length;
    const k0 = this.world.knobs.length;
    const l0 = this.world.latches.length;
    const instance = spec.build(ctx) || {};
    const grabbables = this.world.grabbables.slice(g0);
    const controls = [
      ...this.world.knobs.slice(k0),
      ...this.world.latches.slice(l0),
    ];
    if (station.compact) compactLayout(station, ctx.root, grabbables);
    this.tasks.set(spec.id, { spec, station, ctx, instance, grabbables, controls });
    // Park props in their initial pose.
    instance.reset?.(ctx);
    return instance;
  }

  _api(spec) {
    return {
      toast: (msg, kind, sub) => this.hud.toast(msg, kind, sub),
      say: (msg) => this.hud.setHint(msg),
      event: (name, data) => this.world.emit('task_custom', { name, ...data }),
      /**
       * @param {string} reason
       * @param {'procedure'|'order'|'safety'} [kind] what was violated. Safety
       *   counts double in the score; all three are kept in the episode.
       */
      fail: (reason, kind = 'procedure') => {
        if (this.active?.spec.id !== spec.id) return;
        this.errors++;
        this.violations.push({ kind, reason, t: Math.round(this.time * 100) / 100 });
        const head = kind === 'safety' ? '안전 위반' : kind === 'order' ? '순서 위반' : '오류';
        this.hud.toast(head, 'bad', reason);
        this.audio?.play('error');
        this.logger.event('error', { task: spec.id, reason, kind });
      },
      ok: (msg, sub) => {
        this.hud.toast(msg, 'info', sub);
        this.audio?.play('ok');
      },
      isActive: () => this.active?.spec.id === spec.id,
      /** Where the operator's head is, in the world -- a field task's gates read it. */
      head: (out) => this.world.engine.headPosition(out),
      /** The ground under a point, on a terrain site; the floor otherwise. */
      groundY: (x, z) => (this.site?.groundY ? this.site.groundY(x, z) : 0),
    };
  }

  /* ---------------------------------------------------------------- */

  start(stationOrId) {
    const id = typeof stationOrId === 'string' ? stationOrId : stationOrId.spec.id;
    const entry = this.tasks.get(id);
    if (!entry) return false;
    if (this.active) this.abort({ surface: false });
    // A peer's run at this bay gives way to ours; the room learns why below.
    if (this.mirrored === entry) this.mirrored = null;

    this.world.dropAll();
    // Clearing a bay unlocks its expert run. No extra button, no menu: the
    // second time you walk up to a bay you have finished, it is harder. That is
    // the whole progression system, and it costs one line.
    this._prepareRun(
      entry,
      this.forceSeed ?? ((Math.random() * 0xffffffff) >>> 0),
      this.forceTier ?? (entry.station.cleared ? 1 : 0),
    );
    // A site scenario is armed only after the seeded task variant exists, but
    // before the episode header is opened. That makes the baseline, schedule,
    // and scenario fingerprint part of the reproducible run definition.
    entry.ctx.run.scenario = this.prepareScenario?.(entry) || null;

    this.active = entry;
    // Snapshot the step list for this run. `need` may be a function, because a
    // step's target count can depend on the variant that was just drawn -- an
    // expert manifest asks for five items where a standard one asks for four.
    // Hints are stripped in expert: withholding the instructions is the
    // cheapest real difficulty there is, and it applies to all eight tasks
    // without any of them knowing about it.
    this.steps = (entry.instance.steps || []).map((s) => ({
      ...s,
      need: typeof s.need === 'function' ? s.need(entry.ctx) : s.need,
      hint: entry.ctx.run.expert ? '' : s.hint,
      state: 'todo',
      pre: 0,
      _warnedAt: undefined,
    }));
    this.stepIndex = -1;
    this.matches = 0;
    this.time = 0;
    this.errors = 0;

    entry.station.setState('active');
    const tierTag = entry.ctx.run.expert ? '숙련 · EXPERT' : 'IN PROGRESS';
    this.factory.setHubText(
      entry.spec.title,
      `MISSION ${String(entry.spec.index).padStart(2, '0')}  ·  ${tierTag}`,
    );
    this.logger.setScope(entry.grabbables, entry.controls);
    this.logger.start(entry.spec.id, entry.spec.title, {
      seed: entry.ctx.run.seed,
      tier: entry.ctx.run.tier,
      augment: entry.ctx.run.augment?.id,
      augmentEn: entry.ctx.run.augment?.en,
      party: this.partyInfo?.() ?? null,
      mission: entry.spec.mission,
      controlMode: 'teleoperation_demonstration',
      scenario: entry.ctx.run.scenario,
    });
    if (entry.ctx.run.scenario) this.logger.event('scenario_plan', entry.ctx.run.scenario);
    this.logger.event('mission_plan', {
      officialTaskId: entry.spec.mission?.officialId || null,
      relatedTaskIds: entry.spec.mission?.relatedIds || [],
      sequence: entry.spec.mission?.sequence || [],
      implementedSequence: this.steps.map((step) => ({ id: step.id, label: step.label })),
      implementation: entry.spec.mission?.implementation || 'program_native',
      metrics: entry.spec.mission?.metrics || [],
      stop: entry.spec.mission?.stop || [],
      initialState: {
        seed: entry.ctx.run.seed,
        tier: entry.ctx.run.tier,
        augment: entry.ctx.run.augment?.id || 'none',
        environment: this.logger.environmentAt?.() || null,
      },
    });
    this.hud.showTask(entry.spec, this.steps);
    const aug = entry.ctx.run.augment;
    if (aug && aug.id !== 'none') {
      this.hud.toast(aug.label.replace(/\*\*/g, ''), 'info', `AUGMENT · ${aug.en.toUpperCase()}`);
    }
    this.audio?.play('start');
    this.onTaskStart?.(entry);
    this._advance();
    return true;
  }

  /**
   * Lay the bay out for one specific run: props home, the seeded variant
   * drawn, the augmentation applied, the task armed. Shared between starting
   * a run here and mirroring one a peer started, which is why the seed is a
   * parameter -- both machines have to draw the same faulty card.
   */
  _prepareRun(entry, seed, tier) {
    this._restoreScene();
    entry.instance.reset?.(entry.ctx);
    entry.ctx.state = {};
    entry.ctx.run = makeRun(seed, tier);
    this.violations = [];
    // Draw a scene augmentation for this run and tell the operator about it.
    // See tasks/Augment.js -- the point is that the condition is recorded, not
    // merely varied.
    entry.ctx.run.augment = drawAugmentation(entry.ctx.run, {
      setExposure: (v) => {
        this._exposure0 ??= this.world.engine?.renderer?.toneMappingExposure ?? 1.12;
        if (this.world.engine?.renderer) this.world.engine.renderer.toneMappingExposure = v;
      },
      // Thick gloves: every socket asks for a closer fit.
      setSnapAssist: (k) => this._setSnapAssist(k),
      // Under time pressure: the clock the rank is scored against shortens.
      setParScale: (k) => {
        this._parScale = k;
      },
    });
    entry.instance.arm?.(entry.ctx);
  }

  _setSnapAssist(k) {
    this._assistK = k;
    for (const z of this.world.zones) z.radius = (z.opts.radius ?? 0.13) * TUNING.snapAssist * k;
  }

  /* ---- a peer's run ------------------------------------------------ */
  //
  // When someone else in the room presses START, their machine runs the step
  // machine and records the episode. This one lays the bay out identically --
  // same seed, same augmentation -- lights the station, and keeps the task's
  // per-frame logic ticking so that props animate and a bolt turned by
  // anyone's hand still counts. It does not advance steps: those arrive from
  // the runner as `task_state` messages and go straight to the signage.

  mirrorStart(id, seed, tier) {
    const entry = this.tasks.get(id);
    if (!entry || this.active === entry) return false;
    if (this.mirrored && this.mirrored !== entry) this.mirrorStop(this.mirrored.spec.id, 'aborted');
    this._prepareRun(entry, seed, tier);
    entry.station.setState('active');
    this.factory.setHubText(
      entry.spec.title,
      `MISSION ${String(entry.spec.index).padStart(2, '0')}  ·  ${tier > 0 ? '숙련 · EXPERT' : 'IN PROGRESS'}`,
    );
    this.mirrored = entry;
    return true;
  }

  mirrorStop(id, outcome = 'aborted') {
    const entry = this.mirrored;
    if (!entry || entry.spec.id !== id) return false;
    this._restoreScene();
    if (outcome === 'aborted') {
      entry.instance.reset?.(entry.ctx);
      entry.station.setState(entry.station.cleared ? 'cleared' : 'idle');
      this.factory.setHubText('임무 선택', 'MISSION BOARD  ·  8 BAYS');
    } else {
      entry.instance.onComplete?.(entry.ctx);
      entry.station.setState('cleared');
    }
    this.mirrored = null;
    return true;
  }

  /**
   * @param {{surface?: boolean}} [opts] `surface: false` when the abort is only
   *   clearing the way for another run -- a retry or walking up to a different
   *   bay. Those still record, but they must not pop the annotation bench over
   *   the task that is about to start.
   */
  /** Undo anything an augmentation changed about the world. */
  _restoreScene() {
    if (this._exposure0 != null && this.world.engine?.renderer) {
      this.world.engine.renderer.toneMappingExposure = this._exposure0;
    }
    if (this._assistK !== 1) this._setSnapAssist(1);
    this._parScale = 1;
  }

  abort({ surface = true } = {}) {
    if (!this.active) return;
    this._restoreScene();
    this.beforeTaskStop?.('aborted', this.active);
    // Kept, labelled, and sent to the annotation bench like any other episode.
    // An abandoned run is a demonstration of the state the operator got stuck
    // in, which is exactly the state a policy will also get stuck in.
    const ep = this.logger.stop('aborted', {
      outcome: 'aborted',
      steps: this.stepIndex,
      errors: this.errors,
      reachedStep: this.steps[this.stepIndex]?.id || null,
      violations: this.violations.slice(),
      ...(this.runExtra?.() || {}),
    });
    this.active.station.setState(this.active.station.cleared ? 'cleared' : 'idle');
    const spec = this.active.spec;
    const station = this.active.station;
    this.active.instance.reset?.(this.active.ctx);
    this.world.dropAll();
    this.onTaskEnd?.(this.active, 'aborted', null);
    this.active = null;
    this.steps = [];
    this.stepIndex = -1;
    this.hud.hideTask();
    // Only offer it for labelling if there is something to label. A run
    // abandoned after two seconds is a mis-click, not a demonstration.
    if (ep && surface && ep.duration > 3 && ep.frames.length > 45) {
      this.onEpisode?.(ep, spec, station);
    }
    this.factory.setHubText('임무 선택', 'MISSION BOARD  ·  8 BAYS');
  }

  retry() {
    const id = this.active?.spec.id ?? this._lastId;
    if (!id) return;
    this.abort({ surface: false });
    this.start(id);
  }

  /* ---------------------------------------------------------------- */

  _advance() {
    // finish the current step
    if (this.stepIndex >= 0) {
      const s = this.steps[this.stepIndex];
      s.state = 'done';
      s.done?.(this.active.ctx);
      this.logger.event('step_complete', {
        task: this.active.spec.id,
        step: s.id,
        index: this.stepIndex,
        t: Math.round(this.time * 100) / 100,
      });
      this.audio?.play('step');
    }

    this.stepIndex++;
    this.matches = 0;

    if (this.stepIndex >= this.steps.length) {
      this._complete();
      return;
    }
    const s = this.steps[this.stepIndex];
    s.state = 'active';
    s.enter?.(this.active.ctx);
    this.hud.updateSteps(this.steps, s.hint || '');
    this.logger.event('step_start', { task: this.active.spec.id, step: s.id, index: this.stepIndex });
    this.onStepChange?.(this.active);
    // Work done ahead of its step (see `anyOrder` in `_onEvent`) is credited now.
    if (s.pre) {
      this.matches = s.pre;
      const need = s.need || 1;
      if (this.matches >= need) this._advance();
      else this.hud.updateSteps(this.steps, `${s.hint || ''}  (${this.matches}/${need})`);
    }
  }

  _onEvent(name, data) {
    if (!this.active || this.stepIndex < 0 || this.stepIndex >= this.steps.length) return;
    const ctx = this.active.ctx;
    const s = this.steps[this.stepIndex];
    const test = (step) => {
      if (!step.on) return false;
      try {
        return !!step.on(name, data, ctx);
      } catch {
        return false;
      }
    };
    if (test(s)) {
      this.matches++;
      const need = s.need || 1;
      if (this.matches >= need) this._advance();
      else this.hud.updateSteps(this.steps, `${s.hint || ''}  (${this.matches}/${need})`);
      return;
    }

    // Not what this step wanted. If it is what a *later* step wants, the
    // operator has jumped the procedure -- powering the radio before the
    // battery is in, restarting the rack before the spare is seated. That is
    // a violation in a checklist world and it is scored as one, unless the
    // step says it does not mind the order (`anyOrder`), in which case the
    // work is banked and counts when its step comes round.
    if (this.active.spec.strictOrder === false) return;
    for (let i = this.stepIndex + 1; i < this.steps.length; i++) {
      const later = this.steps[i];
      if (!test(later)) continue;
      if (later.anyOrder) {
        later.pre = Math.min(later.need || 1, (later.pre || 0) + 1);
      } else if (this.time - (later._warnedAt ?? -1e9) > 1.5) {
        later._warnedAt = this.time;
        ctx.api.fail(`아직 아닙니다 — 먼저 "${s.label}"`, 'order');
      }
      return;
    }
  }

  /** Once per few seconds: why the socket is refusing the part. */
  _alignHint() {
    if (!this.active || this.time - (this._alignHintAt ?? -1e9) < 4) return;
    this._alignHintAt = this.time;
    this.hud.toast('정렬 필요', 'warn', 'R+마우스로 회전 · VR: 손목을 돌려 맞추십시오');
  }

  _complete() {
    const spec = this.active.spec;
    const station = this.active.station;
    // Expert runs are scored against a tighter clock as well as carrying extra
    // work, or "harder" would just mean "longer" and every expert run would
    // grade worse for doing more.
    const par = (spec.par || 45) * (this.active.ctx.run?.expert ? 0.82 : 1) * this._parScale;
    const t = this.time;

    // Rank blends speed against clean execution. A safety violation costs
    // twice what a fumble does: in the field the first is the one that gets
    // someone hurt, and the score should say so.
    const timeScore = Math.max(0, Math.min(1, (par * 1.8 - t) / (par * 1.4)));
    const weighted = this.violations.reduce((n, v) => n + (v.kind === 'safety' ? 2 : 1), 0);
    const errScore = Math.max(0, 1 - weighted * 0.22);
    const score = timeScore * 0.55 + errScore * 0.45;
    const rank = score > 0.88 ? 'S' : score > 0.72 ? 'A' : score > 0.52 ? 'B' : 'C';

    // `outcome` is not the same question as `result`.
    //
    // A run that was fumbled and then put right is the most valuable thing a
    // visitor can leave behind: standard demonstrations under-represent errors
    // and corrections, and a policy trained only on clean runs has never seen
    // what to do after a mistake. So a completed run with errors in it is
    // labelled `recovered`, not lumped in with the clean ones, and the export
    // carries the distinction through to the training set.
    const outcome = this.errors > 0 ? 'recovered' : 'success';
    this.beforeTaskStop?.(outcome, this.active);
    const ep = this.logger.stop('success', {
      outcome,
      steps: this.steps.length,
      errors: this.errors,
      rank,
      score: Math.round(score * 100),
      violations: this.violations.slice(),
      ...(this.runExtra?.() || {}),
    });

    this._restoreScene();
    station.setState('cleared');
    this._lastId = spec.id;

    const prev = this.records[spec.id];
    const best = !prev || t < prev.time;
    this.records[spec.id] = best
      ? { time: t, rank, errors: this.errors, at: Date.now() }
      : prev;
    localStorage.setItem('aaf.records', JSON.stringify(this.records));

    this.audio?.play('complete');
    const result = {
      spec,
      rank,
      time: t,
      errors: this.errors,
      frames: ep?.frames.length || 0,
      events: ep?.events.length || 0,
      best,
      primitives: spec.primitives,
      quality: ep?.quality || null,
    };
    this.hud.showResult(result);
    // The DOM card above is invisible from inside a headset; the bay's own
    // signage is what carries the result there.
    this.onResult?.(result, station);
    this.factory.setHubText(spec.title, `CLEARED  ·  ${rank}  ·  ${t.toFixed(1)}s`);

    this.active.instance.onComplete?.(this.active.ctx);
    this.onEpisode?.(ep, spec, station);
    this.onTaskEnd?.(this.active, outcome, result);
    this.active = null;
    this.steps = [];
    this.stepIndex = -1;
  }

  /* ---------------------------------------------------------------- */

  update(dt) {
    // A peer's run keeps its bay alive here too -- see `mirrorStart`.
    if (this.mirrored) this.mirrored.instance.update?.(dt, this.mirrored.ctx);
    if (!this.active) return;
    this.time += dt;
    this.active.instance.update?.(dt, this.active.ctx);

    const s = this.steps[this.stepIndex];
    if (s?.check) {
      let r = false;
      try {
        r = s.check(dt, this.active.ctx);
      } catch {
        r = false;
      }
      if (r) this._advance();
    }
    this.hud.setTimer(this.time);
  }

  get clearedCount() {
    return [...this.tasks.values()].filter((t) => t.station.cleared).length;
  }
}

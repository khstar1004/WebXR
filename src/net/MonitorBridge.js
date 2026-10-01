/**
 * A one-way bridge from an embedded factory to whoever framed it.
 *
 * The platform's "시뮬레이션 수집" console loads this page in an iframe to watch a
 * session live. The relay (server/party.mjs) already carries the room between
 * operators, but the console is cross-origin and a headset over a flaky funnel
 * makes the relay an unreliable path *to the monitor specifically* -- so rather
 * than have the console join the room over its own socket, this posts a compact
 * snapshot straight up to the parent window. Everything it reports already
 * exists here (the logger's totals, the task's steps, the sampled poses); this
 * only forwards it.
 *
 * It runs only when actually embedded (`window.parent !== window`), so a
 * standalone visitor pays nothing and nothing about the exhibit changes. The
 * payload is view-model, not raw recording -- the file on disk is still the
 * source of truth; this is for a glanceable dashboard.
 */

import { JOINT_ORDER } from '../data/ActionLogger.js';

const EVENT_TAIL = 40;
const r3 = (n) => Math.round(n * 1000) / 1000;

/** Human-facing detail lines are built on the platform side; keep this raw. */
function eventDetail(name, data) {
  if (!data) return {};
  const out = {};
  if (data.tag) out.tag = String(data.tag);
  if (data.id) out.id = String(data.id);
  if (data.zone) out.zone = String(data.zone);
  if (data.slot != null) out.slot = data.slot;
  if (data.n != null) out.n = data.n;
  if (data.action) out.action = String(data.action);
  if (data.result) out.result = String(data.result);
  return out;
}

export class MonitorBridge {
  /**
   * @param {object} o
   * @param {import('../core/Engine.js').Engine} o.engine
   * @param {import('../data/ActionLogger.js').ActionLogger} o.logger
   * @param {import('../tasks/TaskEngine.js').TaskEngine} o.tasks
   * @param {import('../core/Hands.js').HandSystem} o.hands
   * @param {{count:number,peers:Map<string,{name:string,mode:string}>,remoteTask:object|null}} [o.net]
   * @param {{enabled:boolean}} [o.spectator]
   * @param {string} [o.name]
   * @param {number} [o.hz]
   */
  constructor({ engine, logger, tasks, hands, net = null, spectator = null, name = '', hz = 10, site = null }) {
    this.engine = engine;
    this.logger = logger;
    this.tasks = tasks;
    this.hands = hands;
    this.net = net;
    this.spectator = spectator;
    this.name = name;
    /** Which map this page is collecting on, for the console framing it. */
    this.site = site;
    this.interval = 1000 / hz;
    this.embedded = typeof window !== 'undefined' && window.parent && window.parent !== window;
    this._events = [];
    this._seq = 0;
    this._timer = null;
  }

  start() {
    if (!this.embedded || this._timer !== null) return;
    // The logger fans every discrete action out here already; keep a short tail
    // so a monitor that connects mid-run still gets the last few, and so a
    // dropped frame never loses one.
    this.logger.onEvent((name, data) => {
      this._events.push({ seq: ++this._seq, name, data: eventDetail(name, data) });
      if (this._events.length > EVENT_TAIL) this._events.shift();
    });
    this.post('hello');
    this._timer = setInterval(() => this.post('snapshot'), this.interval);
    window.addEventListener('pagehide', () => this.stop(), { once: true });
  }

  stop() {
    if (this._timer !== null) clearInterval(this._timer);
    this._timer = null;
  }

  post(kind) {
    if (!this.embedded) return;
    let payload;
    try {
      payload = this.snapshot(kind);
    } catch {
      return;
    }
    // targetOrigin '*': the child does not know the parent's origin and the
    // payload is a public dashboard view, never a secret. The parent checks
    // event.origin against the simulation origin it chose to embed.
    window.parent.postMessage(payload, '*');
  }

  snapshot(kind) {
    const E = this.engine;
    const spectating = !!this.spectator?.enabled;
    const stats = this.logger.stats;
    // The subject is whoever is doing the work: this rig when operating, or the
    // watched peer's mirrored task when spectating a headset. `hands.active`
    // already carries the remote peer's hands, so the pose viz gets them either
    // way; the counts come over the wire on the mirrored task.
    const remoteTask = this.net?.remoteTask || null;
    const active = this.tasks.active;
    // headPosition() allocates its own Vector3 when called with no argument.
    const head = E.headPosition();
    const hands = [];
    let heldCount = 0;
    for (const h of this.hands.active) {
      if (!h.active) continue;
      // While spectating, skip this machine's own idle desktop hand -- the
      // picture belongs to the peer, and only their hands are the data.
      if (spectating && h.kind !== 'remote') continue;
      if (h.held) heldCount += 1;
      const joints = h.model ? h.model.jointWorldPositions([]) : null;
      hands.push({
        id: h.id,
        kind: h.kind === 'remote' ? 'hand' : h.kind,
        p: [r3(h.position.x), r3(h.position.y), r3(h.position.z)],
        grab: !!h.grab,
        held: h.held?.tag ?? null,
        joints: joints ? joints.map((j) => (j ? [r3(j[0]), r3(j[1]), r3(j[2])] : null)) : null,
      });
    }

    const peers = [];
    if (this.net?.peers) {
      for (const p of this.net.peers.values()) peers.push({ name: p.name, mode: p.mode || 'unknown' });
    }

    const taskView = active
      ? {
        id: active.spec.id, title: active.spec.title, en: active.spec.en, index: active.spec.index,
        par: active.spec.par, tier: active.ctx?.run?.tier ?? 0, time: r3(this.tasks.time || 0),
        hint: this.tasks.steps[this.tasks.stepIndex]?.hint || '',
        steps: this.tasks.steps.map((s) => ({ label: s.label, state: s.state })),
      }
      : remoteTask
        ? {
          id: remoteTask.id, index: undefined, tier: remoteTask.tier ?? 0, time: r3(remoteTask.time || 0),
          hint: remoteTask.hint || '', steps: (remoteTask.steps || []).map((s) => ({ label: s.label, state: s.state })),
        }
        : null;
    // Prefer the mirrored runner's counts when spectating; otherwise our own.
    const liveStats = remoteTask?.stats && !active
      ? { frames: remoteTask.stats.frames | 0, events: remoteTask.stats.events | 0, tracked: remoteTask.stats.tracked | 0, episodes: 0, duration: 0 }
      : { frames: stats.frames, events: stats.events, tracked: stats.tracked, episodes: stats.episodes, duration: r3(stats.duration || 0) };

    return {
      source: 'aaf-monitor',
      v: 1,
      t: kind,
      ts: Date.now(),
      mode: E.mode === 'xr' ? 'vr' : 'desktop',
      site: this.site || null,
      recording: !!this.logger.recording || (!!remoteTask && !active),
      spectating,
      name: this.name,
      jointOrder: kind === 'hello' ? JOINT_ORDER : undefined,
      stats: liveStats,
      peers,
      head: head ? [r3(head.x), r3(head.y), r3(head.z)] : null,
      heldCount,
      hands,
      task: taskView,
      events: this._events.slice(-EVENT_TAIL),
    };
  }
}

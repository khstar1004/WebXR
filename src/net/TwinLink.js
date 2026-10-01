import { twinFrame, toEnu } from './twinFrame.js';

/**
 * The field's robots on the operations console's map, live.
 *
 * `?twin=ws://localhost:8791/twin` connects to `tools/twin-bridge.mjs`, which
 * feeds the console's Simulation Gateway as a line-protocol simulator. Ten
 * times a second this sends the operator's robot and every moving actor,
 * converted to the gateway's ENU metres (`twinFrame.js`). Commands the
 * console sends back are recorded and shown, not obeyed (see the bridge).
 *
 * Ids: the operator's robot is `WEBXR-OP` unless `?twinOp=` names the fleet id
 * the console knows it by; actors keep their own ids (PATROL-Q1, UTIL-V1,
 * SQD-n) unless `?twinIds=PATROL-Q1:QDOG-03,...` maps them.
 */
export class TwinLink {
  constructor({ url, terrain, engine, actors = () => null, onConsole = () => {}, query = new URLSearchParams(location.search) }) {
    this.url = url;
    this.terrain = terrain;
    this.engine = engine;
    this.actors = actors;
    this.onConsole = onConsole;
    this.frame = twinFrame(terrain.meta.bounds);
    this.opId = query.get('twinOp') || 'WEBXR-OP';
    this.ids = Object.fromEntries((query.get('twinIds') || '').split(',').filter(Boolean).map((p) => p.split(':')));
    this.rate = 0.1;
    this._acc = 0;
    this._prev = null;
    this.sent = 0;
    this.received = [];
    this.connected = false;
    this._connect();
  }

  _connect() {
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      return;
    }
    this.ws.onopen = () => (this.connected = true);
    this.ws.onclose = () => {
      this.connected = false;
      setTimeout(() => this._connect(), 2000);
    };
    this.ws.onerror = () => {};
    this.ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.t === 'console') {
        this.received.push(m);
        this.onConsole(m);
      }
    };
  }

  /** The robots as the gateway wants them, this instant. */
  poses(dt) {
    const out = {};
    const head = this.engine.headPosition(new (this.engine.camera.position.constructor)());
    const fwd = new (this.engine.camera.position.constructor)(0, 0, -1).applyQuaternion(this.engine.camera.getWorldQuaternion(new (this.engine.camera.quaternion.constructor)()));
    const yaw = Math.atan2(fwd.x, fwd.z);
    const ground = this.terrain.groundY(head.x, head.z);
    let speed = 0;
    let yawRate = 0;
    if (this._prev && dt > 0) {
      speed = Math.hypot(head.x - this._prev.x, head.z - this._prev.z) / dt;
      let dy = yaw - this._prev.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      yawRate = dy / dt;
    }
    this._prev = { x: head.x, z: head.z, yaw };
    out[this.opId] = toEnu(this.frame, { x: head.x, y: ground, z: head.z, yaw, speed, yawRate });
    for (const a of this.actors()?.actors || []) {
      out[this.ids[a.id] || a.id] = toEnu(this.frame, { x: a.x, y: this.terrain.groundY(a.x, a.z), z: a.z, yaw: a.yaw, speed: a.holding ? 0 : a.K.speed });
    }
    return out;
  }

  update(dt) {
    this._acc += dt;
    if (this._acc < this.rate) return;
    const span = this._acc;
    this._acc = 0;
    const robots = this.poses(span);
    if (this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({ t: 'poses', simTime: this.terrain.elapsed, robots }));
      this.sent++;
    }
  }
}

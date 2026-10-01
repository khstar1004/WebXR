import * as THREE from 'three';

/**
 * Watching the headset from a monitor.
 *
 * The room already carries everything a spectator needs: every peer streams
 * head and hand poses at 20 Hz, held objects ride along, and the discrete
 * things they do to the bay are replayed here through the same world. What
 * was missing was a way to stand *in* that stream instead of beside it. This
 * takes the picture over from the desktop rig and parks it on a peer:
 *
 *   - `pov`     the frame is drawn from the peer's own head pose, so the
 *               monitor shows what the visor shows -- their gloves in the
 *               bottom of the picture, the bay they are working, the wrench
 *               they are holding. Their visor and torso are hidden while the
 *               camera is inside them; the hands stay.
 *   - `follow`  an over-the-shoulder boom behind and above them, for a crowd
 *               that wants to see the person as well as the work.
 *
 * A spectator is a member of the room like any other -- same relay, same
 * snapshot on arrival, same task mirroring on the signage -- but sends no
 * poses and has no hands: nothing it does reaches the bay, and the headset
 * never sees a second avatar standing in the way. When the room has nobody
 * to watch the desktop controls come back, so the monitor can be walked
 * around the hall until someone puts a headset on; the first headset that
 * appears is picked up automatically.
 *
 * The peer's head pose arrives smoothed already (`Avatar.update` eases toward
 * the interpolated target), so `pov` reads straight off the avatar rather
 * than filtering a second time: two filters in series is what turns a head
 * turn into a swim.
 */

const POV_FOV = 88; // near a Quest's horizontal field, for a picture that reads like the visor
const FOLLOW_FOV = 56;
// With nobody to watch and nobody at the keyboard, the monitor shows the
// hall instead of an empty aisle: one bay after another, from where an
// operator would stand, until a headset arrives or someone touches the PC.
const IDLE_S = 20; // seconds without input before the tour starts
const TOUR_S = 7; // seconds per bay

export class Spectator {
  /**
   * @param {object} o
   * @param {import('../core/Engine.js').Engine} o.engine
   * @param {import('./Multiplayer.js').Multiplayer} o.net
   * @param {import('../core/Hands.js').HandSystem} o.hands
   * @param {import('../core/DesktopControls.js').DesktopControls} o.desktop
   * @param {import('../ui/Hud.js').Hud} o.hud
   */
  constructor({ engine, net, hands, desktop, hud }) {
    this.engine = engine;
    this.net = net;
    this.hands = hands;
    this.desktop = desktop;
    this.hud = hud;

    this.enabled = false;
    /** @type {'pov'|'follow'} */
    this.view = 'pov';
    /** id of the peer being watched, or null when the room has nobody to watch */
    this.targetId = null;
    /** the peer picked by hand -- auto-pick only fills in when this is gone */
    this._pinned = null;

    this.camera = new THREE.PerspectiveCamera(POV_FOV, engine.camera.aspect, 0.05, engine.camera.far);
    this.camera.name = 'spectatorCamera';
    // The visor's view, drawn small in a corner while the boom shows the
    // person: the audience sees the work and the hands at once.
    this.povCamera = new THREE.PerspectiveCamera(POV_FOV, 16 / 9, 0.05, engine.camera.far);
    this.povCamera.name = 'spectatorPovInset';
    engine.scene.add(this.povCamera);
    /** The inset can be switched off for a clean 3rd-person picture. */
    this.insetEnabled = true;
    /** Where the inset sits, in CSS px from the bottom-left; the DOM frame matches. */
    this.inset = { x: 16, y: 236, frac: 0.22 };
    engine.scene.add(this.camera);

    this._pos = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._first = true;
    this._walkable = null;
    this._cycle = 0;

    /** Stations the idle tour visits, in order; empty disables it. */
    this.tourStations = [];
    this.touring = false;
    this._clock = 0;
    this._lastInput = 0;
    this._tourI = -1;
    this._tourT = 0;
  }

  setTour(stations) {
    this.tourStations = stations || [];
  }

  /** Somebody is at this keyboard: no touring for a while. */
  touch() {
    this._lastInput = this._clock;
  }

  setWalkable(fn) {
    this._walkable = fn;
  }

  /** The peer being watched, if any. */
  get target() {
    return this.targetId ? this.net.peers.get(this.targetId) || null : null;
  }

  /** What the monitor is showing right now, for a status line. */
  get label() {
    const p = this.target;
    if (!p) return 'SPECTATOR · 대기';
    return `SPECTATOR · ${p.name}${p.mode === 'vr' ? ' (VR)' : ''} · ${this.view === 'pov' ? '1인칭' : '3인칭'}`;
  }

  setEnabled(on) {
    if (this.enabled === on) return;
    this.enabled = on;
    // The glove is drawn around a hand this machine no longer has.
    this.hands.desktopModelVisible = !on;
    if (!on) {
      this._pinned = null;
      this._endTour();
      this._setTarget(null);
    }
  }

  setView(v) {
    if (v !== 'pov' && v !== 'follow') return;
    if (this.view === v) return;
    this.view = v;
    this._first = true;
    this.camera.fov = v === 'pov' ? POV_FOV : FOLLOW_FOV;
    this.camera.updateProjectionMatrix();
    this._applyHide();
  }

  toggleView() {
    this.setView(this.view === 'pov' ? 'follow' : 'pov');
    return this.view;
  }

  /** Watch the next peer in the room; headsets first. */
  cycle() {
    const list = this._candidates();
    if (!list.length) return null;
    const i = this.targetId ? list.findIndex((p) => p.id === this.targetId) : -1;
    const next = list[(i + 1) % list.length];
    this._pinned = next.id;
    this._setTarget(next.id);
    return next;
  }

  /** Watch a specific peer. */
  watch(id) {
    if (!this.net.peers.has(id)) return false;
    this._pinned = id;
    this._setTarget(id);
    return true;
  }

  /** Peers worth watching: anyone with a pose, headsets first, then by arrival. */
  /** Peers worth watching: the one running a task first, then headsets, then by arrival. */
  _candidates() {
    const runner = this.net.remoteTask?.from || null;
    return [...this.net.peers.values()]
      .filter((p) => p.mode !== 'spectator' && p.avatar._has)
      .sort((a, b) => (b.id === runner) - (a.id === runner) || (b.mode === 'vr') - (a.mode === 'vr'));
  }

  _setTarget(id) {
    if (this.targetId === id) return;
    const old = this.target;
    if (old) old.avatar.hidden = false;
    this.targetId = id;
    this._first = true;
    this._applyHide();
    const p = this.target;
    // Driving and drawing hand over: with somebody to watch the picture is
    // theirs and the mouse does nothing; without, the monitor walks the hall.
    this.engine.setViewCamera(p ? this.camera : null);
    this.desktop.enabled = !p;
    if (p) {
      this.desktop.unlock();
      this.hud.toast(`${p.name} 관전`, 'info', p.mode === 'vr' ? 'VR · 헤드셋 시점' : 'DESKTOP PEER');
    } else if (this.enabled) {
      this.hud.toast('관전 대상 없음', 'warn', '헤드셋이 들어오면 자동 전환');
    }
  }

  _applyHide() {
    const p = this.target;
    if (p) p.avatar.hidden = this.view === 'pov';
  }

  update(dt) {
    if (!this.enabled) return;
    this._clock += dt;

    // No local hand: the one the desktop rig carries would otherwise hover and
    // highlight whatever the rig happens to be parked next to.
    const h = this.hands.desktopHand;
    h.active = false;
    h.hoverTarget = null;
    h.pressStart = false;

    // Keep the target honest: gone, or nobody yet.
    let p = this.target;
    if (!p || !p.avatar._has) {
      const pinned = this._pinned ? this.net.peers.get(this._pinned) : null;
      const pick = pinned?.avatar._has ? pinned : this._candidates()[0] || null;
      this._setTarget(pick ? pick.id : null);
      p = this.target;
      if (!p) {
        this._tour(dt);
        return;
      }
    } else if (!this._pinned) {
      // Nobody asked for anyone in particular: the picture goes to whoever is
      // running a task, the moment they start one.
      const runner = this.net.remoteTask?.from;
      if (runner && runner !== p.id && this.net.peers.get(runner)?.avatar._has) {
        this._setTarget(runner);
        p = this.target;
      }
    } else if (this._pinned && this._pinned !== p.id && this.net.peers.get(this._pinned)?.avatar._has) {
      // the one asked for came back
      this._setTarget(this._pinned);
      p = this.target;
    }

    if (this.touring) this._endTour();
    const head = p.avatar.group;
    if (this.view === 'pov') {
      this.camera.position.copy(head.position);
      this.camera.quaternion.copy(head.quaternion);
      return;
    }

    // follow: behind, above, a touch to the right, looking past the head at
    // what they are looking at
    head.getWorldQuaternion(_q);
    _fwd.set(0, 0, -1).applyQuaternion(_q);
    _flat.copy(_fwd).setY(0);
    if (_flat.lengthSq() < 1e-6) _flat.set(0, 0, -1);
    _flat.normalize();
    _right.set(-_flat.z, 0, _flat.x);
    _want.copy(head.position).addScaledVector(_flat, -1.7).addScaledVector(_right, 0.45);
    _want.y = head.position.y + 0.55;
    this._collide(head.position, _want);
    _target.copy(head.position).addScaledVector(_fwd, 0.8);
    _target.y -= 0.1;

    if (this._first) {
      this._pos.copy(_want);
      this._look.copy(_target);
      this._first = false;
    } else {
      this._pos.lerp(_want, 1 - Math.exp(-10 * dt));
      this._look.lerp(_target, 1 - Math.exp(-16 * dt));
    }
    this.camera.position.copy(this._pos);
    this.camera.lookAt(this._look);
  }

  _tour(dt) {
    const list = this.tourStations;
    if (!list.length || this._clock - this._lastInput < IDLE_S) {
      if (this.touring) this._endTour();
      return;
    }
    if (!this.touring) {
      this.touring = true;
      this._tourI = -1;
      this._tourT = TOUR_S; // cut to the first bay at once
      this.engine.setViewCamera(this.camera);
      this.desktop.enabled = false;
      this.desktop.unlock();
      this.camera.fov = FOLLOW_FOV;
      this.camera.updateProjectionMatrix();
    }
    this._tourT += dt;
    if (this._tourT >= TOUR_S) {
      this._tourT = 0;
      this._tourI = (this._tourI + 1) % list.length;
    }
    const st = list[this._tourI];
    // From the stand point, a step back, easing in over the dwell so the
    // shot is never quite still; cuts between bays rather than flights, so
    // the picture never passes through a wall.
    const k = this._tourT / TOUR_S;
    _fwd.set(st.position.x - st.standPoint.x, 0, st.position.z - st.standPoint.z);
    if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
    _fwd.normalize();
    // Eye height above the bay's own ground: a floor slab, or a levelled pad.
    const gy = st.position.y || 0;
    this.camera.position.set(st.standPoint.x, gy + 1.62, st.standPoint.z).addScaledVector(_fwd, -0.9 + 0.35 * k);
    _target.set(st.position.x, gy + 1.0, st.position.z);
    this.camera.lookAt(_target);
  }

  _endTour() {
    if (!this.touring) return;
    this.touring = false;
    this.camera.fov = this.view === 'pov' ? POV_FOV : FOLLOW_FOV;
    this.camera.updateProjectionMatrix();
    this._first = true;
    // A target that just appeared has taken the picture already.
    if (!this.target) {
      this.engine.setViewCamera(null);
      this.desktop.enabled = true;
    }
  }

  /** The bay the idle tour is showing right now, or null. */
  get tourStation() {
    return this.touring ? this.tourStations[this._tourI] || null : null;
  }

  /** True while the inset is being drawn (3rd person with a target). */
  get insetOn() {
    return this.enabled && this.insetEnabled && !this.touring && this.view === 'follow' && !!this.target?.avatar._has;
  }

  /**
   * Draw the headset's view into a corner, over the finished frame. Scissored
   * and cleared on its own, with the target's visor hidden for the pass since
   * the camera is inside it.
   */
  renderInset(renderer, scene) {
    if (!this.insetOn) return;
    const p = this.target;
    renderer.getSize(_size);
    const w = Math.round(_size.x * this.inset.frac);
    const h = Math.round((w * 9) / 16);
    const x = this.inset.x;
    const y = this.inset.y;
    if (w < 64 || y + h > _size.y) return;
    this.povCamera.aspect = w / h;
    this.povCamera.updateProjectionMatrix();
    this.povCamera.position.copy(p.avatar.group.position);
    this.povCamera.quaternion.copy(p.avatar.group.quaternion);
    const av = p.avatar;
    const was = [av.group.visible, av.body.visible, av.label.visible];
    av.group.visible = av.body.visible = av.label.visible = false;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, w, h);
    renderer.setViewport(x, y, w, h);
    renderer.clear(true, true, false);
    renderer.render(scene, this.povCamera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, _size.x, _size.y);
    renderer.autoClear = autoClear;
    [av.group.visible, av.body.visible, av.label.visible] = was;
  }

  /** Pull the boom in to the last open floor sample between the head and it. */
  _collide(from, to) {
    if (!this._walkable) return;
    _dir.subVectors(to, from);
    const len = _dir.length();
    if (len < 1e-4) return;
    _dir.divideScalar(len);
    for (let i = 1; i <= 8; i++) {
      const t = (len * i) / 8;
      if (!this._walkable(from.x + _dir.x * t, from.z + _dir.z * t)) {
        to.copy(from).addScaledVector(_dir, Math.max(0.3, (len * (i - 1)) / 8));
        return;
      }
    }
  }

  /** The command strip while spectating. */
  promptHtml() {
    const p = this.target;
    if (!p) {
      return this.touring
        ? `관전 대기 · 베이 순회 중 &nbsp; 헤드셋이 방에 들어오면 자동으로 그 시점을 봅니다 &nbsp; 아무 키나 누르면 자유 이동`
        : `관전 대기 &nbsp; 헤드셋이 방에 들어오면 자동으로 그 시점을 봅니다 &nbsp; <kbd>WASD</kbd> 둘러보기 &nbsp; <kbd>Tab</kbd> 임무 목록`;
    }
    // The run in progress, as the runner's machine last reported it.
    const rt = this.net.remoteTask;
    const entry = rt ? this.net._entry(rt.id) : null;
    const i = rt?.steps ? rt.steps.findIndex((s) => s.state === 'active') : -1;
    const task = entry
      ? `임무 <b>${entry.spec.title}</b>${i >= 0 ? ` · ${i + 1}/${rt.steps.length} ${rt.steps[i].label}` : ''} &nbsp; `
      : '';
    return (
      `<b>${p.name}</b> ${p.mode === 'vr' ? 'VR' : 'DESKTOP'} 관전 중 &nbsp; ` + task +
      `<kbd>V</kbd> ${this.view === 'pov' ? '3인칭으로' : '1인칭으로'} &nbsp; ` +
      `<kbd>P</kbd> 대상 전환 &nbsp; <kbd>I</kbd> 인셋 &nbsp; <kbd>R</kbd> 녹화 &nbsp; <kbd>?</kbd> 도움말 &nbsp; <kbd>F</kbd> 전체화면 &nbsp; <kbd>Tab</kbd> 임무 목록 &nbsp; <kbd>T</kbd> 음성`
    );
  }
}

const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _flat = new THREE.Vector3();
const _right = new THREE.Vector3();
const _want = new THREE.Vector3();
const _target = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _size = new THREE.Vector2();

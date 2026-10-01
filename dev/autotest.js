/**
 * Headless-ish smoke test for all eight bays.
 *
 * The dev tab is often not visible, which kills requestAnimationFrame, so this
 * drives the frame loop manually and pilots the desktop hand through every task
 * exactly the way a mouse would: aim the crosshair, click, carry, scroll.
 *
 * Run from the page console:
 *   const t = await import('/dev/autotest.js'); await t.runAll();
 */
import * as THREE from 'three';

const V = () => new THREE.Vector3();

function harness() {
  const A = window.AAF;
  const { engine: E, world: W, hands: HS, tasks: T, factory: F } = A;
  const D = HS.desktop;
  const H = HS.desktopHand;

  document.getElementById('boot')?.classList.add('hidden');
  document.getElementById('hud')?.classList.remove('hidden');
  D.enabled = true;
  if (!D.locked) Object.defineProperty(D, 'locked', { value: true, writable: true });

  const errors = [];
  const tick = (n = 1, dt = 1 / 60) => {
    for (let i = 0; i < n; i++) {
      try {
        for (const u of E._updaters) u(dt, i * dt, null);
      } catch (e) {
        errors.push(String((e && e.stack) || e));
        throw e;
      }
    }
  };
  // Eye height above the rig, not at y = 1.62: on the hillside the rig's own
  // y is the ground under it.
  const camPos = () => E.rig.position.clone().add(new THREE.Vector3(0, 1.62, 0));
  // Aim at what you can see, not at the pivot: most props have their origin at
  // the base, and a ray through that point sails under the geometry.
  const wpos = (o) => new THREE.Box3().setFromObject(o).getCenter(V());

  const aim = (p) => {
    const c = camPos();
    const d = p.clone().sub(c);
    D.yaw = Math.atan2(-d.x, -d.z);
    D.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    tick(1);
  };
  const setReach = (p) => {
    const d = Math.min(1.5, Math.max(0.32, camPos().distanceTo(p)));
    HS.holdDist = d;
    HS._holder.position.z = -d;
  };
  /** Arm's reach is capped at 1.5 m, so step up to the target like a player. */
  const walkTo = (p, standoff = 0.75) => {
    const c = E.rig.position;
    const d = new THREE.Vector3(p.x - c.x, 0, p.z - c.z);
    const len = d.length();
    if (len < 1e-3) return;
    // Move to exactly `standoff` metres away -- backing up matters when a
    // target is shadowed by the shelf above it.
    c.addScaledVector(d.normalize(), len - standoff);
    tick(1);
  };
  /** What would a click here actually hit? */
  const probe = (p) => {
    aim(p);
    const hit = W._pick(H);
    return hit ? `${hit.type}:${hit.item.tag || hit.item.label}` : 'none';
  };
  const click = () => {
    D._clickQueued = true;
    tick(2);
  };

  const gOf = (tag) => W.grabbables.find((g) => g.tag === tag);
  const zOf = (label) => W.zones.find((z) => z.label === label);
  const kOf = (label) => W.knobs.find((k) => k.label === label);
  const bOf = (label) => W.buttons.find((b) => b.label === label);
  const lOf = (label) => W.latches.find((l) => l.label === label);

  const stand = (i) => {
    const st = F.stations[i];
    E.rig.position.set(st.standPoint.x, 0, st.standPoint.z);
    tick(2);
    return st;
  };
  /** Stand on a world point (the ground settles the rig's y on the next tick). */
  const goTo = (p) => {
    E.rig.position.x = p.x;
    E.rig.position.z = p.z;
    tick(3);
  };
  /** Hold Ctrl (crouch) for a while, or let it go. */
  const crouch = (on, ticks = 50) => {
    if (on) D.keys.add('ControlLeft');
    else D.keys.delete('ControlLeft');
    tick(ticks);
  };

  /** Candidate aim points for an object, best-guess first. */
  const aimPoints = (o) => {
    const b = new THREE.Box3().setFromObject(o);
    const c = b.getCenter(V());
    const org = o.getWorldPosition(V());
    // The face you can actually see, first.
    //
    // Every other point here sits on the object's vertical axis, which is fine
    // in the open and useless in a rack: aiming at the centre or the top of a
    // card 24 cm below its neighbour puts the ray through the neighbour. A
    // human aims at the exposed front face, so clamp a long ray from the centre
    // toward the camera back onto the box and pull it just inside.
    const toCam = camPos().sub(c).normalize();
    const face = b.clampPoint(c.clone().addScaledVector(toCam, 10), V()).lerp(c, 0.18);
    return [
      face,
      c,
      new THREE.Vector3(org.x, c.y, org.z),
      new THREE.Vector3(c.x, b.max.y - 0.01, c.z),
      new THREE.Vector3(org.x, (org.y + b.max.y) / 2, org.z),
      org,
    ];
  };

  const grab = (tag) => {
    const g = gOf(tag);
    if (!g) throw new Error('no grabbable ' + tag);
    if (H.held && H.held !== g) release();
    if (H.held) throw new Error('still holding ' + H.held.tag + ' before grabbing ' + tag);
    const pts = aimPoints(g.object);
    for (const standoff of [0.75, 1.15, 1.6]) {
      walkTo(pts[0], standoff);
      for (const p of aimPoints(g.object)) {
        aim(p);
        const hit = W._pick(H);
        if (hit?.item !== g) continue;
        setReach(p);
        click();
        if (H.held === g) return g;
      }
    }
    throw new Error(`grab failed: ${tag} (ray hit ${probe(pts[0])}, frozen=${g.frozen}, held=${H.held?.tag}, lockedIn=${g.lockedIn?.label})`);
  };
  const release = () => {
    // Aim at empty floor so the click cannot hit a control.
    const c = camPos();
    aim(new THREE.Vector3(c.x, -4, c.z));
    click();
  };

  /**
   * Turn the held object to the socket's attitude -- what a player does with
   * R + mouse (or a wrist) before a keyed part will seat. The hold frame is
   * level yaw, so the offset that lands the object on the slot's orientation
   * is simply the slot's orientation seen from that frame.
   */
  const alignHeld = (slot) => {
    const g = H.held;
    if (!g) return;
    const inv = H.quaternion.clone().invert();
    g._grabOffsetQuat.copy(inv.multiply(slot.quat));
  };

  const carryTo = (zoneLabel, tries = 3) => {
    const z = zOf(zoneLabel);
    if (!z) throw new Error('no zone ' + zoneLabel);
    const g = H.held;
    for (let i = 0; i < tries; i++) {
      const slot = z.slotPose(z.contents.length);
      // A target near the ground is out of a 1.5 m reach from the usual
      // 0.75 m standoff (1.62 m eye: hypot(0.75, 1.62) = 1.79 m), so the hand
      // stops ~0.29 m short -- outside a zone shrunk by the seeded thick-gloves
      // augmentation (0.32 x 1.25 x 0.72 = 0.288 m), which is how f07 flaked
      // on some seeds. Step in as far as the height drop requires; targets at
      // bench height keep the standoff the shelf-shadowed ones need.
      const drop = camPos().y - slot.pos.y;
      const standoff = drop > 1.2 ? Math.max(0.3, Math.sqrt(Math.max(0, 1.45 ** 2 - drop ** 2))) : 0.75;
      walkTo(slot.pos, standoff);
      aim(slot.pos);
      setReach(slot.pos);
      if (z.alignTol !== null) alignHeld(slot);
      tick(45);
      // Sibling slots sit centimetres apart; landing in any of them is a pass.
      if (g.lockedIn || z.contents.includes(g)) return z;
    }
    const slot = z.slotPose(z.contents.length);
    throw new Error(
      `carry to ${zoneLabel} failed (d=${g.object.getWorldPosition(V()).distanceTo(slot.pos).toFixed(3)}` +
      ` r=${z.radius.toFixed(3)} en=${z.enabled} occ=${z.occupied} acc=${z.accepts.includes(g.tag)})`);
  };

  const pressBtn = (label) => {
    const b = bOf(label);
    if (!b) throw new Error('no button ' + label);
    walkTo(wpos(b.object));
    let pressed = false;
    for (const p of aimPoints(b.object)) {
      aim(p);
      if (W._pick(H)?.item !== b) continue;
      setReach(p);
      click();
      tick(12);
      pressed = true;
      break;
    }
    if (!pressed) throw new Error(`button ${label} unreachable (hit ${probe(wpos(b.object))})`);
  };

  const toggleLatch = (label) => {
    const l = lOf(label);
    if (!l) throw new Error('no latch ' + label);
    walkTo(wpos(l.object));
    let hitIt = false;
    for (const p of aimPoints(l.object)) {
      aim(p);
      if (W._pick(H)?.item !== l) continue;
      setReach(p);
      click();
      tick(20);
      hitIt = true;
      break;
    }
    if (!hitIt) throw new Error(`latch ${label} unreachable (hit ${probe(wpos(l.object))})`);
  };

  const spinKnob = (label, dir = 1, iters = 240) => {
    const k = kOf(label);
    if (!k) throw new Error('no knob ' + label);
    walkTo(wpos(k.object));
    for (const p of aimPoints(k.object)) {
      aim(p);
      if (H.hoverTarget === k) break;
    }
    if (H.hoverTarget !== k) {
      throw new Error(`knob ${label} not hoverable (hit ${probe(wpos(k.object))}, enabled=${k.enabled})`);
    }
    for (let i = 0; i < iters; i++) {
      W.scrollKnob(H, 0.1 * dir);
      tick(1);
      if (dir > 0 ? k.normalized > 0.99 : k.normalized < 0.01) break;
    }
    return k.normalized;
  };

  /** Hold a carried item close to the face (drives the "inspect" primitive). */
  const inspectHeld = (ticks = 60) => {
    HS.holdDist = 0.33;
    HS._holder.position.z = -0.33;
    D.pitch = 0;
    tick(ticks);
  };

  /** Hold a carried tool against a target object (probe / continuity test). */
  const probeAt = (obj, ticks = 50) => {
    const p = wpos(obj);
    walkTo(p);
    aim(p);
    setReach(p);
    tick(ticks);
  };

  return {
    A, E, W, HS, T, F, D, H, errors,
    tick, aim, click, grab, release, carryTo, alignHeld, pressBtn, toggleLatch, aimPoints,
    spinKnob, inspectHeld, probeAt, stand, gOf, zOf, kOf, bOf, lOf, wpos, setReach,
    walkTo, probe, goTo, crouch,
    ctxOf: (id) => T.tasks.get(id).ctx,
  };
}

/* ------------------------------------------------------------------ */
/* per-task solutions                                                  */
/* ------------------------------------------------------------------ */

const SOLVERS = {
  t01_radio(h) {
    h.grab('radio_battery');
    h.carryTo('radio_battery_bay');
    h.grab('radio_antenna');
    h.carryTo('radio_antenna_port');
    h.spinKnob('radio_power', 1);
    h.pressBtn('comms_check');
  },

  t02_medkit(h) {
    h.pressBtn('manifest');
    const st = h.ctxOf('t02_medkit').state;
    st.manifest.forEach((tag) => {
      h.grab(tag);
      h.carryTo('medcase_slots');
    });
    h.grab('medcase');
    h.carryTo('ccp_delivery');
  },

  t03_ugv(h) {
    h.toggleLatch('ugv_hatch');
    h.grab('batt_dead');
    h.carryTo('battery_recovery');
    h.grab('batt_fresh');
    h.carryTo('ugv_battery_bay');
    h.toggleLatch('ugv_hatch');
    h.pressBtn('ugv_power');
  },

  t04_inspection(h) {
    const gear = h.W.grabbables.filter((g) => g.tag.startsWith('gear_'));
    for (const g of gear) {
      h.grab(g.tag);
      h.inspectHeld(70);
      h.release();
      h.tick(20);
    }
    for (const g of gear) {
      h.grab(g.tag);
      h.carryTo(g.defective ? 'bin_fail' : 'bin_pass');
    }
  },

  t05_loadout(h) {
    h.pressBtn('checklist');
    const st = h.ctxOf('t05_loadout').state;
    st.assign.forEach((tag, i) => {
      h.grab(tag);
      h.carryTo('pouch' + i);
    });
    h.pressBtn('loadout_ready');
  },

  t06_cable(h) {
    // ground strap first, power last -- the mast's own rule
    for (const k of ['ground', 'data', 'antenna', 'power']) {
      h.grab('plug_' + k);
      h.carryTo('port_' + k);
    }
    h.grab('test_meter');
    h.carryTo('mast_testpoint');
    h.pressBtn('mast_check');
  },

  t07_maintenance(h) {
    // lock-out before anything is opened
    h.spinKnob('gen_main', -1);
    h.grab('wrench');
    for (let i = 0; i < 4; i++) h.spinKnob('bolt' + i, 1);
    h.release();
    h.grab('access_panel');
    h.carryTo('parts_tray');
    h.grab('filter_old');
    h.carryTo('waste_bin');
    h.grab('filter_new');
    h.carryTo('filter_bay');
    h.grab('access_panel');
    h.carryTo('panel_mount');
    h.grab('wrench');
    for (let i = 0; i < 4; i++) h.spinKnob('bolt' + i, -1);
    h.release();
    h.spinKnob('gen_main', 1);
  },

  t08_fault(h) {
    h.grab('test_meter2');
    for (let i = 0; i < 4; i++) h.probeAt(h.gOf('card' + i).object, 55);
    h.release();
    const faulty = h.W.grabbables.find((g) => g.tag.startsWith('card') && g.faulty);
    h.grab(faulty.tag);
    h.carryTo('fault_bin');
    h.grab('card_spare');
    h.carryTo('rack_slot' + h.ctxOf('t08_fault').refs.FAULT);
    h.pressBtn('rack_restart');
  },

  /* ---- the field stations at 양평 ------------------------------------ */

  f01_patrol(h) {
    const r = h.ctxOf('f01_patrol').refs;
    for (const g of r.gates) h.goTo(g.pos);
    h.goTo(r.home.pos);
    h.pressBtn('patrol_report');
  },

  f02_litter(h) {
    h.grab('litter');
    h.carryTo('lz_drop');
    h.pressBtn('evac_call');
  },

  f03_radio(h) {
    h.grab('fld_antenna');
    h.carryTo('fld_antenna_port');
    // tune to the channel the board called, not to the end stop
    const ctx = h.ctxOf('f03_radio');
    const k = h.kOf('fld_freq');
    h.walkTo(h.wpos(k.object));
    for (const p of h.aimPoints(k.object)) {
      h.aim(p);
      if (h.H.hoverTarget === k) break;
    }
    if (h.H.hoverTarget !== k) throw new Error('freq knob not hoverable');
    const channelOf = (n) => Math.round(n * 7) + 1;
    for (let i = 0; i < 400 && channelOf(k.normalized) !== ctx.state.target; i++) {
      h.W.scrollKnob(h.H, 0.04);
      h.tick(1);
    }
    h.pressBtn('fld_ptt');
    h.tick(160);
  },

  f04_bounding(h) {
    const r = h.ctxOf('f04_bounding').refs;
    for (const c of r.covers) {
      h.goTo(c.behind);
      h.crouch(true, 90);
    }
    h.crouch(false, 40);
    h.pressBtn('bound_clear');
  },

  f05_shell(h) {
    h.pressBtn('shell_safety');
    // A shell carried across the rack seats in the first cradle it passes,
    // as it would in anyone's hands; aim each one at whichever is still free.
    for (let i = 0; i < 4; i++) {
      h.grab('shell' + i);
      const free = [0, 1, 2, 3].find((j) => !h.zOf('shell_slot' + j).occupied);
      h.carryTo('shell_slot' + free);
    }
    h.pressBtn('shell_done');
  },

  f06_haul(h) {
    h.grab('haul_jerry');
    h.carryTo('haul_drop');
    h.grab('haul_ammo');
    h.carryTo('haul_drop');
    h.pressBtn('haul_done');
  },

  f07_mine(h) {
    const r = h.ctxOf('f07_mine').refs;
    h.grab('detector');
    for (const m of r.mines) {
      const p = m.anchor.position.clone();
      h.walkTo(p, 0.45);
      h.aim(p);
      h.setReach(p);
      h.tick(40);
      if (!m.found) throw new Error('mine not detected at ' + p.toArray().map((n) => n.toFixed(1)).join(','));
    }
    h.release();
    h.tick(10);
    // Any flag seats in any found zone (the task step is `anyOrder: true` and
    // every zone accepts every flag tag) -- a flag carried across the field
    // seats in the first open zone its path passes near, same as a shell
    // carried across the rack. Aim each one at whichever is still free.
    r.mines.forEach((m, i) => {
      h.grab('flag' + i);
      const free = r.mines.map((_, j) => j).find((j) => !h.zOf('mine_zone' + j).occupied);
      h.carryTo('mine_zone' + free);
    });
    h.pressBtn('lane_clear');
  },

  f08_entry(h) {
    const r = h.ctxOf('f08_entry').refs;
    h.goTo(r.outside.pos);
    h.toggleLatch('bunker_door');
    h.goTo(r.inside.pos);
    h.grab('intel_docs');
    h.inspectHeld(70);
    h.release();
    h.tick(10);
    h.goTo(r.outside.pos);
    h.pressBtn('entry_clear');
  },
};

/* ------------------------------------------------------------------ */

/**
 * @param {{tier?: number|null, beforeStart?:(x:object)=>void, onStarted?:(x:object)=>void}} [opts] which difficulty tier to drive. Defaults
 *   to 0 -- the solvers below are written against the standard procedure, and a
 *   bay that has already been cleared would otherwise serve its expert variant
 *   (longer manifests, no hints) and fail for the right reasons.
 */
export async function runAll({ tier = 0, beforeStart = null, onStarted = null } = {}) {
  const h = harness();
  const results = [];
  const prevTier = h.T.forceTier;
  h.T.forceTier = tier;

  for (let i = 0; i < h.F.stations.length; i++) {
    const st = h.stand(i);
    const id = st.spec.id;
    const before = h.A.logger.archive.length;
    let err = null;
    try {
      beforeStart?.({ index: i, id, station: st, harness: h });
      h.T.start(st);
      onStarted?.({ index: i, id, station: st, harness: h });
      h.tick(3);
      SOLVERS[id](h);
      h.tick(5);
    } catch (e) {
      err = String((e && e.message) || e);
    }
    const done = h.A.logger.archive.length > before;
    const ep = done ? h.A.logger.archive[h.A.logger.archive.length - 1] : null;
    results.push({
      bay: st.spec.index,
      id,
      ok: done && ep.result === 'success',
      step: h.T.active ? h.T.steps[h.T.stepIndex]?.id : null,
      rank: ep?.rank,
      errors: ep?.errors,
      frames: ep?.frames.length,
      events: ep?.events.length,
      err,
    });
    if (h.T.active) h.T.abort();
    h.tick(3);
  }

  h.T.forceTier = prevTier;
  return { results, tier, thrown: h.errors.slice(0, 4) };
}

export { harness };

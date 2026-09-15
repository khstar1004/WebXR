/**
 * Smoke test for the eight bays and the handling physics under them.
 *
 * Drives `autotest.js` through every task the way a player would, then pokes
 * at the mechanics the tasks lean on:
 *
 *   - each bay completes with the procedure its solver follows
 *   - a keyed socket refuses a part offered the wrong way up, and records it
 *   - jumping the procedure is scored as an order fault; safety faults double
 *   - a heavy object trails the hand more than a light one
 *   - a thrown object slides and stops; a dropped one settles onto its base
 *   - the level hold: looking down does not tip what is carried
 *
 * Run from the page console:
 *   const t = await import('/dev/tasks-smoke.js'); await t.run();
 * or headless: `npm run test:tasks`.
 */
import * as THREE from 'three';
import { runAll, harness } from '/dev/autotest.js';

const TAG = '[smoke]';

export async function run() {
  const A = window.AAF;
  if (!A) throw new Error('window.AAF is not up yet');
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    const line = `${TAG} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`;
    if (ok) console.log(line);
    else console.error(line);
  };
  const near = (a, b, eps) => Math.abs(a - b) <= eps;

  /* ---- 1. every bay, by the book --------------------------------------- */
  const all = await runAll({ tier: 0 });
  for (const r of all.results) {
    check(
      `bay ${String(r.bay).padStart(2, '0')} ${r.id}`,
      r.ok,
      r.ok ? `rank ${r.rank} · ${r.errors} err · ${r.frames} frames` : `stuck at ${r.step} ${r.err || ''}`.slice(0, 160),
    );
  }
  const t07 = all.results.find((r) => r.id === 't07_maintenance');
  check('generator run carries no violation', t07?.ok && t07.errors === 0);

  const h = harness();
  const { W, HS, T, F, D, H } = h;
  const logger = A.logger;

  /* ---- 2. alignment tolerance ---------------------------------------- */
  h.stand(0);
  T.start(F.stations[0]);
  h.tick(3);
  const zBat = h.zOf('radio_battery_bay');
  h.grab('radio_battery');
  {
    const slot = zBat.slotPose(0);
    h.walkTo(slot.pos);
    h.aim(slot.pos);
    h.setReach(slot.pos);
    // present it on its side: 90 degrees off the socket's up
    const inv = H.quaternion.clone().invert();
    H.held._grabOffsetQuat.copy(inv.multiply(slot.quat)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
    const evBefore = logger.events.length;
    h.tick(40);
    const g = h.gOf('radio_battery');
    check('a pack offered on its side is refused', !g.lockedIn && zBat._mis === true);
    const mis = logger.events.slice(evBefore).find((e) => e.e === 'misalign');
    check('...and the misaligned approach is recorded', !!mis && mis.d.zone === 'radio_battery_bay', mis ? `angle=${mis.d.angle}` : '');
    h.alignHeld(slot);
    h.tick(40);
    const al = logger.events.slice(evBefore).find((e) => e.e === 'align');
    check('turned upright, it aligns and seats', g.lockedIn === zBat && !!al);
  }

  /* ---- 3. order and safety faults ------------------------------------ */
  {
    const errBefore = T.errors;
    // antenna still off: turning the power up is jumping the procedure
    h.spinKnob('radio_power', 1);
    check('powering up before the antenna is an order fault', T.errors === errBefore + 1 && T.violations.at(-1)?.kind === 'order', T.violations.at(-1)?.reason);
    h.spinKnob('radio_power', -1);
  }
  T.abort({ surface: false });
  h.tick(3);

  h.stand(2);
  T.start(F.stations[2]);
  h.tick(3);
  {
    // Press the deck button through the world rather than the crosshair: from
    // the stand point the fresh pack on the cart sits across the ray, and the
    // point here is the rule, not the aim.
    const press = (label) => {
      const b = h.bOf(label);
      b.reset();
      if (b.press()) W.emit('press', { id: b.label, primitive: 'press' }, b);
      h.tick(2);
    };
    const errBefore = T.errors;
    press('ugv_power'); // hatch still closed, battery not swapped: order
    check('starting the UGV mid-procedure is an order fault', T.errors === errBefore + 1);
    h.lOf('ugv_hatch').toggle();
    // now with the hatch open, force the last step and press again
    while (T.stepIndex < T.steps.length - 1) T._advance();
    const e2 = T.errors;
    press('ugv_power');
    const v = T.violations.at(-1);
    check('energising with the hatch open is a safety fault', T.errors === e2 + 1 && v?.kind === 'safety', v?.reason);
    T.abort({ surface: false });
    const ep = logger.archive.at(-1);
    check('violations are written into the episode', Array.isArray(ep?.violations) && ep.violations.some((x) => x.kind === 'safety'));
  }
  h.tick(3);

  /* ---- 4. mass: the heavy one trails ----------------------------------- */
  {
    h.stand(2);
    const heavy = h.gOf('batt_fresh');
    const light = h.gOf('radio_antenna');
    const lag = (g) => {
      const hand = H;
      hand.held = g;
      g.held = hand;
      g.object.position.copy(hand.position).add(new THREE.Vector3(0.5, 0, 0));
      g._grabOffsetPos.set(0, 0, 0);
      h.tick(6);
      const d = g.object.position.distanceTo(hand.position);
      hand.held = null;
      g.held = null;
      g.reset();
      return d;
    };
    const dh = lag(heavy);
    const dl = lag(light);
    check('a 5.5 kg pack trails the hand further than a 0.2 kg antenna', dh > dl * 1.6, `heavy ${dh.toFixed(3)} m vs light ${dl.toFixed(3)} m`);
  }

  /* ---- 5. a throw slides and stops; a drop settles upright ------------ */
  {
    const g = h.gOf('radio_antenna');
    g.reset();
    const start = g.object.position.clone();
    g._vel.set(1.2, 0, 0);
    g._grounded = true;
    h.tick(90);
    const dx = g.object.position.x - start.x;
    check('a thrown object slides and comes to rest', dx > 0.05 && dx < 0.3 && g._vel.length() < 1e-6, `slid ${dx.toFixed(2)} m`);
    // The battery stands on its base, so a tip about a *world* horizontal axis
    // is a real tip (the antenna lies on its side: its "up" is sideways, and
    // turning it about that axis is a heading change the settle rightly keeps).
    const b = h.gOf('radio_battery');
    b.reset();
    const by = b.object.position.y;
    b.object.position.y += 0.4;
    b.object.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.9));
    b._grounded = false;
    h.tick(120);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(b.object.quaternion);
    const homeUp = new THREE.Vector3(0, 1, 0).applyQuaternion(b.homeQuat);
    check('a dropped object settles back onto its base', up.angleTo(homeUp) < 0.05 && near(b.object.position.y, by, 0.01), `tilt ${up.angleTo(homeUp).toFixed(3)} rad`);
  }

  /* ---- 6. the level hold ----------------------------------------------- */
  {
    D.pitch = -0.8;
    h.tick(2);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(H.quaternion);
    check('looking down does not tip the hold frame', up.angleTo(new THREE.Vector3(0, 1, 0)) < 1e-3);
    D.pitch = 0;
    h.tick(1);
  }

  /* ---- 7. the lobby humanoid plays the last run back ------------------- */
  {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const t0 = performance.now();
    while (!A.replay && performance.now() - t0 < 30000) await sleep(250);
    const R = A.replay;
    check('replay humanoid is standing in the hall', !!R);
    if (R) {
      const ep = logger.archive.at(-1);
      const withDof = ep.frames.filter((f) => f.r?.qR?.length === 7 && f.r.b?.length === 4).length;
      check('the last episode carries robot dof and a base pose', withDof > ep.frames.length * 0.9, `${withDof}/${ep.frames.length}`);
      const restR = R.op.armR.chain.map((j) => j.angle);
      const home = R.group.position.clone();
      check('play() takes it', R.play(ep) === true && R.busy);
      const b0 = ep.frames.find((f) => f.r?.b)?.r.b;
      const atBase = b0 && R.group.position.distanceTo(new THREE.Vector3(b0[0], b0[1], b0[2])) < 0.05;
      check('the robot stands where the run was recorded', !!atBase, b0 ? `${R.group.position.distanceTo(new THREE.Vector3(b0[0], b0[1], b0[2])).toFixed(3)} m off` : 'no base');
      check('...which is not its lobby column', R.group.position.distanceTo(home) > 0.5);
      check('...and stages the props it touched as ghosts', (R.playing?.ghosts.size || 0) > 0, `${R.playing?.ghosts.size} ghosts`);
      // Step the playhead into the middle of the run in one go.
      R.update(ep.duration * 0.5);
      const midR = R.op.armR.chain.map((j) => j.angle);
      check('the arm has left the rest pose', midR.some((a, i) => Math.abs(a - restR[i]) > 0.05));
      const shown = [...R.playing.ghosts.values()].filter((g) => g.node.visible);
      const inReach = shown.every((g) => g.node.position.length() < 2.5);
      check('ghost props sit within the robot\'s reach', shown.length > 0 && inReach, `${shown.length} shown`);
      R.update(ep.duration + 5);
      check('...and it finishes on its own', !R.busy);
      R.update(2);
      const backR = R.op.armR.chain.map((j) => j.angle);
      check('...and the arm comes home', backR.every((a, i) => Math.abs(a - restR[i]) < 0.03));
      check('...and so does the robot', R.group.position.distanceTo(home) < 0.01);
      check('in-place mode stays on the column', R.play(ep, { inPlace: true }) && R.group.position.distanceTo(home) < 0.01);
      R.stop();
      R.update(2);
    }
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`${TAG} done: ${results.length - failed}/${results.length} passed`);
  return { passed: results.length - failed, failed };
}

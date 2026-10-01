/**
 * Smoke test for the headset path, without a headset.
 *
 * There is no WebXR device on the build machine and none in CI, so this fakes
 * the two things the XR code actually reads -- `engine.mode === 'xr'` and a
 * session whose input sources carry thumbstick axes -- and drives the frame
 * loop by hand, the way `autotest.js` does for the desktop. Everything it
 * asserts is something that was wrong at some point on a real Quest:
 *
 *   - the rig spawns facing the way the desktop preview faces
 *   - stick locomotion is analogue and the vignette closes while it moves
 *   - a snap turn fires once per stick push and pivots about the head
 *   - a laser grab pulls the object into the hand instead of leaving it out
 *   - a laser press on a START button starts the bay
 *   - toasts appear in the room, and go away again
 *   - the bay signage can draw a result
 *   - an off-screen camera pass leaves the bound render target alone
 *   - the user agent guess sends a PC browser to the full profile
 *   - a run can be abandoned from the headset: right B held, or the wrist
 *     menu row that only exists while recording; a tap still resets the eye
 *   - "next bay" lands the head at the stand point facing the bench
 *   - console windows paint at a fraction of their resolution without
 *     moving their hit boxes, and stay room-anchored after opening
 *
 * Run from the page console:
 *   const t = await import('/dev/xr-smoke.js'); await t.run();
 * or headless: `npm run test:xr`.
 */
import * as THREE from 'three';
import { detectHeadset } from '/src/core/QuestProfile.js';

const TAG = '[smoke]';

export async function run() {
  const A = window.AAF;
  if (!A) throw new Error('window.AAF is not up yet');
  const { engine: E, world: W, hands: HS, tasks: T, factory: F, hud, panel, toast3d, multicam } = A;
  const D = HS.desktop;

  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    const line = `${TAG} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`;
    if (ok) console.log(line);
    else console.error(line);
  };
  const near = (a, b, eps) => Math.abs(a - b) <= eps;

  document.getElementById('boot')?.classList.add('hidden');
  document.getElementById('hud')?.classList.remove('hidden');

  /* ---- a session made of the parts the loop reads ------------------- */
  const axes = { left: [0, 0, 0, 0], right: [0, 0, 0, 0] };
  const session = {
    inputSources: [
      { handedness: 'left', gamepad: { axes: axes.left, buttons: [] } },
      { handedness: 'right', gamepad: { axes: axes.right, buttons: [] } },
    ],
  };
  const realGetSession = E.renderer.xr.getSession;
  E.renderer.xr.getSession = () => session;

  const tick = (n = 1, dt = 1 / 72) => {
    for (let i = 0; i < n; i++) for (const u of E._updaters) u(dt, i * dt, null);
  };
  const head = () => E.headPosition(new THREE.Vector3());

  try {
    /* ---- 1. entering: spawn yaw and position ------------------------- */
    D.yaw = 0.7;
    E.mode = 'xr';
    E._emit('modechange', 'xr');
    check('rig takes the desktop yaw on entry', near(E.rig.rotation.y, 0.7, 1e-6), `yaw=${E.rig.rotation.y.toFixed(3)}`);
    if (A.site) {
      const [sx, sz] = A.site.spec.spawn;
      check('rig stays at the site spawn', near(E.rig.position.x, sx, 1e-6) && near(E.rig.position.z, sz, 1e-6));
    } else {
      check('rig stands 5 m back in the hangar', near(E.rig.position.z, 5, 1e-6));
    }
    tick(2);

    /* ---- 2. analogue locomotion --------------------------------------- */
    axes.left[2] = 0;
    axes.left[3] = -1; // full forward
    // The walk eases in over ~0.1 s (core/Locomotion.js); measure the steady pace.
    tick(24);
    const p0 = E.rig.position.clone();
    tick(72);
    const full = E.rig.position.clone().sub(p0).setY(0).length();
    check('full stick walks ~2.4 m/s', near(full, 2.4, 0.15), `${full.toFixed(2)} m in 1 s`);
    check('vignette closes while moving', A.comfort.mesh.visible === true);

    axes.left[3] = -0.5;
    tick(24);
    const p1 = E.rig.position.clone();
    tick(72);
    const half = E.rig.position.clone().sub(p1).setY(0).length();
    // deadzone remap: (0.5 - 0.15) / 0.85 of full speed
    check('half stick is proportionally slower', near(half / full, 0.41, 0.06), `ratio=${(half / full).toFixed(2)}`);

    axes.left[3] = 0;
    tick(120);
    check('vignette opens again when still', A.comfort.mesh.visible === false);

    /* ---- 3. snap turn ---------------------------------------------------- */
    // Smooth turning is the default now; this section is about the snap.
    A.setTurnMode('snap', true);
    // Put the head off the rig origin, as a person who has stepped sideways
    // inside their guardian would be, so a pivot about the wrong point shows.
    E.camera.position.set(0.8, 1.62, 0.3);
    E.camera.updateMatrixWorld(true);
    const yaw0 = E.rig.rotation.y;
    const h0 = head();
    axes.right[2] = 1;
    tick(1);
    const turned = yaw0 - E.rig.rotation.y;
    check('snap turn is 30 degrees', near(turned, Math.PI / 6, 1e-6), `${THREE.MathUtils.radToDeg(turned).toFixed(1)}°`);
    E.camera.updateMatrixWorld(true);
    const h1 = head();
    check('snap turn pivots about the head', h0.distanceTo(h1) < 1e-6, `head moved ${h0.distanceTo(h1).toFixed(4)} m`);
    tick(40); // stick still held
    check('holding the stick does not keep turning', near(E.rig.rotation.y, yaw0 - Math.PI / 6, 1e-6));
    axes.right[2] = 0;
    tick(2);
    axes.right[2] = -1;
    tick(1);
    check('re-centring the stick re-arms the turn', near(E.rig.rotation.y, yaw0, 1e-6));
    axes.right[2] = 0;
    tick(2);

    /* ---- 3b. smooth turn ------------------------------------------------- */
    A.setTurnMode('smooth', true);
    const sy0 = E.rig.rotation.y;
    const sh0 = head();
    axes.right[2] = 1;
    tick(36); // half a second
    const sTurned = sy0 - E.rig.rotation.y;
    check('smooth turn is continuous, not stepped', sTurned > 0.35 && sTurned < 1.3, `${THREE.MathUtils.radToDeg(sTurned).toFixed(1)}° in 0.5 s`);
    E.camera.updateMatrixWorld(true);
    check('smooth turn pivots about the head too', sh0.distanceTo(head()) < 1e-5, `head moved ${sh0.distanceTo(head()).toFixed(4)} m`);
    check('vignette closes while turning', A.comfort.mesh.visible === true);
    axes.right[2] = 0;
    tick(40);
    const sy1 = E.rig.rotation.y;
    tick(10);
    check('releasing the stick stops the turn', near(E.rig.rotation.y, sy1, 1e-4));
    tick(120); // it opens gently, on purpose -- see core/Comfort.js
    check('vignette opens after the turn', A.comfort.mesh.visible === false);
    A.setTurnMode('snap', true); // later sections drive the snap
    E.camera.position.set(0, 1.62, 0);
    E.camera.updateMatrixWorld(true);
    tick(2);

    /* ---- 3c. eye height ---------------------------------------------------- */
    A.setEyeOffset(-0.2, true);
    tick(2);
    check('eye offset lowers the VR floor', near(E.rig.position.y, -0.2, 1e-6), `rig y=${E.rig.position.y.toFixed(2)}`);
    check('...and is what the desktop walk reads', near(D.eyeOffset, -0.2, 1e-6));
    A.setEyeOffset(0, true);
    tick(1);
    check('resetting the eye puts the floor back', near(E.rig.position.y, 0, 1e-6));

    /* ---- 4. laser grab pulls the object in -------------------------------- */
    // Distance culling has hidden every bay's props by now; any free grabbable
    // will do, and it is shown again below before the ray is cast at it.
    const g = W.grabbables.find((x) => x.enabled && !x.frozen && !x.held);
    const hand = HS.xrHands[1];
    if (g) {
      g.object.visible = true;
      const target = new THREE.Box3().setFromObject(g.object).getCenter(new THREE.Vector3());
      hand.active = true;
      hand.kind = 'controller';
      hand.held = null;
      hand.position.copy(target).add(new THREE.Vector3(0, 0.3, 1.5));
      hand.quaternion.identity();
      hand.ray = { origin: hand.position.clone(), dir: target.clone().sub(hand.position).normalize() };
      W._tryGrab(hand);
      check('laser grab takes hold', hand.held === g, g ? g.tag : '');
      check('...and pulls it to the hand', g._grabOffsetPos.length() < 0.1, `offset=${g._grabOffsetPos.length().toFixed(2)} m`);
      if (hand.held) W._release(hand);
      g.reset();
    } else {
      check('laser grab: a grabbable exists', false);
    }

    /* ---- 5. laser press on a START button ------------------------------- */
    const st = F.stations[0];
    const btn = W.buttons.find((b) => b.label === 'start_' + st.id);
    if (btn) {
      const bp = btn.object.getWorldPosition(new THREE.Vector3());
      hand.active = true;
      hand.held = null;
      hand.position.copy(bp).add(new THREE.Vector3(0, 0.4, 1.0));
      hand.ray = { origin: hand.position.clone(), dir: bp.clone().sub(hand.position).normalize() };
      hud.hideResult();
      W._tryGrab(hand);
      check('laser trigger presses START', T.active?.station === st);
      if (T.active) T.abort({ surface: false });
      btn.reset();
    } else {
      check('START button registered', false);
    }
    hand.active = false;
    hand.ray = null;

    /* ---- 6. toasts in the room ----------------------------------------- */
    hud.toast('스모크 토스트', 'warn', 'XR SMOKE');
    tick(3);
    check('toast is drawn in the room', toast3d.mesh.visible === true);
    const hp = head();
    const d = toast3d.mesh.position.distanceTo(hp);
    check('toast hangs about a metre off the eyes', d > 0.8 && d < 1.4, `${d.toFixed(2)} m`);
    tick(72 * 3);
    check('toast goes away', toast3d.mesh.visible === false);

    /* ---- 7. result on the bay signage ---------------------------------- */
    panel.attachTo(st);
    panel.showResult(st.spec, { rank: 'A', time: 12.3, errors: 0, frames: 300, best: true });
    check('signage draws a result', panel._sig === 'result' && panel.frame.visible);
    panel.attachTo(null);

    /* ---- 8. off-screen pass keeps the bound target ---------------------- */
    const rt = new THREE.WebGLRenderTarget(16, 16);
    E.renderer.setRenderTarget(rt);
    multicam._render(multicam.feeds[0]);
    check('camera pass restores the render target', E.renderer.getRenderTarget() === rt);
    E.renderer.setRenderTarget(null);
    rt.dispose();

    /* ---- 9. profile guess ------------------------------------------------ */
    check('UA: Quest 3 -> quest3', detectHeadset('Mozilla/5.0 (Linux; Android 12; Quest 3) OculusBrowser/30') === 'quest3');
    check('UA: Quest 2 -> quest2', detectHeadset('Mozilla/5.0 (Linux; Android 10; Quest 2) OculusBrowser/30') === 'quest2');
    check('UA: unknown Android -> quest2', detectHeadset('Mozilla/5.0 (Linux; Android 13; Pico 4) Wolvic/1.6') === 'quest2');
    check('UA: PC browser -> desktop', detectHeadset('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130') === 'desktop');

    /* ---- 10. the toast faces up at the reader ---------------------------- */
    // It hangs below the eyes, so its face must tip toward them, not away.
    hud.toast('기울기', 'info', 'TILT');
    tick(3);
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(toast3d.mesh.quaternion);
    check('toast tips up toward the eyes', normal.y > 0.05, `normal.y=${normal.y.toFixed(3)}`);
    tick(72 * 3);

    /* ---- 11. the shadow box moves in whole texels ------------------------ */
    const key = F.keyLight;
    if (key) {
      const cam = key.shadow.camera;
      const texel = (cam.right - cam.left) / key.shadow.mapSize.x;
      // The light only takes its following offset on the first call; read the
      // direction after it, not from wherever the site builder parked it.
      F.followShadow(new THREE.Vector3(1.2345, 1.6, -2.3456));
      const dir = key.position.clone().sub(key.target.position).negate().normalize();
      const R = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
      const U = new THREE.Vector3().crossVectors(dir, R).normalize();
      let onGrid = true;
      let held = 0;
      let prev = null;
      // Walk the head 0.3 mm at a time: the target must stay on the texel grid
      // throughout, and mostly not move at all.
      for (let i = 0; i < 40; i++) {
        F.followShadow(new THREE.Vector3(1.2345 + i * 0.0003, 1.6, -2.3456));
        const t = key.target.position;
        const r = t.dot(R) / texel;
        const u = t.dot(U) / texel;
        if (Math.abs(r - Math.round(r)) > 1e-4 || Math.abs(u - Math.round(u)) > 1e-4) onGrid = false;
        if (prev && prev.distanceTo(t) < 1e-9) held++;
        prev = t.clone();
      }
      check('shadow target stays on the texel grid', onGrid);
      check('...and holds still for sub-texel head sway', held > 25, `${held}/39 steps unchanged`);
    } else {
      check('key light exists', false);
    }

    /* ---- 12. the headset profile trades shadow quality for the frame ------ */
    const QP = A.questProfile;
    const r = E.renderer;
    const type0 = r.shadowMap.type;
    const size0 = key ? key.shadow.mapSize.x : 0;
    const forced0 = QP.forced;
    QP.forced = 'quest3';
    QP.enter();
    check('quest3: plain PCF in the headset', r.shadowMap.type === THREE.PCFShadowMap);
    if (key) check('quest3: 1024 shadow map', key.shadow.mapSize.x === 1024, `${key.shadow.mapSize.x}`);
    QP.leave();
    check('leaving restores the shadow filter', r.shadowMap.type === type0);
    if (key) check('leaving restores the shadow map size', key.shadow.mapSize.x === size0, `${key.shadow.mapSize.x}`);
    QP.forced = forced0;

    /* ---- 13. camera feeds ease off in the headset ------------------------- */
    const mcWas = multicam.enabled;
    multicam.enabled = true;
    multicam._acc = 0;
    for (const f of multicam.feeds) f.fresh = false;
    multicam.update(1 / 8);
    multicam.update(1 / 8);
    check('no feed pass at the desktop cadence while in XR', !multicam.feeds.some((f) => f.fresh));
    multicam.update(1 / 8);
    check('one feed pass per xrRate', multicam.feeds.filter((f) => f.fresh).length === 1);
    check('feed pass leaves shadow auto-update on', r.shadowMap.autoUpdate === true);
    multicam.enabled = mcWas;

    /* ---- 14. hands publish one ray object, not one per frame -------------- */
    tick(2);
    const hL = HS.xrHands[0];
    const ray1 = hL.ray;
    tick(1);
    check('controller ray is reused across frames', hL.ray === ray1 && ray1 === hL._rayStore);

    /* ---- 15. teleport: arc, disc, and the jump lands the head ------------- */
    const TP = A.teleport;
    const rh = HS.xrHands.find((h) => h.id === 'right') || HS.xrHands[1];
    const rc = HS.controllers.find((c) => c.hand === rh);
    // The hand's ray is rebuilt from the controller object every frame, so the
    // controller is what gets posed: shoulder height, aimed a little down and
    // ahead, for a plain floor landing.
    // Three's controller groups have `matrixAutoUpdate` off -- WebXR writes
    // their matrices directly -- so the matrix has to be rebuilt by hand here
    // or the pose set above never reaches the ray.
    const aimCtrl = (localPos, dir) => {
      for (const o of [rc.ctrl, rc.grip]) {
        o.visible = true;
        o.position.copy(localPos);
        o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir.clone().normalize());
        o.updateMatrix();
        o.updateMatrixWorld(true);
      }
    };
    rh.active = true;
    rh.kind = 'controller';
    E.rig.rotation.y = 0;
    E.rig.updateMatrixWorld(true);
    aimCtrl(new THREE.Vector3(0.2, 1.3, 0), new THREE.Vector3(0, -0.25, -1));
    // Push the stick forward for a few frames, then release.
    axes.right[3] = -1;
    tick(4);
    check('teleport aims on right stick forward', TP.aiming === true);
    check('teleport arc is drawn', TP.arc.visible === true);
    check('teleport disc lands on the floor', TP.disc.visible === true && Math.abs(TP.disc.position.y - TP.floorY) < 0.02);
    check('teleport landing is valid on open floor', TP.valid === true, `${TP.target.x.toFixed(2)}, ${TP.target.z.toFixed(2)}`);
    check('aiming suppresses the snap turn', (() => {
      const y0 = E.rig.rotation.y;
      axes.right[2] = 1;
      tick(2);
      axes.right[2] = 0;
      return near(E.rig.rotation.y, y0, 1e-9);
    })());
    const want = TP.target.clone();
    axes.right[3] = 0;
    tick(2);
    const landed = head();
    check('release jumps so the head lands on the disc', near(landed.x, want.x, 0.01) && near(landed.z, want.z, 0.01),
      `head=${landed.x.toFixed(2)},${landed.z.toFixed(2)} disc=${want.x.toFixed(2)},${want.z.toFixed(2)}`);
    check('teleport hides after the jump', TP.arc.visible === false && TP.disc.visible === false);
    check('the jump blinks', A.comfort.blinkMesh.visible === true && A.comfort.blinkMesh.material.opacity > 0.5);
    tick(30);
    check('...and the blink clears', A.comfort.blinkMesh.visible === false);
    // Aiming at a wall (outside the rectangle) must refuse.
    const b = A.walk.bounds;
    E.rig.position.set(b.x1 - 0.5, 0, 0);
    E.rig.updateMatrixWorld(true);
    aimCtrl(new THREE.Vector3(0, 1.4, 0), new THREE.Vector3(1, -0.3, 0));
    axes.right[3] = -1;
    tick(3);
    check('teleport refuses a landing outside the walkable area', TP.aiming && TP.valid === false,
      `target=${TP.target.x.toFixed(2)},${TP.target.z.toFixed(2)} x1=${b.x1.toFixed(2)} origin=${rh.ray ? rh.ray.origin.toArray().map((v) => v.toFixed(2)).join(',') : 'none'} dir=${rh.ray ? rh.ray.dir.toArray().map((v) => v.toFixed(2)).join(',') : 'none'} rig=${E.rig.position.x.toFixed(2)}`);
    const before = E.rig.position.clone();
    axes.right[3] = 0;
    tick(2);
    check('...and does not jump on release', before.distanceTo(E.rig.position) < 1e-9);

    /* ---- 15b. directional teleport: roll the stick, land facing that way --- */
    const headYaw = () => {
      E.camera.updateMatrixWorld(true);
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(E.camera.getWorldQuaternion(new THREE.Quaternion())).setY(0);
      return Math.atan2(-f.x, -f.z);
    };
    E.rig.position.set(0, 0, 5);
    E.rig.rotation.y = 0;
    E.rig.updateMatrixWorld(true);
    aimCtrl(new THREE.Vector3(0.2, 1.3, 0), new THREE.Vector3(0, -0.25, -1));
    axes.right[3] = -1;
    tick(3);
    check('straight push keeps the facing', TP.facing === null);
    // Roll the stick to the right: the chevron turns, the facing is chosen.
    axes.right[2] = 1;
    axes.right[3] = 0;
    tick(3);
    check('rolling the stick chooses a facing', TP.facing !== null && TP.aiming);
    check('...and the arc stays up while rolled', TP.arc.visible === true);
    const yawBefore = headYaw();
    const chosen = TP.facing;
    check('right roll means a turn to the right', chosen < yawBefore, `chosen=${(chosen ?? 0).toFixed(2)} now=${yawBefore.toFixed(2)}`);
    const discAt = TP.target.clone();
    axes.right[2] = 0;
    tick(2);
    const yawAfter = headYaw();
    const hl = head();
    check('landing turns to the chosen facing', near(Math.atan2(Math.sin(yawAfter - chosen), Math.cos(yawAfter - chosen)), 0, 0.02),
      `after=${yawAfter.toFixed(2)} chosen=${chosen.toFixed(2)}`);
    check('...about the head, which stays on the disc', near(hl.x, discAt.x, 0.01) && near(hl.z, discAt.z, 0.01));
    tick(30);
    rh.active = false;
    rh.ray = null;
    aimCtrl(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

    /* ---- 16. snap turn blinks; smooth turn must not ----------------------- */
    axes.right[2] = 1;
    tick(1);
    axes.right[2] = 0;
    check('snap turn blinks', A.comfort.blinkMesh.visible === true);
    tick(30);
    A.setTurnMode('smooth', true);
    axes.right[2] = 1;
    tick(20);
    check('smooth turn does not blink', A.comfort.blinkMesh.visible === false);
    axes.right[2] = 0;
    tick(40);
    A.setTurnMode('snap', true);

    /* ---- 16b. a lost controller lets go ------------------------------------- */
    const g2 = W.grabbables.find((x) => x.enabled && !x.frozen && !x.held);
    if (g2) {
      const lh = HS.xrHands[0];
      const c0 = HS.controllers[0];
      c0.ctrl.visible = true; // as a connected controller is
      lh.active = true;
      lh.kind = 'controller';
      lh.held = g2;
      g2.held = lh;
      tick(1);
      check('a held object stays held while the hand is live', g2.held === lh);
      // The controller goes away: `disconnected` clears `active` and nothing
      // else -- the hand is out of `hands.active` from here on.
      lh.active = false;
      lh._trigger = undefined;
      c0.ctrl.visible = false;
      tick(1);
      check('...and is dropped when the controller is lost', g2.held === null && lh.held === null);
      g2.reset();
    } else {
      check('lost-controller drop: a grabbable exists', false);
    }

    /* ---- 16c. left-handed: the roles swap, the buttons do not ---------------- */
    A.setHandedness('left', true);
    const lp0 = E.rig.position.clone();
    axes.right[2] = 0;
    axes.right[3] = -1; // right stick forward now *walks*
    tick(36);
    check('lefty: right stick walks', E.rig.position.distanceTo(lp0) > 0.5, `${E.rig.position.distanceTo(lp0).toFixed(2)} m`);
    axes.right[3] = 0;
    tick(2);
    const ly0 = E.rig.rotation.y;
    axes.left[2] = 1; // left stick sideways now *turns*
    tick(1);
    axes.left[2] = 0;
    check('lefty: left stick turns', !near(E.rig.rotation.y, ly0, 1e-6));
    tick(30);
    A.setHandedness('right', true);
    check('handedness is remembered', JSON.parse(localStorage.getItem('aaf.view')).hand === 'right');

    /* ---- 16d. the head in a wall closes the tunnel ---------------------------- */
    A.walk.setTest(() => false); // everywhere is a wall
    tick(24);
    check('a head inside a wall closes the vignette', A.comfort.mesh.visible === true && A.comfort.mesh.scale.x < 0.62,
      `scale=${A.comfort.mesh.scale.x.toFixed(2)}`);
    tick(72);
    check('...and says so', toast3d.items.some((t) => /벽/.test(t.msg)));
    A.walk.setTest(null);
    tick(200);
    check('stepping back opens it again', A.comfort.mesh.visible === false);

    /* ---- 17. the governor steps down under load and back with headroom ----- */
    const gov = A.questProfile;
    gov.forced = 'quest3';
    gov.enter(); // level 0, cooldown 2 s
    check('governor starts at level 0', gov.level === 0);
    const detail0 = gov.effective.detail;
    // 3 s of settle at budget, then 2 s of frames 40 % over budget.
    const run = (seconds, k) => { for (let t = 0; t < seconds; t += k / 72) gov.tick(k / 72); };
    run(3, 1);
    check('governor holds level 0 at budget', gov.level === 0);
    run(2, 1.4);
    check('governor steps down when frames run long', gov.level === 1, `level=${gov.level}`);
    check('level 1 pulls the prop distance in', gov.effective.detail < detail0);
    check('level 1 keeps the shadows', gov.effective.shadows === true);
    // Still over: after the 3 s cooldown it goes one more.
    run(5, 1.4);
    check('governor steps down again if still over', gov.level === 2, `level=${gov.level}`);
    check('level 2 drops the shadows', gov.effective.shadows === false && E.renderer.shadowMap.enabled === false);
    // Plenty of headroom for a long stretch: back up one, not all at once.
    run(12, 0.6);
    check('governor steps back up with headroom', gov.level === 1, `level=${gov.level}`);
    check('...and the shadows return', E.renderer.shadowMap.enabled === true);
    // Overloading right after a step up locks it down: no sawing.
    run(4, 1.4);
    check('governor steps down again after a bad step up', gov.level === 2);
    run(14, 0.6);
    check('...and then stays down for good', gov.level === 2, `level=${gov.level}`);
    gov.leave();
    check('leaving resets the governor', gov.level === 0 && E.renderer.shadowMap.enabled === true);
    gov.forced = forced0;

    /* ---- 18. abandoning a run from the headset ---------------------------- */
    const rgp = session.inputSources[1].gamepad;
    const bPress = (on) => {
      rgp.buttons = [{}, {}, {}, {}, { pressed: false }, { pressed: on }];
    };
    bPress(false);
    tick(1);
    T.start(F.stations[1]);
    check('a run is on', !!T.active);
    const wm = A.panels.wristMenu;
    wm.render();
    check('wrist menu offers "임무 중단" while recording', wm.d.hits.some((h) => h.id === 'm:abort'));
    bPress(true);
    tick(20); // 0.28 s: not yet
    check('a short B hold does not abort', !!T.active);
    tick(40); // 0.83 s total: past the hold
    check('right B held through the hold aborts the run', !T.active);
    check('...and clears the bay signage', panel.frame.visible === false);
    bPress(false);
    tick(1);
    A.setEyeOffset(-0.2, true);
    tick(1);
    bPress(true);
    tick(3);
    bPress(false);
    tick(1);
    check('a B tap still resets the eye height', near(D.eyeOffset, 0, 1e-6), `eyeOffset=${D.eyeOffset}`);
    wm.render();
    check('the abort row is gone once nothing records', !wm.d.hits.some((h) => h.id === 'm:abort'));
    check('the wrist menu offers "다음 임무로"', wm.d.hits.some((h) => h.id === 'm:next'));
    rgp.buttons = [];
    F.stations[1].setState('idle');

    /* ---- 18b. the step card under the gaze -------------------------------- */
    const SC = A.stepCard;
    T.start(F.stations[1]);
    tick(2);
    check('step card is up during a run', SC.mesh.visible === true && SC.shown?.kind === 'task', SC.shown?.label);
    check('...and says which step', SC.shown?.step === 1 && SC.shown?.total === T.steps.length);
    const scd = SC.mesh.position.distanceTo(head());
    check('...a metre or so ahead, below the eyes', scd > 0.9 && scd < 1.5 && SC.mesh.position.y < head().y - 0.3, `${scd.toFixed(2)} m`);
    // Stalled on a step: the card carries the clock and the hint, once nudged.
    T.time = 31;
    tick(2); // the nudge lands one frame after the card reads the clock
    check('a stalled step is called out on the card', String(SC.shown?.hint || '').startsWith('⏱'), SC.shown?.hint);
    check('...and nudged once in the room', toast3d.mesh.visible === true);
    A.abortTask();
    tick(2);
    check('step card goes when the run is abandoned', SC.mesh.visible === false);
    F.stations[1].setState('idle');
    /* ---- 18d. accessibility: scale, contrast, the settings panel ---------- */
    A.setUiScale(1.25, true);
    tick(2);
    check('UI scale reaches the 3D windows and the cards', A.panels.capturePanel.constructor.uiScale === 1.25 && Math.abs(A.stepCard.mesh.scale.x - 1.25) < 1e-6);
    A.setHighContrast(true, true);
    check('high contrast reaches the DOM', document.documentElement.classList.contains('hc'));
    A.setHighContrast(false, true);
    A.setUiScale(1, true);
    const SP = A.panels.settingsPanel;
    SP.render();
    check(
      'the settings panel offers scale, contrast, turn, eye, hand, vignette',
      ['s:ui:1.25', 's:hc:1', 's:turn:snap', 's:eye:up', 's:hand:left', 's:vignette:0.5'].every((id) => SP.d.hits.some((h) => h.id === id)),
    );
    SP.onSelect('s:vignette:0.5');
    check('...and a pick applies', Math.abs(A.comfort.strength - 0.5) < 1e-6);
    SP.onSelect('s:vignette:1');
    check('wrist menu reaches the settings', wm.d.hits.length === 0 || (wm.render(), wm.d.hits.some((h) => h.id === 'm:settings')));
    A.audio.setListener(E.camera);
    A.audio.playAt('snap', new THREE.Vector3(1, 1, 1));
    check('a positional cue is safe before the audio graph exists', true);
    check('toasts are announced to assistive tech', document.getElementById('toast-wrap').getAttribute('aria-live') === 'polite');

    /* ---- 18c. a step completing is felt --------------------------------- */
    const multi = F.stations.find((s) => (T.tasks.get(s.spec.id)?.instance.steps || []).length > 1) || F.stations[1];
    const pulses = [];
    const realPulse = HS.pulse;
    HS.pulse = (h, s) => pulses.push(s);
    T.start(multi);
    pulses.length = 0;
    T._advance();
    check('a step completing ticks the controllers', pulses.length >= 1, `${pulses.length} pulses`);
    HS.pulse = realPulse;
    A.abortTask();
    tick(1);
    multi.setState(multi.cleared ? 'cleared' : 'idle');

    /* ---- 19. next bay: head on the stand point, facing the bench ---------- */
    const target = F.stations.find((s) => !s.cleared) || F.stations[0];
    A.goToNextBay();
    E.camera.updateWorldMatrix(true, false);
    const nbHead = head();
    const dxz = Math.hypot(nbHead.x - target.standPoint.x, nbHead.z - target.standPoint.z);
    check('next bay puts the head on the stand point', dxz < 0.02, `${dxz.toFixed(3)} m off`);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(E.camera.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize();
    const to = new THREE.Vector3(target.position.x - nbHead.x, 0, target.position.z - nbHead.z).normalize();
    check('...facing the bench', fwd.dot(to) > 0.95, `cos=${fwd.dot(to).toFixed(3)}`);
    // Standing in the bay: the card names it, and the wrist menu offers a start.
    tick(3);
    check('step card names the bay you stand in', SC.shown?.kind === 'armed' && SC.shown.title === target.spec.title, SC.shown?.title);
    wm.render();
    check('wrist menu offers "임무 시작" in a bay', wm.d.hits.some((h) => h.id === 'm:start'));
    // The bench, in a headset, has a way onward.
    const AP = A.panels.annotatePanel;
    const latestAnn = A.annotations?.latest;
    if (latestAnn) {
      AP.setEpisode(latestAnn, { play: false });
      AP.render();
      check('the bench offers "다음 베이로" in a headset', AP.d.hits.some((h) => h.id === 'act:next'));
      AP.onClose?.();
    }
    wm.onSelect('m:start');
    tick(1);
    check('...and it starts this bay', T.active?.station === target);
    A.abortTask();
    tick(1);
    target.setState(target.cleared ? 'cleared' : 'idle');

    /* ---- 20. console windows at half resolution ---------------------------- */
    const cp = A.panels.capturePanel;
    const W0 = cp.W;
    const hitBefore = cp.uvToPx({ x: 0.25, y: 0.5 });
    A.spatial.setPixelScale(0.5);
    cp.render();
    check('half scale halves the canvas', cp.cv.width === Math.round(W0 * 0.5) && cp.W === W0, `${cp.cv.width} px`);
    const hitAfter = cp.uvToPx({ x: 0.25, y: 0.5 });
    check('...without moving the hit boxes', hitAfter[0] === hitBefore[0] && hitAfter[1] === hitBefore[1]);
    check('...and still paints', cp.d.hits.length > 0);
    A.spatial.setPixelScale(1);
    cp.render();
    check('full scale restores the canvas', cp.cv.width === W0);

    /* ---- 20b. window placement is stable while the head turns ------------ */
    cp.open();
    A.spatial.place(cp, { dist: 1.1 });
    const parked = cp.group.position.clone();
    E.rig.rotation.y += 0.45;
    tick(8);
    const drift = cp.group.position.distanceTo(parked);
    check('opening pins a window in the room', cp.pinned === true);
    check('window stays still while the head turns', drift < 1e-6, `${drift.toFixed(5)} m drift`);
    cp.close();

    /* ---- leaving: yaw goes back to the desktop -------------------------- */
    E.rig.rotation.y = 1.1;
    E.mode = 'desktop';
    E._emit('modechange', 'desktop');
    check('desktop takes the rig yaw on exit', near(D.yaw, 1.1, 1e-6));
  } finally {
    E.renderer.xr.getSession = realGetSession;
    E.mode = 'desktop';
    D.enabled = true;
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`${TAG} done: ${results.length - failed}/${results.length} passed`);
  return { passed: results.length - failed, failed, results };
}

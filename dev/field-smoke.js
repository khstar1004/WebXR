/**
 * Smoke test for the 양평 field site: the hillside under the operator, the
 * eight field stations by the book, and the packaging that leaves with every
 * run -- the dataset card, the auto-clean pass, the bounty board.
 *
 *   SMOKE_QUERY="site=yangpyeong&real=0&veg=0" node dev/page-smoke.mjs dev/field-smoke.js
 *   npm run test:field
 *
 * Run from the page console (on the field map):
 *   const t = await import('/dev/field-smoke.js'); await t.run();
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

  /* ---- 1. the site ------------------------------------------------------ */
  const T = A.terrain;
  check('the terrain site loaded', !!T && A.siteId === 'yangpyeong', A.siteId);
  if (!T) {
    console.log(`${TAG} done: 0/${results.length} passed`);
    return;
  }
  check('the brand followed the map', document.title.includes('양평') && /YANGPYEONG/.test(document.getElementById('site-tag-en')?.textContent || ''));
  check('eight field stations stand on the pads', A.factory.stations.length === 8 && A.factory.stations.every((s) => s.field && near(s.position.y, T.groundY(s.position.x, s.position.z), 0.02)));
  check('every station pad is level', A.factory.stations.every((s) => T.slopeAt(s.position.x + 1.5, s.position.z + 1.5) < 0.01));
  check('the walk mask reaches every station', A.factory.stations.every((s) => A.walk.test(s.standPoint.x, s.standPoint.z)));
  const [sx, sz] = T.spec.spawn;
  check('the guide legs were solved on the mask', Array.isArray(T.spec.legs) && T.spec.legs.every((l) => l && l.length >= 2), T.spec.legs.map((l) => (l ? l.length : 'x')).join(' '));
  check('the weather was drawn and lights the scene', !!T.weather?.id && !!A.engine.scene.fog, T.weather?.en);
  const conditionPanel = A.panels.conditionsPanel;
  check('the live condition director is available in the field', !!conditionPanel?.available);
  conditionPanel.onSelect('preset:fog');
  check('the condition director updates fog, light and dataset state together', T.weather.preset === 'fog' && near(A.engine.scene.fog.far, T.weather.visibility, 0.01) && A.logger.environmentAt().preset === 'fog');
  conditionPanel.onSelect('event:whiteout');
  check('the director can inject and clear a bounded incident', T.conditionEvent?.id === 'whiteout' && A.logger.environmentAt().visibility_m === 9);
  conditionPanel.onSelect('event:clear');
  check('clearing the incident restores the selected baseline', !T.conditionEvent && T.weather.preset === 'fog' && T.weather.visibility === 120);

  // The twin's analysis, painted into the ground shader: every layer must
  // compile and the overlay must reach the shader as a texture.
  check('the field analysis was built on the levelled ground', !!T.analysis && T.analysis.places.length === 6 && A.factory.stations.every((s) => T.fieldAt(s.position.x, s.position.z)?.length === 15));
  const shown = [];
  for (let i = 0; i < 7; i++) {
    const layer = T.cycleLayer();
    shown.push(layer?.id ?? 'off');
    A.engine.renderer.render(A.engine.scene, A.engine.camera);
  }
  const broken = (A.engine.renderer.info.programs || []).filter((p) => p.diagnostics && !p.diagnostics.runnable);
  check('every analysis layer compiles and the cycle returns to the photograph', broken.length === 0 && shown.at(-1) === 'off' && shown.length === 7, shown.join(' > '));
  T.setLayer('mob:UGV');
  check('a mobility layer paints a texture over the field', !!T._layerUniforms.uLayer.value && T._layerUniforms.uLayerK.value === 1 && !!T._layerGroup);
  // Its mission routes are solved a frame at a time; drive the job to the end.
  // (the overlay's label module is fetched on first use, so wait for the job)
  for (let i = 0; i < 100 && !T._routeJob && !T.routeSummary; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 20 && T._routeJob; i++) T._stepRouteJob();
  const routeKids = T._routeGroup?.children || [];
  check('the UGV layer draws its mission routes from the motor pool, labelled', T._routeGroup?.visible && Object.keys(T.routeSummary?.routes || {}).length === 5 && routeKids.filter((o) => o.userData.route).length >= 4 && routeKids.filter((o) => o.userData.routeLabel).length === 5, JSON.stringify(Object.fromEntries(Object.entries(T.routeSummary?.routes || {}).map(([k, r]) => [k, r ? `${r.eta_s}s/${r.wh}Wh/${r.road_pct}%` : null]))));
  T.setLayer(null);
  check('...and hides them with the layer', T._routeGroup && !T._routeGroup.visible);
  conditionPanel.onSelect('clock:1110');
  check('the panel clock moves the sun and records the change', T.sunSnapshot().clock === '18:30' && A.factory.lightOffset.y < 12 * 0.5, `${T.sunSnapshot().clock} alt ${T.sunSnapshot().sun_alt_deg}°`);
  conditionPanel.onSelect('layer:comms');
  check('the panel opens an analysis layer', T.layer?.id === 'comms');
  conditionPanel.onSelect('layer:off');
  conditionPanel.onSelect('clock:630');
  conditionPanel.onSelect('ew:toggle');
  const b3 = A.factory.stations[2].position;
  check('the drill starts at the training level', T.ewLevel === 1);
  const ewHere = T.analysisAt(b3.x, b3.z)?.ew;
  T.setLayer('ew');
  check('the panel runs the EW drill and the overlay shows it', T.ewActive && ewHere?.cause === 'JAMMED' && !!T._layerUniforms.uLayer.value, `${ewHere?.ko} +${ewHere?.noise_rise_db} dB`);
  T.setLayer(null);
  conditionPanel.onSelect('ew:toggle');
  check('the next press is the barrage', T.ewLevel === 2 && T.analysisAt(b3.x, b3.z).ew.effective < 45, `effective ${T.analysisAt(b3.x, b3.z).ew.effective}`);
  conditionPanel.onSelect('ew:toggle');
  check('...and the third stops it', !T.ewActive);
  // KASROS: one button reports, authorises and stands down.
  conditionPanel.onSelect('casualty:act');
  const cas1 = A.casualty?.event;
  check('the panel reports a casualty on a soldier and nominates a robot', cas1?.state === 'ASSIGNED' && !!A.actors.get(cas1.site.personId)?.down && !!cas1.responderId, cas1 ? `${cas1.site.name} → ${cas1.responderName}` : 'none');
  conditionPanel.onSelect('casualty:act');
  const cas2 = A.casualty?.event;
  check('...authorises it, and the route server sends the responder', cas2?.state === 'EN_ROUTE' && A.casualty.route?.lengthM > 0 && (cas2.responderId === 'OPERATOR' || !!A.actors.get(cas2.responderId)?.mission), `${cas2?.responderId} · ${Math.round(A.casualty.route?.lengthM ?? 0)} m`);
  check('...frames carry the request while it is open', Array.isArray(A.casualty.codes()) && A.casualty.codes()[0] === 2);
  conditionPanel.onSelect('casualty:act');
  check('...and stands down: the soldier gets up', A.casualty.event === null && !A.actors.get(cas1.site.personId).down);
  // Charging: six stations from the site works, and a robot off charging is not sent to a casualty.
  const PC = A.patrolCharge;
  check('the field has a charging network and the patrol robot a charger', !!PC && T.chargingStations?.length === 6 && T.chargingStations.every((st) => T.mask.walkable(st.x, st.z)), T.chargingStations?.map((st) => st.id).join(' '));
  check('a full pack is not sent to charge', !PC.dispatch() && !PC.engaged);
  PC.io.addSoc(-50);
  check('sent to charge, it is on its way', PC.dispatch() && PC.state === 'EN_ROUTE' && PC.codes()[0] === 1 && !!A.actors.get('PATROL-Q1').mission, `${PC.session?.station.id}`);
  conditionPanel.onSelect('casualty:act');
  check('...and a casualty now goes to the operator instead', A.casualty.event?.responderId === 'OPERATOR', A.casualty.event?.responderName);
  A.casualty.clear();
  PC.session = null;
  A.actors.release('PATROL-Q1');

  const h = harness();
  const { E, D } = h;

  // Lost comms through the real frame loop: barrage at bay 03, hold, recover.
  {
    const st3 = A.factory.stations[2].standPoint;
    h.goTo({ x: st3.x, z: st3.z });
    h.tick(30);
    A.contact.reset();
    h.tick(30);
    A.contact.arm(0, { position: { x: st3.x, z: st3.z } });
    T.setJammer(2);
    h.tick(60 * 4);
    const early = A.contact.state;
    h.tick(60 * 4);
    const beacon = A.engine.scene.getObjectByName('last_contact_beacon');
    check('under the barrage the loop confirms the loss after six seconds, not before', early === 'DEGRADED' && A.contact.state === 'AUTONOMOUS' && !!beacon?.visible, `${early} -> ${A.contact.state} · ${A.contact.action}`);
    T.setJammer(0);
    h.tick(60 * 5);
    const still = A.contact.out;
    h.tick(60 * 6);
    check('...and contact comes back only after ten seconds of good link', still && !A.contact.out && !beacon.visible, A.contact.state);
  }

  // Proximity through the real loop: stand in the vehicle's path and wait.
  {
    const v = A.actors.actors.find((a) => a.kind === 'vehicle');
    h.tick(1);
    // A point the vehicle will pass in ~3 s, on its own line.
    const ahead = { x: v.x + Math.sin(v.yaw) * 10, z: v.z + Math.cos(v.yaw) * 10 };
    A.desktop.freeMove = true;
    h.goTo(ahead);
    const seen = [];
    const off = A.logger.onEvent((name, d) => {
      if (name === 'proximity') seen.push(d);
    });
    let worst = 0;
    for (let i = 0; i < 60 * 4; i++) {
      h.tick(1);
      worst = Math.max(worst, A.proximity.level);
    }
    off?.();
    A.desktop.freeMove = false;
    const px = A.logger.proximityAt();
    check('standing in the vehicle\'s path raises a danger with a time-to-collision', worst >= 3 && seen.some((e) => e.level >= 3 && e.actor === 'UTIL-V1'), `worst ${worst} · ${seen.map((e) => `${e.name}${e.ttc_s != null ? '@' + e.ttc_s + 's' : ''}`).join(' ')}`);
    check('the frame record carries the proximity reading', Array.isArray(px) && px.length === 4, JSON.stringify(px));
  }

  // The carry onto a ground-level zone under the thick-gloves augmentation:
  // the hand used to stop ~0.29 m short of a 0.288 m zone, failing ~1 run in
  // 3 on the seeds where it was drawn (7/20 measured). Four forced runs.
  {
    let fails = 0;
    for (let k = 0; k < 4; k++) {
      const r = await runAll({
        beforeStart: ({ id }) => {
          if (id !== 'f07_mine') throw new Error('skip');
        },
        onStarted: ({ id, harness: hh }) => {
          if (id === 'f07_mine') hh.T._setSnapAssist(0.72);
        },
      });
      if (!r.results.find((x) => x.id === 'f07_mine').ok) fails++;
    }
    check('f07 seats its flags even under the thick-gloves zone shrink', fails === 0, `${fails}/4 failed`);
  }

  // The presentation tour, fast-forwarded: every scene, its effects, and the
  // field put back as it was.
  {
    const before = { preset: T.weather.preset, date: T.clock.date, minute: T.clock.minute, layer: T.layer?.id ?? null, ew: T.ewLevel };
    const scenes = [];
    const off = A.logger.onEvent((name, d) => {
      if (name === 'demo_scene') scenes.push(d.id);
    });
    A.demo.start();
    let sawOut = false;
    let sawNear = 0;
    let sawSnow = false;
    for (let i = 0; i < 480 && A.demo.active; i++) {
      h.tick(1, 0.2);
      if (A.contact.out) sawOut = true;
      sawNear = Math.max(sawNear, A.proximity.level);
      if (T.weather.snowCover >= 0.35) sawSnow = true;
    }
    void off;
    const after = { preset: T.weather.preset, date: T.clock.date, minute: T.clock.minute, layer: T.layer?.id ?? null, ew: T.ewLevel };
    check('the demo tour plays every scene in order', !A.demo.active && A.demo.visited.length === 8 && scenes.join(',') === A.demo.visited.join(','), A.demo.visited.join(' > '));
    check('...its scenes do what they say: snow lies, the barrage cuts contact, the vehicle comes close', sawSnow && sawOut && sawNear >= 2, `snow ${sawSnow} · lost comms ${sawOut} · proximity level ${sawNear}`);
    check('...and the field is put back as it was', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
    // Let contact recover before the next checks.
    h.tick(60 * 12);
  }

  // The console link's payload, from the live scene (no bridge needed).
  {
    const { TwinLink } = await import('/src/net/TwinLink.js');
    const link = new TwinLink({ url: 'ws://127.0.0.1:1/none', terrain: T, engine: A.engine, actors: () => A.actors });
    link.poses(0.1);
    const robots = link.poses(0.1);
    const ids = Object.keys(robots);
    link.ws?.close?.();
    check('the console link reports the operator and every actor in gateway ENU', ids.length === 6 && ids.includes('WEBXR-OP') && ids.includes('UTIL-V1') && Object.values(robots).every((p) => [p.x, p.y, p.z, p.yaw, p.v, p.w].every(Number.isFinite) && Math.abs(p.x) <= 1455 && Math.abs(p.y) <= 1455), ids.join(' '));
  }

  /* ---- 2. the ground under the feet -------------------------------------- */
  h.goTo({ x: sx, z: sz });
  check('the rig stands on the ground at the spawn', near(E.rig.position.y, T.groundY(sx, sz), 0.01), `${E.rig.position.y.toFixed(2)} vs ${T.groundY(sx, sz).toFixed(2)}`);
  // walk up the relay hill: the rig must follow the ground, not the spawn's level
  const hill = { x: 560, z: 60 };
  h.goTo(hill);
  check('...and follows the hillside', near(E.rig.position.y, T.groundY(hill.x, hill.z), 0.01) && T.groundY(hill.x, hill.z) > T.groundY(sx, sz) + 1, `${E.rig.position.y.toFixed(2)} m`);
  h.goTo({ x: sx, z: sz });
  // Walking into the tent row west of the spawn with the keys held: the walk
  // must slide along the tents rather than stop at them.
  {
    // straight at the middle of the nearest tent (the spawn row itself is
    // the gap between two tents, which is why it is the spawn)
    const tent = T.meta.props.footprints[0];
    D.yaw = Math.atan2(-(tent.x - sx), -(tent.z - sz));
    D.keys.add('KeyW');
    h.tick(300);
    D.keys.delete('KeyW');
    h.tick(20);
    const d = Math.hypot(E.rig.position.x - sx, E.rig.position.z - sz);
    const toTent = Math.hypot(tent.x - sx, tent.z - sz);
    check('a walk into a tent slides along it instead of stopping', d > toTent - 3.2 && A.walk.test(E.rig.position.x, E.rig.position.z) && !(Math.hypot(E.rig.position.x - tent.x, E.rig.position.z - tent.z) < 2.2), `${d.toFixed(1)} m of ${toTent.toFixed(1)} m to the tent centre`);
    check('...and the eased walk has stopped after the key is released', D._vel.speed < 0.05, `${D._vel.speed.toFixed(3)} m/s`);
    h.goTo({ x: sx, z: sz });
    D._vel.reset();
  }
  // the teleport arc lands on the terrain, not on y = 0
  {
    const tp = A.teleport;
    const hand = { ray: { origin: new THREE.Vector3(sx, T.groundY(sx, sz) + 1.4, sz), dir: new THREE.Vector3(0, 0.35, -1).normalize() } };
    tp.aiming = true;
    tp._hand = hand;
    tp.update();
    check('the teleport arc lands on the ground', tp.disc.visible && near(tp.target.y, T.groundY(tp.target.x, tp.target.z), 0.05), `y ${tp.target.y.toFixed(2)} ground ${T.groundY(tp.target.x, tp.target.z).toFixed(2)}`);
    tp._hide();
    tp.aiming = false;
    // ...and an arc that meets a tent lands beside it, on open ground
    const tent = T.meta.props.footprints[0];
    // straight down onto the tent's near wall, half a metre inside it
    const lx = tent.x + Math.sin(tent.yaw) * (tent.d / 2 - 0.5);
    const lz = tent.z + Math.cos(tent.yaw) * (tent.d / 2 - 0.5);
    const from = new THREE.Vector3(lx, T.groundY(lx, lz) + 2.5, lz);
    const dir = new THREE.Vector3(0, -1, 0);
    tp.aiming = true;
    tp._hand = { ray: { origin: from, dir } };
    tp.update();
    const landedOpen = tp.disc.visible && tp.valid && A.walk.test(tp.target.x, tp.target.z);
    check('an arc onto a tent is moved to the nearest open ground', landedOpen, `valid ${tp.valid} at ${tp.target.x.toFixed(1)},${tp.target.z.toFixed(1)}`);
    tp._hide();
    tp.aiming = false;
  }
  // a dropped object comes to rest on the slope, not at the pad's height
  {
    const g = A.world.grabbables.find((x) => x.tag === 'haul_ammo');
    const x = hill.x;
    const z = hill.z;
    g.object.position.set(x, T.groundY(x, z) + 1.5, z);
    g._vy = 0;
    g._grounded = false;
    h.tick(120);
    check('a free object settles onto the terrain', near(g.object.position.y - g.restOffset, T.groundY(x, z), 0.03), `${(g.object.position.y - g.restOffset).toFixed(2)} vs ${T.groundY(x, z).toFixed(2)}`);
    g.reset();
  }

  /* ---- 3. every station, by the book --------------------------------------- */
  const profiles = ['baseline', 'visibility', 'storm', 'degraded', 'night', 'compound', 'baseline', 'visibility'];
  const all = await runAll({
    tier: 0,
    beforeStart: ({ index }) => {
      A.scenarioDirector.select(profiles[index]);
    },
    onStarted: ({ harness: runHarness }) => {
      runHarness.tick(4);
      if (A.scenarioDirector.state.incident) A.scenarioDirector.acknowledge('continue', A.tasks.time);
    },
  });
  for (const r of all.results) {
    check(
      `station ${String(r.bay).padStart(2, '0')} ${r.id}`,
      r.ok,
      r.ok ? `rank ${r.rank} · ${r.errors} err · ${r.frames} frames` : `stuck at ${r.step} ${r.err || ''}`.slice(0, 200),
    );
  }
  const logger = A.logger;
  const eps = logger.archive;
  check('eight episodes were filed', eps.length >= 8, `${eps.length}`);
  check('every episode carries an official mission row', eps.every((e) => e.mission?.officialId && e.controlMode === 'teleoperation_demonstration'));
  check('every episode records the mission plan and initial state', eps.every((e) => e.events.some((x) => x.e === 'mission_plan' && x.d?.initialState?.environment)));
  check('every episode carries a reproducible scenario plan and report', eps.every((e) => e.scenario?.id && e.scenarioReport?.status === 'review' && e.events.some((x) => x.e === 'scenario_plan')));
  check('the circuit covered multiple environmental baselines', new Set(eps.map((e) => e.environment?.preset)).size >= 5, [...new Set(eps.map((e) => e.environment?.preset))].join(' '));
  check('timed incidents were captured during active operations', ['whiteout', 'rainBurst', 'blackout'].every((id) => eps.some((e) => e.frames.some((f) => f.env?.event === id))), eps.flatMap((e) => e.frames.map((f) => f.env?.event).filter(Boolean)).filter((v, i, a) => a.indexOf(v) === i).join(' '));
  check('environment transitions are explicit episode events', eps.filter((e) => e.events.some((x) => x.e === 'environment_change')).length >= 3);
  const scenarioStates = new Set(eps.flatMap((e) => e.events.filter((x) => x.e === 'scenario_state').map((x) => x.d?.state)));
  check('the scenario lifecycle records detection through review', ['candidate', 'corroborated', 'acknowledged', 'responding', 'resolved', 'review'].every((s) => scenarioStates.has(s)), [...scenarioStates].join(' '));
  check('operator response latency is measured', eps.some((e) => e.scenarioReport?.incidents.some((i) => typeof i.ack_latency_s === 'number')));

  /* ---- 4. the packaging ------------------------------------------------------ */
  const shell = eps.find((e) => e.task === 'f05_shell');
  check('an episode carries its class and site in the header', !!shell && shell.taxonomy === 'M001' && shell.site === 'yangpyeong' && typeof shell.weather === 'string');
  check('...and a dataset card', !!shell?.card && shell.card.basic.code === '[군수-M001]' && shell.card.context.load_kg === 43, shell?.card?.basic.id);
  check('the card reads the terrain under the station', shell?.card?.context.terrain.kind === 'terrain' && typeof shell.card.context.terrain.slope_deg === 'number' && ['road', 'terrain', 'mud'].includes(shell.card.context.terrain.surface), JSON.stringify(shell?.card?.context.terrain));
  check('the card says what the weather was', shell?.card?.context.weather.id === shell?.environment?.id);
  check('the card measures environmental coverage', eps.every((e) => e.card?.context?.environment?.samples > 0) && eps.some((e) => e.card.context.environment.events.length));
  check('the card names the sensor rig', /데스크톱|Quest/.test(shell?.card?.sensors.platform || ''));
  const haul = eps.find((e) => e.task === 'f06_haul');
  const climb = haul?.events.find((e) => e.e === 'task_custom' && e.d?.name === 'haul');
  check('the climb was measured into the episode', !!climb && typeof climb.d.rise_m === 'number' && typeof climb.d.max_slope_deg === 'number', climb ? `+${climb.d.rise_m} m, ${climb.d.max_slope_deg}°` : 'no haul event');
  const patrol = eps.find((e) => e.task === 'f01_patrol');
  const gates = patrol?.events.filter((e) => e.e === 'task_custom' && e.d?.name === 'gate') || [];
  check('every gate logged slope and surface', gates.length === 4 && gates.every((g) => typeof g.d.slope_deg === 'number' && g.d.surface));
  const gFrames = haul?.frames.filter((f) => Array.isArray(f.g) && f.g.length === 3) || [];
  check('every frame carries the ground under the head', haul && gFrames.length === haul.frames.length && gFrames.some((f) => f.g[1] > 0), `${gFrames.length}/${haul?.frames.length}`);
  const mFrames = haul?.frames.filter((f) => Array.isArray(f.m) && f.m.length === 15 && f.m.slice(0, 4).every((c) => c >= 0 && c <= 2) && f.m[4] >= 0 && f.m[5] >= 0 && f.m[5] <= 4) || [];
  check('every frame carries mobility per platform and the relay link', haul && mFrames.length === haul.frames.length, `${mFrames.length}/${haul?.frames.length} · ${JSON.stringify(haul?.frames[0]?.m)}`);
  const enFrames = haul?.frames.filter((f) => Array.isArray(f.en) && f.en.length === 4 && f.en[1] > 0 && f.en[1] <= 1000) || [];
  const enGrows = enFrames.every((f, i) => !i || f.en[0] >= enFrames[i - 1].en[0]);
  check("every frame carries the robot's battery, and it only drains", haul && enFrames.length === haul.frames.length && enGrows && enFrames.at(-1).en[0] > enFrames[0].en[0], `${enFrames[0]?.en} -> ${enFrames.at(-1)?.en}`);
  const hauled = haul?.card?.context.energy;
  check('the haul card says what the climb cost the pack', !!hauled && hauled.wh > 0 && hauled.distance_m > 0 && hauled.soc_used_pct >= 0, JSON.stringify(hauled));
  const lzFrames = haul?.frames.filter((f) => Array.isArray(f.lz) && f.lz.length === 5 && f.lz[0] > 0 && f.lz[1] >= 0 && f.lz[1] <= 2 && f.lz[2] >= 0 && f.lz[2] <= 2) || [];
  check("every frame carries the robot's own position error", haul && lzFrames.length === haul.frames.length, `${lzFrames[0]?.lz} -> ${lzFrames.at(-1)?.lz}`);
  const loc = haul?.card?.context.localization;
  check('the card says how well the robot knew where it was', !!loc && loc.sigma_max_m > 0 && ['OK', 'WARN', 'ERROR'].includes(loc.grade_worst), JSON.stringify(loc));
  check('the card carries the mission routes from the motor pool', Object.values(shell?.card?.context.terrain.mission_routes?.routes || {}).filter(Boolean).length === 4, JSON.stringify(shell?.card?.context.terrain.mission_routes?.routes?.UGV ? { ...shell.card.context.terrain.mission_routes.routes.UGV, stops: undefined } : null));
  const pcFrames = haul?.frames.filter((f) => Array.isArray(f.tk) && Array.isArray(f.ps) && f.ps.length === 4 && f.tk.every((t) => t.length === 5)) || [];
  check("every frame carries the robot's tracks and its camera streams' state", haul && pcFrames.length === haul.frames.length, `${pcFrames.length}/${haul?.frames.length} · ps ${JSON.stringify(haul?.frames.at(-1)?.ps)}`);
  const dmFrames = haul?.frames.filter((f) => Array.isArray(f.dm) && f.dm.length === 4 && f.dm[0] <= f.dm[1]) || [];
  const iqFrames = haul?.frames.filter((f) => Array.isArray(f.iq) && f.iq.length === 5 && f.iq.slice(0, 3).every((n) => n >= 0)) || [];
  check('every frame carries the intervention queue counts and span load', haul && iqFrames.length === haul.frames.length, `${iqFrames.length}/${haul?.frames.length} · iq ${JSON.stringify(haul?.frames.at(-1)?.iq)}`);
  check('every frame carries the detection memory counts', haul && dmFrames.length === haul.frames.length, `${dmFrames.length}/${haul?.frames.length} · dm ${JSON.stringify(haul?.frames.at(-1)?.dm)}`);
  // 임무 후검토 over the session: the panel proposes, a person accepts and judges.
  {
    const P = A.panels.aarPanel;
    P.open?.();
    P.tab = 'proposals';
    P.render?.();
    const props = P._props || [];
    const first = props[0];
    if (first) P.onSelect(`accept:${first.key}`);
    const clip = A.panels.aarPanel.store.review.clips.find((c) => c.key === first?.key);
    if (clip) {
      P.onSelect(`outcome:${clip.id}`);
      P.onSelect(`useTask:${clip.id}`);
    }
    const after = A.panels.aarPanel.store.review.clips.find((c) => c.key === first?.key);
    check('the AAR panel proposes clips from the recording, and one is accepted and judged', props.length > 0 && !!after && after.outcome === 'SUCCESS' && !!after.action, `${props.length} proposals · ${after?.title} · ${after?.action}`);
    P.close?.();
  }
  const tev = haul?.card?.context.twin_events;
  check("the card files the run's events under the console's taxonomy", !!tev && tev.taxonomy_version === '1.0.0' && Array.isArray(tev.spans) && tev.spans.every((s) => s.code && s.capture.length === 2), JSON.stringify(tev?.by_code));
  check('the card carries the twin analysis', !!shell?.card?.context.terrain.analysis?.link && !!shell.card.context.terrain.analysis.place && !!shell.card.context.terrain.analysis.gnss?.fix, shell?.card?.context.terrain.analysis?.gnss?.fix);
  const radio = eps.find((e) => e.task === 'f03_radio');
  const comms = radio?.events.find((e) => e.e === 'task_custom' && e.d?.name === 'comms');
  check('the radio report records the link it keyed on', !!comms && typeof comms.d.relay_quality === 'number' && !!comms.d.relay_state, comms ? `${comms.d.relay_quality} ${comms.d.relay_state} · ${comms.d.relay_distance_m} m` : 'no comms event');
  const boundEv = eps.find((e) => e.task === 'f04_bounding')?.events.find((e) => e.e === 'task_custom' && e.d?.name === 'bound');
  check('the bounding report says whether the range OP could see the operator', !!boundEv && typeof boundEv.d.op_visible === 'boolean' && boundEv.d.op_distance_m > 0, boundEv ? JSON.stringify(boundEv.d) : 'no bound event');
  const sunFrames = eps.flatMap((e) => e.frames).filter((f) => typeof f.env?.sun_alt_deg === 'number' && f.env.lux > 0 && f.env.optical);
  check('every field frame carries the sun and the light it makes', sunFrames.length === eps.reduce((n, e) => n + e.frames.length, 0), `${sunFrames.length} frames · ${eps[0]?.frames[0]?.env?.clock} alt ${eps[0]?.frames[0]?.env?.sun_alt_deg}°`);
  const acFrames = eps.flatMap((e) => e.frames).filter((f) => Array.isArray(f.ac) && f.ac.length === 5 && f.ac.every((a) => a.length === 4));
  check('every field frame records where the moving actors were', acFrames.length === eps.reduce((n, e) => n + e.frames.length, 0) && eps.every((e) => e.actors?.length === 5), `${acFrames.length} frames · ${eps[0]?.actors?.map((a) => a.id).join(' ')}`);
  const lcFrames = eps.flatMap((e) => e.frames).filter((f) => Array.isArray(f.lc) && f.lc.length === 3);
  check('every field frame says whether its command could be delivered', lcFrames.length === eps.reduce((n, e) => n + e.frames.length, 0) && lcFrames.every((f) => f.lc[2] === 1), `${lcFrames.length} frames`);
  check('every episode arms a lost-comms contingency at the start', eps.every((e) => e.events.some((v) => v.e === 'contingency_armed' && v.d.action)), eps[0]?.events.find((v) => v.e === 'contingency_armed')?.d.ko);
  const envFrames = eps.flatMap((e) => e.frames).filter((f) => f.env?.visibility_m);
  check('every field frame carries synchronized conditions', envFrames.length === eps.reduce((n, e) => n + e.frames.length, 0), `${envFrames.length} frames`);
  // The safety envelope: zones on the ground, posture in every frame, edges in the stream.
  {
    const SF = A.safety;
    const drawn = A.engine.scene.getObjectByName('keepout_zones');
    check('the authored keep-out zones are painted on the field', !!SF && drawn?.children.filter((o) => o.userData.zone).length === 6 && SF.zones.filter((z) => z.active).length === 3);
    const fire = SF.zones.find((z) => z.id === 'live-fire');
    const seen = [];
    const off = A.logger.onEvent((name, d) => {
      if (name === 'safety') seen.push(d);
    });
    A.desktop.freeMove = true;
    A.desktop.teleport(fire.x, fire.z, fire.x + 5, fire.z);
    h.tick(10);
    const inside = A.logger.safetyAt();
    A.desktop.teleport(fire.x + fire.r + 6, fire.z, fire.x, fire.z);
    h.tick(10);
    off?.();
    A.desktop.freeMove = false;
    check('stepping into the live-fire lane is logged once in, once out, and the frame says unsafe', seen.some((e) => e.edge === 'RAISED' && e.code === 'KEEPOUT_BREACH' && e.zone === 'live-fire') && seen.some((e) => e.edge === 'CLEARED' && e.key === 'KEEPOUT_BREACH:live-fire') && inside[0] === 2 && inside[3] < 0, JSON.stringify(inside));
    conditionPanel.onSelect('safety:stop');
    h.tick(2);
    const stopped = A.logger.safetyAt()[0];
    conditionPanel.onSelect('safety:stop');
    h.tick(2);
    check('the panel stop latches the posture to STOPPED and releases it', stopped === 3 && A.logger.safetyAt()[0] !== 3 && SF.estop.count >= 1, `${stopped} -> ${A.logger.safetyAt()[0]}`);
  }
  // Intervention queue: an e-stop puts the operator's robot at the top, the panel releases it.
  {
    const seen = [];
    const off = A.logger.onEvent((name, d) => {
      if (name === 'intervention') seen.push(d);
    });
    if (A.safety.estop.engaged) A.safetyStop();
    h.tick(75);
    A.safetyStop();
    h.tick(75);
    const q = A.interventions();
    const top = q?.groups[0];
    check('an e-stop raises a critical safety stop that tops the queue', top?.unitId === 'OPERATOR' && top.flags[0].reason === 'SAFETY_STOP' && seen.some((e) => e.edge === 'RAISED' && e.reason === 'SAFETY_STOP') && A.logger.interventionAt()[0] >= 1, JSON.stringify(q?.groups.map((g) => [g.unitId, g.flags.map((f) => f.reason)])));
    const P = A.panels.interventionPanel;
    P.open?.();
    P.render?.();
    P.onSelect('act:OPERATOR');
    h.tick(75);
    P.close?.();
    off?.();
    check('the panel releases it and the flag clears', !A.safety.estop.engaged && seen.some((e) => e.edge === 'CLEARED' && e.reason === 'SAFETY_STOP') && !A.interventions().flags.some((f) => f.reason === 'SAFETY_STOP'), JSON.stringify(seen.map((e) => `${e.edge}:${e.unit}:${e.reason}`)));
    check('the queue watches both robots', A.panels.interventionPanel.get()?.units === 2, String(A.panels.interventionPanel.get()?.units));
  }
  // Detection memory: what the camera saw stays on the field after the tracker lets go.
  {
    const seen = [];
    const off = A.logger.onEvent((name, d) => {
      if (name === 'memory') seen.push(d);
    });
    A.desktop.freeMove = true;
    // The episodes above may already have seen every actor; a record is made
    // once and reinforced after, so what is checked is that this look landed.
    const sightingsOf = (id) => A.detectionMemory().records.find((r) => r.id === id)?.sightings ?? 0;
    let target = null;
    let had = 0;
    for (const a of A.actors.actors) {
      had = sightingsOf(a.id);
      A.desktop.teleport(a.x - 10, a.z - 10, a.x, a.z);
      h.tick(60);
      if (sightingsOf(a.id) > had) {
        target = a;
        break;
      }
    }
    const rec = target && A.detectionMemory().records.find((r) => r.id === target.id);
    const news = target ? seen.filter((e) => e.edge === 'NEW' && e.id === target.id).length : -1;
    check('an actor in view becomes a world-anchored memory record, logged NEW only the first time', !!rec && news === (had ? 0 : 1) && A.logger.memoryAt()[0] >= 1, rec ? `${rec.id} ${rec.className} ${rec.bestConfidence.toFixed(2)} @${rec.position.x.toFixed(0)},${rec.position.z.toFixed(0)} · sightings ${had} -> ${rec.sightings} · NEW ${news}` : 'no actor came into view');
    if (rec) {
      const sightings = rec.sightings;
      // Turn round: the track coasts and drops; the record must not grow from the coast.
      A.desktop.teleport(target.x - 10, target.z - 10, target.x - 60, target.z - 60);
      h.tick(60 * 6);
      const after = A.detectionMemory().records.find((r) => r.id === target.id);
      const tracked = A.perception().tracks.some((t) => t.id === target.id && t.state !== 'COASTING');
      const mark = A.engine.scene.getObjectByName('detection_memory')?.children.find((g) => g.userData.memory === target.id);
      check('out of sight the record is kept, not reinforced, and marked where it was seen', !!after && !tracked && after.sightings === sightings && !!mark, `sightings ${sightings} -> ${after?.sightings} · mark ${!!mark}`);
    }
    off?.();
    A.desktop.freeMove = false;
  }

  // A climb is slower than the flat: the same stick push covers less ground uphill.
  {
    const { slopeFactor } = await import('/src/core/DesktopControls.js');
    const up = slopeFactor(T.groundY.bind(T), 566, 18, 1, 0); // toward the relay hill
    const flat = slopeFactor(T.groundY.bind(T), 540, -50, 1, 0);
    check('walking uphill is slower than on the flat', up < flat && flat > 0.9 && up < 0.95, `up ${up.toFixed(2)} flat ${flat.toFixed(2)}`);
  }
  check('every episode was auto-cleaned', eps.every((e) => e.clean && typeof e.clean.keptFrac === 'number'));
  const campaignState = A.campaign.state;
  check('the operational campaign requires three records per condition cell', campaignState.policy.id === 'operational' && campaignState.matrix.target === 3 && campaignState.matrix.readyTasks === 0, `${campaignState.matrix.evidenceUnits}/${campaignState.matrix.targetUnits}`);
  const degradedRow = campaignState.matrix.rows.find((r) => r.taskId === 'f04_bounding');
  const incidentRow = campaignState.matrix.rows.find((r) => r.taskId === 'f03_radio');
  check('steady low visibility is separate from sudden incident evidence', degradedRow?.counts.degraded === 1 && degradedRow.counts.incident === 0 && incidentRow?.counts.incident === 1 && incidentRow.counts.degraded === 0);
  const assignment = A.campaign.assign('f01_patrol');
  check('the campaign planner arms the next field collection', assignment?.taskId === 'f01_patrol' && assignment.policyTarget === 3 && A.scenarioDirector.state.assignment?.taskId === 'f01_patrol', JSON.stringify(assignment));

  const reviewEp = eps.find((e) => e.scenarioReport?.incidents?.length && e.quality?.grade !== 'X');
  const reviewIncident = reviewEp?.scenarioReport?.incidents?.[0];
  A.incidentReviews.cycleValidity(reviewEp.id, reviewIncident.id);
  A.incidentReviews.cycleResponse(reviewEp.id, reviewIncident.id);
  const aar = A.incidentReviews.summary(eps);
  check('a human AAR decision is stored independently from scenario evidence', aar.reviewed === 1 && aar.valid === 1 && aar.effective === 1 && reviewEp.scenarioReport.incidents[0].review === undefined);
  const sessionCard = A.cards.session();
  check('the session card aggregates archive, campaign and AAR status', sessionCard.outcome.runs === eps.length && sessionCard.structure.episodes === eps.length && Object.keys(sessionCard.basic.byClass).length >= 5 && sessionCard.context.coverage.target_per_cell === 3 && sessionCard.context.incident_review.reviewed === 1, JSON.stringify(sessionCard.basic.byClass));
  const jsonl = logger.toJSONL();
  const head = JSON.parse(jsonl.split('\n')[0]);
  check('the export leads with the session card', head.t === 'dataset' && head.card?.kind === 'session');
  const metas = jsonl.split('\n').map((l) => JSON.parse(l)).filter((l) => l.t === 'meta');
  check('every exported episode carries its card and clean spans', metas.length > 0 && metas.every((m) => m.card?.kind === 'episode' && m.clean && m.taxonomy));
  check('the reviewed incident decision travels in the JSONL meta record', metas.find((m) => m.id === reviewEp.id)?.incident_review?.incidents?.[0]?.response === 'effective');

  /* ---- 5. the bounty board ----------------------------------------------------- */
  const Q = A.quests;
  Q.clear();
  check('bounties are posted for this map', Q.list.length >= 5 && Q.list.every((q) => q.here));
  // The bounty with the loosest grade floor: the autotest's hand teleports,
  // which the QC pass rightly marks down, and a bounty asking for B would
  // (rightly) refuse the run. What is under test is the matching.
  const QID = 'Q-L001-02';
  check('accepting a bounty takes', Q.accept(QID) && Q.get(QID).accepted);
  const bound = eps.find((e) => e.task === 'f04_bounding');
  check('the run qualifies on grade', ['A', 'B', 'C'].includes(bound?.quality?.grade), `grade ${bound?.quality?.grade} ${bound?.quality?.flags?.join(',')}`);
  const moved = Q.match(bound, { weather: T.weather.id });
  check('a qualifying run counts toward it', moved.length === 1 && moved[0].count === 1 && Q.get(QID).count === 1, JSON.stringify(moved.map((m) => [m.quest.id, m.count])));
  const wrong = Q.match(eps.find((e) => e.task === 'f05_shell'), { weather: T.weather.id });
  check('a run of another class does not', wrong.length === 0);
  const rejected = Q.match({ ...bound, id: bound.id + 'x', quality: { ...bound.quality, grade: 'X' } }, { weather: T.weather.id });
  check('a rejected run does not', rejected.length === 0);
  let last = null;
  const target = Q.get(QID).target;
  for (let i = 1; i < target; i++) last = Q.match({ ...bound, id: bound.id + i }, { weather: T.weather.id });
  check('meeting the target pays the reward', !!last?.[0]?.completed && Q.ledger.mileage === Q.get(QID).reward.mileage && Q.get(QID).done, `mileage ${Q.ledger.mileage}`);
  check('the board persists', JSON.parse(localStorage.getItem('aaf.quests') || '{}').rewards?.length === 1);
  Q.clear();

  const failed = results.filter((r) => !r.ok).length;
  console.log(`${TAG} done: ${results.length - failed}/${results.length} passed`);
  return { passed: results.length - failed, failed };
}

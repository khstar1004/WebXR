/**
 * Smoke test for the terrain package, in Node: the baked 양평 field loads, the
 * sampler agrees with the twin it was baked from, the pads level, the walk
 * mask reaches every bay from the spawn, and the guide legs solve.
 *
 *   node dev/terrain-smoke.mjs
 */
import { readFile, access } from 'node:fs/promises';
import { Heightfield, WalkMask } from '../src/world/Heightfield.js';
import { YANGPYEONG, TerrainSite, WEATHER, CONDITION_EVENTS, conditionSnapshot, solvePath } from '../src/world/Terrain.js';
import { tryMove, nearestWalkable, Smoother } from '../src/core/Locomotion.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};
const exists = (p) => access(p).then(() => true, () => false);
const view = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

const DIR = 'public/site/yangpyeong/';
const meta = JSON.parse(await readFile(DIR + 'terrain.json', 'utf8'));
const hb = await readFile(DIR + meta.heights.file);
const sb = await readFile(DIR + meta.surfaces.file);
const field = new Heightfield(meta, new Int16Array(view(hb)), new Uint8Array(view(sb)));

check("the package is the twin's 513² field", meta.grid === 513 && field.h.length === 513 * 513, `${meta.grid}²`);
check("bounds are the twin's metres", Math.abs(field.w - 193) < 1 && Math.abs(field.d - 193) < 1, `${field.w.toFixed(1)} x ${field.d.toFixed(1)} m`);
check('heights span the surveyed range', meta.bounds.minY > 7 && meta.bounds.maxY < 28, `${meta.bounds.minY}..${meta.bounds.maxY}`);
check('the road mask has cells', !!field.bits && meta.surfaces.roadCells > 5000, `${meta.surfaces.roadCells}`);

/* ---- authoritative live conditions ---------------------------------- */
{
  const live = new TerrainSite({}, YANGPYEONG);
  const changes = [];
  live.onConditionsChange = (snapshot, change) => changes.push({ snapshot, change });
  live.setConditions('rain', { source: 'smoke', reason: 'baseline' });
  const rain = conditionSnapshot(live.weather);
  check('a live preset is serializable', rain.preset === 'rain' && rain.rain > 0.7 && rain.wet === 1 && rain.visibility_m === 240);
  check('all operational presets declare visibility and light', Object.values(WEATHER).every((w) => w.visibility >= 6 && w.light >= 0 && w.light <= 1), Object.keys(WEATHER).join(' '));
  check('all bounded incidents have a duration and patch', Object.values(CONDITION_EVENTS).every((e) => e.duration > 0 && e.patch));
  live.triggerConditionEvent('whiteout', 0.01, 'smoke');
  check('whiteout reduces useful visibility and names the event', live.weather.visibility === 9 && live.conditionEvent?.id === 'whiteout');
  live.update(0.02, { x: 0, y: 0, z: 0 });
  check('a bounded incident restores the prior baseline', !live.conditionEvent && live.weather.preset === 'rain' && live.weather.visibility === 240);
  check('condition changes emit recordable transitions', changes.length === 3 && changes.every((c) => c.snapshot.visibility_m));
}

/* ---- the sampler against the source it was baked from ---------------- */
const twin = 'C:/Users/USER/Desktop/ufs-physical-ai-operations-repo/public/mapled-placements.json';
if (await exists(twin)) {
  const pl = JSON.parse(await readFile(twin, 'utf8'));
  let worst = 0;
  let n = 0;
  for (const p of pl.props) {
    if (typeof p.groundY !== 'number') continue;
    worst = Math.max(worst, Math.abs(field.groundY(p.position.x, p.position.z) - p.groundY));
    n++;
  }
  check('groundY agrees with the twin at every authored prop', worst < 0.12, `worst ${worst.toFixed(3)} m over ${n} props`);
} else {
  console.log('  skip  twin repo not present; sampler cross-check not run');
}
const r0 = meta.props.rocks[0];
check('a rock sits on the ground, not in it', Math.abs(field.groundY(r0.x, r0.z) - 8.85) < 0.3, field.groundY(r0.x, r0.z).toFixed(2));
const onRoad = meta.routes[0].points.filter(([x, z]) => field.surfaceAt(x, z) === 'road').length;
check('the patrol road is road', onRoad > meta.routes[0].points.length * 0.5, `${onRoad}/${meta.routes[0].points.length}`);
check('slope is sane', field.slope(500, 0) < 0.3 && field.slope(570, 80) > 0.05, `${(field.slope(500, 0) * 57.3).toFixed(1)}° / ${(field.slope(570, 80) * 57.3).toFixed(1)}°`);

/* ---- pads ----------------------------------------------------------------- */
const spec = YANGPYEONG;
const before = spec.stations.map((s) => field.slope(s.x, s.z));
const pads = spec.stations.map((s) => field.flatten(s.x, s.z, spec.padRadius, spec.padBlend));
const after = spec.stations.map((s) => Math.max(field.slope(s.x + 2, s.z), field.slope(s.x - 2, s.z), field.slope(s.x, s.z + 2), field.slope(s.x, s.z - 2)));
check('every station pad is level after flattening', after.every((a) => a < 0.01), after.map((a) => (a * 57.3).toFixed(2) + '°').join(' '));
check('...where the hill was not', before.some((b) => b > 0.02), `was up to ${(Math.max(...before) * 57.3).toFixed(1)}°`);
check('the pad height is the ground height', spec.stations.every((s, i) => Math.abs(field.groundY(s.x, s.z) - pads[i]) < 0.011));
const outside = spec.stations.every((s, i) => Math.abs(field.groundY(s.x + spec.padRadius + spec.padBlend + 1, s.z) - pads[i]) < 4);
check('the shoulder rejoins the hillside', outside);
field.flatten(spec.spawn[0], spec.spawn[1], 5.5, 3.5);

/* ---- walk mask -------------------------------------------------------------- */
const trunks = meta.scatter.rows.filter((r) => /^tree/.test(meta.scatter.models[r[0]].id)).map((r) => ({ x: r[1], z: r[2], r: 0.32 }));
const rects = meta.props.footprints.map((p) => ({ x: p.x, z: p.z, yaw: p.yaw, w: p.w, d: p.d }));
const t0 = performance.now();
const mask = new WalkMask(field, { cell: 0.5, maxSlope: 0.62, discs: trunks, rects, body: 0.3 });
for (const s of spec.stations) mask.openDisc(s.x, s.z, spec.padRadius - 0.4);
mask.floodFrom(spec.spawn[0], spec.spawn[1]);
const ms = performance.now() - t0;
check('the mask solves quickly', ms < 4000, `${ms.toFixed(0)} ms, ${mask.nx}x${mask.nz}`);
check('the spawn is walkable', mask.walkable(spec.spawn[0], spec.spawn[1]));
const stand = spec.stations.map((s) => ({ x: s.x + Math.sin(s.rot) * 1.25, z: s.z + Math.cos(s.rot) * 1.25 }));
check('every stand point is reachable from the spawn', stand.every((p) => mask.walkable(p.x, p.z)), stand.map((p) => (mask.walkable(p.x, p.z) ? 'o' : 'x')).join(''));
const tent = meta.props.footprints[0];
check('a tent footprint is blocked', !mask.walkable(tent.x, tent.z));
const tree = trunks[0];
check('a trunk is blocked', !mask.walkable(tree.x, tree.z));
check('most of the field is open', mask.openFrac > 0.4, `${(mask.openFrac * 100).toFixed(0)}%`);

/* ---- legs ---------------------------------------------------------------------- */
let from = { x: spec.spawn[0], z: spec.spawn[1] };
const legs = [];
const t1 = performance.now();
for (const to of stand) {
  legs.push(solvePath(mask, from, to));
  from = to;
}
check('every leg solves', legs.every((l) => l && l.length >= 2), legs.map((l) => (l ? l.length : 'x')).join(' '));
check('...in reasonable time', performance.now() - t1 < 6000, `${(performance.now() - t1).toFixed(0)} ms`);
check('legs stay on the mask', legs.every((l) => l && l.every(([x, z]) => mask.walkable(x, z))));
const total = legs.reduce((s, l) => s + (l ? l.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0) : 0), 0);
check('the tour is walkable in one visit', total < 700, `${total.toFixed(0)} m`);

/* ---- locomotion: getting past what is in the way --------------------- */
{
  const ok = (x, z) => mask.walkable(x, z);
  // a trunk right ahead of the spawn lane: walk into it at an angle
  const tr = trunks.find((t) => ok(t.x - 1.2, t.z + 0.15) && !ok(t.x - 0.3, t.z + 0.15) && ok(t.x + 1.2, t.z));
  check('there is a trunk with open ground either side to test against', !!tr);
  if (tr) {
    const sx = tr.x - 1.2;
    const sz = tr.z + 0.15;
    const m = tryMove(ok, sx, sz, 0.9, 0);
    check('a step straight into a trunk is deflected, not refused', m.moved && m.slid && ok(m.x, m.z), `${(m.x - sx).toFixed(2)},${(m.z - sz).toFixed(2)}`);
    const inside = nearestWalkable(ok, tr.x, tr.z, 3, 0.25);
    check('standing in a trunk finds open ground within a metre', !!inside && ok(inside.x, inside.z) && Math.hypot(inside.x - tr.x, inside.z - tr.z) < 1.0);
  }
  const tent = meta.props.footprints[0];
  const out = nearestWalkable(ok, tent.x, tent.z, 6, 0.25);
  check('standing in a tent finds the ground outside it', !!out && ok(out.x, out.z));
  check('open ground is left alone', nearestWalkable(ok, spec.spawn[0], spec.spawn[1]).x === spec.spawn[0]);
  const sm = new Smoother();
  let v = [0, 0];
  for (let i = 0; i < 6; i++) v = sm.update(1 / 60, 3, 0);
  const vAt100ms = v[0];
  for (let i = 0; i < 30; i++) v = sm.update(1 / 60, 3, 0);
  const vAt600ms = v[0];
  for (let i = 0; i < 12; i++) v = sm.update(1 / 60, 0, 0);
  check('the walk eases in over about a tenth of a second', vAt100ms > 1.5 && vAt100ms < 2.9 && vAt600ms > 2.95, `${vAt100ms.toFixed(2)} -> ${vAt600ms.toFixed(2)} m/s`);
  check('...and stops within a stride of letting go', Math.abs(v[0]) < 0.15, `${v[0].toFixed(3)} m/s after 0.2 s`);
}

/* ---- what the bake carries beyond the ground ------------------------ */
{
  const route = meta.routes[0];
  let worst = 0;
  for (const [x, z, e] of route.points) worst = Math.max(worst, Math.abs(field.groundY(x, z) - e));
  check('the patrol route keeps every twin point with its elevation', route.points.length === 340 && route.points.every((p) => p.length === 3), `${route.points.length} points`);
  check("the route's elevations sit on the heightfield", worst < 0.2, `worst ${worst.toFixed(3)} m`);
  check("the artist's tree objects and the range marker are baked", meta.props.trunks?.length === 22 && meta.props.marker?.r > 0, `${meta.props.trunks?.length} trunks`);
}

/* ---- the twin's analysis on the same ground -------------------------- */
{
  const { FieldAnalysis, PLATFORM_IDS, mobilityAt, lineOfSight, linkQuality, knifeEdgeDb, foliageLossDb } = await import('../src/world/FieldAnalysis.js');
  const fa = new FieldAnalysis(field, meta);
  check('the canopy raster holds every planted broadleaf', fa.canopy.stands === meta.scatter.rows.filter((r) => meta.scatter.models[r[0]].kind === 'broadleaf').length, `${fa.canopy.stands} stands`);
  check('site works become named places with the relay among them', fa.places.length === meta.siteWorks.length && !!fa.relay, fa.places.map((p) => p.id).join(' '));

  // The physics, against numbers the references state.
  check('knife edge at grazing costs 6 dB (ITU-R P.526)', Math.abs(knifeEdgeDb(0) - 6.0) < 0.1, knifeEdgeDb(0).toFixed(2));
  check('well clear of the first Fresnel zone costs nothing', knifeEdgeDb(-1) === 0);
  check('foliage loss saturates rather than growing without bound (P.833)', foliageLossDb(20) > 6 && foliageLossDb(20) < 8 && foliageLossDb(1000) <= 18.0001, `${foliageLossDb(20).toFixed(1)} dB at 20 m`);
  const flat = { cell: 0.5, groundY: () => 0 };
  check('level road is GO at full speed for every platform', PLATFORM_IDS.every((id) => {
    const m = mobilityAt(flat, 0, 0, id, 'road', 0, 0);
    return m.cls === 'GO' && m.ratio === 1;
  }));
  check('a grade past the router limit is NO-GO by GRADE', mobilityAt(flat, 0, 0, 'UGV', 'road', 0.9, 0).limit === 'GRADE');
  check('road at exactly the gradeability lands on the NO-GO edge', Math.abs(mobilityAt(flat, 0, 0, 'UGV', 'road', 0.8199, 0).ratio - 0.1) < 0.005);
  check('mud is slower than soil on the same grade', mobilityAt(flat, 0, 0, 'UGV', 'mud', 0.05, 0).speedMps < mobilityAt(flat, 0, 0, 'UGV', 'terrain', 0.05, 0).speedMps);

  // ...and on the field.
  const dry = Object.fromEntries(PLATFORM_IDS.map((id) => [id, fa.mobilityMap(id, 'dry')]));
  check('walkers have more GO ground than wheels', dry.HUMANOID.go > dry.UGV.go && dry.QUADRUPED.go > dry.UGV.go, PLATFORM_IDS.map((id) => `${id} ${(dry[id].go * 100).toFixed(0)}%`).join(' '));
  const wet = new FieldAnalysis(field, meta, { surfaceAt: (x, z) => (field.surfaceAt(x, z) === 'road' ? 'road' : 'mud') }).mobilityMap('UGV', 'wet');
  check('rain turns ground NO-GO for a wheeled UGV', wet.noGo > dry.UGV.noGo + 0.05, `${(dry.UGV.noGo * 100).toFixed(1)}% -> ${(wet.noGo * 100).toFixed(1)}%`);
  const roadPts = meta.routes[0].points.filter(([x, z]) => field.surfaceAt(x, z) === 'road');
  const roadGo = roadPts.filter(([x, z]) => fa.mobilityAt(x, z, 'QUADRUPED').cls !== 'NO_GO').length;
  check("the twin's Go2 patrol road is passable for a quadruped", roadGo === roadPts.length, `${roadGo}/${roadPts.length}`);

  // Footprint traversability: slope, step and roughness as separate filters.
  const { traversabilityAt, traversabilityAlong, gradeAt, roughnessAt } = await import('../src/world/FieldAnalysis.js');
  const ramp = { cell: 0.38, groundY: (x) => 0.3 * x };
  const onRamp = traversabilityAt(ramp, 3, 2, 'UGV');
  check('a smooth ramp is slope, not step or roughness', onRamp.limiting === 'slope' && onRamp.stepM < 1e-6 && onRamp.roughnessM < 1e-3 && Math.abs(onRamp.slope - 0.3) < 1e-3);
  const curb = (h) => ({ cell: 0.38, groundY: (x) => h * Math.min(1, Math.max(0, x / 0.38)) });
  const read = [-0.3, 0, 0.25].map((x) => traversabilityAt(curb(0.3), x, 0, 'QUADRUPED').stepM);
  check('a break the grid smears over a cell still reads its height', read.every((s) => Math.abs(s - 0.3) < 0.02), read.map((s) => s.toFixed(3)).join(' '));
  const kerb = curb(0.22);
  const byGrade = mobilityAt(kerb, 0, 0, 'UGV', 'road', gradeAt(kerb, 0, 0), roughnessAt(kerb, 0, 0));
  const byStep = Object.fromEntries(PLATFORM_IDS.map((id) => [id, mobilityAt(kerb, 0, 0, id, 'road', gradeAt(kerb, 0, 0), roughnessAt(kerb, 0, 0), traversabilityAt(kerb, 0, 0, id))]));
  check('a 22 cm kerb stops the wheeled UGV by STEP where the grade alone let it pass', byGrade.cls !== 'NO_GO' && byStep.UGV.cls === 'NO_GO' && byStep.UGV.limit === 'STEP', `${byGrade.cls} -> ${byStep.UGV.cls} ${byStep.UGV.limit}`);
  check('...and legs and tracks climb it', ['HUMANOID', 'QUADRUPED', 'TRACKED'].every((id) => byStep[id].cls !== 'NO_GO'), PLATFORM_IDS.map((id) => `${id} ${byStep[id].cls}`).join(' '));
  const leg = traversabilityAlong(kerb, { x: -3, z: 0 }, { x: 3, z: 0 }, 'UGV', 25);
  check('a leg over the kerb is limited by the step, at the kerb', leg.limiting === 'step' && leg.minIndex < 0.34 && Math.abs(leg.worstAt - 0.5) < 0.1 && leg.meanIndex > 0.8, `min ${leg.minIndex.toFixed(2)} at ${leg.worstAt.toFixed(2)}, mean ${leg.meanIndex.toFixed(2)}`);

  // On the field: the breaks in the west road decks are what grade missed.
  const tUgv = fa.traversabilityMap('UGV');
  let missed = 0;
  for (let i = 0; i < tUgv.index.length; i++) {
    if (!(tUgv.blocked[i] & 1)) continue;
    const x = field.bounds.minX + (i % tUgv.nx) * tUgv.cell;
    const z = field.bounds.minZ + Math.floor(i / tUgv.nx) * tUgv.cell;
    if (gradeAt(field, x, z) < 0.82) missed++;
  }
  check('the field has steps a wheeled UGV cannot take that the grade test passed', missed > 20 && tUgv.stepBlocked < 0.01, `${missed} cells, ${(tUgv.stepBlocked * 100).toFixed(2)}% of the field`);
  check('the UGV is the platform the steps stop most', PLATFORM_IDS.every((id) => fa.traversabilityMap(id).stepBlocked <= tUgv.stepBlocked), PLATFORM_IDS.map((id) => `${id} ${(fa.traversabilityMap(id).stepBlocked * 100).toFixed(2)}%`).join(' '));
  const pads = spec.stations.map((s) => Math.min(...fa.traversabilityIndicesAt(s.x, s.z)));
  check('every station is good footing for every platform', pads.every((v) => v >= 75), pads.join(' '));

  const near = fa.linkToRelay(fa.relay.x - 20, fa.relay.z - 5);
  const far = fa.linkToRelay(spec.stations[0].x, spec.stations[0].z);
  check('the radio is stronger near the relay than across the field', near.quality > far.quality, `${near.quality} vs ${far.quality} at ${Math.round(far.distanceM)} m`);
  check('a path through the wood is charged for the wood', spec.stations.some((s) => fa.linkToRelay(s.x, s.z).foliageM > 10));
  // A wall the height of the ridge between two points must block them.
  const ridge = { cell: 0.5, groundY: (x) => (Math.abs(x - 50) < 2 ? 12 : 0) };
  const los = lineOfSight(ridge, { x: 0, z: 0 }, 1.5, { x: 100, z: 0 }, 1.5);
  check('terrain above the sightline blocks and costs diffraction', los.blocked && los.diffractionDb > 20 && linkQuality(los) < linkQuality(lineOfSight(flat, { x: 0, z: 0 }, 1.5, { x: 100, z: 0 }, 1.5)), `${los.diffractionDb.toFixed(1)} dB`);

  // Observation from the range OP: somewhere on the field is in dead ground,
  // and crouching never makes a head easier to see.
  check('the range marker is the observation post', !!fa.observer && fa.observer.id === 'OP-RANGE');
  let seenStand = 0;
  let seenLow = 0;
  let worseLow = 0;
  let pts = 0;
  for (let z = meta.bounds.minZ + 6; z < meta.bounds.maxZ - 6; z += 12) {
    for (let x = meta.bounds.minX + 6; x < meta.bounds.maxX - 6; x += 12) {
      const hi = fa.exposure(x, z, 1.7);
      const lo = fa.exposure(x, z, 0.6);
      seenStand += hi.visible ? 1 : 0;
      seenLow += lo.visible ? 1 : 0;
      if (lo.visible && !hi.visible) worseLow++;
      pts++;
    }
  }
  check('the OP sees part of the field and not all of it', seenStand > 0 && seenStand < pts, `${seenStand}/${pts} standing`);
  check('crouching never makes a head easier to see', seenLow <= seenStand && worseLow === 0, `${seenLow} vs ${seenStand} (crouch seen where standing hidden: ${worseLow})`);
  const cov = fa.coverageMap(4);
  check('relay coverage is computed over the whole field', Math.abs(cov.direct + cov.degraded + cov.blocked - 1) < 1e-6 && cov.direct > 0, `direct ${(cov.direct * 100).toFixed(0)}% degraded ${(cov.degraded * 100).toFixed(0)}% blocked ${(cov.blocked * 100).toFixed(0)}%`);

  // The site wiring: what a frame records, and that the weather reaches it.
  const live = new TerrainSite({}, YANGPYEONG);
  live.field = field;
  live.meta = meta;
  live._buildAnalysis();
  const [bx, bz] = [spec.stations[0].x, spec.stations[0].z];

  // The guide legs costed in the twin's route time, and the OP's viewshed.
  const routed = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  routed.field = field;
  routed.meta = meta;
  routed._prepareGround();
  routed._buildMask();
  routed._buildAnalysis();
  routed._solveLegs();
  const legLen = routed.spec.legs.map((l) => (l ? l.reduce((d, p, i) => (i ? d + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0) : NaN));
  const pace = routed.spec.legEta.map((t, i) => legLen[i] / t);
  check('every guide leg solves on time cost with an ETA', routed.spec.legs.every(Boolean) && pace.every((v) => v > 0.6 && v <= 1.8001), routed.spec.legEta.map((t, i) => `${legLen[i].toFixed(0)}m/${t}s`).join(' '));
  check('the costed legs stay on the walk mask', routed.spec.legs.every((l) => l.every(([x, z]) => routed.mask.walkable(x, z))));
  const whPerS = routed.spec.legWh.map((w, i) => w / routed.spec.legEta[i]);
  check('every guide leg carries what it costs the humanoid pack', routed.spec.legWh.every((w) => w > 0) && whPerS.every((r) => r > 0.2 && r < 0.4), routed.spec.legWh.map((w) => `${w} Wh`).join(' '));
  const vs = fa.viewshedMap(4, 1.7);
  check('the OP viewshed covers part of the field', vs.seenFrac > 0.02 && vs.seenFrac < 0.9, `${(vs.seenFrac * 100).toFixed(0)}% of the field seen`);
  const m0 = live.fieldAt(bx, bz);
  const np = PLATFORM_IDS.length;
  check('a frame carries a class per platform, the relay link and the GNSS fix', m0.length === 2 * np + 7 && m0.slice(np + 7).every((t) => t >= 0 && t <= 100) && m0.slice(0, np).every((c) => c >= 0 && c <= 2) && m0[np] >= 0 && m0[np] <= 100 && m0[np + 1] >= 0 && m0[np + 1] <= 4, JSON.stringify(m0));
  const a0 = live.analysisAt(bx, bz);
  check('the card reading names the place and the link', !!a0.place?.ko && !!a0.link?.ko && Object.keys(a0.mobility).length === PLATFORM_IDS.length, `${a0.place.ko} · ${a0.link.ko} ${a0.link.quality}`);
  let worse = 0;
  let n = 0;
  for (let z = meta.bounds.minZ + 5; z < meta.bounds.maxZ - 5; z += 9) {
    for (let x = meta.bounds.minX + 5; x < meta.bounds.maxX - 5; x += 9) {
      const d = live.fieldAt(x, z)[2];
      live.setConditions('rain', { emit: false });
      const w = live.fieldAt(x, z)[2];
      live.setConditions('clear', { emit: false });
      if (w > d) worse++;
      n++;
    }
  }
  check('the recorded UGV class worsens when the field is soaked', worse > n * 0.1, `${worse}/${n} sample points`);
}

/* ---- GNSS over the field (the twin's model) ------------------------------ */
{
  const G = await import('../src/world/Gnss.js');
  const { YANGPYEONG_SITE } = await import('../src/world/Sun.js');
  const { FieldAnalysis } = await import('../src/world/FieldAnalysis.js');
  // Geometry: one overhead and three spread low is the textbook good case;
  // four bunched in one quarter of the sky is the textbook bad one.
  const good = G.computeDop([{ azimuthDeg: 0, elevationDeg: 90 }, { azimuthDeg: 0, elevationDeg: 20 }, { azimuthDeg: 120, elevationDeg: 20 }, { azimuthDeg: 240, elevationDeg: 20 }]);
  const bad = G.computeDop([{ azimuthDeg: 10, elevationDeg: 30 }, { azimuthDeg: 20, elevationDeg: 35 }, { azimuthDeg: 30, elevationDeg: 40 }, { azimuthDeg: 15, elevationDeg: 50 }]);
  check('spread satellites give a low DOP, bunched ones a high one', good.hdop < 2 && bad.hdop > 10 * good.hdop, `${good.hdop.toFixed(2)} vs ${bad.hdop.toFixed(1)}`);
  check('three satellites cannot fix four unknowns', G.computeDop(G.constellationAt(0, 37.5, 127.5).slice(0, 3)).degenerate);
  const sky = G.constellationAt(1e6, YANGPYEONG_SITE.latitude, YANGPYEONG_SITE.longitude);
  check('the constellation is 24 satellites, some above the mask', sky.length === 24 && sky.filter((v) => v.elevationDeg >= 10).length >= 4);
  const crown = G.canopyProfile([{ x: 10, z: 0, h: 9, r: 3 }], 0, 0);
  check('a crown masks only up to the elevation it reaches', G.canopyOpacity(crown, 90, 10) > 0.7 && G.canopyOpacity(crown, 90, 60) === 0 && G.canopyOpacity(crown, 270, 10) === 0);

  const fa = new FieldAnalysis(field, meta);
  const epoch = Date.UTC(2026, 9, 1, 1, 30) / 1000;
  const open = spec.stations.map((s) => fa.gnssAt(s.x, s.z, epoch, YANGPYEONG_SITE));
  check('every bay in its clearing gets a position fix', open.every((g) => g.code >= 2), open.map((g) => `${g.fix}/${g.used}`).join(' '));
  const tr = fa.crowns[400];
  const under = fa.gnssAt(tr.x + 0.4, tr.z + 0.4, epoch, YANGPYEONG_SITE);
  check('under a crown the fix is lost to the canopy', under.code < 2 && under.canopy_blocked > 0, `${under.fix} · ${under.canopy_blocked} canopy-blocked`);
  check("the twin's authored trees count as crowns", fa.crowns.length === fa.canopy.stands + 13, `${fa.crowns.length} crowns`);
}

/* ---- the sun over 양평 ---------------------------------------------------- */
{
  const S = await import('../src/world/Sun.js');
  const site = S.YANGPYEONG_SITE;
  const june = S.dayOfYear(2026, 6, 21);
  const dec = S.dayOfYear(2026, 12, 21);
  const noonJ = S.solarPosition(site, june, S.solarNoonMinute(site, june));
  const noonD = S.solarPosition(site, dec, S.solarNoonMinute(site, dec));
  // 90 - latitude +/- 23.44 is the textbook meridian altitude at the solstices.
  check('solstice noon altitude matches 90 - lat + 23.44', Math.abs(noonJ.altitudeDeg - (90 - site.latitude + 23.44)) < 0.3, `${noonJ.altitudeDeg.toFixed(2)}°`);
  check('...and 90 - lat - 23.44 in December', Math.abs(noonD.altitudeDeg - (90 - site.latitude - 23.44)) < 0.3, `${noonD.altitudeDeg.toFixed(2)}°`);
  check('the noon sun is due south', Math.abs(noonJ.azimuthDeg - 180) < 1.5 && noonJ.direction[2] > 0.2, `az ${noonJ.azimuthDeg.toFixed(1)}`);
  // Korea runs ~30 minutes ahead of its sun: solar noon at 127.5 E is ~12:30 KST.
  const sn = S.solarNoonMinute(site, S.dayOfYear(2026, 4, 15));
  check('solar noon at 127.5° E falls near 12:30 KST', sn > 12 * 60 + 20 && sn < 12 * 60 + 35, S.formatClock(sn));
  const morning = S.solarPosition(site, june, 7 * 60);
  check('a June morning sun is in the east', morning.azimuthDeg > 60 && morning.azimuthDeg < 100 && morning.direction[0] > 0.5, `az ${morning.azimuthDeg.toFixed(0)}`);
  check('clear noon is ~100 klx, civil twilight a few lux', S.illuminanceLux(noonJ.altitudeDeg, 0) > 9e4 && Math.abs(S.illuminanceLux(-6, 0) - 3.4) < 0.01);
  check('EO verdict is GO at noon and NO-GO at night', S.opticalImpact(9e4, 420).verdict === 'GO' && S.opticalImpact(0.01, 420).verdict === 'NO_GO');
  const q = new URLSearchParams('date=2026-12-21&time=16:40');
  const c = S.fieldClock(q, Date.now());
  check('the URL sets the field clock', c.date === '2026-12-21' && c.minute === 1000 && c.source === 'query');

  const live = new TerrainSite({}, YANGPYEONG);
  live.setConditions('clear', { emit: false });
  live.setClock({ date: '2026-06-21', minute: 12 * 60 + 30 }, { emit: false });
  const hi = live.lighting.sun;
  live.setClock({ date: '2026-12-21', minute: 16 * 60 + 50 }, { emit: false });
  const lo = live.lighting.sun;
  check('a low winter sun is weaker and lower than a summer noon', lo.intensity < hi.intensity && lo.dir[1] < hi.dir[1], `${hi.intensity.toFixed(2)} -> ${lo.intensity.toFixed(2)}`);
  check('the key light never comes from under the ground', lo.dir[1] > 0.1);
  live.setClock({ minute: 23 * 60 }, { emit: false });
  check('a daytime preset at midnight goes dark', live.lighting.sun.intensity < hi.intensity * 0.3 && live.sunSnapshot().daylight === 'night', `${live.lighting.sun.intensity.toFixed(2)}`);
  const snap = live.sunSnapshot();
  check('the sun is recordable', typeof snap.sun_alt_deg === 'number' && typeof snap.lux === 'number' && snap.clock === '23:00' && !!snap.optical, JSON.stringify(snap));
}

/* ---- the season on the wood --------------------------------------------- */
{
  const S = await import('../src/world/Sun.js');
  const { FieldAnalysis } = await import('../src/world/FieldAnalysis.js');
  const jan = S.dayOfYear(2026, 1, 15);
  const jul = S.dayOfYear(2026, 7, 15);
  const oct = S.dayOfYear(2026, 10, 25);
  check('a broadleaf wood is bare in January and in full leaf in July', S.foliageDensityAt(jan) === 0.34 && S.foliageDensityAt(jul) === 1, `${S.foliageDensityAt(jan)} / ${S.foliageDensityAt(jul)}`);
  check('late October is turning, not bare', S.foliageDensityAt(oct) > 0.5 && S.foliageDensityAt(oct) < 1 && S.seasonAt(oct).id === 'autumn', S.foliageDensityAt(oct).toFixed(2));
  check('an August noon is hotter than a January dawn at 양평', S.temperatureAt(S.dayOfYear(2026, 8, 1), 70, 0.1) > 28 && S.temperatureAt(jan, -5, 0.1) < -5, `${S.temperatureAt(S.dayOfYear(2026, 8, 1), 70, 0.1).toFixed(1)} / ${S.temperatureAt(jan, -5, 0.1).toFixed(1)} C`);

  const fa = new FieldAnalysis(field, meta);
  // The bay whose link to the relay crosses the most wood.
  const wooded = spec.stations.map((st) => ({ st, l: fa.linkToRelay(st.x, st.z) })).sort((a, b) => b.l.foliageM - a.l.foliageM)[0];
  const summer = wooded.l.quality;
  fa.setFoliage(S.foliageDensityAt(jan));
  const winter = fa.linkToRelay(wooded.st.x, wooded.st.z).quality;
  check('the bare winter wood costs the radio less than the wood in leaf', winter > summer, `${summer} -> ${winter} through ${wooded.l.foliageM.toFixed(0)} m of crowns`);
  const epoch = Date.UTC(2026, 0, 15, 3) / 1000;
  const tr = fa.crowns[400];
  fa.setFoliage(1);
  const leafy = fa.gnssAt(tr.x + 3, tr.z + 3, epoch, S.YANGPYEONG_SITE);
  fa.setFoliage(0.34);
  const bare = fa.gnssAt(tr.x + 3, tr.z + 3, epoch, S.YANGPYEONG_SITE);
  check('a bare canopy hides fewer satellites', bare.canopy_blocked <= leafy.canopy_blocked && bare.used >= leafy.used, `${leafy.used}/${leafy.canopy_blocked} -> ${bare.used}/${bare.canopy_blocked} used/canopy-blocked`);

  const live = new TerrainSite({}, YANGPYEONG);
  live.field = field;
  live.meta = meta;
  live._buildAnalysis();
  live.setClock({ date: '2026-01-15', minute: 630 }, { emit: false });
  const snap = live.sunSnapshot();
  check('the clock sets the season on the analysis and the record', live.analysis.foliage === 0.34 && snap.season === 'winter' && snap.leaf_on === 0.34 && typeof snap.temperature_c === 'number', JSON.stringify({ season: snap.season, leaf_on: snap.leaf_on, t: snap.temperature_c }));
}

/* ---- the EW drill (the twin's ew-environment) ---------------------------- */
{
  const E = await import('../src/world/Ew.js');
  const flat = { cell: 0.5, groundY: () => 0, inside: () => true };
  const one = E.noiseFloorAt(flat, 0, 0, [{ id: 'a', label: 'a', x: 60, z: 0, heightM: 1.5, erpDbm: 0, active: true }]);
  const two = E.noiseFloorAt(flat, 0, 0, [
    { id: 'a', label: 'a', x: 60, z: 0, heightM: 1.5, erpDbm: 0, active: true },
    { id: 'b', label: 'b', x: -60, z: 0, heightM: 1.5, erpDbm: 0, active: true },
  ]);
  const jamOnly = (r) => 10 * Math.log10(10 ** (r.noiseDbm / 10) - 10 ** (E.EW_POLICY.baselineNoiseDbm / 10));
  check('two equal emitters sum as power: +3 dB, not double the dB', Math.abs(jamOnly(two) - jamOnly(one) - 3.01) < 0.05, `${(jamOnly(two) - jamOnly(one)).toFixed(2)} dB`);
  const ridge = { cell: 0.5, groundY: (x) => (Math.abs(x - 30) < 2 ? 10 : 0), inside: () => true };
  const behind = E.noiseFloorAt(ridge, 0, 0, [{ id: 'a', label: 'a', x: 60, z: 0, heightM: 1.5, erpDbm: 0, active: true }]);
  check('a ridge between the jammer and the receiver shields it', behind.riseDb < one.riseDb && behind.contributors[0].shadowed, `${one.riseDb.toFixed(1)} -> ${behind.riseDb.toFixed(1)} dB rise`);
  const v = E.classifyDegradation(90, 90, { riseDb: 8, contributors: [{ label: 'x' }] });
  check('a raised floor on a good path is jamming, and costs a dB of margin per dB', v.cause === 'JAMMED' && v.effective === 70, `${v.cause} ${v.effective}`);
  check('a poor path with a quiet floor is terrain', E.classifyDegradation(30, 30, { riseDb: 0, contributors: [] }).cause === 'TERRAIN_MASK');
  // The twin's threshold is 10 dB of shortfall: 25 points on the 40 dB scale.
  check('a path the radio does not hear is the equipment', E.classifyDegradation(90, 60, { riseDb: 0, contributors: [] }).cause === 'EQUIPMENT_FAULT' && E.classifyDegradation(90, 70, { riseDb: 0, contributors: [] }).cause === 'NOMINAL');

  const { PLATFORM_IDS: P_IDS } = await import('../src/world/FieldAnalysis.js');
  const np = P_IDS.length;
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const b3 = live.spec.stations[2];
  check('with the drill off there is no EW reading', live.ewAt(b3.x, b3.z) === null && live.fieldAt(b3.x, b3.z)[np + 5] === -1);
  const events = [];
  live.onEwChange = (s) => events.push(s);
  live.setJammer(true);
  const e = live.ewAt(b3.x, b3.z);
  check('the drill jams bay 03 and says it is jamming, not terrain', e?.cause === 'JAMMED' && e.noiseRiseDb >= 3 && e.effective < live.analysis.linkToRelay(b3.x, b3.z).quality, `+${e?.noiseRiseDb.toFixed(1)} dB, effective ${e?.effective}`);
  const shelter = live.defiladeFrom(b3.x, b3.z);
  const quiet = shelter && E.noiseFloorAt(field, shelter.x, shelter.z, live.ew.jammers).riseDb < 3;
  check('electronic defilade is quiet, walkable and still reaches the relay', !!shelter && quiet && live.mask.walkable(shelter.x, shelter.z) && shelter.link >= 45, shelter ? `${shelter.ko}, link ${shelter.link}` : 'none');
  const m = live.fieldAt(b3.x, b3.z);
  check('a frame records the noise rise, the cause and the effective link', m.length === 2 * np + 7 && m[np + 5] === 2 && m[np + 4] > 30, JSON.stringify(m.slice(np + 4)));
  live.setJammer(false);
  check('switching the drill is recorded both ways', events.length === 2 && events[0].active && !events[1].active && live.ewAt(b3.x, b3.z) === null);
}

/* ---- lost comms (the twin's lost-comms) ----------------------------------- */
{
  const L = await import('../src/world/LostComms.js');
  const run = (m, from, to, link, at = { x: 0, z: 0 }) => {
    const ev = [];
    for (let t = from; t <= to; t += 500) ev.push(...m.step(t, { linkQuality: link, position: at }));
    return ev;
  };
  const m = new L.ContactMonitor();
  run(m, 0, 2000, 90, { x: 10, z: 20 });
  const armed = m.arm(2000, { position: { x: 10, z: 20 } });
  check('a contingency is armed while the robot can hear it', armed?.action === 'RETURN_TO_CONTACT' && m.state === 'IN_CONTACT');
  check('one bad sweep does not send the robot autonomous', run(m, 2500, 6000, 20).length === 0 && m.state === 'DEGRADED');
  run(m, 6500, 7000, 90, { x: 10, z: 20 });
  const lost = run(m, 7500, 14000, 20);
  check('six seconds of lost link does, and the armed plan runs', lost.length === 1 && lost[0].kind === 'AUTONOMOUS' && m.out && m.codes[1] === L.ACTIONS.indexOf('RETURN_TO_CONTACT') && m.lastContact.x === 10, lost[0]?.detail);
  check('a brief recovery does not bring it back', run(m, 14500, 20000, 90).length === 0 && m.out);
  const back = run(m, 20500, 26000, 90);
  check('ten seconds of good link does', back.some((e) => e.kind === 'RESTORED') && !m.out, back.at(-1)?.detail);
  const bare = new L.ContactMonitor();
  const unc = run(bare, 0, 8000, 10);
  check('out of contact with nothing armed is UNCOMMANDED', unc[0]?.kind === 'UNCOMMANDED' && bare.state === 'UNCOMMANDED' && bare.arm(9000) === null);
  const long = new L.ContactMonitor();
  run(long, 0, 1000, 90);
  long.arm(1000, { position: { x: 0, z: 0 } });
  run(long, 1500, 8000, 10);
  const exp = run(long, 8500, 320000, 10);
  check('a contingency running past five minutes degrades to HOLD', exp.some((e) => e.kind === 'EXPIRED') && long.action === 'HOLD');
  check('a nearly finished route is finished first', L.planContingency({ routeRemainingM: 40, lastContactPosition: { x: 0, z: 0 } }).action === 'CONTINUE_THEN_HOLD');

  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const b3 = live.spec.stations[2];
  live.setJammer(2);
  const e = live.ewAt(b3.x, b3.z);
  check('the barrage takes bay 03 below a usable link', live.ewLevel === 2 && e.effective < 45, `effective ${e.effective}, +${e.noiseRiseDb.toFixed(1)} dB`);
  live.setJammer(1);
  check('the training level does not', live.ewAt(b3.x, b3.z).effective >= 45);
  live.setJammer(0);
}

/* ---- frame budget: what runs per frame stays small ------------------------- */
{
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  check('every mobility raster is built at load, not on the first frame', ['HUMANOID', 'QUADRUPED', 'UGV', 'TRACKED'].every((id) => live.analysis._maps.has(`${id}|dry`)));
  live.setConditions('rain', { emit: false });
  check('...and for the new surface at the moment the weather changes', live.analysis._maps.has('UGV|wet'));
  live.setConditions('clear', { emit: false });
  live._layerUniforms.uLayer = { value: null };
  live._layerGroup = { visible: true, children: [] };
  live.layer = { id: 'viewshed' };
  const t0 = performance.now();
  live._paintLayer();
  const toggle = performance.now() - t0;
  let slices = 0;
  let worst = 0;
  while (live._layerJob) {
    const s0 = performance.now();
    live._stepLayerJob(1.5);
    worst = Math.max(worst, performance.now() - s0);
    slices++;
  }
  const painted = live._layerCache.get('viewshed');
  const whole = live.analysis.viewshedMap(2, 1.7);
  const same = painted && whole.seen.every((v, i) => (painted.rgba[i * 4 + 3] > 0) === !!v);
  check('a sightline layer toggles at once and fills in slices', toggle < 10 && slices > 10 && worst < 3, `toggle ${toggle.toFixed(1)} ms, ${slices} slices, worst ${worst.toFixed(2)} ms`);
  check('...to exactly the raster the one-shot analysis gives', same);
}

/* ---- snow (the twin's precipitation and cover) ------------------------------ */
{
  const S = await import('../src/world/Sun.js');
  const { mobilityAt, PLATFORM_IDS: IDS } = await import('../src/world/FieldAnalysis.js');
  check('rain at -4 C falls as snow, at +1 C as sleet, at +8 C as rain', S.precipitationAt('rain', 0.6, -4).kind === 'snow' && S.precipitationAt('rain', 0.6, 1).kind === 'sleet' && S.precipitationAt('rain', 0.6, 8).kind === 'rain');
  check('a cold snowfall lies, a warm one melts', S.precipitationAt('snow', 0.6, -5).cover > 0.6 && S.precipitationAt('snow', 0.6, 9).cover === 0);
  const flat = { cell: 0.5, groundY: () => 0 };
  check('snow is slower than bare soil for a wheeled UGV, ice slower still', mobilityAt(flat, 0, 0, 'UGV', 'ice', 0.05, 0).speedMps < mobilityAt(flat, 0, 0, 'UGV', 'snow', 0.05, 0).speedMps && mobilityAt(flat, 0, 0, 'UGV', 'snow', 0.05, 0).speedMps < mobilityAt(flat, 0, 0, 'UGV', 'terrain', 0.05, 0).speedMps);

  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const b = live.spec.stations[0];
  live.setClock({ date: '2026-01-15', minute: 630 }, { emit: false });
  live.setConditions('snow', { emit: false });
  const snap = conditionSnapshot(live.weather);
  check('a January snowfall covers the field', snap.precip === 'snow' && snap.snow_cover >= 0.35 && live.surfaceAt(b.x, b.z) === 'snow' && live.terrainAt(b.x, b.z)[2] === 3, JSON.stringify({ precip: snap.precip, cover: snap.snow_cover, t: live.weather.temperatureC.toFixed(1) }));
  const snowMap = live.analysis.mobilityMap('UGV', live.mobilityKey);
  const dryMap = live.analysis.mobilityMap('UGV', 'dry');
  check('...and the UGV has less GO ground in it', live.mobilityKey.startsWith('snow') && snowMap.go < dryMap.go && snowMap.noGo >= dryMap.noGo, `GO ${(dryMap.go * 100).toFixed(0)}% -> ${(snowMap.go * 100).toFixed(0)}% (${live.mobilityKey})`);
  live.setClock({ date: '2026-07-15', minute: 780 }, { emit: false });
  live.setConditions('snow', { emit: false });
  check('a July "snow" rehearsal falls but does not lie', live.weather.precip === 'snow' && live.weather.snowCover === 0 && live.surfaceAt(b.x, b.z) !== 'snow');
  live.setClock({ date: '2026-01-20', minute: 400 }, { emit: false });
  live.setConditions('rain', { emit: false });
  check('rain on a freezing January morning comes down as snow', live.weather.precip === 'snow' && live.weather.rainRate === 0 && live.weather.snowRate > 0, `${live.weather.temperatureC.toFixed(1)} C`);
  // Wet crowns cost the link where the path crosses the wood.
  live.setClock({ date: '2026-07-15', minute: 780 }, { emit: false });
  live.setConditions('clear', { emit: false });
  const st = live.spec.stations.map((s0) => ({ s0, l: live.analysis.linkToRelay(s0.x, s0.z) })).sort((p, q) => q.l.foliageM - p.l.foliageM)[0];
  const dryQ = st.l.quality;
  live.setConditions('rain', { emit: false });
  const wetQ = live.analysis.linkToRelay(st.s0.x, st.s0.z).quality;
  check('a soaked wood costs the radio a few more dB (P.833 wet canopy)', wetQ < dryQ && dryQ - wetQ <= 8, `${dryQ} -> ${wetQ}`);
  void IDS;
}

/* ---- moving actors --------------------------------------------------------- */
{
  const { ActorSystem } = await import('../src/world/Actors.js');
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  // Free-running first: the geometry of the routes themselves.
  const A = new ActorSystem(live, { deconflict: false });
  const kinds = A.actors.map((a) => a.kind);
  check('the field has a patrol quadruped, a vehicle and soldiers', kinds.includes('quadruped') && kinds.includes('vehicle') && kinds.filter((k) => k === 'person').length === 3, A.roster.map((r) => r.id).join(' '));
  const q = A.actors.find((a) => a.kind === 'quadruped');
  const v = A.actors.find((a) => a.kind === 'vehicle');
  let onRoad = 0;
  let personOpen = 0;
  let personN = 0;
  let vOff = 0;
  const start = { x: q.x, z: q.z };
  // Long enough to reach the end of the 190 m road and turn back.
  for (let i = 0; i < 200; i++) {
    A.update(1);
    // On the twin's route polyline itself (the road raster is narrower than
    // an interpolated point's cell, so 'is this cell road' undercounts).
    let dq = Infinity;
    const P = meta.routes[0].points;
    for (let k = 1; k < P.length; k++) {
      const [ax, az] = P[k - 1];
      const [bx, bz] = P[k];
      const L2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((q.x - ax) * (bx - ax) + (q.z - az) * (bz - az)) / L2));
      dq = Math.min(dq, Math.hypot(q.x - (ax + (bx - ax) * t), q.z - (az + (bz - az) * t)));
    }
    if (dq < 0.05) onRoad++;
    if (i > 0 && Math.hypot(q.x - (A._lastQx ?? q.x), q.z - (A._lastQz ?? q.z)) > 2) A._jump = true;
    A._lastQx = q.x;
    A._lastQz = q.z;
    let best = Infinity;
    for (const [x, z] of meta.routes[0].points) best = Math.min(best, Math.hypot(x - v.x, z - v.z));
    vOff += best;
    for (const a of A.actors.filter((x) => x.kind === 'person')) {
      personN++;
      if (live.mask.walkable(a.x, a.z)) personOpen++;
    }
  }
  check("the quadruped walks the twin's patrol route, out and back without jumping", onRoad === 200 && !A._jump, `${onRoad}/200 s on the route`);
  check('the vehicle keeps to the right of the same road', vOff / 200 > 1.2 && vOff / 200 < 3.5, `${(vOff / 200).toFixed(2)} m off the centreline`);
  check('soldiers stay on walkable ground', personOpen / personN > 0.97, `${personOpen}/${personN}`);
  const B = new ActorSystem(live, { deconflict: false });
  B.update(200);
  check('free-running actors are a function of field time', JSON.stringify(A.snapshot()) === JSON.stringify(B.snapshot()));
  const Cq = new ActorSystem(live, { deconflict: false });
  const p0 = { ...Cq.actors[0] };
  Cq.update(10);
  const moved = Math.hypot(Cq.actors[0].x - p0.x, Cq.actors[0].z - p0.z);
  check('the quadruped trots at about its speed', moved > 9 && moved <= 12.01, `${moved.toFixed(1)} m in 10 s`);
  void start;

  // Deconflicted: 20 minutes at 30 Hz, every pair kept apart, nobody stuck.
  const { requiredSeparationM } = await import('../src/world/Deconflict.js');
  const free = new ActorSystem(live, { deconflict: false });
  const D = new ActorSystem(live);
  const D2 = new ActorSystem(live);
  let worstFree = Infinity;
  let worst = Infinity;
  const evs = [];
  const windows = [];
  let lastS = D.actors.map((a) => a.s);
  for (let i = 1; i <= 30 * 1200; i++) {
    free.update(1 / 30);
    evs.push(...D.update(1 / 30));
    D2.update(1 / 30);
    for (const [S, put] of [[free, (v) => (worstFree = Math.min(worstFree, v))], [D, (v) => (worst = Math.min(worst, v))]]) {
      const as = S.actors;
      for (let p = 0; p < as.length; p++) for (let q = p + 1; q < as.length; q++) put(Math.hypot(as[p].x - as[q].x, as[p].z - as[q].z) - requiredSeparationM(as[p].kind, as[q].kind));
    }
    if (i % (30 * 300) === 0) {
      windows.push(D.actors.map((a, k) => Math.abs(a.s - lastS[k])));
      lastS = D.actors.map((a) => a.s);
    }
  }
  check('free-running, the shared road brings the robot and the vehicle into each other', worstFree < -2, `${worstFree.toFixed(2)} m inside the required separation`);
  check('deconflicted, no pair ever comes inside its required separation', worst >= 0, `worst margin ${worst.toFixed(2)} m over 20 min`);
  const qi = D.actors.findIndex((a) => a.kind === 'quadruped');
  const vi = D.actors.findIndex((a) => a.kind === 'vehicle');
  check('...and nobody deadlocks: robot and vehicle move in every 5-minute window', windows.every((w) => w[qi] > 30 && w[vi] > 100), windows.map((w) => `${w[qi].toFixed(0)}/${w[vi].toFixed(0)}`).join(' '));
  check('yields, passes, backing off and stops are recorded', evs.some((e) => e.kind === 'YIELD') && evs.some((e) => e.kind === 'RESUME'), `${evs.filter((e) => e.kind === 'YIELD').length} yields, ${evs.filter((e) => e.kind === 'STOP').length} stops`);
  check('the same tick sequence gives the same scene', JSON.stringify(D.snapshot()) === JSON.stringify(D2.snapshot()));
}

/* ---- proximity to moving actors -------------------------------------------- */
{
  const P = await import('../src/world/Proximity.js');
  // Head-on: 20 m apart closing at 5 m/s, discs 2.75 m -> touch at (20 - 2.75) / 5.
  const ttc = P.timeToCollision(20, 0, -5, 0, 2.75);
  check('head-on time-to-collision is the gap over the closing speed', Math.abs(ttc - 3.45) < 1e-6, ttc.toFixed(3));
  check('moving apart or side by side is no collision', P.timeToCollision(20, 0, 5, 0, 2.75) === null && P.timeToCollision(0, 10, 3, 0, 2.75) === null);
  check('already touching is TTC 0', P.timeToCollision(1, 0, 0, 0, 2) === 0);
  check('a vehicle 4 m off is a warning, a person 4 m off is clear', P.assess('vehicle', [4 + 2.75, 0], [0, 0]).level === 2 && P.assess('person', [4 + 0.7, 0], [0, 0]).level === 0);
  check('a fast closing vehicle is danger well before it is near', P.assess('vehicle', [14, 0], [-10, 0]).level === 3);
  const m = new P.ProximityMonitor({ holdS: 0.4 });
  const at = (t, x) => m.step(t, { x: 0, z: 0 }, [{ id: 'V', kind: 'vehicle', x, z: 0 }]);
  const evs = [];
  for (let t = 0, x = 40; t <= 12; t += 0.1, x -= 3.5 * 0.1) evs.push(...at(t, Math.max(x, 4)));
  const rises = evs.filter((e) => e.kind === 'RISE').map((e) => e.name);
  check('a vehicle closing on the operator raises caution, warning, danger in turn', rises.join(',') === 'CAUTION,WARNING,DANGER' && m.peak === 3, rises.join(','));
  for (let t = 12.1, x = 4; t <= 20; t += 0.1, x += 3.5 * 0.1) evs.push(...at(t, x));
  check('...and reports clearing when it drives away', evs.some((e) => e.kind === 'CLEARED'));
  const one = new P.ProximityMonitor({ holdS: 0.4 });
  one.step(0, { x: 0, z: 0 }, [{ id: 'p', kind: 'person', x: 1.6, z: 0 }]);
  const blip = one.step(0.05, { x: 0, z: 0 }, [{ id: 'p', kind: 'person', x: 1.6, z: 0 }]);
  check('a single sample at a warning boundary does not raise an event', blip.length === 0);
  const nm = new P.ProximityMonitor({ holdS: 0.4 });
  nm.step(0, { x: 0, z: 0 }, [{ id: 'v', kind: 'vehicle', x: 30, z: 0 }]);
  const flash = nm.step(0.05, { x: 0, z: 0 }, [{ id: 'v', kind: 'vehicle', x: 4.5, z: 0 }]);
  check('...but a near miss is reported the moment it happens', flash.some((e) => e.name === 'DANGER'));
  const enc = new P.ProximityMonitor({ holdS: 0.4 });
  const seq = [];
  // A pass that flickers DANGER / WARNING / DANGER, then leaves.
  [30, 4.5, 6, 4.5, 6, 4.5, 30, 30].forEach((x, k) => seq.push(...enc.step(k * 0.5, { x: 0, z: 0 }, [{ id: 'v', kind: 'vehicle', x, z: 0 }])));
  check('a flickering pass is one danger and one clearing', seq.filter((e) => e.name === 'DANGER').length === 1 && seq.filter((e) => e.kind === 'CLEARED').length === 1, seq.map((e) => e.kind === 'CLEARED' ? 'CLEARED' : e.name).join(','));
}

/* ---- leaf mip levels that keep their leaves -------------------------------- */
{
  const { coverageMips, levelCoverage } = await import('../src/world/AlphaMips.js');
  // A leaf card: soft-edged blobs on transparency, cut at 0.45.
  const w = 256;
  const d = new Uint8ClampedArray(w * w * 4);
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
  const blobs = Array.from({ length: 30 }, () => [rnd() * w, rnd() * w, 4 + rnd() * 10]);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (const [bx, by, r] of blobs) a = Math.max(a, 1 - Math.hypot(x - bx, y - by) / r);
      d[(y * w + x) * 4 + 1] = 120;
      d[(y * w + x) * 4 + 3] = Math.max(0, Math.min(255, a * 400));
    }
  }
  const levels = coverageMips(d, w, w, 0.45);
  const cov = levelCoverage(levels, 0.45);
  // Box-filtered levels for comparison: what the GPU's own mip chain does.
  let a = Float32Array.from({ length: w * w }, (_, i) => d[i * 4 + 3]);
  let n = w;
  const naive = [cov[0]];
  while (n > 1) {
    const m = n >> 1;
    const b = new Float32Array(m * m);
    for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) b[y * m + x] = (a[2 * y * n + 2 * x] + a[2 * y * n + 2 * x + 1] + a[(2 * y + 1) * n + 2 * x] + a[(2 * y + 1) * n + 2 * x + 1]) / 4;
    a = b;
    n = m;
    naive.push(b.filter((v) => v > 0.45 * 255).length / b.length);
  }
  const big = cov.slice(0, 6); // levels of 8 px and more
  check('leaf mip levels keep the share of texels past the cut', big.every((c) => Math.abs(c - cov[0]) < 0.02), big.map((c) => (c * 100).toFixed(1)).join(' / ') + ' %');
  check('...where the plain box-filtered chain loses the leaves', naive.at(5) < cov[0] * 0.7, `level 5: ${(naive.at(5) * 100).toFixed(1)} % vs ${(cov.at(5) * 100).toFixed(1)} %`);
  check('a full chain, down to 1x1', levels.length === 9 && levels.at(-1).width === 1);
}

/* ---- energy: the twin's battery model on the same ground ------------- */
{
  const E = await import('../src/world/Energy.js');
  check("the packs are the twin's, in Wh", E.packWh('HUMANOID') === 1500 && Math.round(E.packWh('TRACKED')) === 96000 && Math.abs(E.socFraction('UGV', E.packWh('UGV') * 3600) - 1) < 1e-9);
  const idle = E.motionEnergy('HUMANOID', { speedMps: 0 }, 10);
  check('standing still costs the hotel load and nothing else', idle.total === 2100 && idle.friction === 0 && idle.climb === 0);
  const up = E.motionEnergy('UGV', { speedMps: 2, grade: 0.2 }, 1);
  const down = E.motionEnergy('UGV', { speedMps: 2, grade: -0.2 }, 1);
  const level = E.motionEnergy('UGV', { speedMps: 2, grade: 0 }, 1);
  check('climbing is charged, descending is never a credit', up.climb > 0 && down.total === level.total, `up ${up.total.toFixed(0)} J, down ${down.total.toFixed(0)} J, level ${level.total.toFixed(0)} J`);
  check('accelerating costs m.a.v on top (Open-RMF)', E.motionEnergy('UGV', { speedMps: 2, accelMps2: 1 }, 1).accel === 420);
  const route = meta.routes[0].points;
  const r = Object.fromEntries(['HUMANOID', 'QUADRUPED', 'UGV', 'TRACKED'].map((id) => [id, E.routeEnergy(field, route, id)]));
  check("the twin's patrol road is feasible and costed for every platform", Object.values(r).every((x) => x.feasible && x.wh > 0 && x.distanceM > 150), Object.values(r).map((x) => `${x.platform} ${x.wh.toFixed(1)} Wh`).join(' '));
  check('legs pay more per metre than wheels', r.HUMANOID.wh / r.HUMANOID.distanceM > r.UGV.wh / r.UGV.distanceM);
  const back = E.routeEnergy(field, [...route].reverse(), 'UGV');
  check('the climb is the rise each way, and they differ', Math.abs(back.climbM - r.UGV.climbM) > 0.5, `${r.UGV.climbM.toFixed(1)} m out, ${back.climbM.toFixed(1)} m back`);
  const mud = E.routeEnergy(field, route, 'UGV', (x, z) => (field.surfaceAt(x, z) === 'road' ? 'road' : 'mud'));
  check('mud costs a wheel energy as well as speed', mud.wh > r.UGV.wh * 1.2 && mud.seconds > r.UGV.seconds, `${r.UGV.wh.toFixed(1)} -> ${mud.wh.toFixed(1)} Wh`);
  const legs = E.routeEnergy(field, route, 'HUMANOID', (x, z) => (field.surfaceAt(x, z) === 'road' ? 'road' : 'mud'));
  check('...and legs no extra drag (nothing published to charge)', Math.abs(legs.terms.friction - r.HUMANOID.terms.friction) < 1e-6);

  // The meter on the operator: sway is not walking, a teleport is the walk skipped.
  const g = (x, z) => field.groundY(x, z);
  const sway = new E.EnergyMeter();
  const dt = 1 / 72;
  let t = 0;
  for (let i = 0; i < 30 / dt; i++, t += dt) sway.step(dt, 480 + 0.03 * Math.sin(t * 2.1), 10 + 0.02 * Math.sin(t * 1.3), g);
  const s0 = sway.snapshot();
  check('head sway at a workbench is standing, not walking', s0.distance_m === 0 && s0.terms_wh.friction === 0 && Math.abs(s0.wh - 210 * 30 / 3600) < 0.05, JSON.stringify(s0.terms_wh));
  const walk = new E.EnergyMeter();
  let x = 480;
  for (let i = 0; i < 20 / dt; i++, t += dt) {
    x += 1.2 * dt;
    walk.step(dt, x + 0.02 * Math.sin(t * 12), 10, g);
  }
  const hop = new E.EnergyMeter();
  hop.step(dt, 480, 10, g);
  hop.step(dt, 480 + (x - 480), 10, g);
  check('a walk is charged for distance and nearly the same as teleporting it', Math.abs(walk.distanceM - 24) < 1 && hop.terms.friction > walk.terms.friction * 0.9 && hop.terms.friction < walk.terms.friction * 1.1, `walk ${walk.wh.toFixed(2)} Wh over ${walk.distanceM.toFixed(1)} m, hop ${hop.wh.toFixed(2)} Wh`);
  const c = walk.codes();
  check('a frame carries Wh x100, state of charge x10, power and distance x10', c.length === 4 && c[3] === Math.round(walk.distanceM * 10) && c[0] === Math.round(walk.wh * 100) && c[1] < 1000 && c[1] > 990 && c[2] > 210, JSON.stringify(c));
}

/* ---- localization: the twin's filter on the same ground --------------- */
{
  const L = await import('../src/world/Localization.js');
  const { FieldAnalysis } = await import('../src/world/FieldAnalysis.js');
  const { YANGPYEONG_SITE } = await import('../src/world/Sun.js');
  const step = (s, ds, fix, at, slip = 0) => L.stepLocalization(s, { platform: 'HUMANOID', distanceM: ds, slip, gnssSigmaM: fix }, at);
  const one = step(L.createLocalization(), 100, undefined, 1);
  let many = L.createLocalization();
  for (let i = 0; i < 100; i++) many = step(many, 1, undefined, i);
  check('heading error grows as s^3/3, the same in one step or a hundred', Math.abs(one.headPosVar - many.headPosVar) / one.headPosVar < 1e-9 && Math.abs(L.positionSigmaM(one) - L.positionSigmaM(many)) < 1e-9, `${L.positionSigmaM(one).toFixed(3)} m after 100 m`);
  const parked = step(one, 0, undefined, 2);
  check('a parked robot holds its estimate: error is bought with distance', L.positionSigmaM(parked) === L.positionSigmaM(one));
  let tight = L.createLocalization();
  for (let i = 0; i < 50; i++) tight = step(tight, 0, 0.02, i * 1000);
  const loose = step(tight, 0, 12, 60000);
  check('a bad fix never makes a good estimate worse', L.positionSigmaM(loose) <= L.positionSigmaM(tight) + 1e-12, `${L.positionSigmaM(tight).toFixed(3)} -> ${L.positionSigmaM(loose).toFixed(3)} m`);
  let avg = L.createLocalization();
  for (let i = 0; i < 1000; i++) avg = step(avg, 0, 3, i * 1000);
  check('standalone fixes average down only to their correlated floor', Math.abs(L.positionSigmaM(avg) - 0.65 * 3) < 0.01, `${L.positionSigmaM(avg).toFixed(2)} m from 1000 fixes of 3 m`);
  const still = step(L.createLocalization(), 0, 1, 1);
  const moved = step(step(L.createLocalization(), 40, undefined, 1), 0, 1, 2);
  const movedPrior = step(L.createLocalization(), 40, undefined, 1);
  check('a fix corrects heading only for a robot that has moved', still.headVar === L.createLocalization().headVar && moved.headVar < movedPrior.headVar, `${(Math.sqrt(movedPrior.headVar) * 57.3).toFixed(1)} -> ${(Math.sqrt(moved.headVar) * 57.3).toFixed(1)} deg`);
  const icy = L.tractionDemand('HUMANOID', 0.1, 'ice');
  const dry = L.tractionDemand('HUMANOID', 0.1, 'road');
  check('ice asks for more of the traction there is, and costs position', icy > 3 * dry && L.positionSigmaM(step(L.createLocalization(), 50, undefined, 1, icy)) > L.positionSigmaM(step(L.createLocalization(), 50, undefined, 1, dry)), `demand road ${dry.toFixed(2)} ice ${icy.toFixed(2)}`);

  // On the field: the open bay, the wood, with and without corrections.
  const fa = new FieldAnalysis(field, meta);
  const epoch = Date.UTC(2026, 9, 1, 1, 30) / 1000;
  const bay = spec.stations[0];
  const tr = fa.crowns[400];
  const walk = (rtk) => {
    const t = new L.LocalizationTracker('HUMANOID');
    let ms = 0;
    const at = (x, z) => () => fa.gnssAt(x, z, epoch, YANGPYEONG_SITE, { corrections: rtk }).sigma_h_m;
    for (let i = 0; i < 300; i++) t.step((ms += 100), 0, 0.05, at(bay.x, bay.z));
    const open = t.summary;
    const len = Math.hypot(tr.x + 0.4 - bay.x, tr.z + 0.4 - bay.z);
    const n = Math.ceil(len / 0.12);
    for (let i = 1; i <= n; i++) t.step((ms += 100), len / n, 0.05, at(bay.x + (tr.x + 0.4 - bay.x) * (i / n), bay.z + (tr.z + 0.4 - bay.z) * (i / n)));
    const wood = t.summary;
    for (let i = 0; i < 600; i++) t.step((ms += 100), 0, 0.05, at(tr.x + 0.4, tr.z + 0.4));
    const waited = t.summary;
    let jump = 0;
    for (let i = 1; i <= n; i++) jump = Math.max(jump, t.step((ms += 100), len / n, 0.05, at(tr.x + 0.4 + (bay.x - tr.x - 0.4) * (i / n), tr.z + 0.4 + (bay.z - tr.z - 0.4) * (i / n))).poseJumpM);
    return { open, wood, waited, back: t.summary, jump, codes: t.codes() };
  };
  const sa = walk(false);
  const rtk = walk(true);
  check('standalone GNSS cannot hold a humanoid to its own clearance', sa.open.source === 'FUSED' && sa.open.grade === 'ERROR' && sa.open.sigmaM > 1, `${sa.open.sigmaM.toFixed(2)} m vs ${sa.open.marginM} m`);
  check('with RTK the open bay is OK to centimetres', rtk.open.grade === 'OK' && rtk.open.sigmaM < 0.05, `${rtk.open.sigmaM.toFixed(3)} m`);
  check('under the wood the robot dead-reckons and its error grows', rtk.wood.source === 'DEAD_RECKONING' && rtk.wood.deadReckonedM > 5 && rtk.wood.sigmaM > rtk.open.sigmaM * 10, `${rtk.wood.sigmaM.toFixed(2)} m after ${rtk.wood.deadReckonedM.toFixed(0)} m`);
  check('waiting there does not add error, but the clock says it is uncorrected', rtk.waited.sigmaM === rtk.wood.sigmaM && rtk.waited.sinceFixS >= 60 && rtk.waited.grade !== 'OK');
  check('back in the open the fix lands as a pose jump and the grade recovers', rtk.back.source === 'FUSED' && rtk.back.grade === 'OK' && rtk.jump > 0.5, `jump ${rtk.jump.toFixed(2)} m`);
  check('a frame carries sigma cm, source, grade, s since fix and dead-reckoned m x10', rtk.codes.length === 5 && rtk.codes[0] === Math.round(rtk.back.sigmaM * 100) && rtk.codes[1] === 0 && rtk.codes[2] === 0, JSON.stringify(rtk.codes));
}

/* ---- mission routes: the twin's route server on the same ground -------- */
{
  const R = await import('../src/world/RouteGraph.js');
  const { FieldAnalysis, PLATFORMS } = await import('../src/world/FieldAnalysis.js');
  const dryA = new FieldAnalysis(field, meta);
  const wetA = new FieldAnalysis(field, meta, { surfaceAt: (x, z) => (field.surfaceAt(x, z) === 'road' ? 'road' : 'mud') });
  const P = Object.fromEntries(dryA.places.map((p) => [p.id, p]));
  const g = R.buildRouteGraph(dryA, 'UGV');
  const mob = dryA.mobilityMap('UGV', 'dry');
  const cls = (x, z) => mob.cls[Math.round((z - field.bounds.minZ) / mob.cell) * mob.nx + Math.round((x - field.bounds.minX) / mob.cell)];
  check('the graph keeps only ground the platform can be on', g.nodes.length > 3000 && g.nodes.every((n) => cls(n.x, n.z) !== 2), `${g.nodes.length} nodes, ${g.edges.length} edges`);
  const plan = R.planRoute(g, P.CAMP, P.RANGE);
  const straight = Math.hypot(P.CAMP.x - P.RANGE.x, P.CAMP.z - P.RANGE.z);
  let crosses = 0;
  for (let i = 1; i < plan.waypoints.length; i++) {
    const [ax, az] = plan.waypoints[i - 1];
    const [bx, bz] = plan.waypoints[i];
    for (let k = 1; k < 8; k++) if (cls(ax + ((bx - ax) * k) / 8, az + ((bz - az) * k) / 8) === 2) crosses++;
  }
  check('a plan never crosses NO-GO ground, steps included', !!plan && crosses === 0 && plan.distanceM >= straight - 3, `${plan?.distanceM.toFixed(0)} m vs ${straight.toFixed(0)} m straight`);
  check('...nor an edge past 85 % of the gradeability', g.edges.filter((e) => plan.nodes.some((n, i) => i && ((e.a === n && e.b === plan.nodes[i - 1]) || (e.b === n && e.a === plan.nodes[i - 1])))).every((e) => e.maxGrade <= PLATFORMS.UGV.maxGrade * 0.85));
  check('the cost is seconds: traversal plus the off-road penalty', Math.abs(plan.costS - (plan.breakdown.TRAVERSAL + plan.breakdown.ROAD + plan.breakdown.GRADE)) < 1e-6 && plan.breakdown.TRAVERSAL > 0);
  const gw = R.buildRouteGraph(wetA, 'UGV', { key: 'wet' });
  const wet = R.assessRoute(wetA, R.planRoute(gw, P.CAMP, P.RANGE));
  const dry = R.assessRoute(dryA, plan);
  check('in the rain the UGV takes the road the mud makes worth it', wet.road_pct > dry.road_pct + 20 && wet.eta_s > dry.eta_s && wet.wh > dry.wh, `road ${dry.road_pct}% -> ${wet.road_pct}%, ${dry.eta_s} -> ${wet.eta_s} s, ${dry.wh} -> ${wet.wh} Wh`);
  check('...and some of the field is cut off from the motor pool', R.planRoute(gw, P['MOTOR-POOL'], P.RELAY) === null && R.planRoute(g, P['MOTOR-POOL'], P.RELAY) !== null);
  const linkAt = (i) => dryA.linkToRelay(g.nodes[i].x, g.nodes[i].z).quality;
  // From the camp to a point on the patrol road behind the ridge from the relay.
  const [rx, rz] = meta.routes[0].points[80];
  const withLink = R.planRoute(g, P.CAMP, { x: rx, z: rz }, { scorers: R.MISSION_SCORERS, linkAt });
  const noLink = R.planRoute(g, P.CAMP, { x: rx, z: rz });
  const worst = (p) => Math.min(...p.nodes.map(linkAt));
  check('the link scorer keeps the route where the robot can be commanded', withLink.breakdown.LINK >= 0 && worst(withLink) >= 80 && worst(noLink) < 80 && withLink.distanceM > noLink.distanceM, `worst link ${worst(noLink)} -> ${worst(withLink)}, ${noLink.distanceM.toFixed(0)} -> ${withLink.distanceM.toFixed(0)} m`);
  const stops = R.thinCorridor(plan.waypoints, 6);
  check('a corridor thins to its corners and keeps the goal', stops.length <= 6 && stops.at(-1) === plan.waypoints.at(-1));

  // On the site: from the motor pool to a bay, for every platform.
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._buildAnalysis();
  const st = spec.stations[2];
  const to = live.missionRoutesTo(st.x, st.z);
  check('a bay carries the mission route from the motor pool for every platform', to.from === 'MOTOR-POOL' && Object.values(to.routes).every((r) => r && r.eta_s > 0 && r.wh > 0 && r.min_trav > 0), Object.entries(to.routes).map(([k, r]) => `${k} ${r?.eta_s}s/${r?.wh}Wh`).join(' '));
  check('...asked twice, solved once', live.missionRoutesTo(st.x, st.z) === to);
}

/* ---- KASROS casualty drill: a soldier down, a robot with the kit ------- */
{
  const C = await import('../src/world/Casualty.js');
  const { ActorSystem } = await import('../src/world/Actors.js');
  // The pure rules first.
  const people = [{ id: 'SQD-1', name: '병력 SQD-1', x: 0, z: 0 }, { id: 'SQD-2', name: '병력 SQD-2', x: 50, z: 0 }];
  const ev0 = C.openCasualtyEvent(people, 0, 0);
  check('a request lands on a person, with their own triage and the 6.4 kg kit', ev0.site.personId === 'SQD-1' && ev0.triage === '긴급' && ev0.payload.massKg === 6.4 && C.openCasualtyEvent(people, 1, 0).site.personId === 'SQD-2');
  const roster = [
    { id: 'H', name: 'H', kind: 'HUMANOID', battery: 90, ready: true, position: { x: 1, z: 0 } },
    { id: 'Q', name: 'Q', kind: 'QUADRUPED', battery: 90, ready: true, position: { x: 30, z: 0 } },
    { id: 'Q2', name: 'Q2', kind: 'QUADRUPED', battery: 20, ready: true, position: { x: 2, z: 0 } },
  ];
  check('the class decides first, then distance; a flat pack is not sent', C.selectMedicalResponder(roster, ev0).unitId === 'Q' && C.selectMedicalResponder(roster, { ...ev0, refusedBy: ['Q'] }).unitId === 'H');
  let ref = C.assignCasualtyResponder(ev0, C.selectMedicalResponder(roster, ev0), 0);
  for (let i = 0; i < ev0.site.candidates.length; i++) ref = C.noteCasualtyRefusal(ref, 'Q', i);
  check('a refusal walks the approach ring before the asset keeps the job', ref.responderId === 'Q' && ref.approachIndex === ev0.site.candidates.length - 1);
  ref = C.noteCasualtyRefusal(ref, 'Q', 99);
  check('...and only then is the asset written off', ref.responderId === undefined && ref.refusedBy[0] === 'Q' && ref.reassignments === 1);
  let walk = C.markCasualtyDispatched(C.assignCasualtyResponder(ev0, { unitId: 'Q', unitName: 'Q', kind: 'QUADRUPED', distanceM: 30 }, 0), 0);
  for (let t = 1; t <= 20; t++) walk = C.stepCasualtyEvent(walk, { x: 30 - t, z: 0 }, t * 1000);
  check('the ETA comes from the measured closing rate, to the handover ring', walk.etaS !== undefined && Math.abs(walk.etaS - (10 - C.HANDOVER_RADIUS_M)) <= 1, `${walk.remainingM} m to go, ETA ${walk.etaS} s`);
  check('a responder that did not move returns the same object', C.stepCasualtyEvent(walk, { x: 10, z: 0 }, 30000) === walk);
  const there = C.stepCasualtyEvent(walk, { x: 2, z: 0 }, 31000);
  check('arrival is measured: inside the ring is on scene, with the standoff', there.state === 'ONSCENE' && there.standoffM === 2 && C.casualtyBanner(there).kicker.includes('완료'));

  // On the field, with the actors planning right of way.
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const act = new ActorSystem(live, { deconflict: true });
  act.update(30);
  const drill = new C.CasualtyDrill({
    people: () => act.actors.filter((a) => a.kind === 'person' && !a.down).map((a) => ({ id: a.id, name: a.id, x: a.x, z: a.z })),
    responders: () => {
      const q = act.get('PATROL-Q1');
      return [{ id: q.id, name: q.id, kind: 'QUADRUPED', battery: 80, ready: true, position: { x: q.x, z: q.z } }];
    },
    plan: (kind, from, to) => live.missionRoute(kind, from, to)?.path ?? null,
    send: (r, path, ev) => act.dispatch(r.id, path, ev.site.personId),
    down: (id) => act.down(id),
    release: (p, r) => {
      act.release(p);
      act.release(r);
    },
  });
  let ms = 0;
  const ev = drill.report(ms);
  const sq = act.get(ev.site.personId);
  check('the soldier goes down where they stood and the patrol robot is nominated', sq.down && ev.state === 'ASSIGNED' && ev.responderId === 'PATROL-Q1', `${ev.site.personId} @ ${ev.site.position.x.toFixed(1)},${ev.site.position.z.toFixed(1)}`);
  const sent = drill.authorise(ms);
  check('authorised, the route server lays the way and the robot leaves its round', sent?.state === 'EN_ROUTE' && !!act.get('PATROL-Q1').mission && drill.route.lengthM > 5, `${drill.route?.lengthM.toFixed(0)} m`);
  const lie = [sq.x, sq.z];
  let arrived = null;
  let etaSeen = false;
  for (let i = 0; i < 30 * 240 && !arrived; i++) {
    act.update(1 / 30);
    ms += 1000 / 30;
    const changed = drill.step(ms);
    if (drill.event.etaS !== undefined) etaSeen = true;
    if (changed) arrived = changed;
  }
  check('the robot reaches the casualty and hands the kit over, measured', arrived?.state === 'ONSCENE' && arrived.standoffM <= C.HANDOVER_RADIUS_M && etaSeen, arrived ? `on scene after ${((arrived.arrivedAt - arrived.dispatchedAt) / 1000).toFixed(0)} s, ${arrived.standoffM} m off` : `${drill.event.remainingM} m to go`);
  check('the casualty did not move while they lay there', Math.hypot(sq.x - lie[0], sq.z - lie[1]) < 1e-6);
  for (let i = 0; i < 150; i++) act.update(1 / 30);
  const qd = act.get('PATROL-Q1');
  check('the robot comes to rest beside the casualty, not on them', Math.abs(Math.hypot(qd.x - lie[0], qd.z - lie[1]) - C.APPROACH_RADII_M[0]) < 0.05, `${Math.hypot(qd.x - lie[0], qd.z - lie[1]).toFixed(2)} m`);
  drill.clear();
  act.update(1 / 30);
  check('standing down: the soldier gets up and the robot goes back to its round', !sq.down && !act.get('PATROL-Q1').mission && drill.event === null);
}

/* ---- charging: the twin's charging network on the same ground --------- */
{
  const Ch = await import('../src/world/Charging.js');
  const E = await import('../src/world/Energy.js');
  const { ActorSystem } = await import('../src/world/Actors.js');
  const cc = Ch.packKwh('QUADRUPED') * Ch.packChargeCRate('QUADRUPED');
  check('constant current to the knee at the pack C-rate, then a taper', Math.abs(Ch.chargeAcceptanceKw('QUADRUPED', 40) - cc) < 1e-9 && Math.abs(Ch.chargeAcceptanceKw('QUADRUPED', 90) - cc / 2) < 1e-9 && Ch.chargeAcceptanceKw('QUADRUPED', 100) === 0, `${cc.toFixed(2)} kW CC`);
  check('a cold pack refuses current, a hot one too', Ch.chargeAcceptanceKw('QUADRUPED', 40, 0) < cc * 0.06 && Math.abs(Ch.chargeAcceptanceKw('QUADRUPED', 40, 49) - cc / 2) < 1e-9);
  const midPerPt = Ch.chargeMinutes('QUADRUPED', 40, 50, 11) / 10;
  const tailPerPt = Ch.chargeMinutes('QUADRUPED', 90, 100, 11) / 10;
  check('the tail costs more minutes a point: why 기회충전 pays', tailPerPt > 3 * midPerPt, `${midPerPt.toFixed(2)} vs ${tailPerPt.toFixed(2)} min/pt`);

  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const stations = Ch.deriveChargingStations(live.analysis.places, live.mask);
  check('a station at every site work, on open walkable ground', stations.length === live.analysis.places.length && stations.every((s) => live.mask.walkable(s.x, s.z)) && stations.filter((s) => s.kind === 'DEPOT').length === 1, stations.map((s) => s.id).join(' '));
  const g = live.routeGraph('QUADRUPED');
  const fields = stations.map((s) => Ch.energyFieldTo(g, field, s)).filter(Boolean);
  const depot = fields.find((f) => f.station.kind === 'DEPOT');
  const near = depot.costFrom(depot.station.x + 5, depot.station.z);
  const far = depot.costFrom(530, -40);
  check('the way to a station is priced in joules from anywhere, more from further', near.wh < far.wh && far.seconds > near.seconds, `${near.wh.toFixed(2)} Wh near, ${far.wh.toFixed(1)} Wh / ${far.seconds.toFixed(0)} s from the range side`);
  const path = depot.pathFrom(530, -40);
  const viaModel = E.routeEnergy(field, path, 'QUADRUPED');
  check('...and the path it prices costs about that by the energy model', Math.abs(viaModel.wh - far.wh) / far.wh < 0.25 && Math.hypot(path.at(-1)[0] - depot.station.x, path.at(-1)[1] - depot.station.z) < 1e-9, `field ${far.wh.toFixed(1)} Wh, model ${viaModel.wh.toFixed(1)} Wh`);
  const ranked = Ch.rankStations({ kind: 'QUADRUPED', soc: 40, x: 530, z: -40 }, fields);
  check('stations rank by travel + wait + charge', ranked.length >= 4 && ranked.every((r, i) => !i || r.totalMinutes >= ranked[i - 1].totalMinutes), ranked.slice(0, 3).map((r) => `${r.station.id} ${r.totalMinutes.toFixed(1)}min`).join(', '));

  // The patrol robot, low, on its round: reserve -> station -> charge -> back.
  const act = new ActorSystem(live, { deconflict: true });
  act.update(20);
  const meter = new E.EnergyMeter('QUADRUPED', { socPct: 14 });
  const events = [];
  const q = act.get('PATROL-Q1');
  const ctl = new Ch.ChargeController({
    kind: 'QUADRUPED',
    fields: () => fields,
    soc: () => meter.socPct,
    addSoc: (p) => (meter.socPct = Math.min(100, meter.socPct + p)),
    health: () => meter.health,
    setHealth: (h) => (meter.health = h),
    position: () => ({ x: q.x, z: q.z }),
    go: (p) => act.dispatch(q.id, p, null),
    home: () => {
      const h = q.home.track.at(q.home.s);
      const back = live.missionRoute('QUADRUPED', { x: q.x, z: q.z }, { x: h.x, z: h.z }).path;
      act.dispatch(q.id, [[q.x, q.z], ...back.slice(1, -1), [h.x, h.z]], null);
    },
    arrived: () => !!q.mission?.arrived,
    busy: () => false,
    ambientC: () => 20,
    onEvent: (e) => {
      events.push(e);
      if (e.kind === 'RETURNED') act.release(q.id);
    },
  });
  let t = 0;
  for (let i = 0; i < 60 * 60 * 5 && !events.some((e) => e.kind === 'RETURNED'); i++) {
    const dt = ctl.state === 'CHARGING' ? 1 : 0.2;
    act.update(dt);
    meter.step(dt, q.x, q.z, (x, z) => field.groundY(x, z), (x, z) => field.surfaceAt(x, z));
    ctl.step(dt);
    t += dt;
  }
  const kinds = events.map((e) => e.kind).join(' > ');
  const opened = events.find((e) => e.kind === 'OPENED');
  check('at the point of no return the robot goes to charge, with the trip still covered', opened?.trigger === 'RESERVE' && opened.margin_pct > 0 && opened.margin_pct <= Ch.POLICY.reserveMarginPercent, opened ? `${opened.soc}% left, trip ${opened.trip_pct}%p -> ${opened.station}` : 'never opened');
  const done = events.find((e) => e.kind === 'COMPLETED');
  check('it charges on the curve to the release target and goes back to its round', kinds === 'OPENED > ARRIVED > STARTED > COMPLETED > RETURNED' && done.soc >= Ch.POLICY.depotCeilingPercent && !q.mission && !ctl.engaged, `${kinds} · ${done?.soc}% after ${done?.minutes} min, ${done?.delivered_kwh} kWh, ${(t / 60).toFixed(0)} min field time`);
  check('the pack warmed while it charged, and stayed in its window', done.peak_temp_c > 20 && done.peak_temp_c < 40, `${done?.peak_temp_c} C peak`);
  check('the plan priced its charge in pack life, and the charge recorded what it took', opened.plan_fade_pct > 0 && done.session_fade_pct > 0 && done.health_pct < 100, `plan ${opened.plan_fade_pct} % (the charge), session took ${done.session_fade_pct} %p (trip + charge) -> ${done.health_pct} %`);
}

/* ---- the pack's life: the twin's Wang et al. fade ----------------------- */
{
  const E = await import('../src/world/Energy.js');
  const Ch = await import('../src/world/Charging.js');
  const fade = (c, cr = 0.5, t = 25, d = 1) => E.capacityFadePercent({ equivalentFullCycles: c, cRate: cr, temperatureC: t, depthOfDischarge: d });
  check('wear is sublinear in throughput: three times the cycling, about 1.8 times the fade', Math.abs(fade(6000) / fade(2000) - Math.pow(3, 0.55)) < 1e-9, `${fade(2000).toFixed(2)} % at 2000 cycles`);
  check('hot and fast wears a pack harder than cool and slow', fade(2000, 2, 45) > 2 * fade(2000), `x${(fade(2000, 2, 45) / fade(2000)).toFixed(2)}`);
  check('a new pack has lost nothing, and health never reads below half', fade(0) === 0 && E.agedPackHealth('QUADRUPED', 1e9).healthFraction === 0.5);
  const h = E.createPackHealth();
  const topUp = E.chargeDegradationCost('QUADRUPED', h, 40, 70, 0.5, 25);
  const deep = E.chargeDegradationCost('QUADRUPED', h, 10, 100, 1.5, 40);
  check('a slow mid-band top-up costs the pack far less than a deep, fast, hot charge (기회충전)', deep > 3 * topUp, `${topUp.toExponential(2)} vs ${deep.toExponential(2)} %`);
  const aged = E.agedPackHealth('QUADRUPED', 6000);
  check('an aged pack holds less, so the same energy is more of it', aged.healthFraction < 0.95 && E.usableWh('QUADRUPED', aged) < E.packWh('QUADRUPED') && Ch.chargeMinutes('QUADRUPED', 20, 80, 11, 25, aged) < Ch.chargeMinutes('QUADRUPED', 20, 80, 11), `${(aged.healthFraction * 100).toFixed(1)} % health after 6000 cycles`);
  const mFresh = new E.EnergyMeter('QUADRUPED');
  const mOld = new E.EnergyMeter('QUADRUPED', { health: aged });
  for (const m of [mFresh, mOld]) for (let i = 0; i < 300; i++) m.step(0.1, 480 + i * 0.1, 10, (x, z) => field.groundY(x, z));
  check('...and discharging it drains the gauge faster, and wears it', 100 - mOld.socPct > 100 - mFresh.socPct && mFresh.health.ampereHourThroughput > 0 && mFresh.health.healthFraction < 1, `${(100 - mFresh.socPct).toFixed(3)} vs ${(100 - mOld.socPct).toFixed(3)} %p`);
}

/* ---- safety envelope: the twin's keep-out set and its latch ------------- */
{
  const Sf = await import('../src/world/Safety.js');
  const zones = Sf.zonesInFrame(meta.bounds);
  // The twin's placement bundle records a rock at x 404.78, z 7.891 as 7.4921 / 49.7405 %.
  const pct = { left: ((404.78 - meta.bounds.minX) / (meta.bounds.maxX - meta.bounds.minX)) * 100, top: ((7.891 - meta.bounds.minZ) / (meta.bounds.maxZ - meta.bounds.minZ)) * 100 };
  check("the console's map percent is this block's percent, so the zones land unmoved", Math.abs(pct.left - 7.4921) < 0.002 && Math.abs(pct.top - 49.7405) < 0.002, `${pct.left.toFixed(4)} / ${pct.top.toFixed(4)}`);
  const live = zones.filter((z) => z.active);
  check('the authored hazards are live; the AO circle that cuts the bays is carried but off', live.map((z) => z.id).join(',') === 'eod-hazard,live-fire,river-bank' && zones.find((z) => z.kind === 'GEOFENCE').active === false);
  const pts = [...spec.stations.map((s) => [s.x, s.z]), spec.spawn];
  check('no bay and not the spawn stands in a keep-out zone', pts.every(([x, z]) => !Sf.evaluateZones(zones, { x, z }).some((b) => b.inside)));
  const fire = zones.find((z) => z.id === 'live-fire');
  const m = new Sf.SafetyMonitor(zones);
  const at = (x, z, extra = {}) => m.step({ x, z, speedMps: 1, obstacleDistanceM: Infinity, linkQuality: 90, ...extra });
  const e0 = at(fire.x + fire.r + 5, fire.z);
  const e1 = at(fire.x, fire.z);
  const e2 = at(fire.x, fire.z);
  const e3 = at(fire.x + fire.r + 5, fire.z);
  check('walking into the live-fire lane raises a critical breach once, and clears it once', !e0.raised.length && e1.raised.length === 1 && e1.raised[0].code === 'KEEPOUT_BREACH' && e1.raised[0].severity === 'CRITICAL' && !e2.raised.length && e3.cleared[0] === 'KEEPOUT_BREACH:live-fire', `${e1.raised[0]?.detail}`);
  const river = zones.find((z) => z.id === 'river-bank');
  at(river.x, river.z);
  check('the river bank is a caution, not a stop', m.posture.level === 'CAUTION' && !m.posture.motionInhibited);
  at(fire.x + fire.r + 5, fire.z, { linkQuality: 10 });
  check('a lost link is critical: motion inhibited', m.posture.level === 'UNSAFE' && m.conditions.some((c) => c.code === 'LINK_LOSS'));
  at(fire.x + fire.r + 5, fire.z, { obstacleDistanceM: 1.5 });
  check('a moving robot 1.5 m from an actor is on collision course; 0.4 m is contact', m.conditions.some((c) => c.code === 'COLLISION_IMMINENT') && (at(fire.x + fire.r + 5, fire.z, { obstacleDistanceM: 0.4 }), m.conditions.some((c) => c.code === 'COLLISION')));
  at(fire.x, fire.z);
  m.engage();
  at(fire.x, fire.z);
  const refused = m.release();
  at(fire.x + fire.r + 5, fire.z);
  const ok = m.release();
  at(fire.x + fire.r + 5, fire.z);
  check('the stop is latched: it will not release into a live hazard, and does once clear', m.estop.engaged === false && refused.cleared === false && /접근금지구역/.test(refused.reason) && ok.cleared && m.posture.level === 'SAFE' && m.codes()[4] === 1, refused.reason);
}

/* ---- the console's event taxonomy over recorded frames ------------------ */
{
  const TE = await import('../src/data/TwinEvents.js');
  const m = (link, hum = 0) => [hum, 0, 0, 0, link, 2, 12, 6, 0, -1, link, 90, 90, 90, 90];
  const frames = [];
  for (let i = 0; i < 100; i++) {
    const ts = i / 10;
    const f = { t: 'f', ts, m: m(i >= 20 && i < 50 ? 60 : i >= 62 && i < 68 ? 70 : 95, i >= 70 && i < 75 ? 2 : 0), lz: [i < 5 ? 500 : 120, 0, 2, i < 5 ? -1 : 0, 0] };
    if (i >= 80 && i < 85) f.lc = [2, 1, 0];
    if (i >= 90) f.px = [3, 0, 120, 8];
    if (i >= 40 && i < 45) f.sf = [2, 1, 0, -25, 0];
    frames.push(f);
  }
  const events = [{ t: 'e', ts: 3, e: 'charge', d: { kind: 'OPENED', trigger: 'RESERVE', unit: 'PATROL-Q1', soc: 13, name: '숙영지 전방 충전대' } }, { t: 'e', ts: 8, e: 'charge', d: { kind: 'COMPLETED', unit: 'PATROL-Q1', soc: 85 } }];
  const spans = TE.episodeEvents({ frames, events, duration: 9.9 });
  const of = (code) => spans.filter((s) => s.code === code);
  const deg = of('COM_LINK_DEGRADED');
  check('a link under direct is one span per run, and a gap over a second splits it', deg.length === 2 && deg[0].start_s === 2 && deg[0].end_s === 4.9 && deg[1].start_s === 6.2, deg.map((s) => `${s.start_s}-${s.end_s}`).join(' '));
  check('a lost link replaces the degraded one, and is corroborated by mesh and backbone', of('COM_LINK_LOST').length === 1 && of('COM_LINK_LOST')[0].corroborated && of('COM_LINK_LOST')[0].confidence === Math.round(40 + 35 + 25 * 0.95) && !deg.some((s) => s.start_s <= 8.4 && s.end_s >= 8));
  check('localization drift waits for the first fix', of('RDY_LOCALIZATION_DRIFT')[0]?.start_s === 0.5);
  check('slope, keep-out and collision runs are filed under their cards', of('MOB_SLOPE_UNSAFE')[0]?.duration_s === 0.4 && of('MOB_GEOFENCE')[0]?.severity === 'CRITICAL' && of('MOB_COLLISION_RISK')[0]?.start_s === 9);
  const res = of('RDY_ENERGY_RESERVE')[0];
  check("a robot sent to charge at its reserve is a readiness event until its charge ends", res?.unit === 'PATROL-Q1' && res.start_s === 3 && res.end_s === 8 && res.family === 'READINESS');
  check("each span carries the card's capture window, clipped to the run", spans.every((s) => s.capture[0] >= 0 && s.capture[1] <= 9.9) && deg[0].capture[0] === 0);
  const sum = TE.eventsSummary(spans);
  check('the summary is versioned with the taxonomy', sum.taxonomy_version === '1.0.0' && sum.worst === 'CRITICAL' && sum.count === spans.length);
}

/* ---- perception: the twin's tracker and stream health ------------------- */
{
  const P = await import('../src/viz/Perception.js');
  const s100 = P.sampleStreams({ linkQuality: 100, speedMps: 0, frameIndex: 1 });
  const s25 = P.sampleStreams({ linkQuality: 25, speedMps: 0, frameIndex: 1 });
  const fast = P.sampleStreams({ linkQuality: 90, speedMps: 2, frameIndex: 1 });
  const by = (s, id) => s.find((x) => x.id === id);
  check('streams are nominal on a full link and lost under their own floors', s100.every((x) => x.status === 'nominal') && by(s25, 'lidar-360').status === 'lost' && by(s25, 'rgb-front').status !== 'lost' && by(s25, 'thermal').status !== 'lost');
  check('motion costs the compressed cameras more than the LiDAR', by(fast, 'rgb-front').bitrateMbps / 6.2 < by(fast, 'lidar-360').bitrateMbps / 9.6);
  // A contact seen for a second, then lost.
  let f = P.createPerceptionFrame();
  const c = { id: 'SQD-1', className: 'PERSON', rangeM: 12, bearingDeg: 5, relativeSpeedMps: 0, quality: 0.8 };
  const states = [];
  for (let i = 0; i < 10; i++) {
    f = P.stepPerception(f, { contacts: [c], linkQuality: 90, speedMps: 0 }, 0.1);
    states.push(f.tracks[0].state);
  }
  const conf = f.tracks[0].confidence;
  check('a new track is NEW for its first 0.6 s, then TRACKED, and grows toward its ceiling', states[0] === 'NEW' && states[5] === 'NEW' && states[6] === 'TRACKED' && conf > 0.6 && conf <= 0.82 + 1e-9, `${conf.toFixed(2)} after 1 s`);
  let coastFrames = 0;
  let lost = null;
  for (let i = 0; i < 40 && !lost; i++) {
    const next = P.stepPerception(f, { contacts: [], linkQuality: 90, speedMps: 0 }, 0.1);
    lost = P.trackEdges(f, next).find((e) => e.kind === 'LOST');
    f = next;
    if (f.tracks[0]?.state === 'COASTING') coastFrames++;
  }
  check('unseen, it coasts with falling confidence, then is dropped', coastFrames > 3 && coastFrames <= P.MAX_COAST_FRAMES && lost?.id === 'SQD-1', `${coastFrames} coasted frames`);
  let poor = P.createPerceptionFrame();
  for (let i = 0; i < 30; i++) poor = P.stepPerception(poor, { contacts: [c], linkQuality: 20, speedMps: 0 }, 0.1);
  check('over a poor link a track never gets as sure', poor.tracks[0].confidence < conf * 0.5, `${poor.tracks[0].confidence.toFixed(2)} at link 20`);

  // On the field: the patrol robot ahead of a camera, seen; behind a wall, not.
  const THREE = await import('three');
  const { ActorSystem } = await import('../src/world/Actors.js');
  const live = new TerrainSite({}, { ...YANGPYEONG, stations: YANGPYEONG.stations.map((s) => ({ ...s })) });
  live.field = field;
  live.meta = meta;
  live._prepareGround();
  live._buildMask();
  live._buildAnalysis();
  const act = new ActorSystem(live, { deconflict: false });
  act.update(10);
  const q = act.get('PATROL-Q1');
  const ex = q.x + Math.sin(q.yaw) * 8;
  const ez = q.z + Math.cos(q.yaw) * 8;
  const cam = new THREE.PerspectiveCamera(70, 1.6, 0.05, 500);
  cam.position.set(ex, field.groundY(ex, ez) + 1.6, ez);
  cam.lookAt(q.x, field.groundY(q.x, q.z) + 0.3, q.z);
  cam.updateMatrixWorld(true);
  const fwd = cam.getWorldDirection(new THREE.Vector3());
  const eye = { x: ex, z: ez, yaw: Math.atan2(fwd.x, fwd.z), viewProjection: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements };
  const seen = P.observeActors(act.actors, eye, () => true, 90);
  const hidden = P.observeActors(act.actors, eye, () => false, 90);
  const qo = seen.find((o) => o.id === 'PATROL-Q1');
  check('the patrol robot 8 m ahead of the camera is observed, dead ahead, with a detector score', !!qo && Math.abs(qo.rangeM - 8) < 0.5 && Math.abs(qo.bearingDeg) < 3 && qo.quality > 0 && qo.className === 'ROBOT' && !hidden.length, qo ? `${qo.rangeM.toFixed(1)} m, ${qo.bearingDeg.toFixed(1)} deg, q ${qo.quality.toFixed(2)}` : 'unseen');
}

/* ---- after-action review: the twin's clips, gates and sign-off ---------- */
{
  const A = await import('../src/data/AarReview.js');
  const frames = [];
  for (let i = 0; i < 600; i++) {
    const ts = i / 10;
    frames.push({ t: 'f', ts, head: [480 + (i < 300 ? i * 0.1 : 30), 9, 10, 0, 0, 0, 1], m: [0, 0, 0, 0, 90, 2, 12, 6, 0, -1, i >= 100 && i < 200 ? 60 : 90, 90, 90, 90, 90], lz: [500, 0, 2, -1, 0], en: [0, i >= 400 ? 200 : 900, 300, 0] });
  }
  const events = [{ t: 'e', ts: 35, e: 'safety', d: { edge: 'RAISED', code: 'KEEPOUT_BREACH', ko: '접근금지구역 진입', detail: '실사격 통제선 · 경계 3 m 침범' } }];
  const ep = { id: 'ep1', task: 'f01_patrol', duration: 59.9, frames, events };
  const props = A.proposeClips([ep]);
  const kinds = (k) => props.filter((p) => p.key.includes(`:${k}:`));
  check('the recording proposes its own clips: a safety raise, a low pack, the detector’s link span', kinds('safety').length === 1 && kinds('power').length === 1 && kinds('event').some((p) => p.eventCode === 'COM_LINK_DEGRADED'), props.map((p) => p.key.split(':')[1]).join(' '));
  check('a derived link run the detector already covers is suppressed by its seed', kinds('link').length === 0);
  // Without RTK, localization drift spans the whole run; it must not swallow the rest.
  const drifting = { ...ep, id: 'ep2', frames: frames.map((f) => ({ ...f, lz: [200, 0, 2, 0, 0] })) };
  const dp = A.proposeClips([drifting]);
  check('a run-long drift span does not suppress a safety raise or a low pack on other channels', dp.some((p) => p.eventCode === 'RDY_LOCALIZATION_DRIFT') && dp.some((p) => p.key.includes(':safety:')) && dp.some((p) => p.key.includes(':power:')), dp.map((p) => p.eventCode || p.key.split(':')[1]).join(' '));
  check('proposals carry a suggested cause, never a verdict or an instruction', props.every((p) => p.outcome === undefined && p.instruction === undefined && p.cause));
  let r = A.createReview({ id: 'AAR-T', siteId: 'yangpyeong', at: 0 });
  for (const p of props) r = A.acceptProposal(r, p, 'MISSION_PATROL', 1);
  check('accepted proposals stop scoring what they cover', A.proposeClips([ep], r.clips).every((p) => p.score === 0));
  const cov0 = A.reviewCoverage(r, [ep]);
  let gates = A.reviewGates(r, cov0);
  check('unjudged, uninstructed clips fail the gates and cannot be signed', !gates.find((g) => g.id === 'LABELED').pass && !gates.find((g) => g.id === 'INSTRUCTED').pass && !A.canSignOff(gates) && A.signReview(r, 'X', '', 2, gates).signOff === null);
  const safety = r.clips.find((c) => c.key.includes(':safety:'));
  r = A.judgeClip(r, safety.id, 'FAILURE', 'NONE', 3);
  check('a failure with no cause is not trainable', !A.isTrainable(r.clips.find((c) => c.id === safety.id)));
  for (const c of r.clips) r = A.updateClip(A.judgeClip(r, c.id, c.key.includes(':safety:') ? 'FAILURE' : 'SUCCESS', c.key.includes(':safety:') ? 'OPERATOR' : 'NONE', 4), c.id, { instruction: '순찰로를 따라 검문소까지 이동하라' }, 4);
  r = { ...r, intent: '순찰 경로 확인', narrative: '통제선을 한 번 침범', sustain: ['링크 저하 구간 우회'], improve: ['통제선 경계 확인'] };
  const cov = A.reviewCoverage(r, [ep]);
  gates = A.reviewGates(r, cov);
  check('judged, explained, instructed, routed and covered: every gate but the signature passes', gates.filter((g) => g.id !== 'SIGNED').every((g) => g.pass) && cov.trainable === r.clips.length && cov.eventPercent === 100, gates.filter((g) => !g.pass).map((g) => g.id).join(','));
  r = A.signReview(r, '중대장', '', 5, gates);
  const pkg = A.buildAarPackage(r, [ep]);
  check('signed, the package is trainable and carries the narrative and every clip', pkg.trainable && pkg.review.sign_off.by === '중대장' && pkg.clips.every((c) => c.trainable) && pkg.tally.outcomes.FAILURE === 1);
}

/* ---- detections: the twin's projection, against a known camera --------- */
{
  const THREE = await import('three');
  const D = await import('../src/viz/Detections.js');
  const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 500);
  cam.position.set(0, 1, 10);
  cam.lookAt(0, 1, 0);
  cam.updateMatrixWorld(true);
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
  const person = (yaw, z = 0) => ({ center: { x: 0, y: 1, z }, size: { x: 0.6, y: 1.8, z: 0.4 }, yaw });
  const g = D.projectBox(person(0), vp);
  check('a box dead ahead projects to the middle of the frame, whole', Math.abs(g.box.x + g.box.width / 2 - 0.5) < 1e-6 && Math.abs(g.box.y + g.box.height / 2 - 0.5) < 1e-6 && !g.truncated && g.onScreenRatio === 1);
  check('its front face shows when it faces the camera, not when it walks away', g.frontFaceVisible && !D.projectBox(person(Math.PI), vp).frontFaceVisible && g.edges.filter((e) => e.hidden).length === 3);
  check('a box behind the camera is nothing, one through the near plane is truncated', D.projectBox(person(0, 20), vp) === null && D.projectBox({ center: { x: 0, y: 1, z: 10 }, size: { x: 1, y: 1, z: 4 }, yaw: 0 }, vp).truncated);
  check('the detector is sure of a big, whole, clear object on a good link', D.detectionQuality({ frameArea: 0.02, visibility: 1, onScreenRatio: 1, linkQuality: 100 }) === 1 && D.detectionQuality({ frameArea: 0.005, visibility: 1, onScreenRatio: 1, linkQuality: 100 }) === 0.5);
  check('...less of a hidden half, cut off, or over a poor link', D.detectionQuality({ frameArea: 0.02, visibility: 0.5, onScreenRatio: 1, linkQuality: 100 }) === 0.5 && Math.abs(D.detectionQuality({ frameArea: 0.02, visibility: 1, onScreenRatio: 0, linkQuality: 0 }) - 0.45 * 0.62) < 1e-9);
  check('the twin’s dither: deterministic, in [-1, 1]', D.sensorNoise(12345) === D.sensorNoise(12345) && Array.from({ length: 200 }, (_, i) => D.sensorNoise(i)).every((v) => v >= -1 && v <= 1));
  // A frame: the person fully in the mask, then half hidden, then nearly all.
  const W = 320;
  const H = 200;
  const fill = (frac) => {
    const inst = new Uint16Array(W * H);
    const [x0, y0, w, h] = [g.box.x * W, g.box.y * H, g.box.width * W, g.box.height * H];
    const want = Math.round(w * h * D.CLASS_FILL.person * frac);
    let k = 0;
    for (let y = Math.ceil(y0); y < y0 + h && k < want; y++) for (let x = Math.ceil(x0); x < x0 + w && k < want; x++, k++) inst[y * W + x] = 7;
    return inst;
  };
  const obj = [{ id: 'SQD-9', kind: 'person', cls: 16, instance: 7, box: person(0) }];
  const run = (frac, frameIndex = 3) => D.frameDetections(obj, { viewProjection: vp, width: W, height: H, inst: fill(frac), linkQuality: 90, frameIndex })[0];
  const whole = run(1);
  const half = run(0.5);
  const gone = run(0.08);
  check('visibility is what the mask saw over what the class fills', Math.abs(whole.visibility - 1) < 0.03 && Math.abs(half.visibility - 0.5) < 0.03, `${whole.visibility} / ${half.visibility}`);
  check('an object mostly hidden keeps its ground truth but is not detected', gone.detector === null && gone.amodal_box_px[2] > 0 && gone.visible_px > 0);
  check('the modal box sits inside the amodal one', whole.modal_box_px[0] >= whole.amodal_box_px[0] - 1 && whole.modal_box_px[1] >= whole.amodal_box_px[1] - 1);
  check('the detector box wobbles the same way for the same frame, and moves frame to frame', JSON.stringify(run(0.5, 3).detector) === JSON.stringify(half.detector) && JSON.stringify(run(0.5, 4).detector.box_px) !== JSON.stringify(half.detector.box_px), `${half.detector.box_px} vs ${run(0.5, 4).detector.box_px}`);
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `\nterrain smoke: ${failed} FAILURES` : '\nall terrain smoke tests passed');
process.exit(failed ? 1 : 0);

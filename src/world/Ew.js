/**
 * Telling a radio shadow from a jammer, on the 양평 ground.
 *
 * The relay link already prices terrain and wood. What it cannot see is an
 * adversary: jamming leaves the signal where the terrain put it and raises
 * the noise floor instead, and a single quality figure cannot tell the two
 * apart. The operations console separates them with two readings -- signal
 * against prediction, noise against the quiet floor -- and so does this.
 * Ported from the twin's `app/ew-environment.ts` (doctrine FM 3-12,
 * ATP 3-12.3; MIJI report vocabulary):
 *
 *  - the jammer's power crosses the same ground through the same path loss
 *    and Deygout diffraction the link budget uses, so a ridge between the
 *    emitter and the receiver protects the receiver by exactly what it would
 *    cost a friendly transmitter -- the jammed volume has terrain structure;
 *  - noise powers sum in watts, not decibels;
 *  - a 3 dB rise (a doubling of noise power) is interference; every dB of
 *    rise costs a dB of margin, at the link budget's own points-per-dB;
 *  - electronic defilade is quiet ground near you that still reaches the relay.
 *
 * Nothing here detects jamming. The emitter is declared (a drill), and from
 * there every step is the path a real report would take -- the twin's own
 * arrangement. The drill emitter's power is this app's figure, sized to the
 * 193 m field (the twin's AO is 15x larger).
 *
 * Pure module.
 */

import { lineOfSight, linkQuality, pathLossDb, LINK_FULL_SCALE_DB, MIN_USABLE_LINK_QUALITY } from './FieldAnalysis.js';

export const EW_POLICY = { baselineNoiseDbm: -103, noiseRiseThresholdDb: 3, signalShortfallDb: LINK_FULL_SCALE_DB / 4 };
export const CAUSES = { NOMINAL: 0, TERRAIN_MASK: 1, JAMMED: 2, EQUIPMENT_FAULT: 3 };
export const CAUSE_KO = { NOMINAL: '정상', TERRAIN_MASK: '지형 차폐', JAMMED: '전자 방해', EQUIPMENT_FAULT: '장비 이상' };

/**
 * The drill emitter: a low-power training source on the slope east of the
 * camp, 1.2 m up. Sized so the drill does something on this field -- bay 03's
 * radio (+6.8 dB of noise) and about a quarter of the ground jammed, with
 * quiet ground a short walk west -- not a figure for a real jammer.
 */
export const DRILL_JAMMERS = [{ id: 'EW-1', label: '훈련용 방해원', x: 480, z: 20, heightM: 1.2, erpDbm: -10, active: false }];

/**
 * Drill levels: the training source as above, and a barrage 20 dB stronger
 * that takes most of the field below a usable link -- the case the
 * lost-comms contingency exists for.
 */
export const EW_LEVELS = [
  { id: 'off', ko: '꺼짐', erpDbm: null },
  { id: 'training', ko: '훈련', erpDbm: -10 },
  { id: 'barrage', ko: '집중 방해', erpDbm: 10 },
];

const sumDbm = (values) => 10 * Math.log10(values.reduce((t, d) => t + 10 ** (d / 10), 0));

/** The noise floor a receiver `recvH` m up at (x, z) sees from every active emitter. */
export function noiseFloorAt(field, x, z, jammers, recvH = 1.5, policy = EW_POLICY) {
  const contributors = [];
  for (const j of jammers) {
    if (!j.active) continue;
    const los = lineOfSight(field, { x: j.x, z: j.z }, j.heightM, { x, z }, recvH, null, 1);
    const dbm = j.erpDbm - pathLossDb(Math.max(1, los.distanceM)) - los.diffractionDb;
    contributors.push({ id: j.id, label: j.label, dbm, distanceM: los.distanceM, shadowed: los.blocked });
  }
  contributors.sort((a, b) => b.dbm - a.dbm);
  const noiseDbm = sumDbm([policy.baselineNoiseDbm, ...contributors.map((c) => c.dbm)]);
  return { noiseDbm, riseDb: Math.max(0, noiseDbm - policy.baselineNoiseDbm), contributors };
}

/**
 * Which it is, read in the twin's order: a raised floor first (marginal
 * terrain does not stop being jammed as well), then an indicted receiver,
 * then a path the model itself says is poor.
 */
export function classifyDegradation(predicted, observed, noise, policy = EW_POLICY) {
  const effective = Math.max(0, Math.min(100, Math.round(observed - (noise.riseDb / LINK_FULL_SCALE_DB) * 100)));
  const shortfallDb = ((predicted - observed) / 100) * LINK_FULL_SCALE_DB;
  let cause = 'NOMINAL';
  if (noise.riseDb >= policy.noiseRiseThresholdDb) cause = 'JAMMED';
  else if (shortfallDb >= policy.signalShortfallDb) cause = 'EQUIPMENT_FAULT';
  else if (observed < MIN_USABLE_LINK_QUALITY) cause = 'TERRAIN_MASK';
  return { cause, code: CAUSES[cause], ko: CAUSE_KO[cause], effective, noiseRiseDb: noise.riseDb, attributed: cause === 'JAMMED' ? noise.contributors : [] };
}

/**
 * The nearest-best quiet ground within `maxMoveM` that still reaches the
 * relay: noise under the threshold and a usable link, scored on link quality
 * less the walk. Null when not jammed.
 */
export function findDefilade(field, x, z, jammers, relay, canopy, { maxMoveM = 60, step = 4, recvH = 1.5, walkable = null } = {}) {
  const here = noiseFloorAt(field, x, z, jammers, recvH);
  if (here.riseDb < EW_POLICY.noiseRiseThresholdDb) return null;
  let best = null;
  for (let dz = -maxMoveM; dz <= maxMoveM; dz += step) {
    for (let dx = -maxMoveM; dx <= maxMoveM; dx += step) {
      const d = Math.hypot(dx, dz);
      if (d > maxMoveM) continue;
      const cx = x + dx;
      const cz = z + dz;
      if (!field.inside(cx, cz) || (walkable && !walkable(cx, cz))) continue;
      const n = noiseFloorAt(field, cx, cz, jammers, recvH);
      if (n.riseDb >= EW_POLICY.noiseRiseThresholdDb) continue;
      const q = linkQuality(lineOfSight(field, { x: cx, z: cz }, recvH, relay, relay.mast, canopy));
      if (q < MIN_USABLE_LINK_QUALITY) continue;
      // A link point per metre walked. The twin's ten per kilometre prices a
      // relay vehicle's reposition; for an operator on foot it would send them
      // 60 m for one point of link.
      const score = q - d;
      if (!best || score > best.score) {
        const bearing = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        best = { x: cx, z: cz, moveM: Math.round(d), bearingDeg: Math.round(bearing), noiseRiseDb: n.riseDb, link: q, reliefDb: here.riseDb - n.riseDb, score };
      }
    }
  }
  return best;
}

const DIRS_KO = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
export const bearingKo = (deg) => DIRS_KO[Math.round(deg / 45) % 8];

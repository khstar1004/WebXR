/**
 * The operator's robot's perception, as the operations console models it:
 * which moving objects it is tracking, how sure it is of each, and what state
 * its camera streams are in over the link it has.
 *
 * The twin's `app/perception-stack.ts`. Ported, not reinvented:
 *  - the tracker: association by identity (the scene knows which actor an
 *    observation came from), confidence easing toward a ceiling while observed
 *    (rate 2.4/s, scaled by link: x clamp(link / 70, 0.35, 1)), a new track
 *    starting at 45 % of its ceiling (0.2..0.7), NEW for its first 0.6 s, then
 *    TRACKED; unobserved, it COASTs on its last range and closing speed with
 *    confidence decaying 0.88 per 0.1 s, and is dropped after 24 coasted
 *    frames or under 0.18.
 *  - the ceiling: the detector's own score when the object is framed (from
 *    `Detections.js`, the projection port), with the twin's class bias; the
 *    range-and-class estimate otherwise.
 *  - the streams (front RGB and depth, rear RGB, thermal, LiDAR 360): lost
 *    under their own link floor; otherwise quality = link - motion cost, and
 *    from it fps, bitrate, latency and drops, the twin's adaptive-encoder order.
 *
 * This app's: an observation is a real one. A moving actor counts as seen when
 * it is inside the sensor range, projects into the operator's own camera, and
 * the ground and the wood leave the sightline open (`FieldAnalysis.lineOfSight`
 * with the canopy, the same rule the range OP sees by). The twin's analytic
 * LiDAR statistics are not carried: nothing here sweeps rays.
 *
 * Pure: no three.js, no DOM.
 */

import { projectBox, detectionQuality, sensorNoise } from './Detections.js';

export const PERCEPTION_STREAM_SPECS = [
  { id: 'rgb-front', korean: '전방 RGB', modality: 'RGB', nominalFps: 30, nominalBitrateMbps: 6.2, minLinkQuality: 22 },
  { id: 'depth-front', korean: '전방 뎁스', modality: 'DEPTH', nominalFps: 30, nominalBitrateMbps: 4.4, minLinkQuality: 28 },
  { id: 'rgb-rear', korean: '후방 RGB', modality: 'RGB', nominalFps: 24, nominalBitrateMbps: 3.1, minLinkQuality: 30 },
  { id: 'thermal', korean: '열상', modality: 'THERMAL', nominalFps: 30, nominalBitrateMbps: 2.4, minLinkQuality: 18 },
  { id: 'lidar-360', korean: '라이다 360', modality: 'LIDAR', nominalFps: 20, nominalBitrateMbps: 9.6, minLinkQuality: 34 },
];
export const DEFAULT_SENSOR_RANGE_M = 48;
export const MAX_COAST_FRAMES = 24;
export const MIN_TRACK_CONFIDENCE = 0.18;
export const TRACK_STATE_CODES = { NEW: 0, TRACKED: 1, COASTING: 2 };
export const STREAM_STATUS_CODES = { nominal: 0, degraded: 1, lost: 2 };
/** The twin's detection classes for this field's actors. */
export const ACTOR_CLASS = { person: 'PERSON', vehicle: 'VEHICLE', quadruped: 'ROBOT' };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Stream health from the link budget and the platform's motion. */
export function sampleStreams({ linkQuality, speedMps, frameIndex }) {
  const link = clamp(linkQuality || 0, 0, 100);
  const motionCost = clamp(Math.max(0, speedMps || 0) / 6, 0, 0.35);
  return PERCEPTION_STREAM_SPECS.map((spec, i) => {
    if (link < spec.minLinkQuality) return { ...spec, fps: 0, latencyMs: 0, bitrateMbps: 0, dropPercent: 100, status: 'lost' };
    const dither = Math.abs(sensorNoise(frameIndex * 8 + i));
    const quality = clamp(link / 100 - motionCost * (spec.modality === 'LIDAR' ? 0.2 : 1), 0.08, 1);
    return {
      ...spec,
      fps: Math.max(1, Math.round(spec.nominalFps * clamp(quality * 1.12, 0.2, 1))),
      bitrateMbps: spec.nominalBitrateMbps * quality,
      latencyMs: 18 + Math.pow(100 - link, 1.5) * 0.34 + dither * 6,
      dropPercent: clamp((1 - quality) * 18 + dither * 1.4, 0, 100),
      status: quality >= 0.72 ? 'nominal' : 'degraded',
    };
  });
}

/** How sure a track can get on this observation. */
export function confidenceCeiling(rangeM, sensorRangeM, className, quality) {
  const bias = className === 'STRUCTURE' ? 0.06 : className === 'UXO' ? -0.12 : className === 'PERSON' ? 0.02 : 0;
  if (Number.isFinite(quality)) return clamp(quality + bias, 0.2, 0.99);
  return clamp(0.42 + clamp(1 - rangeM / Math.max(1, sensorRangeM), 0, 1) * 0.56 + bias, 0.2, 0.99);
}

export const createPerceptionFrame = () => ({ index: 0, elapsedSeconds: 0, streams: sampleStreams({ linkQuality: 100, speedMps: 0, frameIndex: 0 }), tracks: [] });

/**
 * One tracker step: the twin's `stepPerception`, tracker and streams.
 * @param {{contacts:Array<{id:string, className:string, rangeM:number, bearingDeg:number, relativeSpeedMps:number, quality?:number}>, linkQuality:number, speedMps:number, sensorRangeM?:number}} input
 */
export function stepPerception(prev, input, dtSeconds) {
  const dt = clamp(dtSeconds || 0.1, 0.001, 0.5);
  const index = prev.index + 1;
  const range = input.sensorRangeM ?? DEFAULT_SENSOR_RANGE_M;
  const link = clamp(input.linkQuality || 0, 0, 100);
  const observed = new Map(input.contacts.filter((c) => c.rangeM <= range).map((c) => [c.id, c]));
  const tracks = [];
  const seen = new Set();
  for (const t of prev.tracks) {
    const c = observed.get(t.id);
    if (c) {
      seen.add(t.id);
      const ceiling = confidenceCeiling(c.rangeM, range, c.className, c.quality) * clamp(link / 70, 0.35, 1);
      const age = t.ageSeconds + dt;
      tracks.push({ ...t, className: c.className, confidence: clamp(t.confidence + (ceiling - t.confidence) * Math.min(1, dt * 2.4), 0, 1), rangeM: c.rangeM, bearingDeg: c.bearingDeg, relativeSpeedMps: c.relativeSpeedMps || 0, ageSeconds: age, missedFrames: 0, state: age < 0.6 ? 'NEW' : 'TRACKED' });
      continue;
    }
    const missed = t.missedFrames + 1;
    const confidence = t.confidence * Math.pow(0.88, dt * 10);
    if (missed > MAX_COAST_FRAMES || confidence < MIN_TRACK_CONFIDENCE) continue;
    tracks.push({ ...t, confidence, rangeM: Math.max(0.5, t.rangeM + t.relativeSpeedMps * dt), ageSeconds: t.ageSeconds + dt, missedFrames: missed, state: 'COASTING' });
  }
  for (const [id, c] of observed) {
    if (seen.has(id) || prev.tracks.some((t) => t.id === id)) continue;
    tracks.push({ id, className: c.className, confidence: clamp(confidenceCeiling(c.rangeM, range, c.className, c.quality) * 0.45, 0.2, 0.7), rangeM: c.rangeM, bearingDeg: c.bearingDeg, relativeSpeedMps: c.relativeSpeedMps || 0, ageSeconds: 0, missedFrames: 0, state: 'NEW' });
  }
  tracks.sort((a, b) => a.rangeM - b.rangeM);
  return { index, elapsedSeconds: prev.elapsedSeconds + dt, streams: sampleStreams({ linkQuality: link, speedMps: input.speedMps, frameIndex: index }), tracks };
}

/**
 * The field's moving actors as observations from a camera: in range, framed
 * by the camera, and with the ground and the wood leaving the line open.
 * @param {Array} actors ActorSystem actors
 * @param {{x:number,y:number,z:number,yaw:number,viewProjection:number[]}} eye
 * @param {(a:{x:number,z:number}, b:{x:number,z:number}, h:number)=>boolean} clear sightline test
 * @param {Map<string,{x:number,z:number,t:number}>} last previous positions, for closing speed
 */
export function observeActors(actors, eye, clear, linkQuality, last = new Map(), now = 0, sensorRangeM = DEFAULT_SENSOR_RANGE_M) {
  const out = [];
  for (const a of actors) {
    const cls = ACTOR_CLASS[a.kind];
    if (!cls) continue;
    const dx = a.x - eye.x;
    const dz = a.z - eye.z;
    const rangeM = Math.hypot(dx, dz);
    const prev = last.get(a.id);
    const closing = prev && now > prev.t ? (Math.hypot(prev.x - eye.x, prev.z - eye.z) - rangeM) / (now - prev.t) : 0;
    last.set(a.id, { x: a.x, z: a.z, t: now });
    if (rangeM > sensorRangeM) continue;
    const h = a.kind === 'vehicle' ? 1.6 : a.kind === 'person' ? (a.down ? 0.3 : 1.5) : 0.5;
    const gy = a.obj?.position?.y ?? 0;
    const box = { center: { x: a.x, y: gy + h / 2, z: a.z }, size: { x: a.kind === 'vehicle' ? 1.9 : 0.6, y: h, z: a.kind === 'vehicle' ? 3.6 : 0.6 }, yaw: a.yaw };
    const g = projectBox(box, eye.viewProjection);
    if (!g || g.frameArea <= 0) continue;
    if (!clear({ x: eye.x, z: eye.z }, { x: a.x, z: a.z }, h)) continue;
    const bearingDeg = ((((Math.atan2(dx, dz) - eye.yaw) * 180) / Math.PI + 540) % 360) - 180;
    out.push({ id: a.id, className: cls, rangeM, bearingDeg, relativeSpeedMps: -closing, quality: detectionQuality({ frameArea: g.frameArea, visibility: 1, onScreenRatio: g.onScreenRatio, linkQuality }) });
  }
  return out;
}

/**
 * Edges for the episode stream: a track appearing and a track being dropped.
 * @returns {Array<{kind:'NEW'|'LOST', id:string, className:string, rangeM:number, confidence:number}>}
 */
export function trackEdges(prev, next) {
  const before = new Map(prev.tracks.map((t) => [t.id, t]));
  const after = new Map(next.tracks.map((t) => [t.id, t]));
  const out = [];
  for (const [id, t] of after) if (!before.has(id)) out.push({ kind: 'NEW', id, className: t.className, rangeM: Math.round(t.rangeM * 10) / 10, confidence: Math.round(t.confidence * 100) / 100 });
  for (const [id, t] of before) if (!after.has(id)) out.push({ kind: 'LOST', id, className: t.className, rangeM: Math.round(t.rangeM * 10) / 10, confidence: Math.round(t.confidence * 100) / 100 });
  return out;
}

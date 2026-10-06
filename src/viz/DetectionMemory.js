/**
 * What the robot's camera has found, and still believes -- the twin's
 * detection memory (`app/detection-memory.ts`), ported.
 *
 * The tracker (`Perception.js`) is deliberately forgetful: a track that leaves
 * the frame coasts for a couple of seconds and is dropped. That is right for a
 * tracker and wrong for an operator, who should not have to remember the
 * vehicle they drove past two minutes ago. This keeps it, anchored in the
 * world rather than in an image, because the object is still there when the
 * camera is pointing somewhere else.
 *
 * Belief is two numbers. `bestConfidence` is the best look anyone ever got and
 * never falls -- a fact about an observation that happened. `beliefAt()` is
 * what that look is still worth now, and it decays on the class's own
 * half-life: a container does not walk away and a dismount does.
 *
 * Only what the detector reported goes in. A coasting track is the tracker's
 * guess at where something probably still is; remembering guesses would let a
 * record grow more confident the longer nobody saw it.
 *
 * Times are milliseconds on whatever clock the caller keeps (here the
 * episode's perception clock, so a replay decays the same way).
 */

/** How long a sighting of each class stays worth half its confidence, ms. */
export const MEMORY_HALF_LIFE_MS = {
  STRUCTURE: 24 * 60 * 60_000,
  UXO: 2 * 60 * 60_000,
  DEBRIS: 90 * 60_000,
  VEHICLE: 6 * 60_000,
  PERSON: 4 * 60_000,
  ROBOT: 3 * 60_000,
  ANIMAL: 2 * 60_000,
};

/** Belief below which a record is no longer worth drawing. */
export const MIN_MEMORY_BELIEF = 0.06;

/** A runaway guard rather than a working limit; the stalest is evicted first. */
export const MAX_MEMORY_RECORDS = 64;

/** Bumped whenever a stored record's shape changes, so a stale payload is dropped. */
export const DETECTION_MEMORY_FORMAT = 2;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/**
 * Confidence fused across independent observers (noisy-OR). Each observer
 * contributes exactly one term, its own best look: one robot parked in front
 * of a container for a minute is one piece of evidence, not three hundred.
 */
export function fuseObserverLooks(looks) {
  let miss = 1;
  for (const look of looks) miss *= 1 - clamp(finite(look.confidence, 0), 0, 1);
  return clamp(1 - miss, 0, 1);
}

export const createDetectionMemory = () => ({ records: [], totalSightings: 0, updatedAtMs: 0 });

/** What a record's best look is still worth at `nowMs`. */
export function beliefAt(record, nowMs) {
  const halfLife = MEMORY_HALF_LIFE_MS[record.className] ?? 5 * 60_000;
  const age = Math.max(0, finite(nowMs, record.lastSeenMs) - record.lastSeenMs);
  return clamp(record.bestConfidence * Math.pow(0.5, age / halfLife), 0, 1);
}

/** Milliseconds since anyone last saw it. */
export const recordAgeMs = (record, nowMs) => Math.max(0, finite(nowMs, record.lastSeenMs) - record.lastSeenMs);

/**
 * Fold one tick's sightings into the memory.
 *
 * Returns the previous memory object when nothing was seen.
 * @param {{records:object[], totalSightings:number, updatedAtMs:number}} memory
 * @param {{nowMs:number, observerId:string, cameraView:string, sightings:Array<{id:string,label:string,korean:string,className:string,affiliation:string,confidence:number,rangeM:number,position:{x:number,z:number},mapPercent:{left:number,top:number}}>}} input
 */
export function rememberDetections(memory, input) {
  if (input.sightings.length === 0) return memory;
  const nowMs = finite(input.nowMs, memory.updatedAtMs);
  const byId = new Map(memory.records.map((r) => [r.id, r]));

  for (const s of input.sightings) {
    const confidence = clamp(finite(s.confidence, 0), 0, 1);
    const rangeM = Math.max(0, finite(s.rangeM, 0));
    const look = { observerId: input.observerId, confidence, atMs: nowMs, rangeM, cameraView: input.cameraView };
    const existing = byId.get(s.id);
    if (!existing) {
      byId.set(s.id, {
        id: s.id,
        label: s.label,
        korean: s.korean,
        className: s.className,
        affiliation: s.affiliation,
        position: { x: s.position.x, z: s.position.z },
        mapPercent: { left: s.mapPercent.left, top: s.mapPercent.top },
        firstSeenMs: nowMs,
        lastSeenMs: nowMs,
        sightings: 1,
        looks: [look],
        bestConfidence: confidence,
        corroborated: false,
        lastConfidence: confidence,
        bestRangeM: rangeM,
        nearestRangeM: rangeM,
        observerId: input.observerId,
        cameraView: input.cameraView,
        reclassifications: [],
      });
      continue;
    }

    // A glimpse must not drag an established fix across the map: position is
    // a confidence-weighted mean, not the newest reading.
    const weight = confidence;
    const priorWeight = Math.max(1e-6, existing.bestConfidence * existing.sightings);
    const total = priorWeight + weight;
    const position = {
      x: (existing.position.x * priorWeight + s.position.x * weight) / total,
      z: (existing.position.z * priorWeight + s.position.z * weight) / total,
    };
    const mapPercent = {
      left: (existing.mapPercent.left * priorWeight + s.mapPercent.left * weight) / total,
      top: (existing.mapPercent.top * priorWeight + s.mapPercent.top * weight) / total,
    };

    let reclassifications = existing.reclassifications;
    if (existing.className !== s.className) reclassifications = [...reclassifications, { atMs: nowMs, from: existing.className, to: s.className }];
    if (existing.affiliation !== s.affiliation) reclassifications = [...reclassifications, { atMs: nowMs, from: existing.affiliation, to: s.affiliation }];

    // This observer's own term is raised, never added alongside itself.
    const prior = existing.looks.find((l) => l.observerId === input.observerId);
    const looks = prior
      ? existing.looks.map((l) => (l.observerId === input.observerId
        ? { ...l, atMs: nowMs, cameraView: input.cameraView, confidence: Math.max(l.confidence, confidence), rangeM: Math.max(l.rangeM, rangeM) }
        : l))
      : [...existing.looks, look];

    byId.set(s.id, {
      ...existing,
      label: s.label,
      korean: s.korean,
      className: s.className,
      affiliation: s.affiliation,
      position,
      mapPercent,
      lastSeenMs: nowMs,
      sightings: existing.sightings + 1,
      looks,
      bestConfidence: fuseObserverLooks(looks),
      corroborated: looks.length > 1,
      lastConfidence: confidence,
      bestRangeM: Math.max(existing.bestRangeM, rangeM),
      nearestRangeM: Math.min(existing.nearestRangeM, rangeM),
      observerId: input.observerId,
      cameraView: input.cameraView,
      reclassifications,
    });
  }

  let records = [...byId.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  if (records.length > MAX_MEMORY_RECORDS) records = records.slice(0, MAX_MEMORY_RECORDS);
  return { records, totalSightings: memory.totalSightings + input.sightings.length, updatedAtMs: nowMs };
}

/** A stored memory read back, or `undefined` if any of it cannot be trusted. */
export function parseDetectionMemory(raw) {
  if (!raw) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  if (parsed.format !== DETECTION_MEMORY_FORMAT || typeof parsed.memory !== 'object' || parsed.memory === null) return undefined;
  const m = parsed.memory;
  if (!Array.isArray(m.records) || typeof m.totalSightings !== 'number' || typeof m.updatedAtMs !== 'number') return undefined;
  for (const r of m.records) {
    const ok = r
      && typeof r.id === 'string'
      && typeof r.className === 'string'
      && typeof r.affiliation === 'string'
      && r.position && Number.isFinite(r.position.x) && Number.isFinite(r.position.z)
      && r.mapPercent && Number.isFinite(r.mapPercent.left) && Number.isFinite(r.mapPercent.top)
      && Array.isArray(r.looks) && r.looks.length > 0
      && Number.isFinite(r.bestConfidence)
      && Number.isFinite(r.lastSeenMs);
    if (!ok) return undefined;
  }
  return { records: m.records, totalSightings: m.totalSightings, updatedAtMs: m.updatedAtMs };
}

export const serializeDetectionMemory = (memory) => JSON.stringify({ format: DETECTION_MEMORY_FORMAT, memory });

/**
 * Two memories folded into one, per record and per observer: a record both
 * hold keeps the union of the observers that saw it, positions weighted by the
 * evidence behind each rather than by which is newer.
 */
export function mergeDetectionMemories(left, right) {
  if (right.records.length === 0) return left;
  if (left.records.length === 0) return right;
  const byId = new Map(left.records.map((r) => [r.id, r]));
  for (const incoming of right.records) {
    const existing = byId.get(incoming.id);
    if (!existing) {
      byId.set(incoming.id, incoming);
      continue;
    }
    const looksById = new Map(existing.looks.map((l) => [l.observerId, l]));
    for (const l of incoming.looks) {
      const p = looksById.get(l.observerId);
      looksById.set(l.observerId, p
        ? { ...p, confidence: Math.max(p.confidence, l.confidence), rangeM: Math.max(p.rangeM, l.rangeM), atMs: Math.max(p.atMs, l.atMs) }
        : l);
    }
    const looks = [...looksById.values()];
    const lw = Math.max(1e-6, existing.bestConfidence * existing.sightings);
    const rw = Math.max(1e-6, incoming.bestConfidence * incoming.sightings);
    const total = lw + rw;
    const newer = incoming.lastSeenMs >= existing.lastSeenMs ? incoming : existing;
    byId.set(incoming.id, {
      ...newer,
      position: {
        x: (existing.position.x * lw + incoming.position.x * rw) / total,
        z: (existing.position.z * lw + incoming.position.z * rw) / total,
      },
      mapPercent: {
        left: (existing.mapPercent.left * lw + incoming.mapPercent.left * rw) / total,
        top: (existing.mapPercent.top * lw + incoming.mapPercent.top * rw) / total,
      },
      firstSeenMs: Math.min(existing.firstSeenMs, incoming.firstSeenMs),
      lastSeenMs: Math.max(existing.lastSeenMs, incoming.lastSeenMs),
      sightings: existing.sightings + incoming.sightings,
      looks,
      bestConfidence: fuseObserverLooks(looks),
      corroborated: looks.length > 1,
      bestRangeM: Math.max(existing.bestRangeM, incoming.bestRangeM),
      nearestRangeM: Math.min(existing.nearestRangeM, incoming.nearestRangeM),
      reclassifications: [...existing.reclassifications, ...incoming.reclassifications].sort((a, b) => a.atMs - b.atMs),
    });
  }
  let records = [...byId.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  if (records.length > MAX_MEMORY_RECORDS) records = records.slice(0, MAX_MEMORY_RECORDS);
  return { records, totalSightings: left.totalSightings + right.totalSightings, updatedAtMs: Math.max(left.updatedAtMs, right.updatedAtMs) };
}

/** The furthest range each class was actually detected at, metres -- measured here, not quoted from a datasheet. */
export function detectionRangeByClass(memory) {
  const ranges = {};
  for (const r of memory.records) {
    if (ranges[r.className] === undefined || r.bestRangeM > ranges[r.className]) ranges[r.className] = r.bestRangeM;
  }
  return ranges;
}

export function summarizeDetectionMemory(memory, nowMs) {
  let live = 0;
  let hostile = 0;
  let unidentified = 0;
  let corroborated = 0;
  let furthest = 0;
  const observers = new Set();
  for (const r of memory.records) {
    if (beliefAt(r, nowMs) >= MIN_MEMORY_BELIEF) live++;
    if (r.affiliation === 'hostile') hostile++;
    if (r.affiliation === 'unknown') unidentified++;
    if (r.corroborated) corroborated++;
    for (const l of r.looks) observers.add(l.observerId);
    furthest = Math.max(furthest, r.bestRangeM);
  }
  return {
    records: memory.records.length,
    live,
    faded: memory.records.length - live,
    hostile,
    unidentified,
    corroborated,
    observers: observers.size,
    totalSightings: memory.totalSightings,
    furthestDetectionM: furthest,
    freshest: memory.records[0],
  };
}

/** Records worth drawing: still believed, then hostile or unidentified first, then recent. */
export function activeRecords(memory, nowMs) {
  const priority = (r) => (r.affiliation === 'hostile' ? 2 : r.affiliation === 'unknown' ? 1 : 0);
  return memory.records
    .filter((r) => beliefAt(r, nowMs) >= MIN_MEMORY_BELIEF)
    .sort((a, b) => priority(b) - priority(a) || b.lastSeenMs - a.lastSeenMs);
}

/**
 * An episode's events in the operations console's own taxonomy.
 *
 * A field episode already records, frame by frame, what the twin's models say
 * about the ground under the robot, its link, its position estimate, the
 * moving actors and the safety envelope. The console reads the same signals
 * through the twin's `app/event-detection.ts` (stage one: deterministic
 * detectors, stage two: evidence fusion) and files what it finds under
 * `app/event-taxonomy.ts`. Cutting a recorded episode with those same rules
 * gives the corpus event labels the console would have given the same run --
 * filterable by code, and versioned (`EVENT_TAXONOMY_VERSION`) so rows cut
 * under different definitions are never mixed.
 *
 * Ported, not reinvented: the codes, names, families, severities and
 * triggers of the cards used here; each detector's rule, evidence sources and
 * strength; the fusion (confidence = 40 + 35 x corroboration ratio + 25 x
 * strength, corroborated when as many distinct channels agree as the card
 * requires); each card's capture window (pre- and post-roll, seconds).
 *
 * Mapped to this field's signals (the frame channels named):
 *   MOB_SLOPE_UNSAFE        the humanoid's mobility is NO-GO under the head (m)
 *   MOB_COLLISION_RISK      proximity to a moving actor at STOP or worse (px)
 *   MOB_GEOFENCE            inside an authored keep-out zone (sf)
 *   RDY_LOCALIZATION_DRIFT  sigma over the navigation margin, after a first fix (lz)
 *   COM_LINK_DEGRADED       effective relay link under direct (80) (m)
 *   COM_LINK_LOST           out of contact under the lost-comms monitor (lc)
 *   RDY_ENERGY_RESERVE      a robot sent to charge at its reserve ('charge' events)
 * The console's other cards (telemetry staleness, command refusal, unknown
 * contacts, authority locks, operator acknowledgement) have no signal here
 * and are not guessed at.
 *
 * Pure: no DOM, no clock.
 */

export const EVENT_TAXONOMY_VERSION = '1.0.0';
export const CONFIDENCE_FLOOR = 40;
const CORROBORATION_WEIGHT = 35;
const STRENGTH_WEIGHT = 25;
/** Frames this far apart still belong to one span, seconds. */
const SPAN_GAP_S = 1;
/** The navigation margin the localization grade uses (`Localization.js` NAV_MARGIN_M.HUMANOID). */
const HUMANOID_MARGIN_M = 0.34;
const MIN_DIRECT_LINK_QUALITY = 80;

/** The twin's cards for the codes this field can raise. */
export const EVENT_CARDS = {
  MOB_COLLISION_RISK: { name: '충돌 위험 접근', family: 'MOBILITY', severity: 'WARNING', corroboration: 1, preRollS: 20, postRollS: 15, trigger: '전방 감시가 다른 자산을 원인으로 지목했고, 안전 여유가 제동 거리 아래로 내려간 상태' },
  MOB_SLOPE_UNSAFE: { name: '기동 불가 경사', family: 'MOBILITY', severity: 'WARNING', corroboration: 2, preRollS: 25, postRollS: 20, trigger: '지형 탐침이 플랫폼 등판 한계를 넘는 경사를 진행 방향에서 확인한 상태' },
  MOB_GEOFENCE: { name: '통제선 이탈 위험', family: 'MOBILITY', severity: 'CRITICAL', corroboration: 2, preRollS: 30, postRollS: 30, trigger: '현재 속도와 방향이면 통제선까지 남은 시간이 정지 거리보다 짧아지는 상태' },
  RDY_ENERGY_RESERVE: { name: '복귀 예비 전력 임계', family: 'READINESS', severity: 'WARNING', corroboration: 1, preRollS: 20, postRollS: 30, trigger: '남은 전력에서 복귀 비용을 뺀 예비 여유가 정책 기준 아래로 내려간 상태' },
  RDY_LOCALIZATION_DRIFT: { name: '측위 신뢰도 붕괴', family: 'READINESS', severity: 'WARNING', corroboration: 1, preRollS: 30, postRollS: 30, trigger: '위치 불확실성이 경로 계획이 쓰는 여유를 넘어서, 계획한 간격을 더 이상 보장할 수 없는 상태' },
  COM_LINK_DEGRADED: { name: '링크 저하 · 저장 후 전달', family: 'COMMS', severity: 'WARNING', corroboration: 1, preRollS: 20, postRollS: 20, trigger: '링크 품질이 백본의 직접 전송 기준 아래로 내려가 명령이 큐로 전환된 상태' },
  COM_LINK_LOST: { name: '지휘 노드 단절', family: 'COMMS', severity: 'CRITICAL', corroboration: 2, preRollS: 45, postRollS: 30, trigger: '지형 차폐로 지휘 노드까지 메시 경로가 하나도 남지 않은 상태' },
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const OPERATOR = { id: 'OPERATOR', name: '조작자 휴머노이드' };

/** The twin's fusion: how many channels agree, and how far past the trigger. */
export function fuseSignal(sig) {
  const card = EVENT_CARDS[sig.code];
  const count = new Set(sig.sources).size;
  const required = Math.max(1, card.corroboration);
  return { confidence: Math.round(CONFIDENCE_FLOOR + CORROBORATION_WEIGHT * Math.min(1, count / required) + STRENGTH_WEIGHT * clamp01(sig.strength)), corroborated: count >= required, sourceCount: count, required };
}

/** One frame's signals, by the twin's detectors on this field's channels. */
export function frameSignals(f) {
  const out = [];
  const push = (code, unit, detail, sources, strength) => out.push({ key: `${unit.id}:${code}`, code, unitId: unit.id, unitName: unit.name, detail, sources, strength: clamp01(strength) });
  const m = f.m;
  if (m && m[0] === 2) push('MOB_SLOPE_UNSAFE', OPERATOR, `진행 방향 지형이 HUMANOID 등판 한계를 넘음 · 이격 미상`, ['TERRAIN', 'MOTION_PROBE'], 0.6);
  if (f.px && f.px[0] >= 3) {
    const d = f.px[2] >= 0 ? f.px[2] / 100 : undefined;
    push('MOB_COLLISION_RISK', OPERATOR, `움직이는 객체 접근 · 안전 여유 ${d === undefined ? '미상' : `${d.toFixed(1)} m`}`, ['MOTION_PROBE', 'ROUTE_PLANNER'], d === undefined ? 0.5 : 1 - d / 8);
  }
  if (f.sf && f.sf[3] !== -1 && f.sf[3] < 0) push('MOB_GEOFENCE', OPERATOR, `접근금지구역 경계 ${Math.abs(f.sf[3] / 10).toFixed(1)} m 침범`, ['MOTION_PROBE', 'LOCALIZATION'], clamp01(-f.sf[3] / 100));
  if (f.lz && f.lz[3] !== -1) {
    const sigma = f.lz[0] / 100;
    if (sigma > HUMANOID_MARGIN_M) {
      const ratio = sigma / HUMANOID_MARGIN_M;
      push('RDY_LOCALIZATION_DRIFT', OPERATOR, `위치 불확실성 ${sigma.toFixed(2)} m · 항법 여유 ${HUMANOID_MARGIN_M.toFixed(2)} m 초과`, ['LOCALIZATION'], (ratio - 1) / 2);
    }
  }
  const lost = f.lc && f.lc[0] >= 2;
  if (lost) push('COM_LINK_LOST', OPERATOR, '지휘 노드까지 통신 경로 없음 · 자율 대응 중', ['MESH', 'BACKBONE'], 0.95);
  else if (m && m[10] !== undefined && m[10] >= 0 && m[10] < MIN_DIRECT_LINK_QUALITY) push('COM_LINK_DEGRADED', OPERATOR, `링크 ${m[10]}% · 직접 전송 기준 ${MIN_DIRECT_LINK_QUALITY}% 미만`, ['MESH', 'BACKBONE'], (MIN_DIRECT_LINK_QUALITY - m[10]) / MIN_DIRECT_LINK_QUALITY);
  return out;
}

/**
 * The episode's events: runs of the same signal folded into spans, each with
 * its card, its strongest moment, its fused confidence and the capture window
 * the card asks for (clipped to the episode).
 * @param {{frames:Array, events?:Array, duration?:number}} ep
 */
export function episodeEvents(ep) {
  const frames = ep.frames || [];
  const t1 = ep.duration ?? frames.at(-1)?.ts ?? 0;
  const open = new Map();
  const spans = [];
  const close = (s) => {
    const card = EVENT_CARDS[s.code];
    const fused = fuseSignal({ code: s.code, sources: [...s.sources], strength: s.peak });
    spans.push({
      code: s.code,
      name: card.name,
      family: card.family,
      severity: card.severity,
      unit: s.unitId,
      start_s: round(s.start),
      end_s: round(s.end),
      duration_s: round(s.end - s.start),
      peak_s: round(s.peakAt),
      detail: s.detail,
      sources: [...s.sources],
      confidence: fused.confidence,
      corroborated: fused.corroborated,
      capture: [round(Math.max(0, s.start - card.preRollS)), round(Math.min(t1, s.end + card.postRollS))],
    });
  };
  const feed = (t, sig) => {
    let s = open.get(sig.key);
    if (s && t - s.end > SPAN_GAP_S) {
      close(s);
      open.delete(sig.key);
      s = null;
    }
    if (!s) {
      s = { code: sig.code, unitId: sig.unitId, start: t, end: t, peak: -1, peakAt: t, detail: sig.detail, sources: new Set() };
      open.set(sig.key, s);
    }
    s.end = t;
    for (const x of sig.sources) s.sources.add(x);
    if (sig.strength > s.peak) {
      s.peak = sig.strength;
      s.peakAt = t;
      s.detail = sig.detail;
    }
  };
  for (const f of frames) for (const sig of frameSignals(f)) feed(f.ts ?? 0, sig);
  // A robot sent to charge at its reserve: from the dispatch to the charge's end.
  let reserve = null;
  for (const e of ep.events || []) {
    if (e.e !== 'charge') continue;
    const d = e.d || {};
    if (d.kind === 'OPENED' && d.trigger === 'RESERVE') reserve = { t: e.ts ?? 0, d };
    if (reserve && (d.kind === 'COMPLETED' || d.kind === 'RETURNED')) {
      const unit = { id: d.unit || reserve.d.unit || 'ROBOT', name: d.unit || '' };
      feed(reserve.t, { key: `${unit.id}:RDY_ENERGY_RESERVE`, code: 'RDY_ENERGY_RESERVE', unitId: unit.id, detail: `복귀 예비 여유 소진 · ${reserve.d.name ?? '충전소'} 배차`, sources: ['POWER_MODEL', 'ROUTE_PLANNER'], strength: clamp01((45 - (reserve.d.soc ?? 45)) / 45 + 0.4) });
      const s = open.get(`${unit.id}:RDY_ENERGY_RESERVE`);
      s.end = e.ts ?? s.end;
      close(s);
      open.delete(`${unit.id}:RDY_ENERGY_RESERVE`);
      reserve = null;
    }
  }
  for (const s of open.values()) close(s);
  spans.sort((a, b) => a.start_s - b.start_s || (a.code < b.code ? -1 : 1));
  return spans;
}

const round = (v) => Math.round(v * 100) / 100;

/** A card-sized summary: spans per code and the worst severity. */
export function eventsSummary(spans) {
  const byCode = {};
  for (const s of spans) byCode[s.code] = (byCode[s.code] || 0) + 1;
  const worst = spans.some((s) => s.severity === 'CRITICAL') ? 'CRITICAL' : spans.length ? 'WARNING' : null;
  return { taxonomy_version: EVENT_TAXONOMY_VERSION, count: spans.length, by_code: byCode, worst, spans };
}

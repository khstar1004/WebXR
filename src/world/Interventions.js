/**
 * Which robots need a human right now, and why -- the twin's intervention
 * queue (`app/intervention-queue.ts`), ported.
 *
 * One operator supervising several robots: attention is the scarce resource,
 * so the queue is derived from real state rather than authored, and it ranks.
 * Severity decides the band (critical 200, warning 100, advisory 0); urgency
 * orders within it, so a stopped robot is always above a low battery but the
 * emptier battery leads its own band. Rows are per robot, ordered by each
 * robot's worst flag: a robot both stopped and low is one decision, not two.
 *
 * Span of control is fan-out (Olsen & Wood, CHI 2004): a healthy robot can be
 * left alone NT seconds, each flag occupies the operator IT seconds, and one
 * operator sustains (NT + IT) / IT robots. Assigned over fan-out can exceed 1;
 * past it, robots are waiting on a human.
 *
 * Pure module: no clock, no DOM. The twin's thresholds are kept as they are.
 */

/** The backbone's direct-send threshold (the twin's tactical-analysis). */
export const MIN_DIRECT_LINK_QUALITY = 80;

export const BATTERY_CRITICAL = 25;
export const BATTERY_WARNING = 45;
export const BATTERY_ADVISORY = 60;

const SEVERITY_BASE = { critical: 200, warning: 100, advisory: 0 };
export const SEVERITY_CODES = { critical: 0, warning: 1, advisory: 2 };
export const REASON_CODES = { SAFETY_STOP: 0, LINK_ISOLATED: 1, COMMAND_FAILED: 2, CHARGE_UNREACHABLE: 3, BATTERY: 4, COMMAND_QUEUED: 5, LINK_QUEUED: 6, AUTHORITY_HOLD: 7 };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function flag(unit, reason, severity, title, detail, urgency) {
  return { unitId: unit.id, unitName: unit.name, reason, severity, title, detail, score: SEVERITY_BASE[severity] + clamp(Math.round(urgency), 0, 99) };
}

/**
 * @param {{units:Array<{id:string,name:string,kind:string,battery:number,signal:number,status:string}>,
 *   telemetry?:Array<{unitId:string,safetyState:'clear'|'caution'|'blocked',obstacleSource?:string,obstacleDistanceM?:number}>,
 *   mesh?:{isolatedNodes:string[]}, commandEvents?:Array<{unitId:string,state:string,detail?:string}>,
 *   commandAuthorized?:boolean, strandedIds?:string[]}} input
 */
export function evaluateInterventionQueue({ units, telemetry, mesh, commandEvents, commandAuthorized, strandedIds }) {
  const flags = [];
  const isolated = new Set(mesh?.isolatedNodes ?? []);
  const stranded = new Set(strandedIds ?? []);
  // Only the newest delivery per asset counts, so a retried send clears.
  const latestEvent = new Map();
  for (const e of commandEvents ?? []) if (!latestEvent.has(e.unitId)) latestEvent.set(e.unitId, e);
  // Worst report per asset, so two sources cannot raise the flag twice.
  const motion = new Map();
  for (const r of telemetry ?? []) {
    const held = motion.get(r.unitId);
    if (!held || (held.safetyState !== 'blocked' && r.safetyState === 'blocked')) motion.set(r.unitId, r);
  }

  for (const unit of units) {
    const m = motion.get(unit.id);
    if (m?.safetyState === 'blocked') {
      const distance = Number.isFinite(m.obstacleDistanceM) && (m.obstacleDistanceM ?? 99) < 99 ? `${(m.obstacleDistanceM ?? 0).toFixed(1)} m` : '거리 미상';
      flags.push(flag(unit, 'SAFETY_STOP', 'critical', '충돌 감시 정지', `${m.obstacleSource ?? 'OBSTACLE'} · ${distance} · 자율 주행 중단`, 99));
    }
    if (isolated.has(unit.id)) {
      flags.push(flag(unit, 'LINK_ISOLATED', 'critical', '지휘 노드 단절', '지형 차폐로 메시 경로 없음 · 중계 재배치 또는 이동 필요', 90));
    }
    const latest = latestEvent.get(unit.id);
    if (latest?.state === 'FAILED') {
      flags.push(flag(unit, 'COMMAND_FAILED', 'critical', '명령 전송 실패', latest.detail ?? '프로토콜 전송 실패 · 재전송 또는 강제 전송 필요', 80));
    }
    // A strand is not a battery band: no station is reachable on the charge
    // left, so waiting makes it worse. It outranks every band.
    if (stranded.has(unit.id)) {
      flags.push(flag(unit, 'CHARGE_UNREACHABLE', 'critical', '복귀 불가', `잔량 ${unit.battery}% · 도달 가능한 충전소 없음 · 현장 회수 필요`, 99));
    } else if (unit.battery < BATTERY_CRITICAL) {
      flags.push(flag(unit, 'BATTERY', 'critical', '배터리 임계', `잔량 ${unit.battery}% · 회수 지점 복귀 결심 필요`, BATTERY_CRITICAL - unit.battery + 60));
    } else if (unit.battery < BATTERY_WARNING) {
      flags.push(flag(unit, 'BATTERY', 'warning', '배터리 부족', `잔량 ${unit.battery}% · 임무 지속 시간 재산정 필요`, BATTERY_WARNING - unit.battery + 40));
    } else if (unit.battery < BATTERY_ADVISORY) {
      flags.push(flag(unit, 'BATTERY', 'advisory', '배터리 주의', `잔량 ${unit.battery}% · 교대 계획 확인`, BATTERY_ADVISORY - unit.battery));
    }
    if (latest?.state === 'QUEUED') {
      flags.push(flag(unit, 'COMMAND_QUEUED', 'warning', '명령 대기', latest.detail ?? 'store-and-forward 큐에 적재됨 · 링크 회복 대기', 70));
    }
    // Below the direct-send threshold every command is queued: a supervision
    // problem, not a failure.
    if (unit.signal < MIN_DIRECT_LINK_QUALITY && !isolated.has(unit.id)) {
      flags.push(flag(unit, 'LINK_QUEUED', 'warning', '링크 저하', `링크 ${unit.signal}% · 직접 전송 기준 ${MIN_DIRECT_LINK_QUALITY}% 미만`, MIN_DIRECT_LINK_QUALITY - unit.signal + 20));
    }
    if (unit.status === '잠금' && !commandAuthorized) {
      flags.push(flag(unit, 'AUTHORITY_HOLD', 'advisory', '지휘 승인 대기', 'COMMAND AUTH 잠금 · 지휘관 승인 후 기동 가능', 30));
    }
  }

  flags.sort((a, b) => b.score - a.score || a.unitId.localeCompare(b.unitId));
  const attentionUnitIds = [...new Set(flags.map((f) => f.unitId))];
  return {
    flags,
    groups: groupInterventionFlags(flags),
    attentionUnitIds,
    criticalCount: flags.filter((f) => f.severity === 'critical').length,
    warningCount: flags.filter((f) => f.severity === 'warning').length,
    advisoryCount: flags.filter((f) => f.severity === 'advisory').length,
    nominalCount: units.length - attentionUnitIds.length,
    loadRatio: units.length > 0 ? attentionUnitIds.length / units.length : 0,
  };
}

/** One row per robot, ordered by its worst flag (`flags` arrives sorted). */
export function groupInterventionFlags(flags) {
  const groups = new Map();
  for (const f of flags) {
    const g = groups.get(f.unitId);
    if (g) g.flags.push(f);
    else groups.set(f.unitId, { unitId: f.unitId, unitName: f.unitName, severity: f.severity, score: f.score, flags: [f] });
  }
  return [...groups.values()].sort((a, b) => b.score - a.score || a.unitId.localeCompare(b.unitId));
}

/** Seconds of operator time each flag takes to clear, on the twin console's controls. */
export const INTERACTION_SECONDS = {
  SAFETY_STOP: 90,
  LINK_ISOLATED: 75,
  COMMAND_FAILED: 45,
  BATTERY: 40,
  CHARGE_UNREACHABLE: 180,
  COMMAND_QUEUED: 20,
  LINK_QUEUED: 15,
  AUTHORITY_HOLD: 25,
};

/** How long a healthy robot can be left alone before it needs a look, s. */
export const NOMINAL_NEGLECT_SECONDS = 300;
/** Even a healthy robot costs a glance; fan-out is bounded by attention. */
export const GLANCE_SECONDS = 5;

/** Span of control as fan-out: assigned robots over what one operator can sustain now. */
export function spanOfControlLoad(queue, assignedCount) {
  if (assignedCount <= 0) {
    return { ratio: 0, level: 'nominal', supervised: 0, fanOut: 0, interactionSeconds: GLANCE_SECONDS, neglectSeconds: NOMINAL_NEGLECT_SECONDS };
  }
  const interactionSeconds = queue.flags.reduce((t, f) => t + (INTERACTION_SECONDS[f.reason] ?? 30), 0);
  const demanding = Math.max(1, queue.attentionUnitIds.length);
  const meanInteraction = Math.max(GLANCE_SECONDS, queue.flags.length > 0 ? interactionSeconds / demanding : 0);
  // Neglect time shortens as the fleet degrades.
  const pressure = clamp((queue.criticalCount * 2 + queue.warningCount) / assignedCount, 0, 3);
  const neglectSeconds = NOMINAL_NEGLECT_SECONDS / (1 + pressure);
  const fanOut = (neglectSeconds + meanInteraction) / meanInteraction;
  const ratio = clamp(assignedCount / Math.max(fanOut, 0.01), 0, 4);
  return {
    ratio,
    level: ratio >= 1 ? 'saturated' : ratio >= 0.6 ? 'loaded' : 'nominal',
    supervised: Math.max(0, assignedCount - queue.attentionUnitIds.length),
    fanOut,
    interactionSeconds: meanInteraction,
    neglectSeconds,
  };
}

/** Flag edges between two queues, keyed robot:reason. */
export function interventionEdges(prev, next) {
  const before = new Map((prev?.flags ?? []).map((f) => [`${f.unitId}:${f.reason}`, f]));
  const after = new Map(next.flags.map((f) => [`${f.unitId}:${f.reason}`, f]));
  const out = [];
  for (const [k, f] of after) {
    const p = before.get(k);
    if (!p) out.push({ edge: 'RAISED', key: k, flag: f });
    else if (p.severity !== f.severity) out.push({ edge: 'CHANGED', key: k, flag: f, from: p.severity });
  }
  for (const [k, f] of before) if (!after.has(k)) out.push({ edge: 'CLEARED', key: k, flag: f });
  return out;
}

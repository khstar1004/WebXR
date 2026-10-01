/** Collection sufficiency across mission and adverse-condition dimensions. */

export const COVERAGE_SLOTS = [
  { id: 'baseline', ko: '기준', en: 'BASE', purpose: '정상 환경 성공 시행' },
  { id: 'degraded', ko: '저시정', en: 'DEG', purpose: '상황 주입 없는 지속 저시정 시행' },
  { id: 'incident', ko: '상황', en: 'EVT', purpose: '과업 중 통제 상황 주입' },
  { id: 'acknowledged', ko: '인지', en: 'ACK', purpose: '운용자 인지·대응 기록' },
  { id: 'resilient', ko: '완수', en: 'RES', purpose: '상황 발생 후 임무 완수' },
];

export const INCIDENT_PROFILES = ['visibility', 'storm', 'night', 'compound'];

const valid = (ep) => ep && ep.quality?.grade !== 'X';

export function episodeCoverage(ep) {
  const env = [ep?.environment, ...(ep?.frames || []).map((f) => f.env)].filter(Boolean);
  const vis = env.map((x) => Number(x.visibility_m)).filter(Number.isFinite);
  const minVisibility = vis.length ? Math.min(...vis) : null;
  const envEvents = new Set(env.map((x) => x.event).filter(Boolean));
  for (const e of ep?.events || []) {
    if (e.e === 'environment_change' && e.d?.event) envEvents.add(e.d.event);
  }
  const report = ep?.scenarioReport || null;
  const incidents = report?.incidents || [];
  const hasIncident = envEvents.size > 0 || incidents.length > 0;
  const acknowledged = incidents.some((x) => x.acknowledged_s != null) ||
    (ep?.events || []).some((e) => e.e === 'scenario_state' && e.d?.state === 'acknowledged');
  const usable = valid(ep);
  const success = ep?.result === 'success';
  return {
    min_visibility_m: minVisibility,
    events: [...envEvents],
    baseline: usable && success && !hasIncident && (minVisibility == null || minVisibility >= 80),
    // Steady degraded sensing is a different learning condition from a sudden
    // incident. Keep it separate so one whiteout run cannot satisfy both gates.
    degraded: usable && !hasIncident && minVisibility != null && minVisibility < 80,
    incident: usable && hasIncident,
    acknowledged: usable && hasIncident && acknowledged,
    resilient: usable && hasIncident && success,
  };
}

export function incidentResponse(episodes) {
  const list = Array.isArray(episodes) ? episodes : [episodes];
  const incidents = list.flatMap((ep) => ep?.scenarioReport?.incidents || []);
  const ack = incidents.filter((x) => x.acknowledged_s != null);
  const latencies = ack.map((x) => Number(x.ack_latency_s)).filter(Number.isFinite).sort((a, b) => a - b);
  const median = latencies.length
    ? latencies.length % 2 ? latencies[(latencies.length - 1) / 2] : (latencies[latencies.length / 2 - 1] + latencies[latencies.length / 2]) / 2
    : null;
  return {
    incidents: incidents.length,
    acknowledged: ack.length,
    unacknowledged: incidents.filter((x) => x.ack_required && x.acknowledged_s == null).length,
    median_ack_s: median == null ? null : Math.round(median * 10) / 10,
    resilient_completions: list.filter((ep) => episodeCoverage(ep).resilient).length,
  };
}

export function coverageMatrix(episodes = [], specs = [], opts = {}) {
  const target = Math.max(1, Math.round(typeof opts === 'number' ? opts : opts.target || 1));
  const ids = specs.map((s) => typeof s === 'string' ? s : s.id);
  const title = new Map(specs.map((s) => typeof s === 'string' ? [s, s] : [s.id, s.title || s.id]));
  const official = new Map(specs.map((s) => typeof s === 'string' ? [s, null] : [s.id, s.mission?.officialId || null]));
  const rows = ids.map((taskId) => {
    const eps = episodes.filter((e) => e.task === taskId);
    const classified = eps.map(episodeCoverage);
    const counts = Object.fromEntries(COVERAGE_SLOTS.map((slot) => [slot.id, classified.filter((x) => x[slot.id]).length]));
    const complete = COVERAGE_SLOTS.filter((slot) => counts[slot.id] > 0).length;
    const qualified = COVERAGE_SLOTS.filter((slot) => counts[slot.id] >= target).length;
    const evidenceUnits = COVERAGE_SLOTS.reduce((n, slot) => n + Math.min(target, counts[slot.id]), 0);
    const targetUnits = COVERAGE_SLOTS.length * target;
    return {
      taskId,
      title: title.get(taskId) || taskId,
      officialId: official.get(taskId),
      episodes: eps.length,
      counts,
      complete,
      qualified,
      total: COVERAGE_SLOTS.length,
      target,
      evidenceUnits,
      targetUnits,
      ready: qualified === COVERAGE_SLOTS.length,
      missing: COVERAGE_SLOTS.filter((slot) => counts[slot.id] < target).map((slot) => slot.id),
      deficits: Object.fromEntries(COVERAGE_SLOTS.map((slot) => [slot.id, Math.max(0, target - counts[slot.id])])),
    };
  });
  const completeSlots = rows.reduce((n, row) => n + row.complete, 0);
  const qualifiedSlots = rows.reduce((n, row) => n + row.qualified, 0);
  const totalSlots = rows.length * COVERAGE_SLOTS.length;
  const evidenceUnits = rows.reduce((n, row) => n + row.evidenceUnits, 0);
  const targetUnits = rows.reduce((n, row) => n + row.targetUnits, 0);
  return {
    rows,
    target,
    completeSlots,
    qualifiedSlots,
    totalSlots,
    evidenceUnits,
    targetUnits,
    score: targetUnits ? Math.round((evidenceUnits / targetUnits) * 100) : 0,
    readyTasks: rows.filter((x) => x.ready).length,
    next: rows.find((x) => x.missing.length) || null,
  };
}

/**
 * Choose the run that closes the largest gap on the least-covered mission.
 * This is a collection recommendation only; it never starts or controls a task.
 */
export function recommendNextCollection(matrix, episodes = [], taskId = null) {
  const candidates = matrix.rows
    .filter((row) => !row.ready && (!taskId || row.taskId === taskId))
    .sort((a, b) =>
      (a.evidenceUnits / a.targetUnits) - (b.evidenceUnits / b.targetUnits) ||
      a.episodes - b.episodes ||
      a.taskId.localeCompare(b.taskId));
  const row = candidates[0];
  if (!row) return null;

  const choices = [];
  if (row.deficits.baseline) choices.push({ slot: 'baseline', profileId: 'baseline', gain: 1 });
  if (row.deficits.degraded) choices.push({ slot: 'degraded', profileId: 'degraded', gain: 1 });
  const incidentSlots = ['incident', 'acknowledged', 'resilient'].filter((id) => row.deficits[id]);
  if (incidentSlots.length) {
    const used = Object.fromEntries(INCIDENT_PROFILES.map((id) => [id, 0]));
    for (const ep of episodes) {
      if (ep.task === row.taskId && ep.scenario?.profileId in used) used[ep.scenario.profileId]++;
    }
    const profileId = [...INCIDENT_PROFILES].sort((a, b) => used[a] - used[b])[0];
    choices.push({ slot: incidentSlots[0], profileId, gain: incidentSlots.length });
  }
  choices.sort((a, b) => b.gain - a.gain || a.slot.localeCompare(b.slot));
  const choice = choices[0];
  if (!choice) return null;
  return {
    taskId: row.taskId,
    title: row.title,
    officialId: row.officialId,
    slot: choice.slot,
    profileId: choice.profileId,
    current: row.counts[choice.slot],
    target: row.target,
    gain: choice.gain,
    reason: `${row.officialId || row.taskId} · ${COVERAGE_SLOTS.find((x) => x.id === choice.slot)?.ko || choice.slot} ${row.counts[choice.slot]}/${row.target}`,
  };
}

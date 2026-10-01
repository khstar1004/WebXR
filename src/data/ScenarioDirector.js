/**
 * Reproducible condition drills for the field data factory.
 *
 * Manual weather remains available, but a training dataset needs repeatable
 * adversity: the same baseline, trigger point, duration, acknowledgement, and
 * outcome must be recoverable from the episode header. This director owns that
 * small state machine and never owns robot motion or task authority.
 */

export const SCENARIO_PROFILES = {
  manual: {
    id: 'manual', ko: '수동 통제', en: 'MANUAL', baseline: null, incidents: [],
    purpose: '운용자가 환경과 상황을 직접 통제',
  },
  baseline: {
    id: 'baseline', ko: '기준 수집', en: 'BASELINE', baseline: 'clear', incidents: [],
    purpose: '정상 시정 기준 성공 데이터를 확보',
  },
  degraded: {
    id: 'degraded', ko: '지속 저시정', en: 'STEADY DEGRADED', baseline: 'fog', incidents: [],
    baselinePatch: { visibility: 55, fogLevel: 0.88, light: 0.50 },
    purpose: '상황 주입 없이 지속되는 저시정 조건의 과업 데이터를 확보',
  },
  visibility: {
    id: 'visibility', ko: '시야 상실 대응', en: 'VISIBILITY LOSS', baseline: 'overcast',
    incidents: [{ id: 'VIS-LOSS-01', event: 'whiteout', atStep: 0, duration: 8, ackRequired: true }],
    purpose: '과업 중 급격한 시정 저하의 인지·계속 수행·복구를 측정',
  },
  storm: {
    id: 'storm', ko: '돌풍성 폭우', en: 'STORM RESPONSE', baseline: 'rain',
    incidents: [{ id: 'RAIN-BURST-01', event: 'rainBurst', atStep: 1, duration: 10, ackRequired: true }],
    purpose: '젖은 노면과 돌풍성 강우 중 조작·기동 안정성을 측정',
  },
  night: {
    id: 'night', ko: '야간 조명 상실', en: 'NIGHT LIGHT LOSS', baseline: 'night',
    incidents: [{ id: 'LIGHT-LOSS-01', event: 'blackout', atStep: 1, duration: 7, ackRequired: true }],
    purpose: '저조도 과업 중 조명 상실 인지와 임무 복귀를 측정',
  },
  compound: {
    id: 'compound', ko: '복합 악조건', en: 'COMPOUND', baseline: 'fog',
    incidents: [
      { id: 'CMP-VIS-01', event: 'whiteout', atStep: 0, duration: 5, ackRequired: true },
      { id: 'CMP-LIGHT-02', event: 'blackout', atStep: 2, duration: 6, ackRequired: true },
    ],
    purpose: '연속 악조건에서 상황 인지와 과업 연속성을 평가',
  },
};

const copy = (v) => JSON.parse(JSON.stringify(v));
const r1 = (n) => Math.round(Number(n || 0) * 10) / 10;

function fingerprint(taskId, profileId, seed) {
  let h = 2166136261;
  for (const c of `${taskId}|${profileId}|${seed}`) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return `SCN-${(h >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
}

export class ScenarioDirector {
  constructor({ terrain = null, logger = null } = {}) {
    this.terrain = terrain;
    this.logger = logger;
    this.available = !!terrain;
    this.selected = 'manual';
    this.run = null;
    this.incident = null;
    this.assignment = null;
    try {
      const saved = localStorage.getItem('aaf.scenario.profile');
      if (saved && SCENARIO_PROFILES[saved] && (this.available || saved === 'manual')) this.selected = saved;
    } catch {
      /* private mode */
    }
  }

  select(id) {
    if (!SCENARIO_PROFILES[id] || (!this.available && id !== 'manual')) return false;
    this.selected = id;
    this.assignment = null;
    try { localStorage.setItem('aaf.scenario.profile', id); } catch { /* private mode */ }
    return true;
  }

  /** Arm a planner recommendation without granting it task-control authority. */
  assign(assignment) {
    if (!assignment?.taskId || !SCENARIO_PROFILES[assignment.profileId] || !this.available) return false;
    this.selected = assignment.profileId;
    this.assignment = {
      ...copy(assignment),
      assignedAt: new Date().toISOString(),
    };
    try { localStorage.setItem('aaf.scenario.profile', this.selected); } catch { /* private mode */ }
    return true;
  }

  /** Called by TaskEngine after its seeded task variant exists, before logging. */
  prepare(entry) {
    const campaign = this.assignment?.taskId === entry?.spec?.id ? copy(this.assignment) : null;
    const profileId = campaign?.profileId || (this.available ? this.selected : 'manual');
    const profile = SCENARIO_PROFILES[profileId];
    this.terrain?.clearConditionEvent('scenario');
    if (profile.baseline) {
      this.terrain?.setConditions(profile.baseline, {
        source: 'scenario', reason: `profile:${profile.id}:baseline`,
      });
    }
    if (profile.baselinePatch) {
      this.terrain?.setConditions(profile.baselinePatch, {
        source: 'scenario', reason: `profile:${profile.id}:override`,
      });
    }
    const seed = entry?.ctx?.run?.seed ?? 0;
    this.run = {
      id: fingerprint(entry.spec.id, profile.id, seed),
      version: 2,
      profileId: profile.id,
      label: profile.ko,
      labelEn: profile.en,
      purpose: profile.purpose,
      taskId: entry.spec.id,
      seed,
      baseline: profile.baseline || this.terrain?.weather?.preset || 'indoor',
      baselinePatch: profile.baselinePatch ? copy(profile.baselinePatch) : null,
      status: 'armed',
      schedule: profile.incidents.map((x) => ({ ...copy(x), state: 'scheduled' })),
      campaign,
      incidents: [],
      outcome: null,
    };
    this.incident = null;
    if (campaign) this.assignment = null;
    return this.plan();
  }

  /** Stable episode-header form, without mutable runtime bookkeeping. */
  plan() {
    if (!this.run) return null;
    const r = this.run;
    return {
      id: r.id,
      version: r.version,
      profileId: r.profileId,
      label: r.label,
      labelEn: r.labelEn,
      purpose: r.purpose,
      taskId: r.taskId,
      seed: r.seed,
      baseline: r.baseline,
      baselinePatch: r.baselinePatch,
      schedule: r.schedule.map(({ state, ...x }) => x),
      campaign: r.campaign || null,
    };
  }

  update(_dt, tasks) {
    if (!this.run || !tasks?.active || !this.logger?.recording) return;
    if (tasks.active.spec.id !== this.run.taskId) return;
    this.run.status = 'running';

    if (this.incident && !this.terrain?.conditionEvent) this._resolve(tasks.time, 'timer');
    if (this.incident) return;

    const next = this.run.schedule.find((x) => x.state === 'scheduled' && (
      (x.atStep != null && tasks.stepIndex >= x.atStep) ||
      (x.atTime != null && tasks.time >= x.atTime)
    ));
    if (next) this._launch(next, tasks.time);
  }

  _launch(item, taskTime) {
    if (!this.terrain?.triggerConditionEvent(item.event, item.duration, 'scenario')) return false;
    item.state = 'injected';
    const rec = {
      id: item.id,
      event: item.event,
      state: 'corroborated',
      started_s: r1(taskTime),
      duration_s: item.duration,
      ack_required: !!item.ackRequired,
      acknowledged_s: null,
      ack_latency_s: null,
      resolved_s: null,
      resolution: null,
    };
    this.run.incidents.push(rec);
    this.incident = rec;
    this.logger.event('scenario_state', {
      scenarioId: this.run.id, incidentId: rec.id, event: rec.event,
      state: 'candidate', trigger: { step: item.atStep ?? null, time_s: item.atTime ?? null },
    });
    this.logger.event('scenario_state', {
      scenarioId: this.run.id, incidentId: rec.id, event: rec.event,
      state: 'corroborated', evidence: ['environment_state', 'render_state', 'operator_view'],
      ackRequired: rec.ack_required,
    });
    return true;
  }

  acknowledge(action = 'continue', taskTime = this.logger?.t || 0) {
    const rec = this.incident;
    if (!rec || rec.acknowledged_s != null) return false;
    rec.acknowledged_s = r1(taskTime);
    rec.ack_latency_s = r1(taskTime - rec.started_s);
    rec.action = action;
    this.logger?.event('scenario_state', {
      scenarioId: this.run.id, incidentId: rec.id, event: rec.event,
      state: 'acknowledged', action, latency_s: rec.ack_latency_s,
    });
    this.logger?.event('scenario_state', {
      scenarioId: this.run.id, incidentId: rec.id, event: rec.event,
      state: 'responding', action,
    });
    return true;
  }

  _resolve(taskTime, reason) {
    const rec = this.incident;
    if (!rec) return false;
    rec.state = 'resolved';
    rec.resolved_s = r1(taskTime);
    rec.resolution = reason;
    const item = this.run.schedule.find((x) => x.id === rec.id);
    if (item) item.state = 'resolved';
    this.logger?.event('scenario_state', {
      scenarioId: this.run.id, incidentId: rec.id, event: rec.event,
      state: 'resolved', reason, acknowledged: rec.acknowledged_s != null,
      elapsed_s: r1(taskTime - rec.started_s),
    });
    this.incident = null;
    return true;
  }

  /** Called immediately before ActionLogger.stop(), while events are writable. */
  finish(outcome, taskTime = this.logger?.t || 0) {
    if (!this.run) return null;
    if (this.incident) {
      this.terrain?.clearConditionEvent('scenario');
      this._resolve(taskTime, 'task_end');
    }
    for (const item of this.run.schedule) if (item.state === 'scheduled') item.state = 'not_reached';
    this.run.status = 'review';
    this.run.outcome = outcome;
    const report = this.report();
    this.logger?.event('scenario_state', {
      scenarioId: this.run.id,
      state: 'review',
      outcome,
      injected: report.injected,
      acknowledged: report.acknowledged,
      notReached: report.not_reached,
    });
    return report;
  }

  report() {
    if (!this.run) return null;
    const incidents = this.run.incidents.map((x) => ({ ...x }));
    return {
      ...this.plan(),
      status: this.run.status,
      outcome: this.run.outcome,
      incidents,
      injected: incidents.length,
      acknowledged: incidents.filter((x) => x.acknowledged_s != null).length,
      unacknowledged: incidents.filter((x) => x.ack_required && x.acknowledged_s == null).length,
      not_reached: this.run.schedule.filter((x) => x.state === 'not_reached').length,
    };
  }

  get state() {
    return {
      available: this.available,
      selected: this.selected,
      profile: SCENARIO_PROFILES[this.selected],
      run: this.run ? { id: this.run.id, status: this.run.status, profileId: this.run.profileId } : null,
      incident: this.incident ? { ...this.incident } : null,
      assignment: this.assignment ? { ...this.assignment } : null,
    };
  }
}

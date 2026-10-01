import { coverageMatrix, recommendNextCollection } from './Coverage.js';

/** Local collection gates, not external military standards. */
export const CAMPAIGN_POLICIES = {
  pilot: {
    id: 'pilot', ko: '기능 확인', en: 'PILOT', target: 1,
    purpose: '파이프라인과 과업 실행 가능성 확인',
  },
  operational: {
    id: 'operational', ko: '운용 수집', en: 'OPERATIONAL', target: 3,
    purpose: '조건별 반복성과 실패 편향을 확인할 최소 운용 목표',
  },
  qualification: {
    id: 'qualification', ko: '검증 수집', en: 'QUALIFICATION', target: 5,
    purpose: '독립 검토 전 조건별 다회 반복을 요구하는 강화 목표',
  },
};

export class CollectionCampaign {
  constructor({ logger, specs = [], scenarioDirector, siteId = 'default', storage = null } = {}) {
    this.logger = logger;
    this.specs = specs;
    this.scenarioDirector = scenarioDirector;
    this.siteId = siteId;
    this.storage = storage;
    this.policyId = 'operational';
    this.lastAssignment = null;
    this._listeners = [];
    try {
      const store = this.storage || localStorage;
      const saved = store.getItem(`aaf.campaign.policy.${siteId}`);
      if (CAMPAIGN_POLICIES[saved]) this.policyId = saved;
    } catch {
      /* private mode / node */
    }
  }

  on(fn) { this._listeners.push(fn); }

  _emit() { this._listeners.forEach((fn) => fn(this.state)); }

  setPolicy(id) {
    if (!CAMPAIGN_POLICIES[id]) return false;
    this.policyId = id;
    try {
      const store = this.storage || localStorage;
      store.setItem(`aaf.campaign.policy.${this.siteId}`, id);
    } catch {
      /* private mode / node */
    }
    this._emit();
    return true;
  }

  get policy() { return CAMPAIGN_POLICIES[this.policyId]; }

  get available() { return !!this.scenarioDirector?.available; }

  get matrix() {
    return coverageMatrix(this.logger?.archive || [], this.specs, { target: this.policy.target });
  }

  recommend(taskId = null) {
    return recommendNextCollection(this.matrix, this.logger?.archive || [], taskId);
  }

  /** Select the recommended profile and stamp the assignment onto the next run. */
  assign(taskId = null) {
    const next = this.recommend(taskId);
    if (!next) return null;
    const assignment = {
      ...next,
      policyId: this.policy.id,
      policyLabel: this.policy.ko,
      policyTarget: this.policy.target,
      siteId: this.siteId,
    };
    if (!this.scenarioDirector?.assign(assignment)) return null;
    this.lastAssignment = assignment;
    this._emit();
    return assignment;
  }

  get state() {
    return {
      policy: this.policy,
      available: this.available,
      matrix: this.matrix,
      recommendation: this.recommend(),
      lastAssignment: this.lastAssignment ? { ...this.lastAssignment } : null,
    };
  }
}

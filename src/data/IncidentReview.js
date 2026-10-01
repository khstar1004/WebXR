const VALIDITY = ['pending', 'valid', 'false_positive'];
const RESPONSE = ['pending', 'effective', 'delayed', 'unsafe', 'not_applicable'];

export const INCIDENT_VALIDITY = {
  pending: { ko: '미검토', en: 'PENDING' },
  valid: { ko: '유효 상황', en: 'VALID' },
  false_positive: { ko: '오탐', en: 'FALSE POSITIVE' },
};

export const RESPONSE_QUALITY = {
  pending: { ko: '미평가', en: 'PENDING' },
  effective: { ko: '적절', en: 'EFFECTIVE' },
  delayed: { ko: '지연', en: 'DELAYED' },
  unsafe: { ko: '부적절', en: 'UNSAFE' },
  not_applicable: { ko: '해당 없음', en: 'N/A' },
};

const reviewKey = (episodeId, incidentId) => `${episodeId}:${incidentId}`;

/** Human AAR labels kept separately from immutable recorded evidence. */
export class IncidentReviewStore {
  constructor({ storage = null, key = 'aaf.incident-reviews.v1' } = {}) {
    this.storage = storage;
    this.key = key;
    this.records = {};
    this._listeners = [];
    try {
      const store = this.storage || localStorage;
      const saved = JSON.parse(store.getItem(this.key) || '{}');
      if (saved && typeof saved === 'object') this.records = saved;
    } catch {
      /* private mode / node */
    }
  }

  on(fn) { this._listeners.push(fn); }

  _save() {
    try {
      const store = this.storage || localStorage;
      store.setItem(this.key, JSON.stringify(this.records));
    } catch {
      /* private mode / node */
    }
    this._listeners.forEach((fn) => fn());
  }

  get(episodeId, incidentId) {
    return this.records[reviewKey(episodeId, incidentId)] || {
      episodeId,
      incidentId,
      validity: 'pending',
      response: 'pending',
      note: '',
      reviewedAt: null,
    };
  }

  set(episodeId, incidentId, patch) {
    const current = this.get(episodeId, incidentId);
    const next = {
      ...current,
      ...patch,
      episodeId,
      incidentId,
      reviewedAt: new Date().toISOString(),
    };
    if (!VALIDITY.includes(next.validity)) next.validity = 'pending';
    if (!RESPONSE.includes(next.response)) next.response = 'pending';
    if (next.validity === 'false_positive') next.response = 'not_applicable';
    if (current.validity === 'false_positive' && next.validity !== 'false_positive' && !patch.response) next.response = 'pending';
    this.records[reviewKey(episodeId, incidentId)] = next;
    this._save();
    return next;
  }

  cycleValidity(episodeId, incidentId) {
    const current = this.get(episodeId, incidentId);
    const i = VALIDITY.indexOf(current.validity);
    return this.set(episodeId, incidentId, { validity: VALIDITY[(i + 1) % VALIDITY.length] });
  }

  cycleResponse(episodeId, incidentId) {
    const current = this.get(episodeId, incidentId);
    if (current.validity === 'false_positive') return current;
    const i = RESPONSE.indexOf(current.response);
    return this.set(episodeId, incidentId, { response: RESPONSE[(i + 1) % RESPONSE.length] });
  }

  episode(episodeId) {
    return Object.values(this.records).filter((x) => x.episodeId === episodeId);
  }

  exportEpisode(episodeId) {
    const incidents = this.episode(episodeId);
    return incidents.length ? { version: 1, incidents } : null;
  }

  summary(episodes = []) {
    const rows = incidentRows(episodes, this);
    const reviewed = rows.filter((x) => x.review.validity !== 'pending' && x.review.response !== 'pending').length;
    return {
      incidents: rows.length,
      reviewed,
      pending: rows.length - reviewed,
      valid: rows.filter((x) => x.review.validity === 'valid').length,
      false_positive: rows.filter((x) => x.review.validity === 'false_positive').length,
      effective: rows.filter((x) => x.review.response === 'effective').length,
      delayed: rows.filter((x) => x.review.response === 'delayed').length,
      unsafe: rows.filter((x) => x.review.response === 'unsafe').length,
    };
  }
}

/** Flatten immutable scenario reports and attach the separate human labels. */
export function incidentRows(episodes = [], reviews = null) {
  const rows = [];
  for (const ep of episodes) {
    for (const incident of ep.scenarioReport?.incidents || []) {
      rows.push({
        key: reviewKey(ep.id, incident.id),
        episodeId: ep.id,
        incidentId: incident.id,
        taskId: ep.task,
        title: ep.title || ep.task,
        officialId: ep.mission?.officialId || null,
        profileId: ep.scenario?.profileId || null,
        event: incident.event,
        started_s: incident.started_s,
        acknowledged: incident.acknowledged_s != null,
        ack_latency_s: incident.ack_latency_s,
        action: incident.action || null,
        resolution: incident.resolution || null,
        result: ep.result,
        outcome: ep.outcome || ep.result,
        grade: ep.quality?.grade || null,
        review: reviews?.get(ep.id, incident.id) || {
          episodeId: ep.id, incidentId: incident.id, validity: 'pending', response: 'pending', note: '', reviewedAt: null,
        },
      });
    }
  }
  return rows.reverse();
}

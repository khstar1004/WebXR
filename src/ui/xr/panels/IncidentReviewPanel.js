import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import { INCIDENT_VALIDITY, RESPONSE_QUALITY, incidentRows } from '../../../data/IncidentReview.js';

const EVENT_LABEL = {
  whiteout: '시야 상실',
  rainBurst: '돌풍성 폭우',
  blackout: '조명 상실',
};

const validityColor = (id) => id === 'valid' ? C.ok : id === 'false_positive' ? C.bad : C.warn;
const responseColor = (id) => id === 'effective' ? C.ok : id === 'delayed' ? C.warn : id === 'unsafe' ? C.bad : C.dim;

/** Human after-action review of incidents; evidence itself remains immutable. */
export class IncidentReviewPanel extends Panel3D {
  constructor({ logger, reviews, onOpenEpisode }) {
    super({
      id: 'incidents',
      title: '상황 AAR · 대응 판독',
      sub: 'INCIDENT EVIDENCE REVIEW',
      serial: 'PNL-AAR-01',
      callsign: 'AR-07 / 사후검토',
      width: 1.34,
      aspect: 0.76,
      res: 1380,
      accent: C.rust,
    });
    this.logger = logger;
    this.reviews = reviews;
    this.onOpenEpisode = onOpenEpisode;
    this.filter = 'all';
    this.scroll = 0;
    this._visibleRows = [];
    this.reviews?.on(() => this.markDirty());
  }

  _rows() {
    const all = incidentRows(this.logger?.archive || [], this.reviews);
    if (this.filter === 'pending') {
      return all.filter((x) => x.review.validity === 'pending' || x.review.response === 'pending');
    }
    if (this.filter === 'flagged') {
      return all.filter((x) => !x.acknowledged || ['delayed', 'unsafe'].includes(x.review.response));
    }
    return all;
  }

  paint(d) {
    const all = incidentRows(this.logger?.archive || [], this.reviews);
    const summary = this.reviews?.summary(this.logger?.archive || []) || { incidents: all.length, reviewed: 0, pending: all.length, false_positive: 0, unsafe: 0 };
    const rows = this._rows();
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;

    d.fillRR(x, y, w, 108, 8, 'rgba(0,0,0,0.32)');
    d.strokeRR(x, y, w, 108, 8, C.rim, 1.2);
    d.stat(x + 24, y + 70, `${summary.reviewed}/${summary.incidents}`, 'AAR REVIEWED', summary.pending ? C.warn : C.ok, 32);
    d.stat(x + 300, y + 70, `${summary.pending}`, 'PENDING', summary.pending ? C.warn : C.ok, 28);
    d.stat(x + 500, y + 70, `${summary.false_positive}`, 'FALSE POSITIVE', C.bad, 28);
    d.stat(x + 740, y + 70, `${summary.unsafe}`, 'UNSAFE RESPONSE', C.bad, 28);
    const acked = all.filter((r) => r.acknowledged).map((r) => Number(r.ack_latency_s)).filter(Number.isFinite);
    const median = acked.length ? acked.sort((a, b) => a - b)[Math.floor(acked.length / 2)] : null;
    d.stat(x + 1000, y + 70, median == null ? '—' : `${median.toFixed(1)}s`, 'MEDIAN ACK', C.accent, 28);
    y += 126;

    d.chip('filter:all', x, y, '전체', { on: this.filter === 'all', color: C.rust, size: 14, h: 34, padX: 14 });
    d.chip('filter:pending', x + 92, y, '미검토', { on: this.filter === 'pending', color: C.warn, size: 14, h: 34, padX: 14 });
    d.chip('filter:flagged', x + 202, y, '주의', { on: this.filter === 'flagged', color: C.bad, size: 14, h: 34, padX: 14 });
    d.text('유효성·대응 품질은 사람이 판독하며 원본 프레임과 이벤트는 변경하지 않습니다', x + 320, y + 18, {
      size: 14, color: C.faint, max: w - 430,
    });
    if (rows.length > 5) {
      d.btn('ls:up', x + w - 92, y - 2, 42, 34, '▲', { size: 14 });
      d.btn('ls:down', x + w - 44, y - 2, 42, 34, '▼', { size: 14 });
    }
    y += 50;

    const rowH = 122;
    const visible = Math.max(1, Math.floor((this.y1 - y) / rowH));
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, rows.length - visible)));
    this._visibleRows = rows.slice(this.scroll, this.scroll + visible);
    if (!rows.length) {
      d.fillRR(x, y, w, 100, 8, 'rgba(255,255,255,0.03)');
      d.text('검토할 통제 상황이 없습니다', x + 24, y + 48, { size: 21, color: C.faint });
      d.stencil('상황 시나리오를 수행하면 여기에 증거가 접수됩니다', x + 24, y + 76, { size: 11, color: C.faint, track: 1.2 });
      return;
    }

    this._visibleRows.forEach((row, i) => {
      const ry = y + i * rowH;
      const validity = INCIDENT_VALIDITY[row.review.validity];
      const response = RESPONSE_QUALITY[row.review.response];
      const flagged = !row.acknowledged || ['delayed', 'unsafe'].includes(row.review.response);
      d.fillRR(x, ry, w, rowH - 10, 6, flagged ? rgba(C.bad, 0.07) : 'rgba(0,0,0,0.30)');
      d.strokeRR(x, ry, w, rowH - 10, 6, flagged ? rgba(C.bad, 0.7) : C.rim, 1.1);
      d.fillRR(x, ry, 4, rowH - 10, 2, flagged ? C.bad : C.rust);
      d.plate(x + 16, ry + 12, 122, 20, row.incidentId, { size: 10.5, color: C.rust });
      d.plate(x + 148, ry + 12, 104, 20, row.officialId || row.taskId, { size: 10.5, color: C.accent });
      d.text(`${EVENT_LABEL[row.event] || row.event} · ${row.title}`, x + 16, ry + 52, {
        size: 19, weight: 800, max: w - 590,
      });
      d.text(
        `${String(row.profileId || 'manual').toUpperCase()} · T+${row.started_s}s · ${row.acknowledged ? `ACK ${row.ack_latency_s}s` : 'ACK 없음'} · ${String(row.outcome).toUpperCase()} · QC ${row.grade || '—'}`,
        x + 16, ry + 80, { size: 13, mono: true, color: flagged ? C.warn : C.faint, max: w - 590 },
      );
      d.stencil(`RESOLUTION · ${String(row.resolution || '—').toUpperCase()}`, x + 16, ry + 101, {
        size: 10.5, color: C.dim, track: 1.1, max: w - 590,
      });

      const bx = x + w - 560;
      d.btn(`valid:${row.key}`, bx, ry + 18, 170, 38, validity.ko, {
        kind: row.review.validity === 'pending' ? 'ghost' : 'primary', color: validityColor(row.review.validity), size: 14,
      });
      d.btn(`response:${row.key}`, bx + 182, ry + 18, 178, 38, response.ko, {
        kind: row.review.response === 'pending' ? 'ghost' : 'primary', color: responseColor(row.review.response), size: 14,
      });
      d.btn(`open:${row.key}`, bx + 372, ry + 18, 170, 38, '원본 판독', { color: C.accent, size: 14 });
      d.stencil('클릭하여 판정 순환', bx, ry + 82, { size: 10.5, color: C.faint, track: 1 });
    });
  }

  onSelect(id) {
    if (id.startsWith('filter:')) {
      this.filter = id.slice(7);
      this.scroll = 0;
      return true;
    }
    if (id === 'ls:up') { this.scroll = Math.max(0, this.scroll - 1); return true; }
    if (id === 'ls:down') { this.scroll++; return true; }
    const at = id.indexOf(':');
    if (at < 0) return false;
    const action = id.slice(0, at);
    const key = id.slice(at + 1);
    const row = incidentRows(this.logger?.archive || [], this.reviews).find((x) => x.key === key);
    if (!row) return false;
    if (action === 'valid') this.reviews.cycleValidity(row.episodeId, row.incidentId);
    else if (action === 'response') this.reviews.cycleResponse(row.episodeId, row.incidentId);
    else if (action === 'open') this.onOpenEpisode?.(row.episodeId);
    else return false;
    return true;
  }
}

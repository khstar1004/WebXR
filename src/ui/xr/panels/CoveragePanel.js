import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import { COVERAGE_SLOTS, coverageMatrix } from '../../../data/Coverage.js';
import { CAMPAIGN_POLICIES } from '../../../data/Campaign.js';

/** Mission-by-condition collection gate built only from completed episodes. */
export class CoveragePanel extends Panel3D {
  constructor({ logger, specs = [], campaign = null, onGoTo, onAssign, onToast }) {
    super({
      id: 'coverage',
      title: '수집 충족도',
      sub: 'MISSION × CONDITION MATRIX',
      serial: 'PNL-COV-01',
      callsign: 'AR-07 / 수집통제',
      width: 1.3,
      aspect: 0.76,
      res: 1340,
      accent: C.ok,
    });
    this.logger = logger;
    this.specs = specs;
    this.campaign = campaign;
    this.onGoTo = onGoTo;
    this.onAssign = onAssign;
    this.onToast = onToast;
    this._t = 0;
  }

  tick(dt) {
    this._t += dt;
    if (this._t > 0.4) {
      this._t = 0;
      this.markDirty();
    }
  }

  paint(d) {
    const matrix = this.campaign?.matrix || coverageMatrix(this.logger?.archive || [], this.specs);
    const policy = this.campaign?.policy || { id: 'pilot', ko: '기능 확인', en: 'PILOT', target: matrix.target || 1 };
    const canAssign = !this.campaign || this.campaign.available;
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;

    const scoreColor = matrix.score >= 80 ? C.ok : matrix.score >= 40 ? C.warn : C.bad;
    d.fillRR(x, y, w, 118, 8, rgba(scoreColor, 0.08));
    d.strokeRR(x, y, w, 118, 8, rgba(scoreColor, 0.65), 1.4);
    d.stat(x + 26, y + 76, `${matrix.score}%`, 'COLLECTION COVERAGE', scoreColor, 36);
    d.stat(x + 292, y + 76, `${matrix.evidenceUnits}/${matrix.targetUnits}`, 'EVIDENCE UNITS', C.accent, 28);
    d.stat(x + 552, y + 76, `${matrix.readyTasks}/${matrix.rows.length}`, 'MISSIONS READY', C.ok, 28);
    const next = this.campaign?.recommend() || matrix.next;
    d.caption('NEXT COLLECTION', x + 790, y + 28);
    d.text(
      next ? `${next.officialId || next.taskId} · ${next.title}` : '모든 과업 충족',
      x + 790, y + 58, { size: 18, weight: 800, color: next ? C.text : C.ok, max: w - 1008 },
    );
    d.stencil(
      next?.profileId ? `${next.profileId.toUpperCase()} · ${next.reason}` : next ? `MISSING · ${next.missing.join(' · ')}` : 'READY FOR REVIEW',
      x + 790, y + 88, { size: 11, color: next ? C.warn : C.ok, track: 1.1, max: w - 1008 },
    );
    d.btn('plan:next', x + w - 188, y + 50, 172, 48, next && canAssign ? '다음 수집 배정' : next ? '야전 전용' : '충족 완료', {
      kind: next && canAssign ? 'primary' : 'disabled', color: C.ok, size: 15,
    });
    y += 140;

    d.caption('수집 정책 · INTERNAL COLLECTION GATE', x, y + 7);
    let px = x + 285;
    Object.values(CAMPAIGN_POLICIES).forEach((p) => {
      d.chip(`policy:${p.id}`, px, y - 8, `${p.ko} ×${p.target}`, {
        on: policy.id === p.id, color: C.ok, size: 13, h: 34, padX: 12,
      });
      px += p.id === 'qualification' ? 142 : 130;
    });
    d.text(`선택 기준: 과업·조건별 QC X 제외 ${policy.target}회`, x + 700, y + 9, {
      size: 14, color: C.faint, max: w - 700,
    });
    y += 44;

    const labelW = 500;
    const actionW = 120;
    const cellW = (w - labelW - actionW) / COVERAGE_SLOTS.length;
    d.fillRR(x, y, w, 44, 5, 'rgba(0,0,0,0.38)');
    d.stencil('OFFICIAL TASK / EXECUTABLE ANALOGUE', x + 16, y + 27, { size: 11, color: C.faint, track: 1.2 });
    COVERAGE_SLOTS.forEach((slot, i) => {
      d.stencil(slot.en, x + labelW + cellW * (i + 0.5), y + 27, {
        size: 11, color: C.faint, track: 1, align: 'center',
      });
    });
    d.stencil('GO', x + w - actionW / 2, y + 27, { size: 11, color: C.faint, track: 1, align: 'center' });
    y += 52;

    const rowH = 70;
    matrix.rows.forEach((row, i) => {
      const ry = y + i * rowH;
      const hot = d.hit(`go:${row.taskId}`, x, ry, w, rowH - 8, { taskId: row.taskId });
      const rowColor = row.ready ? C.ok : hot ? C.accent : C.rim;
      d.fillRR(x, ry, w, rowH - 8, 5, row.ready ? rgba(C.ok, 0.08) : hot ? rgba(C.accent, 0.08) : 'rgba(0,0,0,0.28)');
      d.strokeRR(x, ry, w, rowH - 8, 5, rowColor, row.ready ? 1.5 : 1);
      d.fillRR(x, ry, 4, rowH - 8, 2, row.ready ? C.ok : C.warn);
      d.plate(x + 14, ry + 11, 108, 19, row.officialId || row.taskId, { size: 10.5, color: C.accent });
      d.text(row.title, x + 136, ry + 24, { size: 17, weight: 700, max: labelW - 150 });
      d.stencil(`${row.episodes} EP · ${row.evidenceUnits}/${row.targetUnits} EVIDENCE`, x + 16, ry + 50, {
        size: 10.5, color: row.ready ? C.ok : C.faint, track: 1,
      });
      COVERAGE_SLOTS.forEach((slot, j) => {
        const count = row.counts[slot.id];
        const cx = x + labelW + cellW * (j + 0.5);
        const met = count >= row.target;
        d.plate(cx - 29, ry + 18, 58, 27, `${Math.min(count, row.target)}/${row.target}`, {
          size: 12, color: met ? C.ok : count ? C.warn : C.faint, alpha: count ? 0.95 : 0.35,
        });
      });
      d.text('→', x + w - actionW / 2, ry + 36, {
        size: 24, weight: 800, color: hot ? C.accent : C.dim, align: 'center',
      });
    });
  }

  onSelect(id, hit) {
    if (id.startsWith('policy:')) {
      return !!this.campaign?.setPolicy(id.slice(7));
    }
    if (id === 'plan:next') {
      const assignment = this.campaign?.assign();
      if (!assignment) return false;
      this.onAssign?.(assignment);
      this.onToast?.('다음 수집 배정', 'ok', `${assignment.reason} · ${assignment.profileId.toUpperCase()}`);
      return true;
    }
    if (!id.startsWith('go:')) return false;
    this.onGoTo?.(hit?.data?.taskId || id.slice(3));
    return true;
  }
}

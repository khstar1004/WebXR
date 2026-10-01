import { Panel3D } from '../Panel3D.js';
import { gradeHistogram, GRADE_COLOR } from '../../../data/Quality.js';
import { C, rgba } from '../ui2d.js';
import { qualityReport } from '../../../data/Annotations.js';
import { coverageMatrix } from '../../../data/Coverage.js';

/**
 * 데이터셋 -- what the session has actually produced.
 *
 * The episode list, its aggregate quality, and the provenance line that says
 * where the records came from and what they were converted into. Picking a row
 * hands that episode to the annotation bench, which is the loop this whole
 * exhibit is trying to make visible: perform -> record -> label -> train.
 */

const ROW_H = 62;

export class DatasetPanel extends Panel3D {
  constructor({ store, logger, specs = [], campaign = null, onOpenEpisode, onExport, onReplay, onToast }) {
    super({
      id: 'dataset',
      title: '데이터셋 · 수집 실적',
      sub: 'DATASET REGISTRY',
      serial: 'PNL-DAT-03',
      callsign: 'AR-07 / 자료실',
      width: 1.3,
      aspect: 0.66,
      res: 1340,
      accent: C.sand,
    });
    this.store = store;
    this.logger = logger;
    this.specs = specs;
    this.campaign = campaign;
    this.onOpenEpisode = onOpenEpisode;
    this.onExport = onExport;
    this.onReplay = onReplay;
    this.onToast = onToast;
    this.scroll = 0;
    store.on(() => this.markDirty());
  }

  paint(d) {
    const S = this.store;
    const list = S.list;
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;

    d.text(S.dataset.name, x, y + 16, { size: 30, weight: 800, mono: true, max: w - 320 });
    d.btn('act:export', x + w - 300, y - 2, 140, 44, '반출', { size: 18 });
    d.btn('act:clear', x + w - 150, y - 2, 150, 44, '전체 파기', { kind: 'ghost', color: C.bad, size: 18 });
    y += 46;

    /* ---- headline cards ------------------------------------------------ */
    const done = S.labelledCount;
    const grades = gradeHistogram(list);
    const usable = list.length - grades.X;
    const trainable = usable > 0 && done === list.length;
    const coverage = this.campaign?.matrix || coverageMatrix(this.logger.archive || [], this.specs);
    const cards = [
      {
        label: '수집 실적',
        value: `${list.length}`,
        unit: list.length ? `A ${grades.A} · B ${grades.B} · C ${grades.C} · X ${grades.X}` : '개 시행 기록',
        color: C.text,
        tab: C.accent,
      },
      {
        label: '수집 충족도',
        value: `${coverage.evidenceUnits}/${coverage.targetUnits}`,
        unit: `${coverage.readyTasks}/${coverage.rows.length} 임무 충족 · ${coverage.score}% · 칸당 ${coverage.target}회`,
        color: coverage.score >= 80 ? C.ok : C.warn,
        tab: coverage.score >= 80 ? C.ok : C.warn,
      },
      // Say what the file is, not what it could become. It is JSONL until
      // `npm run to-lerobot` has been run over it.
      { label: '기록 포맷', value: 'JSONL', unit: '→ LEROBOT 변환기 동봉', color: C.text, tab: C.sand },
      {
        label: '판정',
        value: trainable ? '학습 가능' : '라벨 필요',
        unit: `${done}/${list.length} 판독 완료${grades.X ? ` · ${grades.X} 제외` : ''}`,
        color: trainable ? C.ok : C.warn,
        tab: trainable ? C.ok : C.warn,
      },
    ];
    const cw = (w - 3 * 14) / 4;
    cards.forEach((c, i) => {
      const cx = x + i * (cw + 14);
      d.fillRR(cx, y, cw, 108, 6, 'rgba(0,0,0,0.32)');
      d.strokeRR(cx, y, cw, 108, 6, C.rim, 1.2);
      // colour tab down the leading edge, like a filed record card
      d.fillRR(cx, y, 4, 108, 2, rgba(c.tab, 0.85));
      d.stencil(c.label, cx + 18, y + 24, { size: 13, color: C.faint, track: 1.6 });
      d.text(c.value, cx + 18, y + 58, { size: 29, weight: 800, color: c.color, max: cw - 36 });
      d.stencil(c.unit, cx + 18, y + 88, { size: 12, color: C.faint, track: 1.2, max: cw - 36 });
      d.rivet(cx + cw - 12, y + 12, 4);
    });
    y += 126;

    /* ---- episode list -------------------------------------------------- */
    const listW = w * 0.62;
    const rightX = x + listW + 24;
    const rightW = w - listW - 24;
    const listH = this.y1 - y - 8;
    const rows = Math.max(1, Math.floor((listH - 40) / ROW_H));
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, list.length - rows)));

    d.caption('시행 기록 · EPISODES', x, y + 8);
    if (list.length > rows) {
      d.btn('ls:up', x + listW - 92, y - 8, 42, 34, '▲', { size: 15 });
      d.btn('ls:down', x + listW - 44, y - 8, 42, 34, '▼', { size: 15 });
    }
    y += 26;

    if (!list.length) {
      d.fillRR(x, y, listW, 96, 14, 'rgba(255,255,255,0.03)');
      d.text('수집된 시행 기록 없음', x + 22, y + 48, { size: 20, color: C.faint });
    }

    list.slice(this.scroll, this.scroll + rows).forEach((a, i) => {
      const ry = y + i * ROW_H;
      const idx = this.scroll + i;
      const hot = d.hit(`ep:${a.id}`, x, ry, listW, ROW_H - 6, { id: a.id });
      const labelled = a.segments.length && a.segments.every((s) => s.reviewed);
      d.fillRR(x, ry, listW, ROW_H - 6, 5, hot ? rgba(C.accent, 0.12) : 'rgba(0,0,0,0.3)');
      d.strokeRR(x, ry, listW, ROW_H - 6, 5, hot ? rgba(C.accent, 0.7) : C.rim, 1.1);
      d.fillRR(x, ry, 3.5, ROW_H - 6, 1.5, labelled ? C.ok : C.warn);
      d.plate(x + 12, ry + 12, 88, 20, `EP-${String(idx + 1).padStart(4, '0')}`, {
        size: 12, color: C.accent,
      });
      d.text(a.instruction || a.title, x + 116, ry + 20, {
        size: 19, weight: 600, color: C.text, max: listW - 260,
      });
      d.text(
        `${a.title}  ·  ${a.segments.length} SEG  ·  ${a.frames} FRM`,
        x + 116, ry + 42,
        { size: 14, mono: true, track: 0.6, color: C.faint, max: listW - 260 },
      );
      d.text(`${(a.duration || 0).toFixed(1)}s`, x + listW - 128, ry + 30, {
        size: 17, mono: true, color: C.dim, align: 'right',
      });
      // the episode's grade, stamped where the eye lands first after the id
      const gr = a.quality?.grade;
      if (gr) {
        d.plate(x + 12, ry + 38, 88, 18, `QC ${gr} ${a.quality.score}`, {
          size: 11,
          color: GRADE_COLOR[gr] || C.faint,
        });
      }
      d.chip(null, x + listW - 112, ry + 12, labelled ? '판독 완료' : '판독 대기', {
        on: labelled,
        color: labelled ? C.ok : C.warn,
        size: 14,
        h: 30,
        padX: 10,
      });
    });

    /* ---- right column --------------------------------------------------- */
    let ry = y;
    d.fillRR(rightX, ry, rightW, 210, 6, 'rgba(0,0,0,0.32)');
    d.graticule(rightX, ry, rightW, 210, { step: 24, r: 6 });
    d.strokeRR(rightX, ry, rightW, 210, 6, C.rim, 1.2);
    d.caption('집계 판정 · QC', rightX + 18, ry + 26);

    // Aggregate: the mean of every episode's own report.
    const reports = list.map((a) => qualityReport(a));
    const mean = (i) =>
      reports.length ? reports.reduce((s, r) => s + r.rows[i].frac, 0) / reports.length : 0;
    const labels = ['프롬프트 완성도', '프레임 동기화', '관절 결측치', '판독 완료율'];
    const colors = [C.ok, C.accent, C.ok, C.warn];
    labels.forEach((label, i) => {
      const f = mean(i);
      const shown = i === 2 ? `${Math.round((1 - f) * 100)}%` : `${Math.round(f * 100)}%`;
      d.meter(rightX + 18, ry + 62 + i * 36, rightW - 36, label, shown, f, colors[i]);
    });
    ry += 226;

    d.fillRR(rightX, ry, rightW, 176, 6, 'rgba(0,0,0,0.32)');
    d.strokeRR(rightX, ry, rightW, 176, 6, C.rim, 1.2);
    d.caption('기록 계보 · CHAIN', rightX + 18, ry + 26);
    const T = this.logger.totals;
    const lines = [
      `● ${S.dataset.robot} / 머리·손·물체·제어·환경 상태 동기 기록`,
      `↓ ${T.frames} frames · ${T.joints} joint samples`,
      `↓ tools/to-lerobot.mjs → LeRobot v2 (action 16-dim)`,
      `↓ 데이터셋 '${S.dataset.name}' 자동 생성`,
    ];
    lines.forEach((l, i) => {
      d.text(l, rightX + 18, ry + 62 + i * 28, {
        size: 15,
        mono: true,
        color: i === 0 ? C.accent : C.dim,
        max: rightW - 36,
      });
    });
    ry += 192;

    // Two things to do with a record: label it, or hand it to the lobby
    // humanoid and watch it performed.
    const lw = Math.round(rightW * 0.56);
    d.btn('act:label', rightX, ry, lw - 6, 54, '판독 계속', { kind: 'primary', color: C.ok, size: 21 });
    d.btn('act:replay', rightX + lw + 6, ry, rightW - lw - 6, 54, '동작 재현', {
      color: C.accent,
      size: 20,
      disabled: !list.length,
    });
  }

  onSelect(id, hit) {
    if (id.startsWith('ep:')) {
      this.onOpenEpisode?.(hit.data.id);
      return true;
    }
    switch (id) {
      case 'ls:up':
        this.scroll = Math.max(0, this.scroll - 1);
        return true;
      case 'ls:down':
        this.scroll++;
        return true;
      case 'act:export':
        this.onExport?.();
        return true;
      case 'act:clear':
        this.store.clear();
        this.onToast?.('데이터셋 파기', 'warn');
        return true;
      case 'act:replay':
        this.onReplay?.(this.store.latest?.id || null);
        return true;
      case 'act:label': {
        const next = this.store.list.find((a) => a.segments.some((s) => !s.reviewed)) || this.store.latest;
        if (next) this.onOpenEpisode?.(next.id);
        return true;
      }
      default:
        return false;
    }
  }
}

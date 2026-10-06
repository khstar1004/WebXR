import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';

const SEV = { critical: { color: C.bad, en: 'CRITICAL' }, warning: { color: C.warn, en: 'WARNING' }, advisory: { color: C.accent, en: 'ADVISORY' } };
const LOAD = { nominal: ['여유', C.ok], loaded: ['부하', C.warn], saturated: ['포화', C.bad] };

/**
 * 개입 대기열: which robot needs the operator now, one row per robot ordered
 * by its worst flag, and the span-of-control load (the twin's intervention
 * queue). A row offers the action this app can take for it -- release the
 * stop, send the patrol robot to charge -- and nothing it cannot.
 */
export class InterventionPanel extends Panel3D {
  constructor({ get, actionFor, onAction }) {
    super({
      id: 'interventions',
      title: '개입 대기열',
      sub: 'INTERVENTION QUEUE · 1:N',
      serial: 'PNL-INT-01',
      callsign: 'AR-09 / 다중 감시',
      width: 1.1,
      aspect: 0.7,
      res: 1180,
      accent: C.bad,
    });
    this.get = get;
    this.actionFor = actionFor;
    this.onAction = onAction;
    this._t = 0;
  }

  tick(dt) {
    this._t += dt;
    if (this._t > 0.5) {
      this._t = 0;
      this.markDirty();
    }
  }

  paint(d) {
    const s = this.get?.();
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;
    if (!s) {
      d.text('야전 트윈에서만 동작합니다', x, y + 40, { size: 18, color: C.faint });
      return;
    }
    const { queue, span, units } = s;
    const [loadKo, loadColor] = LOAD[span.level] || LOAD.nominal;
    d.fillRR(x, y, w, 112, 8, rgba(loadColor, 0.08));
    d.strokeRR(x, y, w, 112, 8, rgba(loadColor, 0.6), 1.4);
    d.stat(x + 24, y + 46, String(queue.criticalCount), 'CRITICAL', queue.criticalCount ? C.bad : C.dim, 34);
    d.stat(x + 180, y + 46, String(queue.warningCount), 'WARNING', queue.warningCount ? C.warn : C.dim, 34);
    d.stat(x + 336, y + 46, String(queue.advisoryCount), 'ADVISORY', queue.advisoryCount ? C.accent : C.dim, 34);
    d.stat(x + 510, y + 46, `${Math.round(span.ratio * 100)}%`, `SPAN · ${loadKo}`, loadColor, 34);
    d.stencil(`FAN-OUT ${span.fanOut.toFixed(1)} · NEGLECT ${Math.round(span.neglectSeconds)} S · IT ${Math.round(span.interactionSeconds)} S · ${span.supervised}/${units} 감시 중`, x + 24, y + 100, { size: 11, color: C.faint, track: 1.1, max: w - 48 });
    y += 132;

    if (!queue.groups.length) {
      d.fillRR(x, y, w, 76, 6, rgba(C.ok, 0.06));
      d.text('개입 필요 없음 · 모든 자산 정상', x + 20, y + 46, { size: 19, weight: 700, color: C.ok });
      return;
    }
    for (const g of queue.groups.slice(0, 4)) {
      const sev = SEV[g.severity];
      const rows = g.flags.slice(0, 3);
      const h = 62 + rows.length * 34;
      d.fillRR(x, y, w, h, 6, rgba(sev.color, 0.07));
      d.strokeRR(x, y, w, h, 6, rgba(sev.color, 0.55), 1.2);
      d.fillRR(x, y, 5, h, 2, sev.color);
      d.stencil(sev.en, x + 18, y + 28, { size: 12, color: sev.color, track: 1.4 });
      d.text(g.unitName, x + 142, y + 30, { size: 19, weight: 800, max: w - 400 });
      d.stencil(`${g.unitId} · SCORE ${g.score}`, x + 142, y + 50, { size: 10.5, color: C.faint, track: 1 });
      const act = this.actionFor?.(g);
      if (act) d.btn(`act:${g.unitId}`, x + w - 210, y + 12, 194, 40, act.label, { kind: 'primary', color: sev.color, size: 14 });
      rows.forEach((f, i) => {
        const ry = y + 62 + i * 34;
        d.text(f.title, x + 20, ry + 20, { size: 15, weight: 700, color: SEV[f.severity].color, max: 170 });
        d.text(f.detail, x + 196, ry + 20, { size: 14, color: C.dim, max: w - 216 });
      });
      y += h + 12;
    }
  }

  onSelect(id) {
    if (!id.startsWith('act:')) return false;
    return !!this.onAction?.(id.slice(4));
  }
}

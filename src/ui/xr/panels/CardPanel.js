import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import { cardRows } from '../../../data/DatasetCard.js';
import { describeClass } from '../../../data/Taxonomy.js';

/**
 * 데이터셋 카드 -- the 전술 행동 데이터셋 카드 for this session, and for the
 * last episode filed, drawn the way a filed record card is: five blocks,
 * each a key/value table, the class stamped at the head.
 *
 * Every value is read live off the site and the archive at paint time, so
 * the card is never stale: walk to a bay on a different slope and the
 * terrain line changes; the weather is whatever the day drew.
 */

const SECTIONS = ['기본 정보', '맥락 정보', '센서 제원', '데이터 구조', '성공 / 실패'];

export class CardPanel extends Panel3D {
  /**
   * @param {object} o
   * @param {() => object} o.sessionCard   builds the session card
   * @param {() => object|null} o.episodeCard builds the latest episode's card
   * @param {(card:object) => void} o.onExport
   * @param {(m:string,k:string,s:string)=>void} [o.onToast]
   */
  constructor({ sessionCard, episodeCard, onExport, onToast }) {
    super({
      id: 'card',
      title: '데이터셋 카드',
      sub: 'TACTICAL ACTION DATASET CARD',
      serial: 'PNL-CRD-07',
      callsign: 'AR-07 / 규격실',
      width: 1.34,
      aspect: 0.72,
      res: 1380,
      accent: C.sand,
    });
    this.sessionCard = sessionCard;
    this.episodeCard = episodeCard;
    this.onExport = onExport;
    this.onToast = onToast;
    this.mode = 'session';
    this._t = 0;
  }

  tick(dt) {
    // Fatigue and terrain move; a repaint every few seconds keeps them honest.
    this._t += dt;
    if (this._t > 4) {
      this._t = 0;
      this.markDirty();
    }
  }

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;
    const card = this.mode === 'episode' ? this.episodeCard?.() || this.sessionCard() : this.sessionCard();
    const b = card.basic;
    const cls = describeClass(b.taxonomy?.split(' ')[0]);

    /* ---- head: the code stamp and the mode switch ---------------------- */
    d.plate(x, y, 190, 26, b.code, { size: 15, color: cls?.color || C.sand });
    d.text(b.name, x + 206, y + 13, { size: 24, weight: 800, max: w - 620 });
    d.chip('mode:session', x + w - 400, y - 4, '세션', { on: this.mode === 'session', color: C.sand, size: 15, h: 34, padX: 14 });
    d.chip('mode:episode', x + w - 310, y - 4, '최근 시행', { on: this.mode === 'episode', color: C.sand, size: 15, h: 34, padX: 14 });
    d.btn('act:export', x + w - 180, y - 6, 180, 40, '카드 반출 (MD)', { kind: 'primary', color: C.ok, size: 16 });
    y += 40;
    d.stencil(`${b.class}  ·  ${b.series}  ·  ${b.unit}`, x, y, { size: 12, color: C.faint, track: 1.4, max: w });
    y += 22;
    d.hline(x, y, w);
    y += 12;

    /* ---- five blocks in two columns ------------------------------------- */
    const rows = cardRows(card);
    const colW = (w - 24) / 2;
    const left = SECTIONS.slice(0, 3);
    const cols = [
      rows.filter((r) => left.includes(r[0])),
      rows.filter((r) => !left.includes(r[0])),
    ];
    const rowH = 40;
    let maxY = y;
    cols.forEach((list, ci) => {
      const cx = x + ci * (colW + 24);
      let cy = y;
      let section = '';
      for (const [sec, key, val] of list) {
        if (sec !== section) {
          section = sec;
          cy += 6;
          d.caption(sec, cx, cy + 8);
          cy += 30;
        }
        d.fillRR(cx, cy, colW, rowH - 6, 4, 'rgba(0,0,0,0.28)');
        d.fillRR(cx, cy, 3, rowH - 6, 1.5, rgba(cls?.color || C.sand, 0.7));
        d.stencil(key, cx + 14, cy + 17, { size: 12, color: C.faint, track: 1.2 });
        d.text(String(val ?? '—'), cx + 132, cy + 17, { size: 15, weight: 600, color: C.text, max: colW - 146 });
        cy += rowH;
      }
      maxY = Math.max(maxY, cy);
    });
    y = maxY + 6;

    /* ---- the outcome, as meters ------------------------------------------ */
    const o = card.outcome;
    const runs = Math.max(1, o.runs);
    const mw = (w - 3 * 14) / 4;
    const meters = [
      ['성공 (EXPERT)', o.success, C.ok],
      ['복구 (RECOVERY)', o.recovered, C.accent],
      ['중단 · 제외', o.aborted + o.rejected, C.bad],
      ['정제 보존', card.structure.clean ? (card.structure.clean.kept_frac != null ? Math.round(card.structure.clean.kept_frac * 100) : card.structure.clean.kept_pct) : null, C.sand],
    ];
    const my = Math.min(y, this.y1 - 62);
    meters.forEach(([label, v, col], i) => {
      const mx = x + i * (mw + 14);
      const frac = i === 3 ? (v == null ? 0 : v / 100) : o.runs ? v / runs : 0;
      d.meter(mx, my + 8, mw, label, i === 3 ? (v == null ? '—' : `${v}%`) : `${v} / ${o.runs}`, frac, col);
    });
  }

  onSelect(id) {
    switch (id) {
      case 'mode:session':
        this.mode = 'session';
        return true;
      case 'mode:episode':
        this.mode = 'episode';
        return true;
      case 'act:export': {
        const card = this.mode === 'episode' ? this.episodeCard?.() || this.sessionCard() : this.sessionCard();
        this.onExport?.(card);
        this.onToast?.('데이터셋 카드 반출', 'ok', `${card.basic.code} · MARKDOWN`);
        return true;
      }
      default:
        return false;
    }
  }
}

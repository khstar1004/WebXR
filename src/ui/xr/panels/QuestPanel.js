import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import { describeClass } from '../../../data/Taxonomy.js';

/**
 * 소요 공고 -- the bounty board. What the centre needs, what this squad has
 * accepted, how far along each is, and what has been paid out. A row is a
 * posting; accept it and every qualifying run from here on counts.
 */

const ROW_H = 118;

export class QuestPanel extends Panel3D {
  /**
   * @param {object} o
   * @param {import('../../../data/Quests.js').QuestBoard} o.board
   * @param {(m:string,k:string,s:string)=>void} [o.onToast]
   * @param {(taskId:string)=>void} [o.onGoTo] walk to the first task of a quest
   */
  constructor({ board, onToast, onGoTo }) {
    super({
      id: 'quests',
      title: '소요 공고 · 퀘스트 보드',
      sub: 'DATA BOUNTY EXCHANGE',
      serial: 'PNL-QST-08',
      callsign: 'AR-07 / 거래소',
      width: 1.3,
      aspect: 0.72,
      res: 1340,
      accent: C.accent,
    });
    this.board = board;
    this.onToast = onToast;
    this.onGoTo = onGoTo;
    this.scroll = 0;
    this.showAll = false;
    board.on(() => this.markDirty());
  }

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;
    const list = (this.showAll ? this.board.all : this.board.list).sort((a, b) => Number(b.accepted) - Number(a.accepted) || Number(a.done) - Number(b.done));
    const ledger = this.board.ledger;

    /* ---- head ------------------------------------------------------------ */
    d.text('판교 AI 센터 소요 → 야전 수집 매칭', x, y + 14, { size: 22, weight: 800, max: w - 560 });
    d.chip('view:here', x + w - 420, y - 4, '이 맵', { on: !this.showAll, color: C.accent, size: 15, h: 34, padX: 14 });
    d.chip('view:all', x + w - 318, y - 4, '전체', { on: this.showAll, color: C.accent, size: 15, h: 34, padX: 14 });
    d.plate(x + w - 220, y - 2, 220, 30, `마일리지 ${ledger.mileage} · 포상 ${ledger.leave.length}`, { size: 13, color: C.ok });
    y += 44;
    d.stencil(`${list.filter((q) => q.accepted && !q.done).length} 수락 중 · ${list.filter((q) => q.done).length} 완료 · ${list.length} 공고`, x, y, { size: 12, color: C.faint, track: 1.4 });
    y += 20;
    d.hline(x, y, w);
    y += 10;

    /* ---- postings ---------------------------------------------------------- */
    const listH = this.y1 - y - 8;
    const rows = Math.max(1, Math.floor(listH / ROW_H));
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, list.length - rows)));
    if (list.length > rows) {
      d.btn('ls:up', x + w - 92, y - 36, 42, 30, '▲', { size: 14 });
      d.btn('ls:down', x + w - 44, y - 36, 42, 30, '▼', { size: 14 });
    }
    if (!list.length) {
      d.fillRR(x, y, w, 96, 14, 'rgba(255,255,255,0.03)');
      d.text('이 맵에 걸린 공고가 없습니다', x + 22, y + 48, { size: 20, color: C.faint });
    }
    list.slice(this.scroll, this.scroll + rows).forEach((q, i) => {
      const ry = y + i * ROW_H;
      const h = ROW_H - 10;
      const cls = describeClass(q.taxonomy[0]);
      const col = cls?.color || C.accent;
      const hot = d.hit(`q:${q.id}`, x, ry, w - 300, h, { id: q.id });
      d.fillRR(x, ry, w, h, 6, q.done ? rgba(C.ok, 0.08) : hot ? rgba(col, 0.08) : 'rgba(0,0,0,0.3)');
      d.strokeRR(x, ry, w, h, 6, q.accepted ? rgba(col, 0.75) : C.rim, q.accepted ? 1.6 : 1.1);
      d.fillRR(x, ry, 4, h, 2, rgba(col, 0.9));
      d.plate(x + 16, ry + 12, 108, 20, q.id, { size: 11, color: col });
      d.plate(x + 132, ry + 12, 96, 20, q.taxonomy.join(' '), { size: 11, color: C.sand });
      if (!q.here) d.plate(x + 236, ry + 12, 78, 20, q.site.toUpperCase(), { size: 10, color: C.faint, alpha: 0.6 });
      d.text(q.title, x + 16, ry + 50, { size: 19, weight: 700, color: C.text, max: w - 340 });
      d.text(`${q.requester}  ·  ${q.purpose}`, x + 16, ry + 74, { size: 13, color: C.dim, max: w - 340 });
      d.text(`보상 ${q.reward.mileage} 마일리지${q.reward.leave ? ` · ${q.reward.leave}` : ''}  ·  장비 ${q.equipment}  ·  ${q.deadline}`, x + 16, ry + 94, {
        size: 12, mono: true, track: 0.4, color: C.faint, max: w - 340,
      });
      // progress and the action
      const px = x + w - 284;
      const need = q.conditions?.recovered ? ` · 복구 ${q.recovered}/${q.conditions.recovered}` : '';
      d.meter(px, ry + 14, 268, q.done ? '완료 · 보상 지급' : q.accepted ? '진행' : '목표', `${q.count}/${q.target}${need}`, q.frac, q.done ? C.ok : col);
      if (q.done) {
        d.chip(null, px, ry + 66, '보상 수령 완료', { on: true, color: C.ok, size: 13, h: 30, padX: 10 });
      } else if (q.accepted) {
        d.btn(`go:${q.id}`, px, ry + 62, 128, 38, '스테이션으로', { color: col, size: 14, disabled: !q.here });
        d.btn(`drop:${q.id}`, px + 140, ry + 62, 128, 38, '포기', { kind: 'ghost', color: C.bad, size: 14 });
      } else {
        d.btn(`accept:${q.id}`, px, ry + 62, 268, 38, '임무 수락', { kind: 'primary', color: col, size: 15, disabled: !q.here });
      }
    });
  }

  onSelect(id, hit) {
    if (id === 'view:here') {
      this.showAll = false;
      return true;
    }
    if (id === 'view:all') {
      this.showAll = true;
      return true;
    }
    if (id === 'ls:up') {
      this.scroll = Math.max(0, this.scroll - 1);
      return true;
    }
    if (id === 'ls:down') {
      this.scroll++;
      return true;
    }
    const [act, qid] = id.split(':');
    if (act === 'accept') {
      if (this.board.accept(qid)) {
        const q = this.board.get(qid);
        this.onToast?.('임무 수락', 'ok', `${q.id} · ${q.target}회 목표 · 장비 탁송 요청됨`);
      }
      return true;
    }
    if (act === 'drop') {
      if (this.board.abandon(qid)) this.onToast?.('임무 포기', 'warn', qid);
      return true;
    }
    if (act === 'go') {
      const q = this.board.get(qid);
      if (q) this.onGoTo?.(q.tasks[0]);
      return true;
    }
    if (act === 'q') return true;
    return false;
  }
}

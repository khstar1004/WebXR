import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import {
  AAR_OUTCOMES, AAR_OUTCOME_LABELS, AAR_CAUSES, AAR_CAUSE_LABELS, AAR_TAGS,
  proposeClips, acceptProposal, updateClip, judgeClip, isTrainable,
  reviewCoverage, reviewGates, canSignOff, signReview, buildAarPackage,
} from '../../../data/AarReview.js';

const outcomeColor = (o) => (o === 'SUCCESS' ? C.ok : o === 'PARTIAL' ? C.warn : o === 'UNLABELED' ? C.dim : C.bad);
const tagLabel = (id) => AAR_TAGS.find((t) => t.id === id)?.label ?? id;
const next = (list, v) => list[(list.indexOf(v) + 1) % list.length];

/**
 * 임무 후검토 (the twin's AAR) over the session: proposals the recording
 * raises, clips a person judges, the TC 25-20 narrative and the gates that
 * decide whether the review can be signed and trained on.
 */
export class AarPanel extends Panel3D {
  constructor({ logger, store, actionOf, instructionOf, signer, onExport, onToast }) {
    super({
      id: 'aar',
      title: '임무 후검토 · AAR',
      sub: 'AFTER-ACTION REVIEW · TC 25-20',
      serial: 'PNL-AAR-02',
      callsign: 'AR-07 / 후검토',
      width: 1.4,
      aspect: 0.78,
      res: 1400,
      accent: C.rust,
    });
    Object.assign(this, { logger, store, actionOf, instructionOf, signer, onExport, onToast });
    this.tab = 'proposals';
    this.scroll = 0;
    this.store?.on(() => this.markDirty());
  }

  _episodes() {
    return this.logger?.archive || [];
  }

  _now() {
    return Date.now();
  }

  paint(d) {
    const review = this.store.review;
    const eps = this._episodes();
    const cov = reviewCoverage(review, eps);
    const gates = reviewGates(review, cov);
    const x = this.x0;
    const w = this.cw;
    let y = this.y0 + 4;
    d.fillRR(x, y, w, 100, 8, 'rgba(0,0,0,0.32)');
    d.strokeRR(x, y, w, 100, 8, C.rim, 1.2);
    d.stat(x + 24, y + 66, `${cov.clips}`, 'CLIPS', C.accent, 30);
    d.stat(x + 200, y + 66, `${cov.labeled}/${cov.clips}`, 'JUDGED', cov.labeled === cov.clips && cov.clips ? C.ok : C.warn, 30);
    d.stat(x + 420, y + 66, `${cov.trainable} · ${cov.trainableSeconds}s`, 'TRAINABLE', cov.trainable ? C.ok : C.dim, 30);
    d.stat(x + 720, y + 66, `${cov.eventPercent}%`, 'EVENTS COVERED', cov.eventPercent >= 80 ? C.ok : C.warn, 30);
    d.stat(x + 980, y + 66, `${gates.filter((g) => g.pass).length}/8`, review.signOff ? `SIGNED · ${review.signOff.by}` : 'GATES', review.signOff ? C.ok : C.warn, 30);
    y += 116;
    for (const [id, label, cx] of [['proposals', '제안', 0], ['clips', '구간 판정', 110], ['narrative', '기술 · 관문 · 서명', 250]]) {
      d.chip(`tab:${id}`, x + cx, y, label, { on: this.tab === id, color: C.rust, size: 14, h: 34, padX: 14 });
    }
    d.text('판정·원인·지시문은 사람이 정합니다 · 원본 프레임과 이벤트는 바뀌지 않습니다', x + 470, y + 18, { size: 13, color: C.faint, max: w - 580 });
    d.btn('ls:up', x + w - 92, y - 2, 42, 34, '▲', { size: 14 });
    d.btn('ls:down', x + w - 44, y - 2, 42, 34, '▼', { size: 14 });
    y += 50;
    if (this.tab === 'proposals') this._paintProposals(d, review, eps, x, y, w);
    else if (this.tab === 'clips') this._paintClips(d, review, eps, x, y, w);
    else this._paintNarrative(d, review, gates, x, y, w);
  }

  _rows(list, y, rowH) {
    const visible = Math.max(1, Math.floor((this.y1 - y) / rowH));
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, list.length - visible)));
    return list.slice(this.scroll, this.scroll + visible);
  }

  _paintProposals(d, review, eps, x, y, w) {
    const props = proposeClips(eps, review.clips).filter((p) => !review.clips.some((c) => c.key === p.key));
    if (!props.length) {
      d.text(eps.length ? '제안할 구간이 없습니다 — 모두 검토했거나 기록에 사건이 없습니다' : '아직 녹화된 에피소드가 없습니다', x + 24, y + 40, { size: 20, color: C.faint });
      return;
    }
    const rowH = 104;
    this._rows(props, y, rowH).forEach((p, i) => {
      const ry = y + i * rowH;
      const ep = eps.find((e) => e.id === p.episodeId);
      d.fillRR(x, ry, w, rowH - 10, 6, 'rgba(0,0,0,0.30)');
      d.strokeRR(x, ry, w, rowH - 10, 6, C.rim, 1.1);
      d.plate(x + 16, ry + 12, 170, 20, p.eventCode || p.cause, { size: 10.5, color: C.rust });
      d.plate(x + 196, ry + 12, 220, 20, `${ep?.task ?? p.episodeId} · ${p.from}–${p.to}s`, { size: 10.5, color: C.accent });
      d.text(p.title, x + 16, ry + 52, { size: 18, weight: 800, max: w - 300 });
      d.text(`${p.basis} · 미검토 ${Math.round(p.score)}초${p.tags.length ? ` · ${p.tags.map(tagLabel).join(', ')}` : ''}`, x + 16, ry + 78, { size: 13, color: C.faint, max: w - 300 });
      d.btn(`accept:${p.key}`, x + w - 250, ry + 24, 230, 44, '구간으로 채택', { kind: 'primary', color: C.ok, size: 15 });
    });
    this._props = props;
  }

  _paintClips(d, review, eps, x, y, w) {
    const clips = review.clips;
    if (!clips.length) {
      d.text('채택한 구간이 없습니다 — 제안 탭에서 채택하십시오', x + 24, y + 40, { size: 20, color: C.faint });
      return;
    }
    const rowH = 132;
    this._rows(clips, y, rowH).forEach((c, i) => {
      const ry = y + i * rowH;
      const ok = isTrainable(c);
      d.fillRR(x, ry, w, rowH - 10, 6, ok ? rgba(C.ok, 0.06) : 'rgba(0,0,0,0.30)');
      d.strokeRR(x, ry, w, rowH - 10, 6, ok ? rgba(C.ok, 0.7) : C.rim, 1.1);
      d.plate(x + 16, ry + 12, 100, 20, c.id, { size: 10.5, color: C.rust });
      d.plate(x + 126, ry + 12, 200, 20, `${c.from}–${c.to}s · ${c.action ?? '유형 없음'}`, { size: 10.5, color: c.action ? C.accent : C.bad });
      d.text(c.title, x + 16, ry + 50, { size: 17, weight: 800, max: w - 640 });
      d.text(c.instruction ? `“${c.instruction}”` : '지시문 없음 — 무엇을 하려던 구간인지 적으십시오', x + 16, ry + 76, { size: 13, color: c.instruction ? C.text : C.warn, max: w - 640 });
      d.stencil(`${c.basis}${c.tags.length ? ` · ${c.tags.map(tagLabel).join(', ')}` : ''}`, x + 16, ry + 100, { size: 10.5, color: C.dim, track: 1, max: w - 640 });
      const bx = x + w - 610;
      d.btn(`outcome:${c.id}`, bx, ry + 14, 140, 40, AAR_OUTCOME_LABELS[c.outcome], { kind: c.outcome === 'UNLABELED' ? 'ghost' : 'primary', color: outcomeColor(c.outcome), size: 14 });
      d.btn(`cause:${c.id}`, bx + 150, ry + 14, 150, 40, `원인 · ${AAR_CAUSE_LABELS[c.cause]}`, { kind: c.outcome !== 'SUCCESS' && c.cause === 'NONE' && c.outcome !== 'UNLABELED' ? 'primary' : 'ghost', color: C.warn, size: 13 });
      d.btn(`instr:${c.id}`, bx + 310, ry + 14, 140, 40, '지시문 편집', { color: C.accent, size: 13 });
      d.btn(`useTask:${c.id}`, bx + 460, ry + 14, 140, 40, '과업 지시 사용', { color: C.sand, size: 13 });
      d.btn(`drop:${c.id}`, bx + 460, ry + 64, 140, 36, '구간 삭제', { color: C.bad, size: 12 });
      d.stencil(ok ? 'TRAINABLE' : '판정 · 원인 · 지시문 · 유형이 모두 필요', bx, ry + 84, { size: 10.5, color: ok ? C.ok : C.faint, track: 1 });
    });
  }

  _paintNarrative(d, review, gates, x, y, w) {
    const fields = [
      ['intent', '계획 · 무엇을 하려 했나', review.intent],
      ['narrative', '실제 · 무엇이 일어났나', review.narrative],
      ['sustain', '유지 · 다음에도 할 것 (줄마다 하나)', review.sustain.join('\n')],
      ['improve', '개선 · 다음 전에 바꿀 것 (줄마다 하나)', review.improve.join('\n')],
    ];
    const half = (w - 20) / 2;
    fields.forEach(([id, label, value], i) => {
      const fx = x + (i % 2) * (half + 20);
      const fy = y + Math.floor(i / 2) * 116;
      d.fillRR(fx, fy, half, 104, 6, 'rgba(0,0,0,0.30)');
      d.strokeRR(fx, fy, half, 104, 6, value ? C.rim : rgba(C.warn, 0.6), 1.1);
      d.stencil(label, fx + 14, fy + 22, { size: 11, color: C.dim, track: 1.1 });
      d.text(value || '— 눌러서 작성', fx + 14, fy + 56, { size: 15, color: value ? C.text : C.faint, max: half - 140 });
      d.btn(`field:${id}`, fx + half - 116, fy + 30, 100, 40, '작성', { color: C.accent, size: 13 });
    });
    y += 240;
    const gw = (w - 70) / 8;
    gates.forEach((g, i) => {
      const gx = x + i * (gw + 10);
      d.fillRR(gx, y, gw, 74, 6, g.pass ? rgba(C.ok, 0.1) : rgba(C.bad, 0.08));
      d.strokeRR(gx, y, gw, 74, 6, g.pass ? C.ok : C.bad, 1.1);
      d.text(g.label, gx + 10, y + 28, { size: 13, weight: 800, max: gw - 20 });
      d.stencil(g.measured, gx + 10, y + 56, { size: 10, color: g.pass ? C.ok : C.bad, track: 0.6, max: gw - 20 });
    });
    y += 92;
    const ready = canSignOff(gates);
    d.btn('sign', x, y, 300, 50, review.signOff ? `서명됨 · ${review.signOff.by}` : ready ? '지휘관 서명' : '서명 불가 · 관문 미통과', { kind: ready && !review.signOff ? 'primary' : 'ghost', color: ready ? C.ok : C.dim, size: 16 });
    d.btn('export', x + 320, y, 260, 50, 'AAR 반출 (JSON)', { color: C.accent, size: 16 });
  }

  onSelect(id) {
    const S = this.store;
    const at = this._now();
    const eps = this._episodes();
    if (id.startsWith('tab:')) {
      this.tab = id.slice(4);
      this.scroll = 0;
      return true;
    }
    if (id === 'ls:up') { this.scroll = Math.max(0, this.scroll - 1); return true; }
    if (id === 'ls:down') { this.scroll++; return true; }
    if (id === 'export') {
      this.onExport?.(buildAarPackage(S.review, eps));
      return true;
    }
    if (id === 'sign') {
      const gates = reviewGates(S.review, reviewCoverage(S.review, eps));
      if (S.review.signOff) return true;
      if (!canSignOff(gates)) {
        const red = gates.find((g) => g.id !== 'SIGNED' && !g.pass);
        this.onToast?.('서명 불가', 'warn', `${red.label} · ${red.measured}`);
        return true;
      }
      S.set(signReview(S.review, this.signer?.() || '운용 지휘관', '', at, gates));
      return true;
    }
    const k = id.indexOf(':');
    if (k < 0) return false;
    const action = id.slice(0, k);
    const ref = id.slice(k + 1);
    if (action === 'accept') {
      const p = (this._props || proposeClips(eps, S.review.clips)).find((q) => q.key === ref);
      const ep = eps.find((e) => e.id === p?.episodeId);
      if (!p) return false;
      S.set(acceptProposal(S.review, p, this.actionOf?.(ep) ?? null, at));
      return true;
    }
    if (action === 'field') {
      const list = ref === 'sustain' || ref === 'improve';
      this.host.focusField({
        panel: this,
        id,
        label: { intent: '계획', narrative: '실제', sustain: '유지', improve: '개선' }[ref],
        multiline: true,
        get: () => (list ? S.review[ref].join('\n') : S.review[ref]),
        set: (v) => S.set({ ...S.review, [ref]: list ? v.split('\n').map((s) => s.trim()).filter(Boolean) : v, updatedAt: Date.now() }),
      });
      return true;
    }
    const clip = S.review.clips.find((c) => c.id === ref);
    if (!clip) return false;
    if (action === 'outcome') S.set(judgeClip(S.review, clip.id, next(['UNLABELED', ...AAR_OUTCOMES], clip.outcome), clip.cause, at));
    else if (action === 'cause') S.set(updateClip(S.review, clip.id, { cause: next(['NONE', ...AAR_CAUSES], clip.cause) }, at));
    else if (action === 'useTask') {
      const text = this.instructionOf?.(clip.episodeId);
      if (text) S.set(updateClip(S.review, clip.id, { instruction: text }, at));
      else this.onToast?.('과업 지시문 없음', 'warn', '에피소드에 작성된 지시문이 없습니다');
    } else if (action === 'instr') {
      this.host.focusField({
        panel: this,
        id,
        label: '구간 지시문',
        multiline: true,
        get: () => S.review.clips.find((c) => c.id === clip.id)?.instruction ?? '',
        set: (v) => S.set(updateClip(S.review, clip.id, { instruction: v }, Date.now())),
      });
    } else if (action === 'drop') S.set({ ...S.review, clips: S.review.clips.filter((c) => c.id !== clip.id), updatedAt: at });
    else return false;
    return true;
  }
}

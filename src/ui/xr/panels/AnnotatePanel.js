import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';
import { PRIMITIVE_INFO, PRIMITIVE_KEYS, autoSegments, qualityReport } from '../../../data/Annotations.js';

/**
 * 액션 라벨링 -- the annotation bench.
 *
 * An episode arrives already cut into proposed spans (see `autoSegments`), and
 * the operator's job is to confirm, correct or retype them. Scrubbing the
 * timeline poses the ghost skeleton at that instant right there in the room, so
 * the thing being labelled is life-sized and standing in front of you rather
 * than a 200-pixel video scrubber. That is the whole argument for doing this in
 * a headset instead of a browser tab.
 */

const EVENT_COLOR = {
  grasp: '#8fd45f',
  release: '#a09c86',
  snap: '#8fd45f',
  press: '#ffb02e',
  latch: '#ffb02e',
  knob_turn: '#ffb02e',
  step_complete: '#d8c28a',
  error: '#e8503a',
};

export class AnnotatePanel extends Panel3D {
  constructor({ store, capture, onOpenDataset, onToast, onNext = null }) {
    super({
      id: 'annotate',
      title: '행동 판독 · 라벨링',
      sub: 'ACTION ANNOTATION',
      serial: 'PNL-ANN-02',
      callsign: 'AR-07 / 판독반',
      width: 1.36,
      aspect: 0.78,
      res: 1400,
      accent: C.ok,
    });
    this.store = store;
    this.capture = capture;
    this.onOpenDataset = onOpenDataset;
    /** Leave the bench and go to the next bay -- the visitor's usual next move. */
    this.onNext = onNext;
    this.onToast = onToast;
    this.ann = null;
    this.sel = -1;
    this.speed = 1;
    this._tl = { x: 0, w: 1, dur: 1 };
  }

  /** Load an episode for labelling and stage its ghost, paused at t=0. */
  setEpisode(ann, { play = true } = {}) {
    this.ann = ann;
    this.sel = ann?.segments?.length ? 0 : -1;
    this.setTitle('액션 라벨링', ann ? `${ann.id}  ·  ${ann.title}` : 'ACTION ANNOTATION');
    if (ann?._ep) {
      this.capture?.startReplay(ann._ep, {
        speed: this.speed,
        loops: Infinity,
        paused: !play,
        label: '라벨링 중',
      });
    }
    this.markDirty();
    return this;
  }

  onClose() {
    if (this.ann && this.capture?.replayId === this.ann.id) this.capture.stopReplay();
  }

  tick(dt) {
    // The playhead moves on its own while the ghost is playing. Repainting a
    // 1400 px canvas every frame for one moving line is not worth it in a
    // headset, so it is redrawn at about the rate an eye can follow.
    if (!this.capture?.replay || this.capture.replayPaused) return;
    this._acc = (this._acc || 0) + dt;
    // ...and slower still in a headset, where each repaint is also an upload.
    if (this._acc < (this.host?.engine?.mode === 'xr' ? 1 / 8 : 1 / 15)) return;
    this._acc = 0;
    this.markDirty();
  }

  get seg() {
    return this.ann?.segments?.[this.sel] || null;
  }

  /** The bench points at the ghost it is labelling. */
  tetherTarget() {
    return this.capture?.ghostAnchor || null;
  }

  /* ------------------------------------------------------------------ */

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    const ann = this.ann;
    const kt = this.host?.keyTarget;

    if (!ann) {
      d.text('판독 대기 중인 기록 없음', x, this.y0 + 120, { size: 28, weight: 700, color: C.dim });
      d.text('임무를 하나 수행하면 그 기록이 이 창으로 들어옵니다.', x, this.y0 + 162, {
        size: 21,
        color: C.faint,
      });
      d.btn('act:dataset', x, this.y0 + 220, 260, 54, '데이터셋 조회', {});
      return;
    }

    let y = this.y0 + 4;

    /* ---- instruction --------------------------------------------------- */
    d.caption('임무 지시문 · LANGUAGE INSTRUCTION', x, y + 10);
    d.text(`${ann.duration?.toFixed?.(1) ?? '0.0'}s  ·  ${ann.frames} frames  ·  ${ann.events} events`, x + w, y + 10, {
      size: 16, mono: true, color: C.faint, align: 'right',
    });
    y += 26;
    d.field('f:instruction', x, y, w, 74, {
      value: ann.instruction,
      multiline: true,
      maxLines: 2,
      size: 21,
      focus: kt?.id === 'f:instruction',
      caret: this.caret,
      color: C.ok,
    });
    // Clearance for the playhead's time tab, which hangs above the track.
    y += 120;

    /* ---- timeline ------------------------------------------------------ */
    y = this._timeline(d, x, y, w);

    /* ---- transport ----------------------------------------------------- */
    const playing = this.capture?.replay && !this.capture.replayPaused;
    d.btn('tr:home', x, y, 62, 46, '⏮', { size: 22 });
    d.btn('tr:play', x + 70, y, 96, 46, playing ? '⏸' : '⏵', {
      size: 24,
      kind: playing ? 'ghost' : 'primary',
      color: C.ok,
    });
    d.btn('tr:end', x + 174, y, 62, 46, '⏭', { size: 22 });
    d.btn('tr:speed', x + 244, y, 88, 46, `${this.speed}×`, { size: 20 });
    d.text(
      `${(this.capture?.replayTime ?? 0).toFixed(2)}s / ${(this._tl.dur || 0).toFixed(2)}s`,
      x + 350, y + 23,
      { size: 20, weight: 700, mono: true, color: C.accent },
    );
    d.btn('e:add', x + w - 300, y, 140, 46, '구간 추가', { size: 18 });
    d.btn('e:auto', x + w - 150, y, 150, 46, '자동 구간화', { size: 17 });
    y += 62;

    d.hline(x, y, w);
    y += 20;

    /* ---- segment editor -------------------------------------------------- */
    y = this._editor(d, x, y, w, kt);

    /* ---- quality + actions ------------------------------------------------ */
    this._quality(d, x, y, w);
  }

  /* ---- timeline ------------------------------------------------------- */

  _timeline(d, x, y, w) {
    const g = this.g;
    const ann = this.ann;
    const dur = Math.max(0.5, ann.duration || this.capture?.replayDuration || 1);
    const H = 104;
    const trackY = y + 12;
    const trackH = 54;
    this._tl = { x, w, dur, y };

    d.hit('tl', x, y, w, H, { drag: true });

    // well, ruled like a chart recorder
    const bg = g.createLinearGradient(0, y, 0, y + H);
    bg.addColorStop(0, 'rgba(0,0,0,0.42)');
    bg.addColorStop(1, 'rgba(0,0,0,0.28)');
    d.fillRR(x, y, w, H, 6, bg);
    d.graticule(x, y, w, H, { step: 24, r: 6 });
    d.strokeRR(x, y, w, H, 6, C.rim, 1.2);

    // second grid, with the ruler along the bottom
    const step = dur > 60 ? 10 : dur > 24 ? 5 : dur > 8 ? 2 : 1;
    for (let sTick = step; sTick < dur; sTick += step) {
      const gx = x + (sTick / dur) * w;
      d.fillRR(gx, trackY - 4, 1, trackH + 8, 0.5, 'rgba(255,255,255,0.06)');
      d.text(`${sTick}s`, gx + 5, y + H - 13, { size: 13, mono: true, color: C.faint });
    }

    // segments
    const segs = ann.segments || [];
    segs.forEach((sg, i) => {
      const sx = x + (sg.t0 / dur) * w;
      const sw = Math.max(9, ((sg.t1 - sg.t0) / dur) * w);
      const info = PRIMITIVE_INFO[sg.primitive] || { ko: sg.primitive, color: C.accent };
      const on = i === this.sel;
      const hot = d.hit(`sg:${i}`, sx, trackY, sw, trackH, { drag: true, seg: i });

      const grad = g.createLinearGradient(0, trackY, 0, trackY + trackH);
      grad.addColorStop(0, rgba(info.color, sg.reviewed ? 0.62 : 0.34));
      grad.addColorStop(1, rgba(info.color, sg.reviewed ? 0.3 : 0.13));
      if (on || hot) {
        d.glow(rgba(info.color, 0.7), on ? 22 : 12, () =>
          d.fillRR(sx, trackY, sw, trackH, 10, grad),
        );
      } else {
        d.fillRR(sx, trackY, sw, trackH, 10, grad);
      }
      d.strokeRR(sx, trackY, sw, trackH, 10, rgba(info.color, on ? 1 : hot ? 0.85 : 0.5), on ? 2.5 : 1.2);
      // top light, so a span reads as a solid block rather than a flat swatch
      if (sw > 18) d.fillRR(sx + 5, trackY + 1.5, sw - 10, 1.2, 0.6, rgba(info.color, 0.75));

      if (sw > 56) {
        d.text(sg.text || info.ko, sx + 9, trackY + 20, {
          size: 16,
          weight: 700,
          color: sg.reviewed ? '#f2fbff' : info.color,
          max: sw - 18 - (sg.reviewed ? 20 : 0),
        });
        if (sg.object && sw > 130) {
          d.text(sg.object, sx + 9, trackY + 39, {
            size: 13, mono: true, color: 'rgba(230,240,250,0.5)', max: sw - 18,
          });
        }
      }
      if (sg.reviewed && sw > 26) {
        d.text('✓', sx + sw - 13, trackY + 13, {
          size: 15, weight: 700, color: '#eafaff', align: 'center',
        });
      }
    });

    // raw event ticks: the evidence the spans were cut from
    const tickY = y + H - 30;
    d.fillRR(x + 8, tickY + 5, w - 16, 1, 0.5, 'rgba(255,255,255,0.06)');
    for (const e of ann._ep?.events || []) {
      const ex = x + (e.ts / dur) * w;
      const col = EVENT_COLOR[e.e] || 'rgba(160,180,200,0.5)';
      d.fillRR(ex - 1, tickY, 2.5, 11, 1.2, col);
      d.fillRR(ex - 2.5, tickY + 10, 5.5, 2, 1, rgba(col.startsWith('#') ? col : '#8ea0b4', 0.5));
    }

    // playhead
    const t = this.capture?.replayId === ann.id ? this.capture.replayTime : 0;
    const px = x + Math.max(0, Math.min(1, t / dur)) * w;
    d.glow(rgba(C.warn, 0.8), 14, () => d.fillRR(px - 1.25, y - 6, 2.5, H + 12, 1.5, C.warn));
    // handle: a rounded tab carrying the exact time
    const label = `${t.toFixed(2)}s`;
    const lw = d.measure(label, { size: 14, weight: 700, mono: true }) + 18;
    const hx = Math.max(x, Math.min(x + w - lw, px - lw / 2));
    d.glow(rgba(C.warn, 0.55), 16, () => d.fillRR(hx, y - 24, lw, 22, 11, C.warn));
    d.text(label, hx + lw / 2, y - 13, {
      size: 14, weight: 700, mono: true, color: '#2a1a00', align: 'center',
    });

    return y + H + 26;
  }

  /* ---- segment editor -------------------------------------------------- */

  _editor(d, x, y, w, kt) {
    const s = this.seg;
    if (!s) {
      d.text('타임라인에서 구간을 선택하면 여기에서 라벨을 붙일 수 있습니다.', x, y + 30, {
        size: 21,
        color: C.faint,
      });
      return y + 90;
    }
    const info = PRIMITIVE_INFO[s.primitive] || { ko: s.primitive, color: C.accent };

    d.caption(`구간 ${String(this.sel + 1).padStart(2, '0')} / ${this.ann.segments.length}`, x, y + 8);
    d.text(`${s.t0.toFixed(2)}s → ${s.t1.toFixed(2)}s`, x + 130, y + 8, {
      size: 17, mono: true, color: C.accent,
    });
    if (s.object) {
      d.text(s.object, x + 320, y + 8, { size: 17, mono: true, color: C.faint, max: 260 });
    }
    d.chip(null, x + w - 160, y - 8, s.reviewed ? '판정 완료' : '판정 대기', {
      on: s.reviewed,
      color: s.reviewed ? C.ok : C.warn,
      size: 16,
      h: 32,
    });
    y += 28;

    // primitive palette
    let cx = x;
    let cy = y;
    for (const k of PRIMITIVE_KEYS) {
      const pi = PRIMITIVE_INFO[k];
      const label = `${pi.ko}`;
      const wd = d.chip(`pr:${k}`, cx, cy, label, {
        on: s.primitive === k,
        color: pi.color,
        size: 18,
        h: 40,
        data: { k },
      });
      cx += wd + 8;
      if (cx > x + w - 130) {
        cx = x;
        cy += 48;
      }
    }
    y = cy + 58;

    // free text label
    d.field('f:seg', x, y, w - 320, 52, {
      value: s.text,
      placeholder: `판독 소견 (예: "${info.ko} — 탄약통을 두 손으로 들어올림")`,
      size: 20,
      focus: kt?.id === 'f:seg',
      caret: this.caret,
      color: info.color,
    });
    d.btn('e:ok', x + w - 300, y, 140, 52, s.reviewed ? '판정 취소' : '✓ 판정', {
      kind: s.reviewed ? 'ghost' : 'primary',
      color: C.ok,
      size: 20,
    });
    d.btn('e:del', x + w - 150, y, 150, 52, '구간 삭제', { kind: 'ghost', color: C.bad, size: 19 });
    y += 66;

    // boundary nudges
    const nudge = (id, bx, label) => d.btn(id, bx, y, 76, 44, label, { size: 19 });
    d.text('시작', x, y + 22, { size: 17, color: C.dim });
    nudge('e:t0-', x + 46, '−');
    nudge('e:t0+', x + 128, '+');
    d.text('끝', x + 230, y + 22, { size: 17, color: C.dim });
    nudge('e:t1-', x + 266, '−');
    nudge('e:t1+', x + 348, '+');
    d.btn('e:snap', x + 440, y, 190, 44, '재생 위치로 절단', { size: 17 });
    d.btn('e:prev', x + w - 250, y, 80, 44, '◀ 이전', { size: 17 });
    d.btn('e:next', x + w - 160, y, 160, 44, '다음 미판정 ▶', { size: 16 });
    return y + 60;
  }

  /* ---- quality + footer -------------------------------------------------- */

  _quality(d, x, y, w) {
    const ann = this.ann;
    const q = qualityReport(ann);
    d.hline(x, y, w);
    y += 22;
    d.caption('자동 품질 판정 · QC', x, y);
    d.chip(
      null,
      x + 230,
      y - 17,
      (q.trainable ? '학습 가능' : q.grade === 'X' ? '제외 · X' : '재검 필요') + (q.grade ? ` · ${q.grade} ${q.score}` : ''),
      {
        on: true,
        color: q.trainable ? C.ok : q.grade === 'X' ? C.bad : C.warn,
        size: 16,
        h: 32,
      },
    );
    y += 26;

    const colW = (w - 60) / 2;
    q.rows.forEach((r, i) => {
      const rx = x + (i % 2) * (colW + 60);
      const ry = y + Math.floor(i / 2) * 46;
      // `frac` is always "how good", even where the number quoted beside it is
      // the badness it was derived from (결측치).
      d.meter(rx, ry, colW, r.label, r.value, r.frac, r.color);
    });
    y += 108;

    const bw = (w - 40) / 3;
    d.btn('act:save', x, y, bw, 56, '판정 저장 · 다음', { kind: 'primary', color: C.ok });
    // A visitor in a headset is usually done here after a glance; the bench
    // should not be a room they have to find the door of.
    if (this.onNext) d.btn('act:next', x + bw + 20, y, bw, 56, '다음 베이로 →', { color: C.accent });
    else d.btn('act:dataset', x + bw + 20, y, bw, 56, '데이터셋 조회', {});
    d.btn(
      'act:verdict',
      x + (bw + 20) * 2, y, bw, 56,
      ann.verdict === 'keep' ? '채택  ·  KEEP' : '재수집  ·  REDO',
      { kind: 'ghost', color: ann.verdict === 'keep' ? C.ok : C.bad },
    );
  }

  /* ---- interaction ------------------------------------------------------- */

  onDrag(_id, px) {
    const { x, w, dur } = this._tl;
    const t = Math.max(0, Math.min(dur, ((px - x) / w) * dur));
    if (this.capture?.replayId !== this.ann?.id && this.ann?._ep) {
      this.capture?.startReplay(this.ann._ep, { loops: Infinity, paused: true, label: '라벨링 중' });
    }
    this.capture?.scrub(t);
    this.markDirty();
  }

  onSelect(id, hit) {
    const ann = this.ann;
    const S = this.store;
    const s = this.seg;

    if (id === 'act:dataset') {
      this.onOpenDataset?.();
      return true;
    }
    if (id === 'act:next') {
      this.onNext?.();
      return true;
    }
    if (!ann) return false;

    if (id.startsWith('sg:')) {
      this.sel = hit.data.seg;
      const seg = this.ann.segments[this.sel];
      if (seg && this.ann._ep) {
        this.capture?.startReplay(this.ann._ep, { loops: Infinity, paused: true, label: '라벨링 중' });
        this.capture?.scrub(seg.t0);
      }
      return true;
    }
    if (id === 'f:instruction') {
      this.host.focusField({
        panel: this,
        id,
        label: '작업 지시문',
        multiline: true,
        get: () => ann.instruction,
        set: (v) => {
          ann.instruction = v;
          S.save();
        },
      });
      return true;
    }
    if (id === 'f:seg' && s) {
      this.host.focusField({
        panel: this,
        id,
        label: '구간 라벨',
        get: () => s.text,
        set: (v) => {
          s.text = v;
          S.save();
        },
      });
      return true;
    }
    if (id.startsWith('pr:') && s) {
      s.primitive = hit.data.k;
      s.auto = false;
      S.save();
      return true;
    }

    switch (id) {
      case 'tr:play':
        if (this.capture?.replayId !== ann.id && ann._ep) {
          this.capture?.startReplay(ann._ep, { speed: this.speed, loops: Infinity, label: '라벨링 중' });
        } else this.capture?.setPaused(!this.capture.replayPaused);
        return true;
      case 'tr:home':
        this.capture?.scrub(0);
        return true;
      case 'tr:end':
        this.capture?.scrub(this._tl.dur);
        return true;
      case 'tr:speed':
        this.speed = this.speed === 1 ? 2 : this.speed === 2 ? 0.5 : 1;
        this.capture?.setSpeed(this.speed);
        return true;
      case 'e:auto':
        ann.segments = autoSegments(ann._ep);
        this.sel = ann.segments.length ? 0 : -1;
        S.save();
        this.onToast?.('자동 구간화 재실행', 'info', `${ann.segments.length} SEGMENTS`);
        return true;
      case 'e:add': {
        const t = this.capture?.replayTime ?? 0;
        const seg = {
          id: ann.segments.length,
          t0: Math.round(t * 100) / 100,
          t1: Math.round(Math.min(this._tl.dur, t + 1) * 100) / 100,
          primitive: 'grasp',
          object: '',
          text: '',
          auto: false,
          reviewed: false,
        };
        ann.segments.push(seg);
        ann.segments.sort((a, b) => a.t0 - b.t0);
        this.sel = ann.segments.indexOf(seg);
        S.save();
        return true;
      }
      case 'e:del':
        if (s) {
          ann.segments.splice(this.sel, 1);
          this.sel = Math.min(this.sel, ann.segments.length - 1);
          S.save();
        }
        return true;
      case 'e:ok':
        if (s) {
          s.reviewed = !s.reviewed;
          S.save();
          if (s.reviewed) this._next();
        }
        return true;
      case 'e:snap':
        if (s) {
          const t = this.capture?.replayTime ?? 0;
          // Whichever boundary is nearer follows the playhead.
          if (Math.abs(t - s.t0) < Math.abs(t - s.t1)) s.t0 = Math.min(t, s.t1 - 0.1);
          else s.t1 = Math.max(t, s.t0 + 0.1);
          S.save();
        }
        return true;
      case 'e:t0-':
      case 'e:t0+':
      case 'e:t1-':
      case 'e:t1+': {
        if (!s) return true;
        const dir = id.endsWith('+') ? 0.1 : -0.1;
        if (id.includes('t0')) s.t0 = Math.max(0, Math.min(s.t1 - 0.1, s.t0 + dir));
        else s.t1 = Math.max(s.t0 + 0.1, Math.min(this._tl.dur, s.t1 + dir));
        s.t0 = Math.round(s.t0 * 100) / 100;
        s.t1 = Math.round(s.t1 * 100) / 100;
        S.save();
        return true;
      }
      case 'e:prev':
        this.sel = Math.max(0, this.sel - 1);
        return true;
      case 'e:next':
        this._next();
        return true;
      case 'act:verdict':
        ann.verdict = ann.verdict === 'keep' ? 'redo' : 'keep';
        S.save();
        return true;
      case 'act:save': {
        S.save();
        const left = ann.segments.filter((v) => !v.reviewed).length;
        this.onToast?.(
          left ? '판정 저장' : '판독 완료',
          left ? 'info' : '',
          left ? `${left} SEGMENTS LEFT` : `${ann.segments.length} SEGMENTS · ${ann.id}`,
        );
        this._next();
        return true;
      }
      default:
        return false;
    }
  }

  /** Jump to the next segment still waiting on a human. */
  _next() {
    const segs = this.ann?.segments || [];
    const from = this.sel + 1;
    const idx = segs.findIndex((v, i) => i >= from && !v.reviewed);
    const next = idx >= 0 ? idx : segs.findIndex((v) => !v.reviewed);
    this.sel = next >= 0 ? next : Math.min(this.sel, segs.length - 1);
    const seg = segs[this.sel];
    if (seg) this.capture?.scrub(seg.t0);
  }
}

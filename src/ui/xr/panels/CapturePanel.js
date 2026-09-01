import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';

/**
 * 데이터 수집 -- the collection console, in the room.
 *
 * This is the panel the operator sets up before recording: which dataset the
 * next episodes land in, the language instruction they will carry, the record
 * options, and a live readout of what is being written right now. It is the
 * same form an MLOps console shows on a monitor, except that here you are
 * standing inside the cell it is recording.
 */

const TEMPLATES = [
  'Pick the red block and place it in the right bin.',
  'Grasp the ammunition box firmly with dual arms and lift to target position.',
  'Open the latch and insert the module until it seats.',
  '지시된 부품을 점검하고 합격 통에 분류하십시오.',
];

export class CapturePanel extends Panel3D {
  constructor({ store, logger, onStart, onAbort, onExport }) {
    super({
      id: 'capture',
      title: '데이터 수집',
      sub: 'COLLECTION CONTROL',
      serial: 'PNL-CAP-01',
      callsign: 'AR-07 / 수집통제',
      width: 1.02,
      aspect: 0.98,
      res: 1040,
      accent: C.accent,
    });
    this.store = store;
    this.logger = logger;
    this.onStart = onStart;
    this.onAbort = onAbort;
    this.onExport = onExport;
    this.spark = new Array(64).fill(0);
    this._acc = 0;
    this._lastFrames = 0;
    this.status = { recording: false, task: '', episodes: 0 };
  }

  /** Sampled at a fixed rate so the trace reads the same at any frame rate. */
  tick(dt) {
    this._acc += dt;
    if (this._acc >= 1 / 8) {
      this._acc = 0;
      const f = this.logger.totals.frames;
      this.spark.push(f - this._lastFrames);
      this.spark.shift();
      this._lastFrames = f;
      this.markDirty();
    } else if (this.logger.recording) {
      this._t = (this._t || 0) + dt;
      if (this._t > 0.25) {
        this._t = 0;
        this.markDirty();
      }
    }
  }

  /**
   * While recording, a line runs from the hand doing the work to the console
   * writing it down -- the clearest available statement of what is being
   * collected, and from where.
   */
  tetherTarget() {
    if (!this.logger.recording) return null;
    const h = this.logger.hands.active.find((x) => x.active && x.held) ||
      this.logger.hands.active.find((x) => x.active);
    return h ? h.position : null;
  }

  paint(d) {
    const S = this.store;
    const ds = S.dataset;
    const x = this.x0;
    const w = this.cw;
    const rec = this.logger.recording;
    const kt = this.host?.keyTarget;
    let y = this.y0 + 6;

    /* ---- dataset name ------------------------------------------------ */
    d.caption('저장 데이터셋 · DATASET', x, y + 10);
    y += 26;
    d.field('f:name', x, y, w, 54, {
      value: ds.name,
      mono: true,
      focus: kt?.id === 'f:name',
      caret: this.caret,
      size: 21,
    });
    y += 70;

    /* ---- instruction -------------------------------------------------- */
    d.caption('임무 지시문 · LANGUAGE INSTRUCTION', x, y + 8);
    y += 24;
    d.field('f:instruction', x, y, w, 92, {
      value: ds.instruction,
      multiline: true,
      maxLines: 3,
      size: 20,
      focus: kt?.id === 'f:instruction',
      caret: this.caret,
    });
    y += 102;
    let cx = x;
    TEMPLATES.forEach((t, i) => {
      const label = t.length > 26 ? t.slice(0, 24) + '…' : t;
      // Wrap before placing: measuring afterwards is how a chip ends up hanging
      // off the right edge of the glass.
      const cwd = d.measure(label, { size: 16, weight: 600 }) + 24;
      if (cx + cwd > x + w) {
        cx = x;
        y += 40;
      }
      d.chip(`tpl:${i}`, cx, y, label, { size: 16, h: 32, padX: 12, data: { t } });
      cx += cwd + 8;
    });
    y += 48;

    /* ---- record options ---------------------------------------------- */
    d.caption('기록 설정 · RECORD OPTIONS', x, y);
    y += 30;
    const half = w / 2;
    d.toggle('tg:hub', x, y, 'Push to Hub', ds.options.hub, { w: half - 20 });
    d.toggle('tg:private', x + half, y, 'Private Mode', ds.options.private, { w: half - 20, color: C.sand });
    y += 46;
    d.toggle('tg:optimized', x, y, 'Optimized Save', ds.options.optimized, { w: half - 20 });
    d.toggle('tg:warnings', x + half, y, 'Record Warnings', ds.options.warnings, { w: half - 20, color: C.warn });
    y += 44;

    /* ---- parameters --------------------------------------------------- */
    d.caption('제원 · PARAMETERS', x, y);
    y += 26;
    const stepper = (id, bx, label, value, unit) => {
      const bw = (w - 16) / 2;
      d.fillRR(bx, y, bw, 62, 14, 'rgba(255,255,255,0.045)');
      d.strokeRR(bx, y, bw, 62, 14, C.rim, 1.2);
      d.stencil(label, bx + 16, y + 19, { size: 13, color: C.faint, track: 1.4 });
      d.text(`${value}${unit}`, bx + 16, y + 42, { size: 24, weight: 700, mono: true });
      d.btn(`${id}-`, bx + bw - 96, y + 12, 38, 38, '−', { size: 24 });
      d.btn(`${id}+`, bx + bw - 50, y + 12, 38, 38, '+', { size: 24 });
    };
    stepper('p:fps', x, '프레임 레이트', ds.fps, ' FPS');
    stepper('p:tgt', x + (w - 16) / 2 + 16, '목표 에피소드', ds.target, '회');
    y += 78;

    d.hline(x, y, w);
    y += 22;

    /* ---- live capture -------------------------------------------------- */
    const blink = rec && Math.floor(performance.now() / 400) % 2 === 0;
    d.fillRR(x, y, w, 118, 8, rec ? rgba(C.bad, 0.10) : 'rgba(0,0,0,0.3)');
    d.graticule(x, y, w, 118, { step: 20, r: 8 });
    d.strokeRR(x, y, w, 118, 8, rec ? rgba(C.bad, 0.55) : C.rim, 1.4);

    d.lamp(x + 26, y + 30, rec && blink, C.bad, 8);
    d.text(rec ? '기록 중' : '대기', x + 46, y + 30, {
      size: 20,
      weight: 800,
      color: rec ? C.bad : C.dim,
    });
    d.stencil(rec ? 'RECORDING' : 'STANDBY', x + 46, y + 50, {
      size: 12, color: rec ? rgba(C.bad, 0.8) : C.faint, track: 2.4,
    });
    d.text(this.status.task || '임무 미선택', x + 168, y + 30, {
      size: 18,
      color: C.dim,
      max: w - 320,
    });
    const t = this.logger.stats.duration;
    d.text(`${t.toFixed(1)}s`, x + w - 18, y + 30, {
      size: 22, weight: 700, mono: true, color: rec ? C.warn : C.faint, align: 'right',
    });

    const T = this.logger.totals;
    d.stat(x + 168, y + 86, String(T.episodes), 'EPISODES', C.ok, 30);
    d.stat(x + 300, y + 86, fmt(T.frames), 'FRAMES', C.accent, 30);
    d.stat(x + 430, y + 86, fmt(T.events), 'EVENTS', C.sand, 30);
    d.spark(x + w - 300, y + 52, 280, 50, this.spark, C.ok);
    y += 132;

    // progress toward the target episode count
    const prog = Math.min(1, T.episodes / Math.max(1, ds.target));
    d.stencil(`에피소드 ${T.episodes} / ${ds.target} 소요`, x, y + 8, { size: 14, color: C.dim, track: 1.2 });
    d.text(`${Math.round(prog * 100)}%`, x + w, y + 8, {
      size: 17, mono: true, color: C.ok, align: 'right',
    });
    d.fillRR(x, y + 24, w, 8, 2, 'rgba(0,0,0,0.45)');
    d.strokeRR(x, y + 24, w, 8, 2, C.rim, 1);
    if (prog > 0) {
      d.glow(rgba(C.ok, 0.6), 10, () => d.fillRR(x + 1, y + 25, Math.max(3, (w - 2) * prog), 6, 1.5, C.ok));
    }
    // ten-segment scale, so progress is countable and not just a length
    for (let i = 1; i < 10; i++) d.fillRR(x + (w * i) / 10, y + 24, 1, 8, 0, 'rgba(0,0,0,0.55)');
    y += 48;

    /* ---- actions -------------------------------------------------------- */
    const bw = (w - 20) / 2;
    if (rec) {
      d.btn('act:abort', x, y, bw, 56, '■  기록 중단', { kind: 'rec' });
    } else {
      d.btn('act:start', x, y, bw, 56, '●  기록 개시', { kind: 'primary', color: C.ok });
    }
    d.btn('act:export', x + bw + 20, y, bw, 56, '데이터셋 반출', {});
  }

  onSelect(id, hit) {
    const S = this.store;
    const ds = S.dataset;
    if (id === 'f:name' || id === 'f:instruction') {
      const key = id === 'f:name' ? 'name' : 'instruction';
      this.host.focusField({
        panel: this,
        id,
        label: key === 'name' ? '데이터셋 이름' : '작업 지시문',
        multiline: key === 'instruction',
        get: () => ds[key],
        set: (v) => {
          ds[key] = v;
          S.save();
        },
      });
      return true;
    }
    if (id.startsWith('tpl:')) {
      ds.instruction = hit.data.t;
      S.save();
      return true;
    }
    if (id.startsWith('tg:')) {
      const k = id.slice(3);
      ds.options[k] = !ds.options[k];
      S.save();
      return true;
    }
    if (id.startsWith('p:')) {
      const [, which] = id.split(':');
      const dir = which.endsWith('+') ? 1 : -1;
      if (which.startsWith('fps')) ds.fps = Math.max(10, Math.min(120, ds.fps + dir * 10));
      else ds.target = Math.max(1, Math.min(50, ds.target + dir));
      S.save();
      return true;
    }
    if (id === 'act:start') return !!this.onStart?.();
    if (id === 'act:abort') return !!this.onAbort?.();
    if (id === 'act:export') return !!this.onExport?.();
    return false;
  }
}

const fmt = (n) => (n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0));

import { Panel3D } from './Panel3D.js';
import { C, rgba } from './ui2d.js';

/**
 * The watch on the operator's left wrist.
 *
 * Turning your forearm over to check the time is the one UI gesture nobody has
 * to be taught, so that is where the console lives: roll the wrist toward your
 * face and the menu fades in, roll it away and it is gone. It carries the
 * session at a glance too -- a ring closing as episodes are collected and a
 * recording lamp -- which means "am I being recorded right now" is always one
 * look away and never has to occupy the room.
 */

// Shown only while a run is being recorded: the one thing a headset had no
// way to do was stop one.
const ABORT = { id: 'abort', label: '임무 중단', sub: 'ABORT · B 길게', color: C.bad };
// Shown while standing in a bay with nothing running: the pedestal button is
// the intended way in, but a menu row is the way that never misses.
const START = { id: 'start', label: '임무 시작', sub: 'START · 이 베이', color: C.ok };

const ITEMS = [
  { id: 'next', label: '다음 임무로', sub: 'NEXT BAY', color: C.accent },
  { id: 'capture', label: '수집 통제', sub: 'COLLECT', color: C.accent },
  { id: 'conditions', label: '환경 · 시정 통제', sub: 'WEATHER · INCIDENTS', color: C.warn },
  { id: 'annotate', label: '행동 판독', sub: 'ANNOTATE', color: C.ok },
  { id: 'dataset', label: '데이터셋', sub: 'REGISTRY', color: C.sand },
  { id: 'coverage', label: '수집 충족도', sub: 'MISSION × CONDITIONS', color: C.ok },
  { id: 'incidents', label: '상황 AAR', sub: 'EVIDENCE REVIEW', color: C.rust },
  { id: 'aar', label: '임무 후검토', sub: 'AFTER-ACTION · 구간 판정', color: C.rust },
  { id: 'interventions', label: '개입 대기열', sub: 'INTERVENTION · 1:N', color: C.bad },
  { id: 'quests', label: '소요 공고', sub: 'QUEST BOARD', color: C.accent },
  { id: 'card', label: '데이터셋 카드', sub: 'DATASET CARD', color: C.sand },
  { id: 'replay', label: '동작 재현', sub: 'HUMANOID REPLAY', color: C.accent },
  { id: 'cameras', label: '센서 피드', sub: 'SENSORS', color: C.rust },
  { id: 'peer', label: '동료에게', sub: 'GO TO PEER', color: C.warn },
  { id: 'voice', label: '음성 대화', sub: 'VOICE / MUTE', color: C.ok },
  { id: 'settings', label: '보기 · 접근성', sub: '크기 · 고대비 · 회전 · 시점', color: C.sand },
  { id: 'recenter', label: '창 정렬', sub: 'RECENTER', color: C.dim },
];

export class WristMenu extends Panel3D {
  constructor({ logger, store, onPick, canStart = null, status = null }) {
    super({
      id: 'wrist',
      title: '',
      width: 0.155,
      // The taller face keeps every operational row a comfortable target.
      aspect: 3.0,
      res: 330,
      bare: true,
      closable: false,
      resizable: false,
      accent: C.accent,
      serial: 'WRIST-06',
    });
    this.logger = logger;
    this.store = store;
    this.onPick = onPick;
    this.canStart = canStart;
    /** Two short lines about the session -- code, who is here, who is watching. */
    this.status = status;
    this.anchor = 'wrist';
    this.auto = true; // the host opens and closes this by wrist angle
    this.pinned = true;
    this._t = 0;
  }

  tick(dt) {
    this._t += dt;
    if (this._t > 0.2) {
      this._t = 0;
      this.markDirty();
    }
  }

  paint(d) {
    const g = this.g;
    const x = this.x0;
    const w = this.cw;
    const rec = this.logger.recording;
    const T = this.logger.totals;
    const target = Math.max(1, this.store?.dataset?.target || 5);
    let y = this.y0 + 4;

    /* ---- gauge -------------------------------------------------------- */
    // Episodes collected, as a ring closing clockwise. A count is a number to
    // read; a ring is a glance.
    const cx = x + 30;
    const cy = y + 28;
    const R = 22;
    g.lineWidth = 5;
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.stroke();

    const frac = Math.min(1, T.episodes / target);
    if (frac > 0.001) {
      g.save();
      g.shadowColor = rgba(C.ok, 0.8);
      g.shadowBlur = 12;
      g.strokeStyle = C.ok;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
      g.stroke();
      g.restore();
      g.lineCap = 'butt';
    }
    d.text(String(T.episodes), cx, cy - 1, {
      size: 20, weight: 800, mono: true, color: C.text, align: 'center',
    });
    d.text(`/${target}`, cx, cy + 15, {
      size: 10, weight: 700, mono: true, color: C.faint, align: 'center',
    });

    /* ---- recording lamp ------------------------------------------------ */
    const bx = cx + 34;
    const blink = rec && Math.floor(performance.now() / 400) % 2 === 0;
    d.lamp(bx + 7, cy - 9, rec && blink, C.bad, 5.5);
    d.text(rec ? 'REC' : 'STBY', bx + 20, cy - 9, {
      size: 13, weight: 800, mono: true, track: 1, color: rec ? C.bad : C.faint,
    });
    d.text(`${fmt(T.frames)}f`, bx + 20, cy + 10, {
      size: 12, weight: 600, mono: true, color: C.dim,
    });

    // The session, at a glance: the code the other device typed and who is
    // in the room -- "am I being watched" is part of "am I being recorded".
    const lines = this.status?.() || [];
    lines.slice(0, 2).forEach((t, i) => {
      d.text(t, x + w, cy - 9 + i * 19, { size: 9.5, weight: 700, mono: true, track: 0.6, color: C.faint, align: 'right', max: w - 150 });
    });
    y += 58;
    d.hline(x, y, w);
    y += 12;

    /* ---- menu ---------------------------------------------------------- */
    const items = rec ? [ABORT, ...ITEMS] : this.canStart?.() ? [START, ...ITEMS] : ITEMS;
    const h = (this.y1 - y - 2) / items.length;
    items.forEach((it, i) => {
      const iy = y + i * h;
      const ih = h - 5;
      const hot = d.hit(`m:${it.id}`, x, iy, w, ih);
      if (hot) {
        d.glow(rgba(it.color, 0.8), 14, () =>
          d.fillRR(x, iy, w, ih, 4, rgba(it.color, 0.32)),
        );
      } else {
        d.fillRR(x, iy, w, ih, 4, 'rgba(0,0,0,0.35)');
      }
      d.strokeRR(x, iy, w, ih, 4, hot ? rgba(it.color, 0.95) : C.rim, 1.1);
      // colour tab down the leading edge, so the rows are told apart at a glance
      d.fillRR(x + 5, iy + 6, 3, ih - 12, 1.5, rgba(it.color, hot ? 1 : 0.65));
      d.text(it.label, x + 15, iy + ih / 2 - 7, {
        size: 15, weight: 700, color: hot ? '#fff' : C.text,
      });
      d.text(it.sub, x + 15, iy + ih / 2 + 10, {
        size: 9.5, weight: 700, mono: true, track: 1, color: hot ? it.color : C.faint,
      });
    });
  }

  onSelect(id) {
    if (!id.startsWith('m:')) return false;
    this.onPick?.(id.slice(2));
    return true;
  }
}

const fmt = (n) => (n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0));

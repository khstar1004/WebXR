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

const ITEMS = [
  { id: 'capture', label: '수집 통제', sub: 'COLLECT', color: C.accent },
  { id: 'annotate', label: '행동 판독', sub: 'ANNOTATE', color: C.ok },
  { id: 'dataset', label: '데이터셋', sub: 'REGISTRY', color: C.sand },
  { id: 'cameras', label: '센서 피드', sub: 'SENSORS', color: C.rust },
  { id: 'recenter', label: '창 정렬', sub: 'RECENTER', color: C.dim },
];

export class WristMenu extends Panel3D {
  constructor({ logger, store, onPick }) {
    super({
      id: 'wrist',
      title: '',
      width: 0.155,
      aspect: 1.62,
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

    y += 58;
    d.hline(x, y, w);
    y += 12;

    /* ---- menu ---------------------------------------------------------- */
    const h = (this.y1 - y - 2) / ITEMS.length;
    ITEMS.forEach((it, i) => {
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

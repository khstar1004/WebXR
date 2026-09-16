/**
 * The 2D drawing kit every spatial panel is painted with.
 *
 * A panel is a canvas stretched on a plane in the room, so "the UI" is a
 * painting job plus a list of rectangles the pointer can land in. Widgets here
 * do both in one call: they draw themselves and register their hit box, which
 * is why a panel's `paint()` reads like immediate-mode UI rather than a
 * retained widget tree. Nothing survives between repaints except the panel's
 * own state, so what is drawn can never disagree with what is clickable.
 *
 * Everything is drawn at a fixed canvas resolution and then read at whatever
 * distance the window happens to be floating, so the type scale here is chosen
 * for a window about a metre away: nothing under 13 px, and weight rather than
 * size carries the hierarchy.
 */

/**
 * Palette: field equipment, not consumer glass.
 *
 * The console is mounted on a robot that lives in a maintenance bay, so it is
 * lit the way that kind of instrument is lit -- amber and phosphor on olive
 * gunmetal, with red kept for the one thing that must never be mistaken for
 * anything else. Nothing here is pure blue: a cyan UI reads as a phone, and the
 * whole point of the redesign is that this is issued equipment.
 */
export const C = {
  // case
  glass0: 'rgba(28,31,26,0.91)',
  glass1: 'rgba(16,18,15,0.95)',
  sheet: 'rgba(214,199,160,0.05)',
  sheetHot: 'rgba(255,176,46,0.13)',
  rim: 'rgba(186,170,124,0.20)',
  rimHot: 'rgba(255,176,46,0.62)',
  line: 'rgba(150,140,105,0.18)',
  steel: '#2b3029',
  // ink
  text: '#e8e3d2',
  dim: '#a09c86',
  faint: 'rgba(160,156,134,0.55)',
  // signals
  accent: '#ffb02e', // amber -- primary instrument colour
  ok: '#8fd45f', // phosphor
  warn: '#ffd24a', // caution
  bad: '#e8503a', // signal red
  sand: '#d8c28a',
  olive: '#8d9a5b',
  rust: '#c8703a',
};

const C_BASE = { ...C };
const C_HIGH = {
  text: '#ffffff',
  dim: '#e6e2d4',
  faint: 'rgba(230,226,212,0.85)',
  rim: 'rgba(255,255,255,0.55)',
  line: 'rgba(255,255,255,0.35)',
  sheet: 'rgba(0,0,0,0.5)',
  sheetHot: 'rgba(255,176,46,0.3)',
};

/**
 * Swap the ink for a brighter set on a darker glass. The palette object is
 * shared by every panel, so a repaint is all it takes to apply.
 */
export function setHighContrast(on) {
  Object.assign(C, on ? C_HIGH : C_BASE);
}

// A headset browser has no webfonts installed and no time to wait for one, so
// the stack ends at whatever Korean face the platform actually ships.
const KO = '"Pretendard","Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo","Nanum Gothic"';

export const F = {
  ui: (w, s) => `${w} ${s}px ${KO},system-ui,-apple-system,sans-serif`,
  mono: (w, s) => `${w} ${s}px "SF Mono",ui-monospace,"Roboto Mono",Consolas,${KO},monospace`,
};

/** '#31c8ff' -> 'rgba(49,200,255,a)' */
export function rgba(hex, a) {
  const h = String(hex).replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Date-time group, the way every military log line is stamped:
 * `011530Z SEP 26` -- day, hour, minute, zone, month, year.
 */
export function dtg(d = new Date()) {
  const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const p2 = (n) => String(n).padStart(2, '0');
  return (
    `${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}Z ` +
    `${MON[d.getUTCMonth()]} ${p2(d.getUTCFullYear() % 100)}`
  );
}

export class Draw {
  constructor(g, W, H) {
    this.g = g;
    this.W = W;
    this.H = H;
    this.hits = [];
    this.hover = null; // id under the pointer, set by the host before paint
    this.press = null; // id being held down
  }

  reset() {
    this.hits.length = 0;
    this.g.clearRect(0, 0, this.W, this.H);
    this.g.textBaseline = 'middle';
    this.g.textAlign = 'left';
  }

  /** Register a clickable rect. Returns true when the pointer is inside it. */
  hit(id, x, y, w, h, data) {
    this.hits.push({ id, x, y, w, h, data });
    return this.hover === id;
  }

  pick(px, py) {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const r = this.hits[i];
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return r;
    }
    return null;
  }

  /* ---- primitives ------------------------------------------------- */

  rr(x, y, w, h, r) {
    const g = this.g;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    return g;
  }

  fillRR(x, y, w, h, r, fill) {
    this.rr(x, y, w, h, r);
    this.g.fillStyle = fill;
    this.g.fill();
  }

  strokeRR(x, y, w, h, r, stroke, lw = 1.5) {
    this.rr(x, y, w, h, r);
    this.g.strokeStyle = stroke;
    this.g.lineWidth = lw;
    this.g.stroke();
  }

  /** Run `fn` with a coloured bloom under everything it draws. */
  glow(color, blur, fn) {
    const g = this.g;
    g.save();
    g.shadowColor = color;
    g.shadowBlur = blur;
    fn();
    g.restore();
  }

  text(str, x, y, o = {}) {
    const g = this.g;
    g.font = (o.mono ? F.mono : F.ui)(o.weight ?? 500, o.size ?? 22);
    g.fillStyle = o.color ?? C.text;
    g.textAlign = o.align ?? 'left';
    g.textBaseline = o.baseline ?? 'middle';
    // Tracking reads better on the small mono captions than any size change.
    const track = o.track ? `${o.track}px` : '0px';
    if (g.letterSpacing !== undefined) g.letterSpacing = track;
    let s = String(str);
    if (o.max && g.measureText(s).width > o.max) {
      while (s.length > 1 && g.measureText(s + '…').width > o.max) s = s.slice(0, -1);
      s += '…';
    }
    if (o.glow) {
      g.save();
      g.shadowColor = o.glow === true ? g.fillStyle : o.glow;
      g.shadowBlur = o.glowBlur ?? 18;
      g.fillText(s, x, y);
      g.restore();
    }
    g.fillText(s, x, y);
    const w = g.measureText(s).width;
    if (g.letterSpacing !== undefined) g.letterSpacing = '0px';
    return w;
  }

  measure(str, o = {}) {
    this.g.font = (o.mono ? F.mono : F.ui)(o.weight ?? 500, o.size ?? 22);
    return this.g.measureText(String(str)).width;
  }

  /**
   * Text flowed into a box. Breaks on spaces where there are any and per
   * character otherwise, because a Korean instruction is one long "word" to a
   * space-splitter. Returns the baseline after the last line drawn.
   */
  wrap(str, x, y, maxW, o = {}) {
    const g = this.g;
    g.font = (o.mono ? F.mono : F.ui)(o.weight ?? 500, o.size ?? 22);
    g.fillStyle = o.color ?? C.text;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    const lh = o.lh ?? (o.size ?? 22) * 1.45;
    const maxLines = o.maxLines ?? 99;
    const tokens = String(str).match(/\S+\s*|\s+/g) || [];
    let line = '';
    let n = 0;
    const flush = () => {
      g.fillText(line, x, y + n * lh);
      n++;
      line = '';
    };
    for (const tk of tokens) {
      if (n >= maxLines) break;
      if (g.measureText(line + tk).width <= maxW) {
        line += tk;
        continue;
      }
      if (line) flush();
      let rest = tk;
      while (n < maxLines && g.measureText(rest).width > maxW) {
        let cut = rest.length;
        while (cut > 1 && g.measureText(rest.slice(0, cut)).width > maxW) cut--;
        line = rest.slice(0, cut);
        rest = rest.slice(cut);
        flush();
      }
      line = rest;
    }
    if (line && n < maxLines) flush();
    return y + n * lh;
  }

  /* ---- field hardware ---------------------------------------------- */

  /**
   * A slotted screw head. Four of them at the corners of a plate is the
   * cheapest possible statement that a thing was manufactured and bolted down
   * rather than composited in a browser.
   */
  rivet(x, y, r = 6, color = 'rgba(200,190,160,0.5)') {
    const g = this.g;
    const grad = g.createLinearGradient(x - r, y - r, x + r, y + r);
    grad.addColorStop(0, 'rgba(255,250,235,0.30)');
    grad.addColorStop(0.5, 'rgba(80,84,72,0.85)');
    grad.addColorStop(1, 'rgba(20,22,18,0.9)');
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.5)';
    g.lineWidth = 1;
    g.stroke();
    // the slot
    g.strokeStyle = color;
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(x - r * 0.55, y - r * 0.2);
    g.lineTo(x + r * 0.55, y + r * 0.2);
    g.stroke();
  }

  /** Diagonal caution stripes, clipped to a rect. */
  hazard(x, y, w, h, o = {}) {
    const g = this.g;
    const col = o.color || C.warn;
    const pitch = o.pitch ?? 16;
    g.save();
    this.rr(x, y, w, h, o.r ?? 3);
    g.clip();
    g.fillStyle = o.bg || 'rgba(0,0,0,0.35)';
    g.fillRect(x, y, w, h);
    g.fillStyle = rgba(col, o.alpha ?? 0.55);
    for (let i = -h; i < w; i += pitch * 2) {
      g.beginPath();
      g.moveTo(x + i, y + h);
      g.lineTo(x + i + h, y);
      g.lineTo(x + i + h + pitch, y);
      g.lineTo(x + i + pitch, y + h);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  /**
   * A stamped identification plate: recessed, tracked, uppercase. Used for
   * serials, channel designators and anything else that would be etched into
   * the metal rather than printed on the screen.
   */
  plate(x, y, w, h, label, o = {}) {
    const col = o.color || C.sand;
    this.fillRR(x, y, w, h, 3, 'rgba(0,0,0,0.42)');
    this.strokeRR(x, y, w, h, 3, rgba(col, 0.35), 1);
    this.text(label, x + w / 2, y + h / 2 + 0.5, {
      size: o.size ?? 13,
      weight: 700,
      mono: true,
      track: 1.6,
      color: rgba(col, o.alpha ?? 0.85),
      align: 'center',
      max: w - 8,
    });
    return w;
  }

  /**
   * Instrument backing: a fine grid with heavier ticks, the ruled paper every
   * plotted readout in this kind of equipment sits on.
   */
  graticule(x, y, w, h, o = {}) {
    const g = this.g;
    const step = o.step ?? 22;
    g.save();
    this.rr(x, y, w, h, o.r ?? 10);
    g.clip();
    g.strokeStyle = o.color || 'rgba(143,212,95,0.075)';
    g.lineWidth = 1;
    g.beginPath();
    for (let gx = x + step; gx < x + w; gx += step) {
      g.moveTo(Math.round(gx) + 0.5, y);
      g.lineTo(Math.round(gx) + 0.5, y + h);
    }
    for (let gy = y + step; gy < y + h; gy += step) {
      g.moveTo(x, Math.round(gy) + 0.5);
      g.lineTo(x + w, Math.round(gy) + 0.5);
    }
    g.stroke();
    g.restore();
  }

  /** Uppercase, tracked, heavy: the voice labels are stencilled in. */
  stencil(str, x, y, o = {}) {
    return this.text(String(str).toUpperCase(), x, y, {
      size: 15,
      weight: 800,
      mono: true,
      track: o.track ?? 2,
      color: o.color ?? C.sand,
      ...o,
    });
  }

  /** Small status lamp with a bloom, as used for channel and record state. */
  lamp(x, y, on, color = C.ok, r = 5.5) {
    const g = this.g;
    if (on) {
      g.save();
      g.shadowColor = color;
      g.shadowBlur = 14;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
      g.restore();
    } else {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = 'rgba(120,130,110,0.30)';
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.lineWidth = 1;
      g.stroke();
    }
  }

  /* ---- widgets ----------------------------------------------------- */

  /**
   * Small tracked caption that heads a block, with a coloured tick in front of
   * it. The tick is what makes a stack of sections read as a document rather
   * than as a list of loose labels.
   */
  caption(str, x, y, color = C.faint, tick = 'rgba(255,176,46,0.75)') {
    if (tick) this.fillRR(x, y - 7, 3, 14, 1, tick);
    this.text(String(str).toUpperCase(), x + (tick ? 12 : 0), y, {
      size: 15,
      weight: 800,
      color,
      mono: true,
      track: 1.8,
    });
  }

  /** @param {'primary'|'ghost'|'danger'|'rec'} kind */
  btn(id, x, y, w, h, label, o = {}) {
    const g = this.g;
    const hot = this.hit(id, x, y, w, h, o.data);
    const down = this.press === id;
    const kind = o.kind || 'ghost';
    const col = o.color || (kind === 'danger' || kind === 'rec' ? C.bad : C.accent);
    const r = o.r ?? 6;

    if (kind === 'primary' || kind === 'rec') {
      const grad = g.createLinearGradient(x, y, x, y + h);
      grad.addColorStop(0, rgba(col, hot ? 1 : 0.9));
      grad.addColorStop(1, rgba(col, hot ? 0.82 : 0.62));
      if (hot) {
        this.glow(rgba(col, 0.85), 26, () => this.fillRR(x, y, w, h, r, grad));
      } else {
        this.fillRR(x, y, w, h, r, grad);
      }
      // a light along the top edge, so the pill reads as a raised surface
      this.fillRR(x + r * 0.6, y + 1.5, w - r * 1.2, 1.5, 1, 'rgba(255,255,255,0.45)');
      this.text(label, x + w / 2, y + h / 2 + (down ? 1 : 0), {
        size: o.size ?? 23,
        weight: 700,
        color: '#04121a',
        align: 'center',
      });
    } else {
      this.fillRR(x, y, w, h, r, hot ? rgba(col, 0.16) : C.sheet);
      this.strokeRR(x, y, w, h, r, hot ? rgba(col, 0.8) : C.rim, hot ? 1.8 : 1.4);
      this.fillRR(x + r * 0.6, y + 1, w - r * 1.2, 1, 0.5, 'rgba(255,255,255,0.10)');
      this.text(label, x + w / 2, y + h / 2 + (down ? 1 : 0), {
        size: o.size ?? 22,
        weight: 600,
        color: o.disabled ? C.faint : hot ? col : C.text,
        align: 'center',
        glow: hot ? rgba(col, 0.55) : null,
        glowBlur: 12,
      });
    }
    return hot;
  }

  /** Pill tag. Returns its width so callers can flow rows of them. */
  chip(id, x, y, label, o = {}) {
    const size = o.size ?? 19;
    const padX = o.padX ?? 15;
    const h = o.h ?? 38;
    const w = o.w ?? this.measure(label, { size, weight: 600, mono: o.mono }) + padX * 2;
    const col = o.color || C.accent;
    const hot = id ? this.hit(id, x, y, w, h, o.data) : false;
    if (o.on) {
      const g = this.g;
      const grad = g.createLinearGradient(x, y, x, y + h);
      grad.addColorStop(0, rgba(col, hot ? 0.5 : 0.38));
      grad.addColorStop(1, rgba(col, hot ? 0.34 : 0.24));
      if (hot) this.glow(rgba(col, 0.7), 18, () => this.fillRR(x, y, w, h, h / 2, grad));
      else this.fillRR(x, y, w, h, h / 2, grad);
      this.strokeRR(x, y, w, h, h / 2, rgba(col, 0.95), 1.6);
    } else {
      this.fillRR(x, y, w, h, h / 2, hot ? C.sheetHot : C.sheet);
      this.strokeRR(x, y, w, h, h / 2, hot ? rgba(col, 0.7) : C.rim, hot ? 1.6 : 1.2);
    }
    this.text(label, x + w / 2, y + h / 2, {
      size,
      weight: 600,
      mono: o.mono,
      color: o.on ? '#f2fbff' : hot ? col : C.dim,
      align: 'center',
    });
    return w;
  }

  /**
   * A two-position slide switch in a metal well, rather than a phone toggle.
   * O and I are marked either side of the travel, and the well itself lights
   * when the circuit is made -- readable from across the bay, and unmistakably
   * a switch you throw rather than a pill you tap.
   */
  toggle(id, x, y, label, on, o = {}) {
    const g = this.g;
    const w = o.w ?? 190;
    const tw = 62;
    const th = 30;
    const hot = this.hit(id, x - 4, y - 21, w + 8, 42, o.data);
    const col = o.color || C.accent;
    const top = y - th / 2;

    this.fillRR(x, top, tw, th, 5, 'rgba(0,0,0,0.5)');
    if (on) {
      this.glow(rgba(col, 0.55), hot ? 18 : 9, () =>
        this.fillRR(x + 2, top + 2, tw - 4, th - 4, 4, rgba(col, 0.30)),
      );
    }
    this.strokeRR(x, top, tw, th, 5, on ? rgba(col, 0.85) : hot ? rgba(col, 0.4) : C.rim, 1.3);

    // travel markings
    this.text('O', x + 9, y + 0.5, {
      size: 11, weight: 800, mono: true, align: 'center',
      color: on ? 'rgba(160,156,134,0.4)' : col,
    });
    this.text('I', x + tw - 9, y + 0.5, {
      size: 11, weight: 800, mono: true, align: 'center',
      color: on ? col : 'rgba(160,156,134,0.4)',
    });

    // the knob
    const kw = tw / 2 - 4;
    const kx = on ? x + tw - kw - 3 : x + 3;
    const knob = g.createLinearGradient(0, top, 0, top + th);
    knob.addColorStop(0, '#8d9184');
    knob.addColorStop(0.45, '#5b6055');
    knob.addColorStop(1, '#31352d');
    this.fillRR(kx, top + 3, kw, th - 6, 3.5, knob);
    this.strokeRR(kx, top + 3, kw, th - 6, 3.5, 'rgba(0,0,0,0.55)', 1);
    // knurling
    g.strokeStyle = 'rgba(232,227,210,0.22)';
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = Math.round(kx + (kw * i) / 4) + 0.5;
      g.beginPath();
      g.moveTo(gx, top + 7);
      g.lineTo(gx, top + th - 7);
      g.stroke();
    }

    this.text(label, x + tw + 14, y + 1, {
      size: 19, weight: 600, color: on ? C.text : C.dim,
    });
    return hot;
  }

  /** Editable text field. `caret` is drawn only while it owns the keyboard. */
  field(id, x, y, w, h, o = {}) {
    const hot = this.hit(id, x, y, w, h, o.data);
    const focus = o.focus;
    const col = o.color || C.accent;
    this.fillRR(x, y, w, h, 12, focus ? rgba(col, 0.1) : 'rgba(255,255,255,0.045)');
    if (focus) {
      this.glow(rgba(col, 0.55), 20, () =>
        this.strokeRR(x, y, w, h, 12, rgba(col, 0.9), 2),
      );
    } else {
      this.strokeRR(x, y, w, h, 12, hot ? rgba(col, 0.5) : C.rim, hot ? 1.6 : 1.4);
    }
    const val = String(o.value ?? '');
    const pad = o.pad ?? 18;
    const size = o.size ?? 22;
    if (o.multiline) {
      if (val) {
        this.wrap(val, x + pad, y + 26, w - pad * 2, {
          size,
          color: C.text,
          maxLines: o.maxLines ?? 3,
          lh: 30,
        });
      } else {
        this.text(o.placeholder ?? '', x + pad, y + 26, { size, color: C.faint });
      }
    } else {
      this.text(val || o.placeholder || '', x + pad, y + h / 2, {
        size,
        weight: val ? 600 : 500,
        mono: o.mono,
        color: val ? C.text : C.faint,
        max: w - pad * 2 - 20,
      });
    }
    if (focus && o.caret) {
      if (o.multiline) {
        this.fillRR(x + pad, y + 12, 2.5, 28, 1.5, col);
      } else {
        const tw = Math.min(
          this.measure(val, { size, weight: 600, mono: o.mono }),
          w - pad * 2 - 20,
        );
        this.fillRR(x + pad + tw + 3, y + 10, 2.5, h - 20, 1.5, col);
      }
    }
    return hot;
  }

  /** Labelled progress row, as used by the quality report. */
  meter(x, y, w, label, value, frac, color = C.accent) {
    this.text(label, x, y, { size: 19, color: C.dim });
    this.text(value, x + w, y, { size: 19, weight: 700, color, align: 'right', mono: true });
    this.fillRR(x, y + 15, w, 6, 3, 'rgba(255,255,255,0.07)');
    const fw = Math.max(3, w * Math.max(0, Math.min(1, frac)));
    this.glow(rgba(color, 0.6), 12, () => this.fillRR(x, y + 15, fw, 6, 3, color));
  }

  /** Big number with a caption under it. */
  stat(x, y, value, label, color = C.text, size = 54) {
    this.text(value, x, y, {
      size,
      weight: 800,
      color,
      mono: true,
      glow: rgba(color, 0.35),
      glowBlur: 22,
    });
    this.text(label, x + 1, y + size * 0.62, {
      size: 15,
      weight: 700,
      color: C.faint,
      mono: true,
      track: 1.2,
    });
  }

  /** Hairline that fades out at both ends instead of stopping dead. */
  hline(x, y, w, color = C.line) {
    const g = this.g;
    const grad = g.createLinearGradient(x, 0, x + w, 0);
    grad.addColorStop(0, 'rgba(150,140,105,0.02)');
    grad.addColorStop(0.25, color);
    grad.addColorStop(0.75, color);
    grad.addColorStop(1, 'rgba(150,140,105,0.02)');
    this.fillRR(x, y, w, 1, 0.5, grad);
  }

  /** Filled sparkline over a series, normalised to its own peak. */
  spark(x, y, w, h, series, color = C.accent) {
    const g = this.g;
    const max = Math.max(1, ...series);
    g.beginPath();
    series.forEach((v, i) => {
      const px = x + (i / Math.max(1, series.length - 1)) * w;
      const py = y + h - (v / max) * (h - 4) - 2;
      i ? g.lineTo(px, py) : g.moveTo(px, py);
    });
    g.strokeStyle = color;
    g.lineWidth = 2.5;
    g.lineJoin = 'round';
    g.stroke();
    g.lineTo(x + w, y + h);
    g.lineTo(x, y + h);
    g.closePath();
    const grad = g.createLinearGradient(0, y, 0, y + h);
    grad.addColorStop(0, rgba(color, 0.32));
    grad.addColorStop(1, rgba(color, 0.02));
    g.fillStyle = grad;
    g.fill();
  }
}

import { Panel3D } from './Panel3D.js';
import { C, rgba } from './ui2d.js';

/**
 * The floating keyboard.
 *
 * Labelling in Korean is the whole point of the annotation panels, and a
 * headset has no IME, so this carries its own 두벌식 automaton: jamo go in,
 * syllables come out, and the half-built syllable stays visible in the field
 * while you type it -- the behaviour every Korean typist already has in their
 * fingers. English and digits fall through the same path with the composer
 * flushed, so a dataset name like `dataset_ar07_pick_place` is equally typable.
 */

/* ---- 두벌식 layout ------------------------------------------------- */

const KO = {
  q: 'ㅂ', w: 'ㅈ', e: 'ㄷ', r: 'ㄱ', t: 'ㅅ', y: 'ㅛ', u: 'ㅕ', i: 'ㅑ', o: 'ㅐ', p: 'ㅔ',
  a: 'ㅁ', s: 'ㄴ', d: 'ㅇ', f: 'ㄹ', g: 'ㅎ', h: 'ㅗ', j: 'ㅓ', k: 'ㅏ', l: 'ㅣ',
  z: 'ㅋ', x: 'ㅌ', c: 'ㅊ', v: 'ㅍ', b: 'ㅠ', n: 'ㅜ', m: 'ㅡ',
};
const KO_SHIFT = { q: 'ㅃ', w: 'ㅉ', e: 'ㄸ', r: 'ㄲ', t: 'ㅆ', o: 'ㅒ', p: 'ㅖ' };

const CHO = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const JUNG = ['ㅏ','ㅐ','ㅑ','ㅒ','ㅓ','ㅔ','ㅕ','ㅖ','ㅗ','ㅘ','ㅙ','ㅚ','ㅛ','ㅜ','ㅝ','ㅞ','ㅟ','ㅠ','ㅡ','ㅢ','ㅣ'];
const JONG = ['','ㄱ','ㄲ','ㄳ','ㄴ','ㄵ','ㄶ','ㄷ','ㄹ','ㄺ','ㄻ','ㄼ','ㄽ','ㄾ','ㄿ','ㅀ','ㅁ','ㅂ','ㅄ','ㅅ','ㅆ','ㅇ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];

const JUNG_PAIR = {
  'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ',
  'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ',
  'ㅡㅣ': 'ㅢ',
};
const JONG_PAIR = {
  'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ',
  'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ',
  'ㅂㅅ': 'ㅄ',
};

const isVowel = (j) => JUNG.includes(j);

/**
 * Incremental 두벌식 composer.
 *
 * `push(jamo)` returns `{commit, pending}`: text that is now final, plus the
 * syllable still under construction. The caller keeps exactly one pending
 * character at the tail of the field and replaces it on the next keystroke.
 */
export class Hangul {
  constructor() {
    this.reset();
  }

  reset() {
    this.cho = -1;
    this.jung = -1;
    this.jong = 0;
  }

  /** Current syllable as a character, or '' when nothing is in flight. */
  peek() {
    if (this.cho >= 0 && this.jung >= 0) {
      return String.fromCharCode(0xac00 + this.cho * 588 + this.jung * 28 + this.jong);
    }
    if (this.cho >= 0) return CHO[this.cho];
    if (this.jung >= 0) return JUNG[this.jung];
    return '';
  }

  flush() {
    const s = this.peek();
    this.reset();
    return s;
  }

  push(j) {
    let commit = '';
    if (isVowel(j)) {
      const vi = JUNG.indexOf(j);
      if (this.cho >= 0 && this.jung < 0) {
        this.jung = vi;
      } else if (this.jung >= 0 && this.jong === 0 && this.cho < 0) {
        // standalone vowel: try a diphthong, otherwise start over
        const pair = JUNG_PAIR[JUNG[this.jung] + j];
        if (pair) this.jung = JUNG.indexOf(pair);
        else {
          commit = this.flush();
          this.jung = vi;
        }
      } else if (this.jong > 0) {
        // the tail consonant belongs to the *next* syllable
        const tail = JONG[this.jong];
        const split = Object.entries(JONG_PAIR).find(([, v]) => v === tail);
        if (split) {
          this.jong = JONG.indexOf(split[0][0]);
          commit = this.peek();
          this.cho = CHO.indexOf(split[0][1]);
        } else {
          this.jong = 0;
          commit = this.peek();
          this.cho = CHO.indexOf(tail);
        }
        this.jung = vi;
        this.jong = 0;
      } else if (this.jung >= 0) {
        const pair = JUNG_PAIR[JUNG[this.jung] + j];
        if (pair) this.jung = JUNG.indexOf(pair);
        else {
          commit = this.flush();
          this.jung = vi;
        }
      } else {
        this.jung = vi;
      }
      return { commit, pending: this.peek() };
    }

    // consonant
    if (this.cho >= 0 && this.jung < 0) {
      commit = this.flush();
      this.cho = CHO.indexOf(j);
    } else if (this.jung >= 0 && this.cho >= 0) {
      if (this.jong === 0) {
        const ji = JONG.indexOf(j);
        if (ji > 0) this.jong = ji;
        else {
          commit = this.flush();
          this.cho = CHO.indexOf(j);
        }
      } else {
        const pair = JONG_PAIR[JONG[this.jong] + j];
        if (pair) this.jong = JONG.indexOf(pair);
        else {
          commit = this.flush();
          this.cho = CHO.indexOf(j);
        }
      }
    } else if (this.jung >= 0) {
      commit = this.flush();
      this.cho = CHO.indexOf(j);
    } else {
      this.cho = CHO.indexOf(j);
    }
    if (this.cho < 0 && this.jung < 0) {
      // a jamo with no slot (should not happen) -- emit it raw
      return { commit: commit + j, pending: '' };
    }
    return { commit, pending: this.peek() };
  }
}

/* ---- the panel ----------------------------------------------------- */

const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '_'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '-'],
];

export class Keyboard3D extends Panel3D {
  constructor() {
    super({
      id: 'keyboard',
      title: '입력',
      sub: 'FIELD KEYBOARD',
      serial: 'PNL-KBD-05',
      callsign: 'AR-07 / 입력',
      width: 0.86,
      aspect: 0.44,
      res: 1240,
      accent: C.sand,
      resizable: false,
    });
    this.ko = true;
    this.shift = false;
    this.comp = new Hangul();
    this.pendingLen = 0;
    this.dyBias = -0.34;
  }

  /** Called by the host whenever the focused field changes. */
  bind(target) {
    this.target = target;
    this.comp.reset();
    this.pendingLen = 0;
    if (target) {
      this.setTitle(target.label || '입력', 'FIELD KEYBOARD · 한/영');
      this.open();
    } else {
      this.close();
    }
    this.markDirty();
  }

  /* ---- editing ----------------------------------------------------- */

  _write(commit, pending) {
    const t = this.target;
    if (!t) return;
    let text = t.get();
    if (this.pendingLen) text = text.slice(0, -this.pendingLen);
    text += commit + pending;
    this.pendingLen = pending.length;
    t.set(text);
    t.panel.markDirty();
    this.markDirty();
  }

  key(raw) {
    if (!this.target) return;
    if (this.ko) {
      const jamo = (this.shift && KO_SHIFT[raw]) || KO[raw];
      if (jamo) {
        const { commit, pending } = this.comp.push(jamo);
        this._write(commit, pending);
        this.shift = false;
        return;
      }
    }
    const ch = this.shift ? raw.toUpperCase() : raw;
    this._write(this.comp.flush() + ch, '');
    this.comp.reset();
    this.shift = false;
  }

  space() {
    this._write(this.comp.flush() + ' ', '');
    this.comp.reset();
  }

  back() {
    const t = this.target;
    if (!t) return;
    if (this.pendingLen) {
      // step *inside* the syllable rather than deleting the whole thing
      if (this.comp.jong > 0) this.comp.jong = 0;
      else if (this.comp.jung >= 0) this.comp.jung = -1;
      else this.comp.cho = -1;
      const pending = this.comp.peek();
      let text = t.get().slice(0, -this.pendingLen);
      text += pending;
      this.pendingLen = pending.length;
      t.set(text);
    } else {
      t.set(t.get().slice(0, -1));
    }
    t.panel.markDirty();
    this.markDirty();
  }

  /* ---- paint -------------------------------------------------------- */

  paint(d) {
    const t = this.target;
    const x0 = this.x0;
    const w = this.cw;

    // preview strip
    const previewH = 52;
    d.fillRR(x0, this.y0 + 4, w, previewH, 5, 'rgba(0,0,0,0.45)');
    d.strokeRR(x0, this.y0 + 4, w, previewH, 5, C.rim, 1.2);
    const val = t ? t.get() : '';
    d.text(val || '입력할 필드를 먼저 선택하세요', x0 + 16, this.y0 + 4 + previewH / 2, {
      size: 23,
      weight: val ? 600 : 500,
      color: val ? C.text : C.faint,
      max: w - 150,
    });
    if (t && this.caret) {
      const tw = Math.min(d.measure(val, { size: 23, weight: 600 }), w - 160);
      d.fillRR(x0 + 19 + tw, this.y0 + 18, 2.5, 26, 1.5, C.accent);
    }
    d.text(`${val.length}`, x0 + w - 16, this.y0 + 4 + previewH / 2, {
      size: 17, mono: true, color: C.faint, align: 'right',
    });

    // keys
    const top = this.y0 + previewH + 16;
    const rows = ROWS.length + 1;
    const gap = 7;
    const kh = (this.y1 - top - gap * rows) / rows;
    const kw = (w - gap * 9) / 10;

    ROWS.forEach((row, r) => {
      const y = top + r * (kh + gap);
      row.forEach((raw, i) => {
        const x = x0 + i * (kw + gap);
        const label = this._label(raw);
        const hot = d.hit(`k:${raw}`, x, y, kw, kh);
        // Keycaps: dished, dark, with a lit rim when the pointer is on them.
        const cap = this.g.createLinearGradient(0, y, 0, y + kh);
        cap.addColorStop(0, hot ? rgba(C.accent, 0.34) : 'rgba(72,78,66,0.55)');
        cap.addColorStop(1, hot ? rgba(C.accent, 0.16) : 'rgba(30,34,28,0.75)');
        d.fillRR(x, y, kw, kh, 5, cap);
        d.strokeRR(x, y, kw, kh, 5, hot ? rgba(C.accent, 0.95) : 'rgba(0,0,0,0.5)', hot ? 2 : 1.4);
        d.fillRR(x + 4, y + 1.5, kw - 8, 1, 0.5, 'rgba(232,227,210,0.16)');
        d.text(label, x + kw / 2, y + kh / 2 + 1, {
          size: 27, weight: 600, color: hot ? '#fff' : C.text, align: 'center',
        });
      });
    });

    // bottom row: mode, shift, space, backspace, done
    const y = top + ROWS.length * (kh + gap);
    let x = x0;
    const cell = (id, cw2, label, o = {}) => {
      const hot = d.hit(id, x, y, cw2, kh);
      const col = o.color || C.sand;
      d.fillRR(x, y, cw2, kh, 5, o.on ? rgba(col, 0.42) : hot ? rgba(col, 0.28) : 'rgba(30,34,28,0.7)');
      d.strokeRR(x, y, cw2, kh, 5, hot || o.on ? rgba(col, 0.9) : 'rgba(0,0,0,0.5)', hot ? 2 : 1.4);
      d.text(label, x + cw2 / 2, y + kh / 2 + 1, {
        size: o.size ?? 22, weight: 700, color: o.on ? '#fff' : hot ? '#fff' : C.dim, align: 'center',
      });
      x += cw2 + gap;
    };
    cell('kb:lang', kw * 1.3, this.ko ? '한글' : 'ENG', { on: true, color: C.accent });
    cell('kb:shift', kw * 1.3, '⇧', { on: this.shift, size: 26 });
    cell('kb:space', kw * 3.6, 'SPACE', { size: 19 });
    cell('kb:back', kw * 1.5, '⌫', { size: 26, color: C.warn });
    cell('kb:done', w - (x - x0), '입력 완료', { color: C.ok, size: 18 });
  }

  _label(raw) {
    if (!this.ko) return this.shift ? raw.toUpperCase() : raw;
    const jamo = (this.shift && KO_SHIFT[raw]) || KO[raw];
    return jamo || raw;
  }

  onSelect(id) {
    if (id.startsWith('k:')) {
      this.key(id.slice(2));
      return true;
    }
    switch (id) {
      case 'kb:lang':
        this._write(this.comp.flush(), '');
        this.ko = !this.ko;
        break;
      case 'kb:shift':
        this.shift = !this.shift;
        break;
      case 'kb:space':
        this.space();
        break;
      case 'kb:back':
        this.back();
        break;
      case 'kb:done':
        this._write(this.comp.flush(), '');
        this.host?.focusField(null);
        break;
      default:
        return false;
    }
    this.markDirty();
    return true;
  }
}

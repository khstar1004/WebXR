import { Panel3D } from '../Panel3D.js';
import { C } from '../ui2d.js';

/**
 * 보기 · 접근성 -- the settings a visitor may need before they can use the rest.
 *
 * These used to be scattered: eye height on two controller buttons, turn mode
 * on a third, handedness on a URL parameter, and no way at all to make the
 * windows bigger or the colours stronger. A person who cannot read the bench
 * from where they stand, or who feels the room move when they turn, needs one
 * place to fix that, from inside the headset, without anyone at the PC.
 * Every choice is saved on the device, so a returning visitor gets their own.
 */

const UI = [
  { v: 0.85, label: '85%' },
  { v: 1, label: '100%' },
  { v: 1.25, label: '125%' },
  { v: 1.5, label: '150%' },
];

export class SettingsPanel extends Panel3D {
  /**
   * @param {{get: () => {ui:number,hc:boolean,turn:string,eye:number,hand:string,vignette:number}, set: (key:string, value:string) => void}} o
   */
  constructor({ get, set }) {
    super({
      id: 'settings',
      title: '보기 · 접근성',
      sub: 'VIEW & ACCESSIBILITY',
      serial: 'PNL-ACC-05',
      callsign: 'AR-07 / 관람 지원',
      width: 0.92,
      aspect: 0.98,
      res: 900,
      accent: C.sand,
    });
    this.get = get;
    this.set = set;
  }

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    const s = this.get();
    let y = this.y0 + 8;

    const row = (caption, key, opts, cur) => {
      d.caption(caption, x, y + 8);
      y += 30;
      const n = opts.length;
      const bw = (w - 10 * (n - 1)) / n;
      opts.forEach((o, i) => {
        const on = cur !== null && String(o.v) === String(cur);
        d.btn(`s:${key}:${o.v}`, x + i * (bw + 10), y, bw, 50, o.label, {
          kind: on ? 'primary' : 'ghost',
          color: C.sand,
          size: 19,
        });
      });
      y += 74;
    };

    row('창·글자 크기 · UI SCALE', 'ui', UI, s.ui);
    row('고대비 · HIGH CONTRAST', 'hc', [{ v: 0, label: '끔' }, { v: 1, label: '켬 · 밝은 글자, 진한 바탕' }], s.hc ? 1 : 0);
    row('회전 방식 · TURN', 'turn', [{ v: 'smooth', label: '부드럽게' }, { v: 'snap', label: '30° 스냅 (멀미 적음)' }], s.turn);
    row(
      '시점 높이 · EYE HEIGHT',
      'eye',
      [{ v: 'down', label: '− 5 cm' }, { v: 'reset', label: `${Math.round(s.eye * 100) >= 0 ? '+' : ''}${Math.round(s.eye * 100)} cm · 초기화` }, { v: 'up', label: '+ 5 cm' }],
      null,
    );
    row('주 손 · HANDEDNESS', 'hand', [{ v: 'right', label: '오른손' }, { v: 'left', label: '왼손' }], s.hand);
    row('이동 중 시야 축소 · VIGNETTE', 'vignette', [{ v: 0, label: '끔' }, { v: 0.5, label: '약하게' }, { v: 1, label: '강하게' }], s.vignette);

    d.text('이 기기에 저장됩니다 · 컨트롤러 X/Y/A/B 단축키는 그대로 동작합니다', x, y + 6, { size: 15, color: C.faint, max: w });
  }

  onSelect(id) {
    const m = /^s:(\w+):(.+)$/.exec(id);
    if (!m) return false;
    this.set(m[1], m[2]);
    this.markDirty();
    return true;
  }
}

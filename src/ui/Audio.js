/**
 * Tiny WebAudio blip synth -- no asset pipeline, no loading, and it survives
 * being muted by an exhibition operator.
 */
export class Audio {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  resume() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (C) this.ctx = new C();
    }
    this.ctx?.resume?.();
  }

  _tone(freq, dur, type = 'sine', gain = 0.06, slide = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  play(name) {
    switch (name) {
      case 'grab':
        this._tone(320, 0.05, 'square', 0.025);
        break;
      case 'snap':
        this._tone(660, 0.08, 'triangle', 0.07, 260);
        setTimeout(() => this._tone(990, 0.06, 'triangle', 0.045), 45);
        break;
      case 'step':
        this._tone(740, 0.1, 'triangle', 0.06);
        setTimeout(() => this._tone(1110, 0.12, 'triangle', 0.05), 70);
        break;
      case 'press':
        this._tone(520, 0.05, 'square', 0.04, -120);
        break;
      case 'detent':
        this._tone(1400, 0.02, 'square', 0.018);
        break;
      case 'ok':
        this._tone(880, 0.08, 'sine', 0.05);
        break;
      case 'error':
        this._tone(180, 0.16, 'sawtooth', 0.05, -60);
        break;
      case 'start':
        [440, 587, 740].forEach((f, i) => setTimeout(() => this._tone(f, 0.1, 'triangle', 0.05), i * 80));
        break;
      case 'complete':
        [523, 659, 784, 1047].forEach((f, i) =>
          setTimeout(() => this._tone(f, 0.22, 'triangle', 0.07), i * 105),
        );
        break;
    }
  }
}

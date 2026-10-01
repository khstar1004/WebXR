/**
 * Tiny WebAudio blip synth -- no asset pipeline, no loading, and it survives
 * being muted by an exhibition operator.
 *
 * Two additions over a plain beeper, both for the headset:
 *
 *   - Cues that belong to a thing in the room are played *from* it. A snap
 *     sounds at the socket, a button at the button; the head is the listener
 *     and its pose is fed in every frame. In a headset that is the difference
 *     between "a sound happened" and "that clicked home" -- the ear puts the
 *     event where the eyes are already looking. UI cues (a step, the fanfare)
 *     stay in the head.
 *   - A room tone: filtered noise, barely there, with a slow swell. Silence in
 *     VR reads as a rendering, not a place; a hall with air in it reads as a
 *     hall. It follows the mute like everything else.
 */
export class Audio {
  constructor() {
    this.ctx = null;
    this._muted = false;
    this._master = null;
    this._ambient = null;
    this._ambientOn = true;
  }

  get muted() {
    return this._muted;
  }
  set muted(on) {
    this._muted = !!on;
    if (this._master) this._master.gain.setTargetAtTime(this._muted ? 0 : 1, this.ctx.currentTime, 0.02);
  }

  resume() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (C) {
        this.ctx = new C();
        this._master = this.ctx.createGain();
        this._master.gain.value = this._muted ? 0 : 1;
        this._master.connect(this.ctx.destination);
      }
    }
    this.ctx?.resume?.();
    if (this.ctx && this._ambientOn && !this._ambient) this._startAmbient();
  }

  /**
   * Room tone on or off (off for a quiet exhibition floor, or for tests).
   * `style` -- 'room' | 'field' | 'rain' -- picks what the tone is of; set it
   * before turning the tone on.
   */
  ambient(on) {
    this._ambientOn = !!on;
    if (!this.ctx) return;
    if (on && !this._ambient) this._startAmbient();
    if (!on && this._ambient) {
      this._ambient.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
      const a = this._ambient;
      this._ambient = null;
      setTimeout(() => a.src.stop?.(), 1200);
    }
  }

  _startAmbient() {
    const ctx = this.ctx;
    // Two seconds of brown noise, looped: a low hum with no pitch to it.
    const n = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      d[i] = last * 3.5;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 170;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.gain.setTargetAtTime(0.028, ctx.currentTime, 2.5);
    // ...and a breath of air on top, so it is a hall and not a transformer.
    const hiss = ctx.createBiquadFilter();
    hiss.type = 'bandpass';
    hiss.frequency.value = 2400;
    hiss.Q.value = 0.6;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.0035;
    // A slow swell, so it never settles into a note the ear can learn.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.06;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.009;
    lfo.connect(lfoGain).connect(gain.gain);
    // Outdoors the hum is wind: the band moves up into the trees and swells
    // harder; in the rain a steady hiss sits on top of it.
    const field = this.style === 'field' || this.style === 'rain';
    if (field) {
      low.frequency.value = 420;
      hiss.frequency.value = this.style === 'rain' ? 3400 : 1800;
      hiss.Q.value = this.style === 'rain' ? 0.4 : 0.8;
      hissGain.gain.value = this.style === 'rain' ? 0.02 : 0.006;
      gain.gain.setTargetAtTime(0.022, ctx.currentTime, 2.5);
      lfo.frequency.value = 0.11;
      lfoGain.gain.value = 0.014;
    }
    src.connect(low).connect(gain).connect(this._master);
    src.connect(hiss).connect(hissGain).connect(this._master);
    src.start();
    lfo.start();
    this._ambient = { src, gain, lfo };
  }

  /**
   * Where the ears are. Called every frame with the head camera; the panner
   * on each positional cue works against this.
   * @param {import('three').Camera} camera
   */
  setListener(camera) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    camera.updateWorldMatrix(true, false);
    const e = camera.matrixWorld.elements;
    // world position, forward (-Z) and up (+Y) columns of the matrix
    const px = e[12];
    const py = e[13];
    const pz = e[14];
    const fx = -e[8];
    const fy = -e[9];
    const fz = -e[10];
    const ux = e[4];
    const uy = e[5];
    const uz = e[6];
    if (L.positionX) {
      const t = this.ctx.currentTime;
      L.positionX.setTargetAtTime(px, t, 0.02);
      L.positionY.setTargetAtTime(py, t, 0.02);
      L.positionZ.setTargetAtTime(pz, t, 0.02);
      L.forwardX.setTargetAtTime(fx, t, 0.02);
      L.forwardY.setTargetAtTime(fy, t, 0.02);
      L.forwardZ.setTargetAtTime(fz, t, 0.02);
      L.upX.setTargetAtTime(ux, t, 0.02);
      L.upY.setTargetAtTime(uy, t, 0.02);
      L.upZ.setTargetAtTime(uz, t, 0.02);
    } else if (L.setPosition) {
      L.setPosition(px, py, pz);
      L.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  /** A short burst of filtered noise: the texture of a footfall. */
  _noise(dur, gain, freq, q, type = 'bandpass', out = null) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(out || this._master);
    src.start();
  }

  _tone(freq, dur, type = 'sine', gain = 0.06, slide = 0, out = null) {
    if (!this.ctx || this._muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out || this._master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** A cue in the head (UI): steps, fanfares, errors. */
  play(name) {
    this._cue(name, null);
  }

  /**
   * A cue from a point in the room. Falls back to the head when there is no
   * position or no audio graph yet.
   * @param {string} name
   * @param {{x:number,y:number,z:number}|null} pos world position
   */
  playAt(name, pos) {
    if (!this.ctx || !pos) return this._cue(name, null);
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 0.7;
    p.maxDistance = 25;
    p.rolloffFactor = 1.3;
    if (p.positionX) {
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
    } else p.setPosition?.(pos.x, pos.y, pos.z);
    p.connect(this._master);
    this._cue(name, p);
    // The panner is per-cue; let it go once the longest cue has faded.
    setTimeout(() => p.disconnect(), 1200);
  }

  _cue(name, out) {
    switch (name) {
      case 'grab':
        this._tone(320, 0.05, 'square', 0.025, 0, out);
        break;
      case 'snap':
        this._tone(660, 0.08, 'triangle', 0.07, 260, out);
        setTimeout(() => this._tone(990, 0.06, 'triangle', 0.045, 0, out), 45);
        break;
      case 'step':
        this._tone(740, 0.1, 'triangle', 0.06, 0, out);
        setTimeout(() => this._tone(1110, 0.12, 'triangle', 0.05, 0, out), 70);
        break;
      case 'press':
        this._tone(520, 0.05, 'square', 0.04, -120, out);
        break;
      case 'latch':
        // a catch and a seat: two short clicks a hair apart
        this._tone(420, 0.03, 'square', 0.035, -80, out);
        setTimeout(() => this._tone(300, 0.04, 'square', 0.03, -60, out), 55);
        break;
      case 'footstep':
        // a soft thud, mostly felt: the floor is there
        this._tone(95, 0.07, 'sine', 0.045, -35, out);
        break;
      // The field's footsteps name the ground: gravel crunches, leaf litter
      // rustles, mud takes the foot and lets it go late.
      case 'footstep_road':
        this._tone(80, 0.05, 'sine', 0.03, -30, out);
        this._noise(0.06, 0.05, 2600, 0.7, 'bandpass', out);
        break;
      case 'footstep_terrain':
        this._tone(90, 0.06, 'sine', 0.035, -35, out);
        this._noise(0.09, 0.03, 1400, 0.5, 'bandpass', out);
        break;
      case 'footstep_mud':
        this._tone(70, 0.1, 'sine', 0.05, -30, out);
        this._noise(0.14, 0.028, 500, 0.9, 'lowpass', out);
        break;
      // Snow squeaks as it packs; ice is a hard, short tick that slips.
      case 'footstep_snow':
        this._tone(110, 0.05, 'sine', 0.025, -40, out);
        this._noise(0.12, 0.03, 3600, 2.5, 'bandpass', out);
        break;
      case 'footstep_ice':
        this._tone(160, 0.03, 'triangle', 0.03, 40, out);
        this._noise(0.03, 0.025, 5200, 1.2, 'highpass', out);
        break;
      case 'detent':
        this._tone(1400, 0.02, 'square', 0.018, 0, out);
        break;
      case 'ok':
        this._tone(880, 0.08, 'sine', 0.05, 0, out);
        break;
      case 'error':
        this._tone(180, 0.16, 'sawtooth', 0.05, -60, out);
        break;
      case 'start':
        [440, 587, 740].forEach((f, i) => setTimeout(() => this._tone(f, 0.1, 'triangle', 0.05, 0, out), i * 80));
        break;
      case 'complete':
        [523, 659, 784, 1047].forEach((f, i) =>
          setTimeout(() => this._tone(f, 0.22, 'triangle', 0.07, 0, out), i * 105),
        );
        break;
    }
  }
}

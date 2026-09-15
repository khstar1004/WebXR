import * as THREE from 'three';

/**
 * Voice between the people in the room.
 *
 * Two operators at two benches need to talk more than they need anything else
 * in this file, so this is a peer-to-peer WebRTC audio call per pair, signalled
 * over the same relay the poses use (`rtc` messages addressed with `to`). The
 * audio is not mixed into a flat channel: each peer's voice is a
 * `PositionalAudio` parented to their avatar's head, so a colleague across the
 * office is quiet and to the left, and the one at your elbow is at your elbow.
 * That is what makes "hand me the wrench" work without anyone saying who.
 *
 * It is opt-in -- the microphone prompt is a gesture the visitor has to make --
 * and it degrades to nothing: no permission, no WebRTC, or a NAT that a STUN
 * server cannot get through, and the session carries on silent. There is no
 * TURN server here; on the same LAN or through the funnel (which is what this
 * is deployed behind) a direct route nearly always exists.
 *
 * Who calls whom: when either side switches its mic on it says so to the room;
 * every pair that both has voice on then gets exactly one connection, opened
 * by the member with the lexically smaller id. Ids come from the relay, so
 * there is never a race for the offer.
 */

const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

export class Voice {
  /**
   * @param {object} o
   * @param {import('./Party.js').Party} o.party
   * @param {import('../core/Engine.js').Engine} o.engine
   * @param {(id: string) => THREE.Object3D | null} o.headOf  where a peer's voice comes from
   * @param {(msg: string, kind?: string, sub?: string) => void} [o.toast]
   */
  constructor({ party, engine, headOf, toast }) {
    this.party = party;
    this.engine = engine;
    this.headOf = headOf;
    this.toast = toast || (() => {});

    this.listener = new THREE.AudioListener();
    engine.camera.add(this.listener);

    this.stream = null; // our microphone
    this.enabled = false; // mic granted and announced (or listening, below)
    /** On the air with no microphone: receives every call, sends nothing. */
    this.listenOnly = false;
    this.muted = false;
    /** @type {Map<string, {pc: RTCPeerConnection, audio: THREE.PositionalAudio|null, el: HTMLAudioElement|null, analyser: AnalyserNode|null, level: number, voice: boolean}>} */
    this.peers = new Map();
    this.supported = typeof RTCPeerConnection === 'function' && !!navigator.mediaDevices?.getUserMedia;
    this._levelBuf = new Uint8Array(64);

    party
      .on('voice', (m) => this._onVoice(m))
      .on('rtc', (m) => this._onRtc(m))
      .on('leave', (m) => this.drop(m.id))
      .on('disconnect', () => {
        for (const id of [...this.peers.keys()]) this.drop(id);
      })
      .on('welcome', (m) => {
        // Rejoined after a drop: the calls died with the socket. Say we are
        // still on the air and let the pairs re-form.
        if (m.rejoin && this.enabled) this.party.send({ t: 'voice', on: true, muted: this.muted, listen: this.listenOnly });
      });
  }

  /** Wake the audio graph; must run inside a user gesture. */
  resume() {
    this.listener.context?.resume?.();
  }

  /**
   * Hear the room without a microphone. A monitor beside the headset has
   * nobody at it to speak, but the operator's own commentary is half of the
   * show -- so it goes on the air muted, with no permission prompt and no
   * track of its own, and the peers place their calls to it as usual.
   */
  listen() {
    if (this.enabled) return true;
    if (typeof RTCPeerConnection !== 'function') return false;
    this.enabled = true;
    this.listenOnly = true;
    this.muted = true;
    this.resume();
    this.party.send({ t: 'voice', on: true, muted: true, listen: true });
    for (const [id, p] of this.peers) if (p.voice && !p.pc) this._connect(id);
    return true;
  }

  /** Ask for the microphone and go on the air. Resolves false if refused. */
  async enable() {
    if (this.enabled && !this.listenOnly) return true;
    // Listening already: the calls are re-placed with a track this time.
    if (this.listenOnly) this.disable();
    if (!this.supported) {
      this.toast('이 브라우저는 음성 대화를 지원하지 않습니다', 'warn');
      return false;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (e) {
      this.toast('마이크를 사용할 수 없습니다', 'warn', String(e?.name || e).slice(0, 30));
      return false;
    }
    this.enabled = true;
    this.resume();
    this.setMuted(this.muted);
    this.party.send({ t: 'voice', on: true });
    // Peers that were already on the air and told us so before we had a mic.
    for (const [id, p] of this.peers) if (p.voice && !p.pc) this._connect(id);
    this.toast('음성 대화 켜짐', 'ok', 'VOICE ON · T 음소거');
    return true;
  }

  disable() {
    if (!this.enabled) return;
    this.enabled = false;
    const wasListening = this.listenOnly;
    this.listenOnly = false;
    this.party.send({ t: 'voice', on: false });
    for (const id of [...this.peers.keys()]) this._teardown(id, true);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (!wasListening) this.toast('음성 대화 꺼짐', 'info', 'VOICE OFF');
  }

  setMuted(on) {
    this.muted = !!on;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !this.muted));
    if (this.enabled) this.party.send({ t: 'voice', on: true, muted: this.muted });
  }

  toggleMute() {
    this.setMuted(!this.muted);
    this.toast(this.muted ? '마이크 음소거' : '마이크 켜짐', 'info', this.muted ? 'MIC MUTED · T' : 'MIC LIVE · T');
    return this.muted;
  }

  /** 0..1 how loudly a peer is speaking right now, for their avatar. */
  levelOf(id) {
    return this.peers.get(id)?.level || 0;
  }

  /** Whether a peer is on the air (has a mic on, muted or not). */
  isOn(id) {
    return !!this.peers.get(id)?.voice;
  }

  drop(id) {
    this._teardown(id, false);
    this.peers.delete(id);
  }

  /* ---- signalling --------------------------------------------------- */

  _entry(id) {
    let p = this.peers.get(id);
    if (!p) {
      p = { pc: null, audio: null, el: null, analyser: null, level: 0, voice: false, muted: false };
      this.peers.set(id, p);
    }
    return p;
  }

  _onVoice(m) {
    const p = this._entry(m.from);
    const was = p.voice;
    p.voice = !!m.on;
    p.muted = !!m.muted;
    if (!p.voice) {
      this._teardown(m.from, true);
      return;
    }
    if (!was && this.enabled) {
      // Answer their announcement with ours, so they learn we are on too,
      // then whichever of us sorts first places the call.
      this.party.send({ t: 'voice', on: true, muted: this.muted, to: m.from });
    }
    if (this.enabled && !p.pc) this._connect(m.from);
  }

  _connect(id) {
    if (!this.enabled || (!this.stream && !this.listenOnly)) return;
    const p = this._entry(id);
    if (p.pc) return;
    const pc = new RTCPeerConnection({ iceServers: ICE });
    p.pc = pc;
    if (this.stream) for (const track of this.stream.getAudioTracks()) pc.addTrack(track, this.stream);
    else pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = (e) => {
      if (e.candidate) this.party.send({ t: 'rtc', to: id, kind: 'ice', candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => this._attach(id, e.streams[0] || new MediaStream([e.track]));
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this._teardown(id, true);
    };
    // Only one side offers.
    if (this.party.id && this.party.id < id) {
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => this.party.send({ t: 'rtc', to: id, kind: 'offer', sdp: pc.localDescription.sdp }))
        .catch((e) => console.warn('[voice] offer failed', e));
    }
  }

  async _onRtc(m) {
    if (!this.enabled) return;
    const p = this._entry(m.from);
    if (!p.pc) this._connect(m.from);
    const pc = p.pc;
    if (!pc) return;
    try {
      if (m.kind === 'offer') {
        await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.party.send({ t: 'rtc', to: m.from, kind: 'answer', sdp: pc.localDescription.sdp });
      } else if (m.kind === 'answer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      } else if (m.kind === 'ice' && m.candidate) {
        await pc.addIceCandidate(m.candidate);
      }
    } catch (e) {
      console.warn('[voice] signalling failed', m.kind, e);
    }
  }

  /* ---- audio in the room -------------------------------------------- */

  _attach(id, stream) {
    const p = this._entry(id);
    // Chrome will not feed a remote MediaStream into WebAudio unless some
    // media element is also playing it. Muted, so it is not heard twice.
    if (!p.el) {
      p.el = document.createElement('audio');
      p.el.muted = true;
      p.el.autoplay = true;
    }
    p.el.srcObject = stream;
    p.el.play?.().catch(() => {});

    const ctx = this.listener.context;
    if (!p.audio) {
      const audio = new THREE.PositionalAudio(this.listener);
      audio.setRefDistance(1.2);
      audio.setRolloffFactor(1.6);
      audio.setMaxDistance(24);
      audio.setDistanceModel('inverse');
      p.audio = audio;
    }
    p.audio.setMediaStreamSource(stream);
    p.analyser = ctx.createAnalyser();
    p.analyser.fftSize = 128;
    p.audio.getOutput().connect(p.analyser);
    this._mount(id);
  }

  /** Put the peer's voice at their head, once there is a head to put it at. */
  _mount(id) {
    const p = this.peers.get(id);
    const head = this.headOf(id);
    if (!p?.audio || !head || p.audio.parent === head) return;
    head.add(p.audio);
  }

  _teardown(id, keepEntry) {
    const p = this.peers.get(id);
    if (!p) return;
    p.pc?.close();
    p.pc = null;
    if (p.audio) {
      try {
        p.audio.disconnect();
      } catch {
        /* never connected */
      }
      p.audio.removeFromParent();
      p.audio = null;
    }
    if (p.el) {
      p.el.srcObject = null;
      p.el = null;
    }
    p.analyser = null;
    p.level = 0;
    if (!keepEntry) this.peers.delete(id);
  }

  update() {
    for (const [id, p] of this.peers) {
      if (p.audio && !p.audio.parent) this._mount(id);
      if (!p.analyser) {
        p.level = 0;
        continue;
      }
      p.analyser.getByteTimeDomainData(this._levelBuf);
      let sum = 0;
      for (let i = 0; i < this._levelBuf.length; i++) {
        const v = (this._levelBuf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this._levelBuf.length);
      p.level = p.level * 0.6 + Math.min(1, rms * 6) * 0.4;
    }
  }
}

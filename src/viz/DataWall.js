import * as THREE from 'three';

/**
 * The wall-sized capture readout.
 *
 * In VR there is no DOM overlay, so everything the operator should know about
 * the recording has to exist in the room. Two screens face the length of the
 * hall and share one canvas, so the whole thing costs a single texture upload
 * a few times a second.
 */

const W = 1536;
const H = 640;
const HZ = 6; // canvas repaints per second

export class DataWall {
  constructor(scene, tasks) {
    this.tasks = tasks;
    this.cv = document.createElement('canvas');
    this.cv.width = W;
    this.cv.height = H;
    this.g = this.cv.getContext('2d');

    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;

    this.screens = new THREE.Group();
    scene.add(this.screens);

    this._acc = 0;
    this._spark = new Array(72).fill(0);
    this._sparkAcc = 0;
    this._lastFrames = 0;
    this._ticker = [];
    this._pulse = 0;
    this.draw({ recording: false, episodes: 0, frames: 0, events: 0, perTask: {} }, 'DESKTOP');
  }

  /** @param {[number,number,number]} pos  @param {number} ry */
  addScreen(pos, ry, w = 6.6, h = 2.75) {
    const g = new THREE.Group();
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.16, h + 0.16, 0.09),
      new THREE.MeshStandardMaterial({ color: 0x161c23, roughness: 0.7, metalness: 0.4 }),
    );
    g.add(bezel);
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }),
    );
    panel.position.z = 0.05;
    g.add(panel);
    g.position.set(pos[0], pos[1], pos[2]);
    g.rotation.y = ry;
    this.screens.add(g);
    return g;
  }

  pushEvent(name, data) {
    const what = data?.object || data?.id || data?.step || data?.zone || '';
    this._ticker.unshift(`${name.toUpperCase().padEnd(14, ' ')} ${what}`);
    if (this._ticker.length > 7) this._ticker.pop();
  }

  update(dt, state) {
    // Sample the capture rate every 1/12 s regardless of repaint rate.
    this._sparkAcc += dt;
    if (this._sparkAcc >= 1 / 12) {
      this._sparkAcc = 0;
      const d = state.frames - this._lastFrames;
      this._lastFrames = state.frames;
      this._spark.push(d);
      this._spark.shift();
    }
    this._pulse += dt;

    this._acc += dt;
    if (this._acc < 1 / HZ) return;
    this._acc = 0;
    this.draw(state, state.mode);
    this.tex.needsUpdate = true;
  }

  /* ---------------------------------------------------------------- */

  draw(s, mode) {
    const g = this.g;
    g.fillStyle = '#070b0f';
    g.fillRect(0, 0, W, H);

    // grid backdrop
    g.strokeStyle = 'rgba(49,200,255,.055)';
    g.lineWidth = 1;
    for (let x = 0; x < W; x += 48) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    for (let y = 0; y < H; y += 48) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }

    g.fillStyle = '#31c8ff';
    g.fillRect(0, 0, W, 6);

    // ---- header -----------------------------------------------------
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = '#e6edf4';
    g.font = '800 52px "Pretendard","Noto Sans KR",system-ui,sans-serif';
    g.fillText('실시간 수집 현황', 48, 68);
    g.fillStyle = '#8b9aab';
    g.font = '500 24px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText('ACTION DATA FACTORY  ·  LIVE CAPTURE', 48, 116);

    // recording lamp
    const on = s.recording && Math.floor(this._pulse * 2) % 2 === 0;
    g.textAlign = 'right';
    g.fillStyle = s.recording ? (on ? '#ff5f6d' : '#5a2229') : '#2a333d';
    g.beginPath();
    g.arc(W - 210, 68, 17, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = s.recording ? '#ff5f6d' : '#5c6773';
    g.font = '700 40px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText(s.recording ? 'REC' : 'IDLE', W - 48, 68);
    g.fillStyle = '#8b9aab';
    g.font = '500 22px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText(mode || 'DESKTOP', W - 48, 114);

    // ---- headline counters ------------------------------------------
    const stat = (x, val, label, color) => {
      g.textAlign = 'left';
      g.fillStyle = color;
      g.font = '800 76px "SF Mono",ui-monospace,Consolas,monospace';
      g.fillText(String(val), x, 208);
      g.fillStyle = '#8b9aab';
      g.font = '500 21px "SF Mono",ui-monospace,Consolas,monospace';
      g.fillText(label, x, 258);
    };
    stat(48, s.episodes, 'EPISODES', '#39d98a');
    stat(330, fmt(s.frames), 'FRAMES', '#31c8ff');
    stat(650, fmt(s.events), 'EVENTS', '#ffb547');
    stat(940, fmt(s.joints), 'JOINT SAMPLES', '#c9a2ff');

    g.strokeStyle = 'rgba(120,160,190,.2)';
    g.beginPath();
    g.moveTo(48, 296);
    g.lineTo(W - 48, 296);
    g.stroke();

    // ---- capture-rate sparkline --------------------------------------
    g.fillStyle = '#8b9aab';
    g.font = '500 20px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText('CAPTURE RATE', 48, 330);

    const sx = 48;
    const sy = 356;
    const sw = 600;
    const sh = 96;
    g.strokeStyle = 'rgba(120,160,190,.18)';
    g.strokeRect(sx, sy, sw, sh);
    const max = Math.max(3, ...this._spark);
    g.beginPath();
    this._spark.forEach((v, i) => {
      const x = sx + (i / (this._spark.length - 1)) * sw;
      const y = sy + sh - (v / max) * (sh - 8) - 4;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.strokeStyle = '#31c8ff';
    g.lineWidth = 2.5;
    g.stroke();
    g.lineTo(sx + sw, sy + sh);
    g.lineTo(sx, sy + sh);
    g.closePath();
    g.fillStyle = 'rgba(49,200,255,.13)';
    g.fill();
    g.lineWidth = 1;

    // ---- per-bay episode bars ----------------------------------------
    g.fillStyle = '#8b9aab';
    g.font = '500 20px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText('EPISODES BY BAY', 700, 330);
    const bx = 700;
    const by = 356;
    const bw = 380;
    const rows = this.tasks.length;
    const rh = 96 / rows;
    const maxN = Math.max(1, ...this.tasks.map((t) => s.perTask?.[t.id] || 0));
    this.tasks.forEach((t, i) => {
      const n = s.perTask?.[t.id] || 0;
      const y = by + i * rh;
      g.fillStyle = 'rgba(255,255,255,.06)';
      g.fillRect(bx + 34, y + 1, bw - 34, rh - 2.5);
      g.fillStyle = n ? t.color || '#39d98a' : 'rgba(255,255,255,.1)';
      g.fillRect(bx + 34, y + 1, (bw - 34) * (n / maxN), rh - 2.5);
      g.fillStyle = '#8b9aab';
      g.font = '500 15px "SF Mono",ui-monospace,Consolas,monospace';
      g.fillText(String(t.index).padStart(2, '0'), bx, y + rh / 2 + 1);
      g.textAlign = 'right';
      g.fillStyle = '#dfe7ef';
      g.fillText(String(n), bx + bw - 6, y + rh / 2 + 1);
      g.textAlign = 'left';
    });

    // ---- event ticker -------------------------------------------------
    g.fillStyle = '#8b9aab';
    g.font = '500 20px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText('EVENT STREAM', 1130, 330);
    g.font = '500 17px "SF Mono",ui-monospace,Consolas,monospace';
    this._ticker.forEach((line, i) => {
      g.fillStyle = i === 0 ? '#39d98a' : `rgba(139,154,171,${0.85 - i * 0.11})`;
      g.fillText(line.slice(0, 30), 1130, 362 + i * 26);
    });

    // ---- footer -------------------------------------------------------
    g.fillStyle = 'rgba(49,200,255,.08)';
    g.fillRect(0, H - 68, W, 68);
    g.fillStyle = '#31c8ff';
    g.font = '600 26px "Pretendard","Noto Sans KR",system-ui,sans-serif';
    g.fillText('당신의 손동작이 로봇 학습 데이터로 기록되고 있습니다', 48, H - 34);
    g.textAlign = 'right';
    g.fillStyle = '#8b9aab';
    g.font = '500 20px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText('30 Hz  ·  25 JOINTS  ·  JSONL', W - 48, H - 34);
  }
}

const fmt = (n) => (n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0));

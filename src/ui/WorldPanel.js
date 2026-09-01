import * as THREE from 'three';
import { C, rgba, dtg } from './xr/ui2d.js';

/**
 * In-world instruction board. This is what carries the task in VR, where a DOM
 * overlay is invisible -- and it doubles as readable signage in desktop mode.
 * It parks itself at whichever station is currently active.
 */
export class WorldPanel {
  constructor(scene) {
    this.cv = document.createElement('canvas');
    this.cv.width = 768;
    this.cv.height = 512;
    this.g = this.cv.getContext('2d');

    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.02, 0.68),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false }),
    );
    this.mesh.visible = false;

    this.frame = new THREE.Group();
    const border = new THREE.Mesh(
      new THREE.PlaneGeometry(1.08, 0.74),
      new THREE.MeshBasicMaterial({ color: 0x232a1c, transparent: true, opacity: 0.94 }),
    );
    border.position.z = -0.004;
    this.frame.add(border, this.mesh);
    this.frame.visible = false;
    scene.add(this.frame);

    this._sig = '';
    this.timer = 0;
  }

  /** Park the board beside a station, angled toward the operator. */
  attachTo(station) {
    if (!station) {
      this.frame.visible = false;
      this.mesh.visible = false;
      return;
    }
    // Off to the operator's left and angled inward, so it reads as bay signage
    // rather than a billboard planted in front of the work.
    const local = new THREE.Vector3(-2.05, 1.48, 1.15);
    station.group.updateWorldMatrix(true, false);
    this.frame.position.copy(local.applyMatrix4(station.group.matrixWorld));
    this.frame.rotation.set(0, station.rot + 0.95, 0);
    this.frame.visible = true;
    this.mesh.visible = true;
  }

  hide() {
    this.frame.visible = false;
    this.mesh.visible = false;
    this._sig = '';
  }

  update(spec, steps, hint, time) {
    if (!this.frame.visible) return;
    const sig = `${spec?.id}|${steps.map((s) => s.state).join('')}|${hint}|${time.toFixed(0)}`;
    if (sig === this._sig) return;
    this._sig = sig;
    this.draw(spec, steps, hint, time);
    this.tex.needsUpdate = true;
  }

  draw(spec, steps, hint, time) {
    const g = this.g;
    const W = this.cv.width;
    const H = this.cv.height;
    const tint = spec?.color || C.accent;

    g.clearRect(0, 0, W, H);

    // plate
    const plate = g.createLinearGradient(0, 0, 0, H);
    plate.addColorStop(0, '#252a1e');
    plate.addColorStop(0.08, '#161a12');
    plate.addColorStop(1, '#0d100b');
    g.fillStyle = plate;
    g.fillRect(0, 0, W, H);

    // caution strip along the top, in the bay's own colour
    for (let x = -40; x < W; x += 40) {
      g.fillStyle = rgba(tint, 0.85);
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x + 20, 0);
      g.lineTo(x + 20 - 10, 10);
      g.lineTo(x - 10, 10);
      g.closePath();
      g.fill();
    }
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(0, 10, W, 2);

    // bolted corners
    const bolt = (x, y) => {
      const rad = g.createLinearGradient(x - 7, y - 7, x + 7, y + 7);
      rad.addColorStop(0, 'rgba(255,250,235,0.28)');
      rad.addColorStop(0.5, 'rgba(80,84,72,0.9)');
      rad.addColorStop(1, 'rgba(16,18,14,0.95)');
      g.beginPath();
      g.arc(x, y, 7, 0, Math.PI * 2);
      g.fillStyle = rad;
      g.fill();
      g.strokeStyle = 'rgba(216,194,138,0.4)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(x - 4, y - 1.5);
      g.lineTo(x + 4, y + 1.5);
      g.stroke();
    };
    bolt(20, 30);
    bolt(W - 20, 30);
    bolt(20, H - 18);
    bolt(W - 20, H - 18);

    g.textBaseline = 'middle';
    g.textAlign = 'left';

    // ---- header -------------------------------------------------------
    const id = `임무 ${String(spec?.index ?? 0).padStart(2, '0')}`;
    // stencilled designator, on a stamped tag
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.beginPath();
    g.roundRect(38, 34, 116, 30, 3);
    g.fill();
    g.strokeStyle = rgba(tint, 0.6);
    g.lineWidth = 1.2;
    g.stroke();
    g.fillStyle = tint;
    g.font = '800 19px "SF Mono",ui-monospace,Consolas,monospace';
    g.textAlign = 'center';
    g.fillText(id, 96, 50);
    g.textAlign = 'left';

    g.fillStyle = C.faint;
    g.font = '700 16px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText((spec?.en ?? '').toUpperCase(), 168, 50);

    g.fillStyle = C.text;
    g.font = '800 38px "Pretendard","Noto Sans KR","Malgun Gothic",system-ui,sans-serif';
    g.fillText(spec?.title ?? '', 38, 92);

    g.textAlign = 'right';
    g.fillStyle = C.warn;
    g.font = '800 32px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText(`${time.toFixed(1)}s`, W - 38, 88);
    g.textAlign = 'left';

    g.strokeStyle = C.line;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(38, 120);
    g.lineTo(W - 38, 120);
    g.stroke();

    // ---- steps ---------------------------------------------------------
    let y = 158;
    steps.forEach((st, i) => {
      const done = st.state === 'done';
      const active = st.state === 'active';
      const col = done ? C.ok : active ? C.accent : 'rgba(160,156,134,0.45)';

      // square checkbox, the way a field checklist is printed
      g.strokeStyle = col;
      g.fillStyle = done ? C.ok : 'rgba(0,0,0,0.4)';
      g.lineWidth = 2.2;
      g.beginPath();
      g.roundRect(38, y - 15, 30, 30, 3);
      g.fill();
      g.stroke();
      if (active) {
        g.save();
        g.shadowColor = C.accent;
        g.shadowBlur = 14;
        g.stroke();
        g.restore();
      }

      g.fillStyle = done ? '#0d1409' : active ? C.accent : C.faint;
      g.font = '800 17px "SF Mono",ui-monospace,Consolas,monospace';
      g.textAlign = 'center';
      g.fillText(done ? '✓' : String(i + 1), 53, y + 1);

      g.textAlign = 'left';
      g.fillStyle = done ? 'rgba(160,156,134,0.5)' : active ? C.text : C.dim;
      g.font = `${active ? 700 : 500} 24px "Pretendard","Noto Sans KR","Malgun Gothic",system-ui,sans-serif`;
      g.fillText(st.label, 84, y + 1);
      y += 46;
    });

    // ---- hint ----------------------------------------------------------
    if (hint) {
      const hy = H - 100;
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.beginPath();
      g.roundRect(34, hy, W - 68, 58, 3);
      g.fill();
      g.fillStyle = C.warn;
      g.fillRect(34, hy, 4, 58);
      g.font = '600 19px "Pretendard","Noto Sans KR","Malgun Gothic",system-ui,sans-serif';
      g.fillStyle = C.warn;
      wrap(g, hint, 48, hy + 20, W - 96, 24, 2);
    }

    // ---- handling line --------------------------------------------------
    g.fillStyle = 'rgba(160,156,134,0.45)';
    g.font = '700 12px "SF Mono",ui-monospace,Consolas,monospace';
    g.fillText(`// 훈련 시뮬레이션 · UNCLASSIFIED · AR-07 //`, 38, H - 26);
    g.textAlign = 'right';
    g.fillText(dtg(), W - 38, H - 26);
    g.textAlign = 'left';
  }
}

function wrap(g, text, x, y, maxW, lh, maxLines) {
  const words = text.split(' ');
  let line = '';
  let n = 0;
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (g.measureText(t).width > maxW && line) {
      g.fillText(line, x, y + n * lh);
      line = w;
      if (++n >= maxLines - 1) break;
    } else line = t;
  }
  g.fillText(line, x, y + n * lh);
}

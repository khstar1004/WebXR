import * as THREE from 'three';
import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';

/**
 * 카메라 스트림 (RGB-D) -- the rig's own eyes, live.
 *
 * The feeds are real render targets (see MultiCam), so they are shown as quads
 * standing just off the glass rather than painted into the canvas: a texture
 * blit instead of a per-frame readback. The canvas underneath supplies the
 * frame, the channel list and the labels, which is the cheap half of the panel
 * and the only half that has to be repainted when something changes.
 */

export class CameraPanel extends Panel3D {
  constructor({ multicam, logger, store, onSynthetic = null, synthAuto = null }) {
    super({
      id: 'cameras',
      title: '센서 피드 (RGB-D)',
      sub: 'LIVE SENSOR FEEDS',
      serial: 'PNL-CAM-04',
      callsign: 'AR-07 / 센서반',
      width: 1.24,
      aspect: 0.8,
      res: 1200,
      accent: C.rust,
    });
    this.mc = multicam;
    this.logger = logger;
    this.store = store;
    /** Field only: capture one RGB / depth / semantic / instance sample. */
    this.onSynthetic = onSynthetic;
    /** {label(), cycle()}: automatic synthetic capture while recording. */
    this.synthAuto = synthAuto;
    this.main = 0;
    this._t = 0;

    // geometry laid out in canvas pixels, then converted to panel-local metres
    this.mainRect = [this.x0, this.y0 + 56, 736, 408];
    this.thumbRects = this.mc.feeds.map((_, i) => {
      const tw = (this.cw - 4 * 10) / 5;
      return [this.x0 + i * (tw + 10), this.y0 + 524, tw, 104];
    });

    const quad = (rect) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true }),
      );
      m.renderOrder = 22;
      this._placeQuad(m, rect);
      this.group.add(m);
      return m;
    };
    this.mainQuad = quad(this.mainRect);
    this.thumbQuads = this.thumbRects.map((r, i) => {
      const m = quad(r);
      m.material.map = this.mc.feeds[i].rt.texture;
      return m;
    });
    this.mainQuad.material.map = this.mc.feeds[0].rt.texture;
    this._syncQuads();
  }

  onOpen() {
    this.mc.enabled = true;
  }
  onClose() {
    this.mc.enabled = false;
  }

  /** Canvas rect -> a plane of the right size, sitting just off the glass. */
  _placeQuad(mesh, [px, py, pw, ph]) {
    const sx = this.width / this.W;
    const sy = this.height / this.H;
    mesh.scale.set(pw * sx, ph * sy, 1);
    const cx = (px + pw / 2) / this.W - 0.5;
    const cy = 0.5 - (py + ph / 2) / this.H;
    const x = cx * this.width;
    // Match the bow of the surface, or the corners of a wide quad sink into it.
    const depth = this.width * 0.045;
    const t = x / (this.width / 2);
    mesh.position.set(x, cy * this.height, -depth * t * t + 0.006);
  }

  _syncQuads() {
    this.mainQuad.material.map = this.mc.feeds[this.main].rt.texture;
    this.mainQuad.material.needsUpdate = true;
    this.thumbQuads.forEach((q, i) => {
      q.visible = i !== this.main;
    });
  }

  tick(dt) {
    this._t += dt;
    if (this._t > 0.5) {
      this._t = 0;
      this.markDirty(); // the header counters tick along with the capture
    }
  }

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    const feeds = this.mc.feeds;
    const rec = this.logger.recording;

    d.stencil(`${feeds.length} CH · 썸네일 선택 시 주화면 전환`, x + w, this.y0 + 12, {
      size: 13, color: C.faint, align: 'right', track: 1.4,
    });

    // ---- main feed ---------------------------------------------------
    // The feed itself is a quad standing off the glass, so everything drawn
    // here has to live *around* it: the label strip above, the readout below,
    // and viewfinder brackets just outside the corners. Together they read as
    // a camera mount rather than as a picture pasted onto a panel.
    const g = this.g;
    const [mx, my, mw, mh] = this.mainRect;
    const f = feeds[this.main];
    d.hit('cam:main', mx, my, mw, mh);

    d.plate(mx, my - 36, 150, 26, f.label, { size: 14, color: C.rust, alpha: 1 });
    d.text(`/${f.name}`, mx + 162, my - 23, { size: 14, mono: true, track: 0.8, color: C.faint });
    if (rec) {
      const blink = Math.floor(performance.now() / 400) % 2 === 0;
      d.lamp(mx + mw - 118, my - 23, blink, C.bad, 6);
      d.stencil('REC', mx + mw - 106, my - 23, { size: 14, color: C.bad, track: 2.4 });
    }
    // exposure / gain, the readout any sensor mount carries
    d.stencil('AUTO · f/2.0 · 1/60', mx + mw - 4, my - 23, {
      size: 12, color: C.faint, align: 'right', track: 1.2,
    });

    d.fillRR(mx - 5, my - 5, mw + 10, mh + 10, 4, '#05080c');
    d.strokeRR(mx - 5, my - 5, mw + 10, mh + 10, 4, rgba(C.rust, 0.4), 1.4);

    // corner brackets
    g.strokeStyle = rgba(C.rust, 0.9);
    g.lineWidth = 2.6;
    g.lineCap = 'round';
    const B = 26;
    for (const [cx, cy, sx, sy] of [
      [mx - 8, my - 8, 1, 1],
      [mx + mw + 8, my - 8, -1, 1],
      [mx - 8, my + mh + 8, 1, -1],
      [mx + mw + 8, my + mh + 8, -1, -1],
    ]) {
      g.beginPath();
      g.moveTo(cx, cy + sy * B);
      g.lineTo(cx, cy);
      g.lineTo(cx + sx * B, cy);
      g.stroke();
    }
    g.lineCap = 'butt';

    d.stencil(
      `${this.store.dataset.fps} FPS · 640x480 · ${f.kind === 'depth' ? 'DEPTH 16U' : 'RGB8'}`,
      mx, my + mh + 24,
      { size: 13, color: C.faint, track: 1.4 },
    );
    d.stencil(rec ? '기록 중 · RECORDING' : '감시 · PREVIEW', mx + mw, my + mh + 24, {
      size: 13, color: rec ? C.bad : C.faint, align: 'right', track: 1.4,
    });

    // right column: the channel list, as a topic table
    const rx = mx + mw + 30;
    const rw = x + w - rx;
    d.caption('토픽 · CHANNELS', rx, my + 8);
    feeds.forEach((fd, i) => {
      const ry = my + 34 + i * 62;
      const hot = d.hit(`cam:row:${i}`, rx, ry, rw, 54, { i });
      const on = i === this.main;
      d.fillRR(rx, ry, rw, 54, 5, on ? rgba(C.rust, 0.20) : 'rgba(0,0,0,0.3)');
      d.strokeRR(rx, ry, rw, 54, 5, on ? rgba(C.rust, 0.85) : C.rim, on ? 1.8 : 1.1);
      d.fillRR(rx, ry, 3.5, 54, 1.5, on ? C.rust : 'rgba(160,156,134,0.25)');
      d.text(fd.label, rx + 14, ry + 20, { size: 17, weight: 600, color: on ? C.text : C.dim });
      d.text(`/${fd.name}`, rx + 14, ry + 39, { size: 13, mono: true, track: 0.6, color: C.faint });
      d.lamp(rx + rw - 18, ry + 27, !!fd.fresh, C.ok, 5);
    });

    const iy = my + 34 + feeds.length * 62 + 12;
    d.fillRR(rx, iy, rw, 96, 6, 'rgba(0,0,0,0.32)');
    d.graticule(rx, iy, rw, 96, { step: 20, r: 6, color: 'rgba(200,112,58,0.08)' });
    d.strokeRR(rx, iy, rw, 96, 6, C.rim, 1.1);
    d.stencil('스트림 제원', rx + 14, iy + 20, { size: 12, color: C.faint, track: 1.6 });
    d.text(`${Math.round(1 / this.mc.rate)} Hz · RGB-D`, rx + 14, iy + 44, {
      size: 18, weight: 700, mono: true, color: C.ok,
    });
    if (this.onSynthetic) {
      // On the field the rate shares the row with the synthetic-frame capture.
      const n = this.synthAuto ? 3 : 2;
      const bw = (rw - 28 - 8 * (n - 1)) / n;
      d.btn('cam:rate', rx + 14, iy + 60, bw, 28, '샘플레이트', { size: 13 });
      d.btn('cam:synth', rx + 14 + (bw + 8), iy + 60, bw, 28, '합성 1장', { kind: 'primary', color: C.rust, size: 13 });
      if (this.synthAuto) d.btn('cam:synthauto', rx + 14 + 2 * (bw + 8), iy + 60, bw, 28, this.synthAuto.label(), { size: 12 });
    } else {
      d.btn('cam:rate', rx + 14, iy + 60, rw - 28, 28, '샘플레이트', { size: 14 });
    }

    // thumbnail strip: the quads sit on top, so the canvas only draws frames
    this.thumbRects.forEach((r, i) => {
      const [tx, ty, tw, th] = r;
      const hot = d.hit(`cam:th:${i}`, tx, ty, tw, th + 26, { i });
      const on = i === this.main;
      d.fillRR(tx - 3, ty - 3, tw + 6, th + 32, 4, on ? rgba(C.rust, 0.22) : '#05080c');
      d.strokeRR(tx - 3, ty - 3, tw + 6, th + 32, 4, on ? rgba(C.rust, 0.9) : hot ? rgba(C.accent, 0.6) : C.rim, 1.2);
      d.text(feeds[i].label, tx + 6, ty + th + 14, {
        size: 13, weight: 600, color: on ? C.rust : C.dim, max: tw - 12,
      });
      if (on) {
        d.stencil('주화면', tx + tw - 6, ty + th + 14, {
          size: 11, color: C.rust, align: 'right', track: 1.2,
        });
      }
    });

    // footer
    const fy = this.y1 - 34;
    d.hline(x, fy - 14, w);
    const T = this.logger.totals;
    d.stencil(
      `${this.store.dataset.robot} · 두부/손목/외부 · 심도 0.25–6.0 M`,
      x, fy + 8,
      { size: 13, color: C.dim, track: 1.4 },
    );
    d.stencil(`누적 ${T.frames} 프레임`, x + w, fy + 8, {
      size: 13, color: C.faint, align: 'right', track: 1.4,
    });
  }

  onSelect(id, hit) {
    if (id.startsWith('cam:') && hit?.data?.i !== undefined) {
      this.main = hit.data.i;
      this._syncQuads();
      return true;
    }
    if (id === 'cam:synth') return !!this.onSynthetic?.();
    if (id === 'cam:synthauto') return !!this.synthAuto?.cycle();
    if (id === 'cam:rate') {
      const steps = [1 / 4, 1 / 8, 1 / 15];
      const i = steps.findIndex((s) => Math.abs(s - this.mc.rate) < 1e-6);
      this.mc.rate = steps[(i + 1) % steps.length];
      return true;
    }
    return false;
  }
}

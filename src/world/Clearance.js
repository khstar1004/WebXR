/**
 * What crouching opens up, solved from the building's own triangles.
 *
 * The baked nav mask (`pangyo.bays.json`) classifies a cell by the bounding box
 * of every mesh -- its own tool is explicit that this is the only reliable
 * signal at bake time, because the office's walls are single-sided planes with
 * no top face and raycasting down finds nothing. That looks like it must
 * over-block, and this module started as a replacement for it.
 *
 * Measured against the baked mask, the replacement opened 0 m2 and closed 44.
 * A triangle's XZ footprint is thin for an axis-aligned wall and fat for
 * anything diagonal or long, so per-triangle is not uniformly better. The baked
 * mask stays the answer for standing.
 *
 * What this is good for is the thing a single 2D mask cannot express at all:
 * height. Solving the same grid twice over two head heights finds 22 m2 of low
 * passage -- ducts, counters, service gaps -- that a standing body cannot use
 * and a crouched one can, which is what makes `Ctrl` a way through rather than
 * just a shorter camera. `main.js` uses it purely additively: crouching can
 * only ever open floor, never close it.
 */
/**
 * Only things that reach above this stop you.
 *
 * This is the solver's own call and it is measured, not taste: the office is
 * dense enough that blocking furniture at any height seals the corridors
 * between rooms, and walking through a desk is a smaller sin than a bay nobody
 * can reach. Rebuilding the mask with desks solid cut the walkable floor from
 * 509 m2 to 441 m2 and made the problem it was meant to fix worse.
 */
const TALL = 1.20;
// What the body needs above the floor, standing and crouched.
const HEAD_STAND = 1.70;
const HEAD_CROUCH = 1.12;
// Shoulder clearance kept from anything solid.
const BODY = 0.30;

export class Clearance {
  constructor(grid) {
    Object.assign(this, grid);
  }

  /**
   * @param {THREE.Object3D} root the site
   * @param {{x0:number,z0:number,nx:number,nz:number,cell:number}} nav grid to match
   * @param {{x:number,z:number}} spawn where the flood fill starts
   */
  static build(root, nav, spawn) {
    const { x0, z0, nx, nz, cell } = nav;
    // Per cell: how low the *underside* of the tallest thing here hangs.
    // A wall reaches the floor, so it stops both stances; a header at 1.4 m
    // stops a standing body and lets a crouched one through. Infinity means
    // nothing tall is here at all.
    const underside = new Float32Array(nx * nz).fill(Infinity);

    /** Record that something tall hangs down to `bottom` over this footprint. */
    const mark = (bottom, xa, xb, za, zb) => {
      let i0 = Math.floor((xa - x0) / cell);
      let i1 = Math.floor((xb - x0) / cell);
      let j0 = Math.floor((za - z0) / cell);
      let j1 = Math.floor((zb - z0) / cell);
      if (i1 < 0 || j1 < 0 || i0 >= nx || j0 >= nz) return;
      if (i0 < 0) i0 = 0;
      if (j0 < 0) j0 = 0;
      if (i1 >= nx) i1 = nx - 1;
      if (j1 >= nz) j1 = nz - 1;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * nx + i;
          if (bottom < underside[k]) underside[k] = bottom;
        }
      }
    };

    let triangles = 0;
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const g = o.geometry;
      const pos = g.attributes?.position;
      if (!pos) return;
      const p = pos.array;
      const idx = g.index ? g.index.array : null;
      const n = idx ? idx.length : pos.count;
      const e = o.matrixWorld.elements;
      const wx = new Float64Array(3);
      const wy = new Float64Array(3);
      const wz = new Float64Array(3);
      for (let t = 0; t + 2 < n; t += 3) {
        for (let v = 0; v < 3; v++) {
          const k = (idx ? idx[t + v] : t + v) * 3;
          const x = p[k];
          const y = p[k + 1];
          const z = p[k + 2];
          wx[v] = e[0] * x + e[4] * y + e[8] * z + e[12];
          wy[v] = e[1] * x + e[5] * y + e[9] * z + e[13];
          wz[v] = e[2] * x + e[6] * y + e[10] * z + e[14];
        }
        const ymin = Math.min(wy[0], wy[1], wy[2]);
        const ymax = Math.max(wy[0], wy[1], wy[2]);
        // Only tall things count, and only the part of them below head height.
        if (ymax <= TALL || ymin >= HEAD_STAND) continue;
        triangles++;
        mark(
          ymin,
          Math.min(wx[0], wx[1], wx[2]),
          Math.max(wx[0], wx[1], wx[2]),
          Math.min(wz[0], wz[1], wz[2]),
          Math.max(wz[0], wz[1], wz[2]),
        );
      }
    });

    const pad = Math.max(1, Math.round(BODY / cell));
    const blockedAt = (head) => {
      const b = new Uint8Array(nx * nz);
      for (let k = 0; k < b.length; k++) b[k] = underside[k] < head ? 1 : 0;
      return b;
    };
    const reach = (head) =>
      Clearance._reachable(
        Clearance._dilate(blockedAt(head), nx, nz, pad),
        nx, nz, x0, z0, cell, spawn,
      );

    return new Clearance({
      x0, z0, nx, nz, cell,
      stand: reach(HEAD_STAND),
      crouch: reach(HEAD_CROUCH),
      triangles,
    });
  }

  /** Grow blocked cells by `pad`, so you stop a shoulder short of a wall. */
  static _dilate(src, nx, nz, pad) {
    const out = new Uint8Array(src.length);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        if (!src[j * nx + i]) continue;
        const i0 = Math.max(0, i - pad);
        const i1 = Math.min(nx - 1, i + pad);
        const j0 = Math.max(0, j - pad);
        const j1 = Math.min(nz - 1, j + pad);
        for (let b = j0; b <= j1; b++) for (let a = i0; a <= i1; a++) out[b * nx + a] = 1;
      }
    }
    return out;
  }

  /** Flood fill the open cells from the spawn; anything sealed off stays out. */
  static _reachable(blocked, nx, nz, x0, z0, cell, spawn) {
    const ok = new Uint8Array(blocked.length);
    let si = Math.floor((spawn.x - x0) / cell);
    let sj = Math.floor((spawn.z - z0) / cell);
    si = Math.min(nx - 1, Math.max(0, si));
    sj = Math.min(nz - 1, Math.max(0, sj));
    // The spawn itself can land a few centimetres inside the dilated edge;
    // start from the nearest open cell rather than giving up on the building.
    let start = -1;
    for (let r = 0; r < 12 && start < 0; r++) {
      for (let dj = -r; dj <= r && start < 0; dj++) {
        for (let di = -r; di <= r && start < 0; di++) {
          const i = si + di;
          const j = sj + dj;
          if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
          if (!blocked[j * nx + i]) start = j * nx + i;
        }
      }
    }
    if (start < 0) return ok;

    const queue = new Int32Array(blocked.length);
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    ok[start] = 1;
    while (head < tail) {
      const k = queue[head++];
      const i = k % nx;
      const j = (k - i) / nx;
      if (i > 0 && !ok[k - 1] && !blocked[k - 1]) { ok[k - 1] = 1; queue[tail++] = k - 1; }
      if (i < nx - 1 && !ok[k + 1] && !blocked[k + 1]) { ok[k + 1] = 1; queue[tail++] = k + 1; }
      if (j > 0 && !ok[k - nx] && !blocked[k - nx]) { ok[k - nx] = 1; queue[tail++] = k - nx; }
      if (j < nz - 1 && !ok[k + nx] && !blocked[k + nx]) { ok[k + nx] = 1; queue[tail++] = k + nx; }
    }
    return ok;
  }

  /** @param {boolean} crouched use the lower height band */
  walkable(x, z, crouched = false) {
    const i = Math.floor((x - this.x0) / this.cell);
    const j = Math.floor((z - this.z0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return false;
    return (crouched ? this.crouch : this.stand)[j * this.nx + i] === 1;
  }

  /** Open floor area in square metres, per stance. */
  stats() {
    const area = (g) => {
      let n = 0;
      for (let k = 0; k < g.length; k++) n += g[k];
      return +(n * this.cell * this.cell).toFixed(0);
    };
    return { standM2: area(this.stand), crouchM2: area(this.crouch), triangles: this.triangles };
  }
}

/**
 * The measured ground of a terrain site, as numbers.
 *
 * No three.js in here on purpose: the same sampler runs in the browser under
 * the operator's feet and in Node under the smoke tests, and a ground height
 * that means one thing in the scene and another in the test is the kind of
 * bug that only shows up as a boot hovering a hand's width above a slope.
 *
 * The grid is the twin's own 513² field (see tools/bake-terrain.mjs): row-major,
 * z down the rows and x along the columns, Int16 centimetres. Sampling is
 * bilinear, so the surface the operator walks is the surface the renderer
 * draws -- the mesh is built from the same array by the same interpolation.
 */
export class Heightfield {
  /**
   * @param {{grid:number, bounds:{minX:number,maxX:number,minZ:number,maxZ:number}}} meta
   * @param {Int16Array} heightsCm
   * @param {Uint8Array} [surfaceBits] one bit per cell, 1 = road
   */
  constructor(meta, heightsCm, surfaceBits = null) {
    this.grid = meta.grid;
    this.bounds = meta.bounds;
    this.w = meta.bounds.maxX - meta.bounds.minX;
    this.d = meta.bounds.maxZ - meta.bounds.minZ;
    this.cell = this.w / (this.grid - 1);
    this.h = heightsCm;
    this.bits = surfaceBits;
  }

  /** Fetch a baked package (`terrain.json` and its two binaries). */
  static async fetch(url, fetchImpl = fetch) {
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    const meta = await (await fetchImpl(url)).json();
    const [hb, sb] = await Promise.all([
      fetchImpl(base + meta.heights.file).then((r) => r.arrayBuffer()),
      meta.surfaces ? fetchImpl(base + meta.surfaces.file).then((r) => r.arrayBuffer()) : null,
    ]);
    return { meta, field: new Heightfield(meta, new Int16Array(hb), sb ? new Uint8Array(sb) : null) };
  }

  inside(x, z) {
    const b = this.bounds;
    return x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
  }

  /** Grid-space coordinates (fractional column, row), clamped to the field. */
  _uv(x, z) {
    const g = this.grid - 1;
    const u = Math.min(g, Math.max(0, ((x - this.bounds.minX) / this.w) * g));
    const v = Math.min(g, Math.max(0, ((z - this.bounds.minZ) / this.d) * g));
    return [u, v];
  }

  /** Raw cell height in metres. */
  at(col, row) {
    const g = this.grid;
    col = col < 0 ? 0 : col >= g ? g - 1 : col;
    row = row < 0 ? 0 : row >= g ? g - 1 : row;
    return this.h[row * g + col] / 100;
  }

  /** Ground height under a world point, bilinear. */
  groundY(x, z) {
    const [u, v] = this._uv(x, z);
    const c0 = Math.floor(u);
    const r0 = Math.floor(v);
    const tu = u - c0;
    const tv = v - r0;
    const top = this.at(c0, r0) + (this.at(c0 + 1, r0) - this.at(c0, r0)) * tu;
    const bot = this.at(c0, r0 + 1) + (this.at(c0 + 1, r0 + 1) - this.at(c0, r0 + 1)) * tu;
    return top + (bot - top) * tv;
  }

  /** Slope in radians, from central differences one cell either side. */
  slope(x, z) {
    const s = this.cell;
    const dx = (this.groundY(x + s, z) - this.groundY(x - s, z)) / (2 * s);
    const dz = (this.groundY(x, z + s) - this.groundY(x, z - s)) / (2 * s);
    return Math.atan(Math.hypot(dx, dz));
  }

  /** Unit normal of the ground at a point, as [x, y, z]. */
  normal(x, z) {
    const s = this.cell;
    const dx = (this.groundY(x + s, z) - this.groundY(x - s, z)) / (2 * s);
    const dz = (this.groundY(x, z + s) - this.groundY(x, z - s)) / (2 * s);
    const len = Math.hypot(dx, 1, dz);
    return [-dx / len, 1 / len, -dz / len];
  }

  /** 'road' where the twin's surface mask says so, 'terrain' elsewhere. */
  surfaceAt(x, z) {
    if (!this.bits) return 'terrain';
    const [u, v] = this._uv(x, z);
    const i = Math.round(v) * this.grid + Math.round(u);
    return (this.bits[i >> 3] >> (i & 7)) & 1 ? 'road' : 'terrain';
  }

  /**
   * Flatten a disc of ground to one height, with a smooth shoulder outside it.
   *
   * A bay needs a level pad -- a bench standing on a 12° slope has one leg in
   * the air -- and a pad that simply floats over the hillside reads as a
   * mistake. Editing the field itself puts the pad *in* the ground: the mesh
   * follows, the walk mask follows, and a dropped shell rolls to rest on the
   * same surface the eye sees. The height chosen is the mean under the disc,
   * so cut and fill balance and the shoulder is as small as it can be.
   *
   * @returns {number} the pad height
   */
  flatten(x, z, radius, blend = radius * 0.8) {
    const g = this.grid;
    const [uc, vc] = this._uv(x, z);
    const rc = (radius + blend) / this.cell;
    let sum = 0;
    let n = 0;
    for (let r = Math.floor(vc - rc); r <= Math.ceil(vc + rc); r++) {
      for (let c = Math.floor(uc - rc); c <= Math.ceil(uc + rc); c++) {
        if (r < 0 || c < 0 || r >= g || c >= g) continue;
        if (Math.hypot(c - uc, r - vc) * this.cell <= radius) {
          sum += this.h[r * g + c];
          n++;
        }
      }
    }
    if (!n) return this.groundY(x, z);
    const pad = Math.round(sum / n);
    for (let r = Math.floor(vc - rc); r <= Math.ceil(vc + rc); r++) {
      for (let c = Math.floor(uc - rc); c <= Math.ceil(uc + rc); c++) {
        if (r < 0 || c < 0 || r >= g || c >= g) continue;
        const dist = Math.hypot(c - uc, r - vc) * this.cell;
        if (dist > radius + blend) continue;
        const i = r * g + c;
        if (dist <= radius) {
          this.h[i] = pad;
        } else {
          // smoothstep from the pad out to the untouched hillside
          const t = (dist - radius) / blend;
          const k = t * t * (3 - 2 * t);
          this.h[i] = Math.round(pad + (this.h[i] - pad) * k);
        }
      }
    }
    return pad / 100;
  }
}

/**
 * Where the operator may stand on a terrain site.
 *
 * A rectangle is no answer on a hillside: what stops a person is a slope too
 * steep to keep their feet on, a tree trunk, a tent, a rock -- so the mask is
 * solved from all of them at a hand's-width resolution and flood-filled from
 * the spawn, exactly the way the office mask was, so an island of level ground
 * behind a cliff does not count as somewhere you can be.
 */
export class WalkMask {
  /**
   * @param {Heightfield} field
   * @param {object} o
   * @param {number} [o.cell] metres per cell
   * @param {number} [o.maxSlope] radians; steeper is blocked
   * @param {Array<{x:number,z:number,r:number}>} [o.discs] round obstacles
   * @param {Array<{x:number,z:number,yaw:number,w:number,d:number}>} [o.rects] oriented boxes
   * @param {number} [o.body] body radius the obstacles are grown by
   * @param {{x:number,z:number}} [o.seed] flood-fill origin
   */
  constructor(field, { cell = 0.5, maxSlope = 0.62, discs = [], rects = [], body = 0.3, seed = null } = {}) {
    this.field = field;
    this.cell = cell;
    this.x0 = field.bounds.minX;
    this.z0 = field.bounds.minZ;
    this.nx = Math.ceil(field.w / cell) + 1;
    this.nz = Math.ceil(field.d / cell) + 1;
    const n = this.nx * this.nz;
    /** 1 open, 0 blocked */
    this.open = new Uint8Array(n);
    // inset from the edge of the measured ground: beyond it there is nothing
    const inset = 2.0;
    for (let j = 0; j < this.nz; j++) {
      for (let i = 0; i < this.nx; i++) {
        const x = this.x0 + i * cell;
        const z = this.z0 + j * cell;
        const edge =
          x < field.bounds.minX + inset || x > field.bounds.maxX - inset ||
          z < field.bounds.minZ + inset || z > field.bounds.maxZ - inset;
        this.open[j * this.nx + i] = !edge && field.slope(x, z) <= maxSlope ? 1 : 0;
      }
    }
    for (const d of discs) this.blockDisc(d.x, d.z, d.r + body);
    for (const r of rects) this.blockRect(r.x, r.z, r.yaw || 0, r.w + body * 2, r.d + body * 2);
    this.blocked = n - this.open.reduce((a, b) => a + b, 0);
    if (seed) this.floodFrom(seed.x, seed.z);
  }

  index(x, z) {
    const i = Math.round((x - this.x0) / this.cell);
    const j = Math.round((z - this.z0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return -1;
    return j * this.nx + i;
  }

  walkable(x, z) {
    const k = this.index(x, z);
    return k >= 0 && this.open[k] === 1;
  }

  blockDisc(x, z, r) {
    const rc = Math.ceil(r / this.cell);
    const ci = Math.round((x - this.x0) / this.cell);
    const cj = Math.round((z - this.z0) / this.cell);
    for (let j = cj - rc; j <= cj + rc; j++) {
      for (let i = ci - rc; i <= ci + rc; i++) {
        if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) continue;
        if (Math.hypot(i - ci, j - cj) * this.cell <= r) this.open[j * this.nx + i] = 0;
      }
    }
  }

  /** Clear a disc: a pad the site work put down over rough ground. */
  openDisc(x, z, r) {
    const rc = Math.ceil(r / this.cell);
    const ci = Math.round((x - this.x0) / this.cell);
    const cj = Math.round((z - this.z0) / this.cell);
    for (let j = cj - rc; j <= cj + rc; j++) {
      for (let i = ci - rc; i <= ci + rc; i++) {
        if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) continue;
        if (Math.hypot(i - ci, j - cj) * this.cell <= r) this.open[j * this.nx + i] = 1;
      }
    }
  }

  blockRect(x, z, yaw, w, d) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const R = Math.hypot(w, d) / 2;
    const rc = Math.ceil(R / this.cell);
    const ci = Math.round((x - this.x0) / this.cell);
    const cj = Math.round((z - this.z0) / this.cell);
    for (let j = cj - rc; j <= cj + rc; j++) {
      for (let i = ci - rc; i <= ci + rc; i++) {
        if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) continue;
        const dx = this.x0 + i * this.cell - x;
        const dz = this.z0 + j * this.cell - z;
        // into the box's own frame (yaw about +Y, same convention as three.js)
        const lx = dx * c - dz * s;
        const lz = dx * s + dz * c;
        if (Math.abs(lx) <= w / 2 && Math.abs(lz) <= d / 2) this.open[j * this.nx + i] = 0;
      }
    }
  }

  /** Keep only the open cells reachable from (x, z); everything else is blocked. */
  floodFrom(x, z) {
    const start = this.index(x, z);
    if (start < 0 || !this.open[start]) return 0;
    const seen = new Uint8Array(this.open.length);
    const stack = [start];
    seen[start] = 1;
    let count = 0;
    while (stack.length) {
      const k = stack.pop();
      count++;
      const i = k % this.nx;
      const j = (k - i) / this.nx;
      const nb = [k - 1, k + 1, k - this.nx, k + this.nx];
      if (i === 0) nb[0] = -1;
      if (i === this.nx - 1) nb[1] = -1;
      if (j === 0) nb[2] = -1;
      if (j === this.nz - 1) nb[3] = -1;
      for (const m of nb) {
        if (m < 0 || seen[m] || !this.open[m]) continue;
        seen[m] = 1;
        stack.push(m);
      }
    }
    for (let k = 0; k < this.open.length; k++) if (this.open[k] && !seen[k]) this.open[k] = 0;
    this.reachable = count;
    return count;
  }

  /** Fraction of the field that can be stood on. */
  get openFrac() {
    return this.open.reduce((a, b) => a + b, 0) / this.open.length;
  }
}

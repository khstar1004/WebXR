import * as THREE from 'three';

/**
 * Procedural surface detail.
 *
 * Everything in this hall was flat untinted colour, which is the single
 * loudest "this is CG" signal: real surfaces vary in roughness long before
 * they vary in colour. These maps are generated once into shared canvases and
 * reused across every material, so the whole upgrade costs a handful of
 * texture uploads and no extra draw calls.
 */

const cache = new Map();
const memo = (key, make) => {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
};

/* ------------------------------------------------------------------ */
/* noise                                                               */
/* ------------------------------------------------------------------ */

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tiling value-noise height field, returned as a grayscale ImageData. */
function fbm(size, octaves = 4, seed = 1, gain = 0.5) {
  const rnd = mulberry(seed);
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;

  for (let o = 0; o < octaves; o++) {
    const cells = 4 << o;
    const step = size / cells;
    // random lattice, wrapped so the texture tiles
    const grid = new Float32Array((cells + 1) * (cells + 1));
    for (let y = 0; y <= cells; y++) {
      for (let x = 0; x <= cells; x++) {
        grid[y * (cells + 1) + x] =
          x === cells || y === cells
            ? grid[(y % cells) * (cells + 1) + (x % cells)]
            : rnd();
      }
    }
    for (let y = 0; y < size; y++) {
      const gy = y / step;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < size; x++) {
        const gx = x / step;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const i00 = y0 * (cells + 1) + x0;
        const a = grid[i00] + (grid[i00 + 1] - grid[i00]) * sx;
        const i10 = i00 + (cells + 1);
        const b = grid[i10] + (grid[i10 + 1] - grid[i10]) * sx;
        out[y * size + x] += (a + (b - a) * sy) * amp;
      }
    }
    total += amp;
    amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function heightCanvas(size, field, tint = 255) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < field.length; i++) {
    const v = Math.max(0, Math.min(255, field[i] * tint));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/**
 * A roughness map multiplies the material's own roughness, so it has to sit
 * near 1.0. Centred on `base` with +/- range/2 of variation -- anything
 * centred on 0.5 would silently make every surface twice as glossy.
 */
function roughCanvas(size, field, base = 0.94, range = 0.26) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < field.length; i++) {
    const v = Math.max(0, Math.min(255, (base + (field[i] - 0.5) * range) * 255));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/** Sobel a height field into a tangent-space normal map. */
function normalFrom(field, size, strength = 2.2) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const img = g.createImageData(size, size);
  const at = (x, y) => field[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = (1 / len) * 0.5 * 255 + 127;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

function tex(canvas, repeat = 1, srgb = false) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ------------------------------------------------------------------ */
/* shared detail sets                                                  */
/* ------------------------------------------------------------------ */

/**
 * Add per-texel grain on top of a smooth field.
 *
 * Smooth fBm alone makes a nearly flat normal map: over 8 px per lattice cell
 * the slope between neighbours is a couple of percent, which encodes to a
 * ~6 degree tilt you cannot see. Surface *tooth* is high frequency by nature,
 * so the visible relief has to come from a per-texel term.
 */
function addGrain(field, size, amount, seed) {
  const rnd = mulberry(seed);
  for (let i = 0; i < field.length; i++) field[i] += (rnd() - 0.5) * amount;
  return field;
}

/** Fine surface tooth for painted / powder-coated parts. */
export function paintDetail() {
  return memo('paint', () => {
    const S = 256;
    const smooth = fbm(S, 5, 7, 0.55);
    // Painted metal is smooth: enough tooth to break a highlight, not sandpaper.
    const h = addGrain(Float32Array.from(smooth), S, 0.26, 907);
    return {
      normalMap: tex(normalFrom(h, S, 2.5), 3),
      roughnessMap: tex(roughCanvas(S, smooth, 0.92, 0.34), 3),
    };
  });
}

/** Brushed, faintly scratched metal: directional streaks, not blobs. */
export function metalDetail() {
  return memo('metal', () => {
    const S = 256;
    const rnd = mulberry(21);
    const h = new Float32Array(S * S);
    const broad = fbm(S, 3, 21, 0.5);

    // Base tooth everywhere, then scratches drawn as finite runs. Giving every
    // row a full-width constant makes corduroy, not machined metal.
    for (let i = 0; i < h.length; i++) h[i] = broad[i] * 0.4 + rnd() * 0.16;

    for (let n = 0; n < 260; n++) {
      const y = (rnd() * S) | 0;
      const len = 20 + rnd() * (S * 0.9);
      const x0 = rnd() * S;
      const depth = (rnd() - 0.5) * 0.5;
      const drift = (rnd() - 0.5) * 0.02;
      for (let i = 0; i < len; i++) {
        const x = ((x0 + i) | 0) % S;
        const yy = (y + ((i * drift) | 0) + S) % S;
        // taper the ends so scratches do not stop dead
        const fade = Math.min(1, Math.min(i, len - i) / 12);
        h[yy * S + x] += depth * fade;
      }
    }
    return {
      normalMap: tex(normalFrom(h, S, 2.6), 2),
      roughnessMap: tex(roughCanvas(S, h, 0.82, 0.5), 2),
    };
  });
}

/** Poured concrete: pitting, aggregate and a broad stain pattern. */
export function concreteDetail(repeat = 9) {
  return memo('concrete' + repeat, () => {
    const S = 512;
    const fine = fbm(S, 6, 3, 0.6);
    const broad = fbm(S, 2, 91, 0.5);
    const h = new Float32Array(S * S);
    for (let i = 0; i < h.length; i++) h[i] = fine[i] * 0.75 + broad[i] * 0.25;
    addGrain(h, S, 0.45, 1201);

    // roughness: damp patches and worn polish where traffic runs
    const rc = document.createElement('canvas');
    rc.width = rc.height = S;
    const rg = rc.getContext('2d');
    const img = rg.createImageData(S, S);
    for (let i = 0; i < h.length; i++) {
      const v = 232 + fine[i] * 38 - broad[i] * 62;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = Math.max(30, Math.min(255, v));
      img.data[i * 4 + 3] = 255;
    }
    rg.putImageData(img, 0, 0);

    return {
      normalMap: tex(normalFrom(h, S, 2.4), repeat),
      roughnessMap: tex(rc, repeat),
    };
  });
}

/** Corrugated wall panelling: a broad vertical rib plus surface grain. */
export function wallDetail() {
  return memo('wall', () => {
    const S = 256;
    const grain = fbm(S, 4, 55, 0.55);
    const h = new Float32Array(S * S);
    const rough = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const rib = Math.sin((x / S) * Math.PI * 2 * 8) * 0.5 + 0.5;
        rough[y * S + x] = rib * 0.55 + grain[y * S + x] * 0.45;
        h[y * S + x] = rough[y * S + x];
      }
    }
    addGrain(h, S, 0.22, 311);
    return {
      normalMap: tex(normalFrom(h, S, 3.2), 4),
      roughnessMap: tex(roughCanvas(S, rough, 0.95, 0.2), 4),
    };
  });
}

/** Rubber / fabric: matte with a coarse weave. */
export function fabricDetail() {
  return memo('fabric', () => {
    const S = 256;
    const f = fbm(S, 5, 41, 0.62);
    const h = addGrain(Float32Array.from(f), S, 0.7, 733);
    return {
      normalMap: tex(normalFrom(h, S, 3.4), 6),
      roughnessMap: tex(roughCanvas(S, f, 0.97, 0.14), 6),
    };
  });
}

/**
 * Knitted glove shell: a fine twill plus fibre tooth.
 *
 * The generic fabric set is tuned for crate straps and seat cushions a metre
 * away; a hand sits 40 cm from the eye and fills a third of the frame, so it
 * needs its own weave at a much tighter repeat or the knit reads as burlap.
 */
export function gloveDetail() {
  return memo('glove', () => {
    const S = 256;
    const f = fbm(S, 5, 91, 0.6);
    const h = Float32Array.from(f);
    // Two crossing rib families: a knit reads as diagonal, never as a grid.
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const a = Math.sin(((x + y) * Math.PI * 2 * 10) / S);
        const b = Math.sin(((x - y) * Math.PI * 2 * 10) / S);
        const i = y * S + x;
        h[i] = h[i] * 0.42 + (a * b * 0.5 + 0.5) * 0.58;
      }
    }
    addGrain(h, S, 0.5, 613);
    return {
      normalMap: tex(normalFrom(h, S, 2.6), 8),
      roughnessMap: tex(roughCanvas(S, f, 0.96, 0.16), 8),
    };
  });
}

/**
 * Moulded rubber grip: raised dots on a staggered lattice.
 *
 * This is the palm-side counterpart to the knit -- the reason a gloved hand
 * catches light differently front and back, which is most of what sells it as
 * a real object rather than a tinted mesh.
 */
export function gripDetail() {
  return memo('grip', () => {
    const S = 256;
    const cells = 16; // must divide S, or the dot lattice stops tiling
    const step = S / cells;
    const R = step * 0.34;
    const h = new Float32Array(S * S);
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        const cx = (c + 0.5) * step + (r % 2 ? step * 0.5 : 0);
        const cy = (r + 0.5) * step;
        for (let y = Math.ceil(cy - R); y <= cy + R; y++) {
          for (let x = Math.ceil(cx - R); x <= cx + R; x++) {
            const d = Math.hypot(x - cx, y - cy) / R;
            if (d >= 1) continue;
            const i = ((y + S) % S) * S + ((x + S) % S);
            const v = Math.cos(d * Math.PI * 0.5);
            if (v > h[i]) h[i] = v;
          }
        }
      }
    }
    addGrain(h, S, 0.14, 271);
    return {
      normalMap: tex(normalFrom(h, S, 3.4), 5),
      roughnessMap: tex(roughCanvas(S, h, 0.88, 0.34), 5),
    };
  });
}

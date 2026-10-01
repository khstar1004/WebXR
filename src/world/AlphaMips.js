/**
 * Mip levels for alpha-tested foliage that keep the leaves.
 *
 * A leaf card is cut by alpha (`alphaTest`), and its texture's mip levels
 * average that alpha down: a 512² card with 40 % of its texels over the cut
 * keeps far fewer over it a few levels down, so a crown 30 m off loses most
 * of its leaves -- in the picture and, because the label pass cuts with the
 * same texture, in the synthetic labels too. Rendering the 양평 stage in
 * Blender (no mip levels) found it: the WebXR batch had half the tree pixels
 * at 30-60 m (`npm run synth:compare`, bay06: 10.3k with mips, 22.0k without).
 *
 * The fix is Castaño's: build the chain by hand and scale each level's alpha
 * so that the share of texels past the cut is the full-size level's. The
 * colour is averaged weighted by alpha, so the transparent texels' colour
 * does not bleed into the leaf edge.
 *
 * `coverageMips` is pure (RGBA bytes in, levels out) and runs in Node;
 * `preserveAlphaCoverage` puts the levels on a three.js texture in the page.
 */

/** Share of texels whose alpha (scaled by `s`) is past the cut. */
function coverage(a, cut, s = 1) {
  let n = 0;
  for (let i = 3; i < a.length; i += 4) if (Math.min(255, a[i] * s) > cut) n++;
  return n / (a.length / 4);
}

/**
 * @param {Uint8ClampedArray|Uint8Array} rgba level 0, row-major
 * @param {number} w
 * @param {number} h
 * @param {number} cutoff the material's alphaTest, 0..1
 * @returns {{data: Uint8ClampedArray, width: number, height: number, scale: number}[]} level 0 first
 */
export function coverageMips(rgba, w, h, cutoff) {
  const cut = cutoff * 255;
  const target = coverage(rgba, cut);
  // Each level is averaged from the one above it before any scale (`rawA`),
  // so the scales do not compound down the chain.
  const rawA0 = new Float32Array(w * h);
  for (let i = 0; i < rawA0.length; i++) rawA0[i] = rgba[i * 4 + 3];
  const levels = [{ data: new Uint8ClampedArray(rgba), width: w, height: h, scale: 1, rawA: rawA0 }];
  let prev = levels[0];
  while (prev.width > 1 || prev.height > 1) {
    const W = Math.max(1, prev.width >> 1);
    const H = Math.max(1, prev.height >> 1);
    const src = prev.data;
    const out = new Uint8ClampedArray(W * H * 4);
    const raw = new Float32Array(W * H); // alpha before the scale, 0..255
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let n = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const sx = Math.min(prev.width - 1, x * 2 + dx);
            const sy = Math.min(prev.height - 1, y * 2 + dy);
            const i = (sy * prev.width + sx) * 4;
            const al = prev.rawA[sy * prev.width + sx];
            r += src[i] * al;
            g += src[i + 1] * al;
            b += src[i + 2] * al;
            a += al;
            n++;
          }
        }
        const o = (y * W + x) * 4;
        if (a > 0) {
          out[o] = r / a;
          out[o + 1] = g / a;
          out[o + 2] = b / a;
        }
        raw[y * W + x] = a / n;
      }
    }
    // The alpha scale that gives this level the full-size level's coverage.
    let lo = 0;
    let hi = 8;
    for (let k = 0; k < 16; k++) {
      const mid = (lo + hi) / 2;
      let n = 0;
      for (let i = 0; i < raw.length; i++) if (Math.min(255, raw[i] * mid) > cut) n++;
      if (n / raw.length < target) lo = mid;
      else hi = mid;
    }
    const s = (lo + hi) / 2;
    for (let i = 0; i < raw.length; i++) out[i * 4 + 3] = Math.min(255, raw[i] * s);
    prev = { data: out, width: W, height: H, scale: s, rawA: raw };
    levels.push(prev);
  }
  for (const l of levels) delete l.rawA;
  return levels;
}

/** Coverage of each level at the cut, for checking. */
export function levelCoverage(levels, cutoff) {
  return levels.map((l) => coverage(l.data, cutoff * 255));
}

/**
 * Give a three.js texture coverage-preserving mip levels (once). Needs a
 * 2D canvas; a texture without a drawable image is left as it is.
 */
export function preserveAlphaCoverage(texture, cutoff) {
  if (!texture || texture.userData?.coverageMips) return false;
  const img = texture.image;
  const w = img?.width;
  const h = img?.height;
  if (!w || !h) return false;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null;
  const ctx = canvas?.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0);
  const levels = coverageMips(ctx.getImageData(0, 0, w, h).data, w, h, cutoff);
  texture.mipmaps = levels.map((l) => new ImageData(l.data, l.width, l.height));
  texture.generateMipmaps = false;
  texture.userData.coverageMips = { cutoff, levels: levels.length, scales: levels.map((l) => Math.round(l.scale * 100) / 100) };
  texture.needsUpdate = true;
  return true;
}

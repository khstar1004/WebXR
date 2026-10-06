/**
 * Detection labels for a synthetic frame: where each moving object is in the
 * picture, as the box a perception model is trained on, and as a detector
 * would have reported it.
 *
 * The frame's semantic and instance masks say which pixels are whom. A
 * detection dataset also wants the box: the 2D rectangle, and the 3D cuboid
 * with its yaw that a monocular 3D detector regresses. The scene graph knows
 * every object's pose and extent exactly, so the boxes are projected through
 * the camera that drew the frame -- the way a simulator makes detection
 * ground truth -- not inferred back from pixels. This is the twin's
 * `app/detection-projection.ts`.
 *
 * Ported, not reinvented: the cuboid corners and edge order, near-plane
 * clipping in clip space (before the divide, where it is linear), the hidden
 * far-corner edges, the front face and its winding, the hull clamped to the
 * frame with the share left on screen; the detector -- score from the square
 * root of projected area (full at 2 % of the frame), visibility, truncation
 * (0.45 + 0.55 on-screen) and the feed's link (0.62 + 0.38 q), dropped under
 * 0.06 % of the frame or 12 % visible, and one seeded wobble for the whole
 * box that grows as the score falls (FNV-1a id seed + frame index, so a frame
 * reproduces exactly).
 *
 * This app's: visibility is measured, not supplied. The frame's own instance
 * mask gives the pixels of each object that reached the sensor; divided by
 * what that object's cuboid would fill unoccluded (`CLASS_FILL`, measured on
 * unoccluded actors in a real render) it is the visible fraction. The mask
 * also gives the tight box of what is seen, so a frame carries both the amodal
 * box (the whole object, projected) and the modal box (the visible part), and
 * the ground truth is kept apart from the detector's report.
 *
 * Pure: no three.js, no DOM.
 */

const CORNER_SIGNS = [
  [-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1],
  [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1],
];
export const BOX_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
/**
 * The face read as the front. The twin's imported models face -Z ([0, 1, 5, 4]);
 * this app's actors walk along their own +Z (yaw = atan2(vx, vz)), so theirs
 * is the +Z face, wound the same way seen from outside.
 */
export const BOX_FRONT_FACE = [3, 2, 6, 7];
export const NEAR_CLIP_W = 1e-4;
export const MIN_DETECTION_AREA = 0.0006;
export const CONFIDENT_DETECTION_AREA = 0.02;
export const MIN_DETECTION_VISIBILITY = 0.12;
/**
 * The share of its own projected cuboid (limbs at rest) an unoccluded object
 * of each class fills, measured on the field's actors in a real render,
 * head-on at 6 and 9 m: person 0.524 / 0.527, quadruped 0.549 / 0.557,
 * vehicle 0.652 / 0.661. Visibility is the visible pixels over this.
 */
export const CLASS_FILL = { person: 0.52, quadruped: 0.55, vehicle: 0.65 };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function idSeed(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic dither in [-1, 1], the twin's own (`sensor-telemetry.ts` sensorNoise). */
export function sensorNoise(seed) {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

/** The eight corners of a box yawed about +Y (three.js `rotation.y`), bottom face first. */
export function boxCorners(box) {
  const hx = Math.abs(box.size.x) / 2;
  const hy = Math.abs(box.size.y) / 2;
  const hz = Math.abs(box.size.z) / 2;
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  return CORNER_SIGNS.map(([sx, sy, sz]) => {
    const lx = sx * hx;
    const lz = sz * hz;
    return { x: box.center.x + lx * c + lz * s, y: box.center.y + sy * hy, z: box.center.z - lx * s + lz * c };
  });
}

/** World point through a column-major view-projection (three.js `elements`). */
export function projectToClip(m, p) {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
    w: m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15],
  };
}
export const clipToImage = (c) => ({ x: (c.x / c.w) * 0.5 + 0.5, y: 0.5 - (c.y / c.w) * 0.5 });

function clipEdge(a, b) {
  const aIn = a.w > NEAR_CLIP_W;
  const bIn = b.w > NEAR_CLIP_W;
  if (!aIn && !bIn) return null;
  if (aIn && bIn) return [a, b];
  const inside = aIn ? a : b;
  const outside = aIn ? b : a;
  const t = clamp((inside.w - NEAR_CLIP_W) / (inside.w - outside.w), 0, 1);
  const x = { x: inside.x + (outside.x - inside.x) * t, y: inside.y + (outside.y - inside.y) * t, z: inside.z + (outside.z - inside.z) * t, w: inside.w + (outside.w - inside.w) * t };
  return aIn ? [inside, x] : [x, inside];
}

const clampRect = (r) => {
  const x = clamp(r.x, 0, 1);
  const y = clamp(r.y, 0, 1);
  return { x, y, width: clamp(r.x + r.width, 0, 1) - x, height: clamp(r.y + r.height, 0, 1) - y };
};

/** A world box in one camera's frame (normalised image space), or null when all of it is behind. */
export function projectBox(world, viewProjection) {
  const clip = boxCorners(world).map((p) => projectToClip(viewProjection, p));
  if (clip.every((p) => !(p.w > NEAR_CLIP_W))) return null;
  const corners = clip.map((p) => (p.w > NEAR_CLIP_W ? clipToImage(p) : null));
  let far = -1;
  let farW = -Infinity;
  let behind = false;
  clip.forEach((p, i) => {
    if (!(p.w > NEAR_CLIP_W)) behind = true;
    else if (p.w > farW) {
      farW = p.w;
      far = i;
    }
  });
  const edges = [];
  const pts = [];
  let nearClipped = false;
  for (const [a, b] of BOX_EDGES) {
    const e = clipEdge(clip[a], clip[b]);
    if (!e) {
      nearClipped = true;
      continue;
    }
    if (!(clip[a].w > NEAR_CLIP_W) || !(clip[b].w > NEAR_CLIP_W)) nearClipped = true;
    const from = clipToImage(e[0]);
    const to = clipToImage(e[1]);
    edges.push({ from, to, hidden: !behind && (a === far || b === far) });
    pts.push(from, to);
  }
  if (!pts.length) return null;
  const front = BOX_FRONT_FACE.every((i) => corners[i]) ? BOX_FRONT_FACE.map((i) => corners[i]) : [];
  let area2 = 0;
  for (let i = 0; i < front.length; i++) area2 += front[i].x * front[(i + 1) % front.length].y - front[(i + 1) % front.length].x * front[i].y;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const rawBox = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  const box = clampRect(rawBox);
  const rawArea = Math.max(0, rawBox.width) * Math.max(0, rawBox.height);
  const area = Math.max(0, box.width) * Math.max(0, box.height);
  return {
    corners,
    edges,
    frontFace: front,
    frontFaceVisible: front.length === 4 && area2 < 0,
    box,
    rawBox,
    onScreenRatio: rawArea > 0 ? clamp(area / rawArea, 0, 1) : 0,
    frameArea: area,
    truncated: nearClipped || area < rawArea - 1e-9,
  };
}

/** The twin's detector score, 0..1. */
export function detectionQuality({ frameArea, visibility, onScreenRatio, linkQuality }) {
  const areaTerm = clamp(Math.sqrt(Math.max(0, frameArea) / CONFIDENT_DETECTION_AREA), 0, 1);
  const trunc = 0.45 + clamp(onScreenRatio, 0, 1) * 0.55;
  const link = 0.62 + (clamp(linkQuality, 0, 100) / 100) * 0.38;
  return clamp(areaTerm * clamp(visibility, 0, 1) * trunc * link, 0, 1);
}

/** One wobble for the whole box, larger as the score falls. */
export function jitterBox(geom, seed, quality) {
  const amp = (1 - clamp(quality, 0, 1)) * 0.055;
  if (amp <= 0) return { box: geom.box, dx: 0, dy: 0 };
  const dx = sensorNoise(seed * 2 + 1) * amp * Math.max(geom.rawBox.width, 0.02);
  const dy = sensorNoise(seed * 2 + 2) * amp * Math.max(geom.rawBox.height, 0.02);
  return { box: clampRect({ ...geom.rawBox, x: geom.rawBox.x + dx, y: geom.rawBox.y + dy }), dx, dy };
}

/**
 * Per-instance pixel counts and tight boxes from an instance mask (top-down
 * rows), for the ids asked about.
 * @param {Uint16Array} inst
 * @param {Set<number>} ids
 */
export function maskStats(inst, width, height, ids) {
  const out = new Map();
  for (const id of ids) out.set(id, { px: 0, x0: Infinity, y0: Infinity, x1: -1, y1: -1 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = out.get(inst[y * width + x]);
      if (!s) continue;
      s.px++;
      if (x < s.x0) s.x0 = x;
      if (x > s.x1) s.x1 = x;
      if (y < s.y0) s.y0 = y;
      if (y > s.y1) s.y1 = y;
    }
  }
  return out;
}

const r1 = (v) => Math.round(v * 10) / 10;
const pxRect = (r, w, h) => [r1(r.x * w), r1(r.y * h), r1(r.width * w), r1(r.height * h)];

/**
 * Every object's labels for one frame: the projected cuboid and its boxes
 * (ground truth), what the mask saw of it, and the detector's report.
 * @param {Array<{id:string, kind:string, cls:number, instance:number, box:{center:{x,y,z}, size:{x,y,z}, yaw:number}}>} objects
 * @param {{viewProjection:number[], width:number, height:number, inst:Uint16Array, linkQuality:number, frameIndex:number}} frame
 */
export function frameDetections(objects, frame) {
  const { width: W, height: H } = frame;
  const stats = maskStats(frame.inst, W, H, new Set(objects.map((o) => o.instance)));
  const out = [];
  for (const o of objects) {
    const g = projectBox(o.box, frame.viewProjection);
    if (!g || g.frameArea <= 0) continue;
    const s = stats.get(o.instance);
    const visiblePx = s?.px ?? 0;
    const expectedPx = g.frameArea * W * H * (CLASS_FILL[o.kind] ?? 0.5);
    const visibility = expectedPx > 0 ? clamp(visiblePx / expectedPx, 0, 1) : 0;
    const quality = detectionQuality({ frameArea: g.frameArea, visibility, onScreenRatio: g.onScreenRatio, linkQuality: frame.linkQuality });
    const fires = visibility >= MIN_DETECTION_VISIBILITY && g.frameArea >= MIN_DETECTION_AREA;
    const j = fires ? jitterBox(g, (idSeed(o.id) + Math.floor(frame.frameIndex)) | 0, quality) : null;
    out.push({
      id: o.id,
      kind: o.kind,
      class_id: o.cls,
      instance: o.instance,
      cuboid: { center: [o.box.center.x, o.box.center.y, o.box.center.z].map((v) => Math.round(v * 1000) / 1000), size: [o.box.size.x, o.box.size.y, o.box.size.z].map((v) => Math.round(v * 1000) / 1000), yaw: Math.round(o.box.yaw * 10000) / 10000 },
      corners_px: g.corners.map((c) => (c ? [r1(c.x * W), r1(c.y * H)] : null)),
      front_face_visible: g.frontFaceVisible,
      amodal_box_px: pxRect(g.box, W, H),
      truncated: g.truncated,
      on_screen: Math.round(g.onScreenRatio * 1000) / 1000,
      visible_px: visiblePx,
      modal_box_px: visiblePx ? [s.x0, s.y0, s.x1 - s.x0 + 1, s.y1 - s.y0 + 1] : null,
      visibility: Math.round(visibility * 1000) / 1000,
      detector: fires ? { score: Math.round(quality * 1000) / 1000, box_px: pxRect(j.box, W, H) } : null,
    });
  }
  return out;
}

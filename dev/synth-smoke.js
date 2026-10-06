/**
 * Smoke test for synthetic perception frames on the 양평 field: the depth is
 * the distance to the measured ground, the labels name what the scene graph
 * says is there, and a tree's instance id is its row in the twin's scatter.
 *
 *   npm run test:synth
 *   SMOKE_QUERY="site=yangpyeong&real=0&veg=1" node dev/page-smoke.mjs dev/synth-smoke.js
 *
 * Vegetation on (the instance check needs trees), so this one is slow on
 * software GL; it takes three small captures, not a circuit.
 */
import * as THREE from 'three';

const TAG = '[smoke]';

export async function run() {
  const A = window.AAF;
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push(ok);
    const line = `${TAG} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`;
    // Both through console.log: console.error is wrapped below to catch
    // shader errors, and a FAIL line lost there is a failure nobody can read.
    console.log(line);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => {
    const s = a.map(String).join(' ');
    if (/Shader Error|THREE\.WebGLProgram|WebGL:/.test(s)) errors.push(s.slice(0, 200));
    origErr.apply(console, a);
  };

  const T = A.terrain;
  const S = A.synthetic;
  check('the synthetic capture is up on the field', !!T && !!S);
  if (!S) {
    console.log(`${TAG} done: ${results.filter(Boolean).length}/${results.length} passed`);
    return;
  }
  document.getElementById('btn-desktop')?.click();
  await sleep(300);

  // The artist's tree objects the scatter lacked are drawn and walked round.
  const trunks = T.meta.props.trunks || [];
  check("the twin's own trees fill the scatter's gaps", T.spec.vegetation?.authoredTrees === 13, `${T.spec.vegetation?.authoredTrees} drawn of ${trunks.length}`);
  check('every authored trunk and the range marker block the walk', trunks.every((t) => !T.walkable(t.x, t.z)) && !T.walkable(T.meta.props.marker.x, T.meta.props.marker.z));

  // Stand at bay 02 in the camp, looking down the tent lane: ground, road,
  // trees and tents in one view, and the bay's bench in front.
  const st = A.factory.stations[1];
  const sp = st.standPoint;
  const p = st.position;
  const dx = sp.x - p.x;
  const dz = sp.z - p.z;
  const len = Math.hypot(dx, dz) || 1;
  A.desktop.teleport(sp.x + (dx / len) * 0.6, sp.z + (dz / len) * 0.6, p.x, p.z);
  A.desktop.pitch = -0.12;
  await sleep(1500);
  A.engine.renderFrame?.();

  const W = 320;
  const H = 200;
  const s1 = S.capture({ width: W, height: H });
  const L = S.last;
  const m = s1.meta;
  check('a sample carries all four channels at the asked size', L.depth.length === W * H && L.cls.length === W * H && L.inst.length === W * H && !!s1.rgb_png && s1.depth_cm_u16_b64.length > 0, `${W}x${H}`);
  check('the meta says how to read it', m.frame === 'mapled' && m.camera.fx > 0 && m.camera.position.length === 3 && m.camera.quaternion.length === 4 && m.semantic.classes.length >= 13);
  check('no shader errors in any pass', errors.length === 0, errors[0] || '');

  const hist = m.semantic.histogram;
  check('the ground is labelled', hist.terrain + hist.road + hist.mud > W * H * 0.15, `terrain ${hist.terrain} road ${hist.road} mud ${hist.mud}`);
  check("the twin's trees are labelled", hist.tree > 50, `tree ${hist.tree} px`);
  check('so are the station equipment and the sky', hist.equipment > 0 && hist.void > 0, `equipment ${hist.equipment} void ${hist.void}`);

  // Depth against the ground itself: march the ray through the bottom-centre
  // pixel to the heightfield and compare the view depth.
  const cam = new THREE.PerspectiveCamera(A.engine.camera.fov, W / H, 0.05, 520);
  cam.position.fromArray(m.camera.position);
  cam.quaternion.fromArray(m.camera.quaternion);
  cam.updateMatrixWorld(true);
  let worst = 0;
  let tested = 0;
  // Ground pixels across the lower two thirds -- the bay's own pad is
  // equipment, so take whatever is labelled ground, a few per row band.
  const probes = [];
  for (let py = Math.floor(H * 0.35); py < H && probes.length < 8; py += 14) {
    for (let px = 8; px < W; px += 37) {
      const c = L.cls[py * W + px];
      if (c === 1 || c === 2 || c === 13) {
        probes.push([px + 0.5, py + 0.5]);
        break;
      }
    }
  }
  for (const [px, py] of probes) {
    const i = Math.floor(py) * W + Math.floor(px);
    const ndc = new THREE.Vector3((px / W) * 2 - 1, -((py / H) * 2 - 1), 0.5).unproject(cam).sub(cam.position).normalize();
    let t = 0.1;
    while (t < 300) {
      const q = cam.position.clone().addScaledVector(ndc, t);
      if (q.y <= T.groundY(q.x, q.z)) break;
      t += 0.01;
    }
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const viewDepth = t * ndc.dot(fwd);
    worst = Math.max(worst, Math.abs(L.depth[i] / 100 - viewDepth) / viewDepth);
    tested++;
  }
  check('depth on the ground matches the heightfield', tested > 0 && worst < 0.03, `${tested} rays, worst ${(worst * 100).toFixed(2)}%`);
  {
    // Road or not, at the point every ground pixel sees: the twin's own rule
    // (the nearest grid node's road bit), not the mesh's every-second-node
    // blur. From the UAV over the patrol road, where there is road to judge.
    const [rx, rz] = T.meta.routes[0].points[60];
    A.desktop.teleport(rx, rz, rx + 1, rz);
    await sleep(150);
    const u = S.capture({ width: 320, height: 200, rig: 'uav' });
    const UW = 320;
    const UH = 200;
    const um = u.meta.camera;
    const ucam = new THREE.PerspectiveCamera((2 * Math.atan(UH / 2 / um.fy) * 180) / Math.PI, UW / UH, 0.05, 520);
    ucam.position.fromArray(um.position);
    ucam.quaternion.fromArray(um.quaternion);
    ucam.updateMatrixWorld(true);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(ucam.quaternion);
    const { cls, depth } = S.last;
    let n = 0;
    let ok = 0;
    let roadPx = 0;
    for (let py = 0; py < UH; py++) {
      for (let px = 0; px < UW; px++) {
        const i = py * UW + px;
        const c = cls[i];
        if ((c !== 1 && c !== 2) || !depth[i]) continue;
        const ray = new THREE.Vector3(((px + 0.5) / UW) * 2 - 1, -(((py + 0.5) / UH) * 2 - 1), 0.5).unproject(ucam).sub(ucam.position).normalize();
        const q = ucam.position.clone().addScaledVector(ray, depth[i] / 100 / ray.dot(fwd));
        const road = T.field.surfaceAt(q.x, q.z) === 'road';
        n++;
        if (road === (c === 2)) ok++;
        if (c === 2) roadPx++;
      }
    }
    check("ground pixels are road exactly where the twin's road is", n > 10000 && roadPx > 1000 && ok / n > 0.995, `${((100 * ok) / n).toFixed(2)} % of ${n} ground px (${roadPx} road)`);
  }
  check('depth range is metric and plausible', m.depth.min_m > 0.05 && m.depth.max_m > 15 && m.depth.max_m < 520, `${m.depth.min_m}..${m.depth.max_m} m`);

  // The most visible tree: its pixels' centroid must sit where its scatter
  // row projects.
  const counts = new Map();
  for (let i = 0; i < W * H; i++) if (L.cls[i] === 3) counts.set(L.inst[i], (counts.get(L.inst[i]) || 0) + 1);
  const [treeId] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || [0];
  const block = m.instance.scatter.find((b) => treeId >= b.base && treeId < b.base + b.count);
  let projErr = Infinity;
  if (block) {
    const row = treeId - block.base;
    const inst = T._instancers.find((x) => x.id === block.model);
    const [tx, tz, th] = inst.list[row];
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let i = 0; i < W * H; i++) {
      if (L.inst[i] === treeId) {
        sx += i % W;
        sy += Math.floor(i / W);
        n++;
      }
    }
    const pr = new THREE.Vector3(tx, T.groundY(tx, tz) + (th || 6) * 0.5, tz).project(cam);
    const ux = (pr.x + 1) * 0.5 * W;
    const uy = (1 - pr.y) * 0.5 * H;
    projErr = Math.hypot(ux - sx / n, uy - sy / n) / W;
      check('the instance points back to its terrain.json row', /^(rows|trunks):/.test(block.source[row] || ''), block.source[row]);
  check("a tree's instance id is its row in the twin's scatter", projErr < 0.12, `${block.model}#${row} · ${n} px · centroid off by ${(projErr * 100).toFixed(1)}% of width`);
  } else check("a tree's instance id is its row in the twin's scatter", false, `id ${treeId} in no scatter block`);

  // The labels follow the picture's leaves: drop them and the tree pixels go.
  const leafWas = T._leafOn.value;
  T._leafOn.value = 0;
  const bare = S.capture({ width: W, height: H }).meta.semantic.histogram.tree;
  T._leafOn.value = leafWas;
  const full = S.capture({ width: W, height: H }).meta.semantic.histogram.tree;
  check('labels and depth keep the leaves the picture keeps, and drop the ones it drops', bare < full * 0.6, `tree px ${full} in leaf -> ${bare} bare`);

  // Step half a metre and look again: the same tree keeps its id.
  A.desktop.teleport(sp.x + (dx / len) * 1.1, sp.z + (dz / len) * 1.1, p.x, p.z);
  await sleep(600);
  S.capture({ width: W, height: H });
  const again = S.last.inst.some((v, i) => v === treeId && S.last.cls[i] === 3);
  check('instance ids are stable from frame to frame', again, `id ${treeId}`);

  // Something to pick up: bay 02's casualty-evacuation kit, from the bench.
  A.desktop.teleport(sp.x, sp.z, p.x, p.z);
  A.desktop.pitch = -0.7;
  await sleep(600);
  const s3 = S.capture({ width: W, height: H });
  check('task objects are labelled with their own instances', s3.meta.semantic.histogram.task_object > 20 && s3.meta.instance.objects.some((o) => o.cls === 8), `task_object ${s3.meta.semantic.histogram.task_object} px`);
  const rgb = s3.rgb_png?.length || 0;
  check('the RGB channel is a picture, not a blank', rgb > 20000, `${(rgb / 1024).toFixed(0)} KB png`);
  // The camera panel's button goes through the same path as Z, and the
  // episode stream is told about the sample.
  const panel = A.panels?.cameraPanel;
  const realDownload = S.download.bind(S);
  let downloaded = null;
  S.download = (o) => (downloaded = S.capture({ width: 160, height: 100, ...o }).meta);
  const pressed = panel?.onSelect?.('cam:synth');
  S.download = realDownload;
  check('the camera panel saves a synthetic frame', !!pressed && !!downloaded?.id, downloaded?.id || 'no panel/button');
  // Automatic capture during an episode, from the quadruped's body camera.
  S.every = 0.4;
  S.rig = 'quadruped';
  S.size = [160, 100];
  S.buffer.length = 0;
  A.logger.start('synth_probe', 'synthetic probe');
  // Sampling follows the episode clock, not the wall: drive it in fixed steps
  // (software GL with trees is a few frames a second, and the loop clamps dt).
  for (let i = 0; i < 20; i++) {
    A.logger.update(0.1);
    S.update(0.1, A.logger);
  }
  await sleep(50);
  const ep = A.logger.stop('aborted');
  S.every = 0;
  const auto = S.buffer;
  check('samples are taken while the episode records', auto.length >= 3 && auto.every((x) => x.meta.episode === ep.id), `${auto.length} samples`);
  const hOver = auto.map((x) => x.meta.camera.position[1] - T.groundY(x.meta.camera.position[0], x.meta.camera.position[2]));
  check("the quadruped rig rides at the platform's height", hOver.every((h) => Math.abs(h - 0.55) < 0.02) && auto.every((x) => x.meta.rig === 'quadruped'), hOver.map((h) => h.toFixed(2)).join(' '));
  const ts = auto.map((x) => x.meta.ts);
  check('sample timestamps are on the episode clock', ts.every((t, i) => t > 0 && t <= ep.duration + 1e-6 && (i === 0 || t > ts[i - 1])), ts.join(' '));
  const evs = ep.events.filter((e) => e.e === 'synthetic_frame');
  check('every sample is an event in the episode stream', evs.length === auto.length && evs.every((e, i) => e.d.id === auto[i].meta.id));
  const lines = S.exportJSONL().split('\n').map((l) => JSON.parse(l));
  check('the set exports as JSONL: a header, then one sample a line', lines[0].t === 'synthetic_set' && lines.length === auto.length + 1 && lines.slice(1).every((l) => l.t === 'synthetic' && l.class_u8_b64), `${lines.length} lines`);
  S.buffer.length = 0;
  // A moving actor in view is labelled as itself, and reads warm.
  {
    const q = A.actors.actors.find((a) => a.kind === 'quadruped');
    A.desktop.teleport(q.x + Math.sin(q.yaw) * 4, q.z + Math.cos(q.yaw) * 4, q.x, q.z);
    A.desktop.pitch = -0.3;
    await sleep(200);
    const qs = S.capture({ width: W, height: H });
    const qh = qs.meta.semantic.histogram.quadruped_robot || 0;
    const qt = qs.meta.thermal.mean_c_by_class;
    check('the patrol robot is labelled with its own class and instance', qh > 30 && qs.meta.instance.objects.some((o) => o.label === 'PATROL-Q1' && o.cls === 18), `${qh} px`);
    check('...and is warmer than the ground in LWIR', qt.quadruped_robot > (qt.terrain ?? qt.road ?? qt.snow), JSON.stringify({ robot: qt.quadruped_robot, ground: qt.terrain ?? qt.road }));
  }

  // Detection labels: each kind of actor, 6 m off and facing the camera.
  {
    const fills = {};
    let good = 0;
    let n = 0;
    let first = null;
    for (const kind of ['quadruped', 'person', 'vehicle']) {
      // Any of that kind with a clear line: a soldier among the camp tents is
      // rightly invisible, and says nothing about the box.
      let a = null;
      let det = null;
      for (const cand of A.actors.actors.filter((x) => x.kind === kind)) {
        const d = kind === 'vehicle' ? 11 : 6;
        A.desktop.teleport(cand.x + Math.sin(cand.yaw) * d, cand.z + Math.cos(cand.yaw) * d, cand.x, cand.z);
        A.desktop.pitch = -0.15;
        await sleep(150);
        const sm = S.capture({ width: W, height: H });
        det = sm.meta.detections?.objects.find((o) => o.id === cand.id);
        a = cand;
        if (det?.visible_px > 0) break;
      }
      n++;
      if (!det) continue;
      first ??= det;
      const [, , w, h] = det.amodal_box_px;
      fills[kind] = Math.round((det.visible_px / Math.max(1, w * h)) * 1000) / 1000;
      const [mx, my, mw, mh] = det.modal_box_px || [0, 0, 0, 0];
      const [ax, ay, aw, ah] = det.amodal_box_px;
      const inside = mx >= ax - 3 && my >= ay - 3 && mx + mw <= ax + aw + 3 && my + mh <= ay + ah + 3;
      const centre = Math.hypot(det.cuboid.center[0] - a.x, det.cuboid.center[2] - a.z) < 1.5;
      if (inside && centre && det.detector && det.front_face_visible && !det.truncated) good++;
    }
    check('each actor in view gets a cuboid, an amodal box that holds what the mask saw, and a detection', good === n, `${good}/${n} · ${JSON.stringify(fills)}`);
    check('...with the camera geometry spelled out', !!first && first.corners_px.length === 8 && first.cuboid.size.every((v) => v > 0.2), JSON.stringify(first?.cuboid));
  }

  // The app's drawing on the world stays out of the training frames.
  {
    T.setLayer('mob:UGV');
    await sleep(300);
    const ov = S._overlays();
    const tintOn = T._layerUniforms.uLayerK.value;
    const ring = A.engine.scene.getObjectByName('keepout_zones');
    S.capture({ width: 160, height: 100 });
    check('analysis overlays, routes and keep-out rings are left out of RGB and labels, and come back after', ov.includes(T._layerGroup) && (!ring || ov.includes(ring)) && tintOn === 1 && T._layerUniforms.uLayerK.value === 1 && T._layerGroup.visible && (!ring || ring.visible), `${ov.length} overlays`);
    T.setLayer(null);
  }

  // More rigs, and the sensor-noised depth beside the clean one.
  const uav = S.capture({ width: 160, height: 100, rig: 'uav' });
  const up = uav.meta.camera.position;
  check('the UAV rig looks straight down from 25 m', Math.abs(up[1] - T.groundY(up[0], up[2]) - 25) < 0.05 && uav.meta.semantic.histogram.void < 160 * 100 * 0.05, `${(up[1] - T.groundY(up[0], up[2])).toFixed(2)} m · void ${uav.meta.semantic.histogram.void} px`);
  check('from the air the ground and the wood fill the frame', uav.meta.semantic.histogram.terrain + uav.meta.semantic.histogram.road + uav.meta.semantic.histogram.tree > 160 * 100 * 0.6);
  const wrist = S.capture({ width: 160, height: 100, rig: 'wrist_right' });
  check('a wrist rig gives a view or declines without one', wrist === null || wrist.meta.depth.valid_px > 0, wrist ? 'view' : 'no tracked hand');
  const n0 = S.capture({ width: 160, height: 100 });
  const th = n0.meta.thermal;
  const thC = [...S.last.thermal].filter((v) => v).map((v) => v / 100 - 273.15);
  check('a sample carries an LWIR channel with the sky colder than the ground', !!n0.thermal_ck_u16_b64 && !!n0.thermal_preview_png && thC.length === 160 * 100 && th.mean_c_by_class.void < th.mean_c_by_class.terrain, JSON.stringify(th.mean_c_by_class));
  const near = [...S.last.depth].filter((v) => v && v < 1000).length;
  check('the noisy depth keeps only what a stereo sensor returns', n0.meta.depth_noisy.valid_px > 0 && n0.meta.depth_noisy.valid_px <= near && !!n0.depth_noisy_cm_u16_b64, `${n0.meta.depth_noisy.valid_px} of ${near} in-range px`);
  {
    const maps = new Set();
    let leaves = 0;
    A.engine.scene.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [o.material].flat()) {
        if (!m?.userData?.leaf || !m.map?.image) continue;
        leaves++;
        maps.add(m.map);
      }
    });
    const kept = [...maps].filter((t) => t.userData.coverageMips && t.mipmaps?.length > 1 && !t.generateMipmaps);
    check('leaf textures carry mip levels that keep their leaves at a distance', maps.size > 0 && kept.length === maps.size, `${kept.length}/${maps.size} textures on ${leaves} leaf materials`);
  }

  // A long jump, then two captures in a row: the first must already draw the
  // wood around the new spot (it once had it in the labels and not the RGB).
  {
    const px = async (s) => {
      const img = await createImageBitmap(await (await fetch(s.rgb_png)).blob());
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0);
      return c.getImageData(0, 0, img.width, img.height).data;
    };
    A.desktop.teleport(558, -41.25, 560, -30);
    await sleep(150);
    S.capture({ width: 80, height: 50 });
    // The batch's rnd008 view: a broadleaf 2 m ahead and a rock at 4 m.
    A.desktop.teleport(395.022, -73.909, 393.62, -64.26);
    A.desktop.pitch = -0.22;
    await sleep(120);
    const a = S.capture({ width: 160, height: 100 });
    const b = S.capture({ width: 160, height: 100 });
    const [pa, pb] = await Promise.all([px(a), px(b)]);
    let diff = 0;
    for (let i = 0; i < pa.length; i += 4) diff += Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]);
    const mean = diff / (pa.length / 4) / 3;
    check('right after a jump the RGB already has the wood the labels have', a.meta.semantic.histogram.tree > 1000 && a.meta.semantic.histogram.rock > 500 && mean < 2, `tree ${a.meta.semantic.histogram.tree} px, rock ${a.meta.semantic.histogram.rock} px, first vs second capture ${mean.toFixed(2)}/255`);
  }
  check('still no shader errors', errors.length === 0, errors[0] || '');

  console.error = origErr;
  console.log(`${TAG} done: ${results.filter(Boolean).length}/${results.length} passed`);
}

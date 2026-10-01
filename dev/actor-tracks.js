/**
 * The page half of `npm run actors:tracks`: run the field's moving actors
 * (`src/world/Actors.js`) for a while off the clock and stream back where
 * each one was, plus each kind's procedural mesh as a GLB, for
 * `tools/actor-tracks.mjs` to write and `tools/export-isaac.mjs --actors` to
 * put on the Isaac Sim stage.
 *
 * A fresh ActorSystem, stepped at a fixed tick from t = 0: the actors are
 * deterministic for a given tick sequence (right-of-way state included), so
 * this is the scene the field shows from boot at the same rate, and the same
 * run every time. The operator is not in it -- nobody gives way to them.
 *
 * `?tracks=<seconds>,<hz>` (default 120 s sampled at 10 Hz, stepped at 30 Hz).
 *
 * Also the synthetic batch's viewpoints (`dev/batch-views.js`, `?views=<n>,<seed>`,
 * default 4,7 as `npm run synth:batch`) with every body rig's camera there,
 * read off the capture itself (`SyntheticCapture.rigCamera`, the operator's
 * camera for `eye`) -- so an Isaac camera is the camera a WebXR sample of
 * that view was taken from, not a re-derivation of it.
 */
import { ActorSystem } from '/src/world/Actors.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { batchViews } from '/dev/batch-views.js';

const TAG = '[smoke]';
const CHUNK = 6000;
const STEP_HZ = 30;

const send = (kind, text) => {
  const parts = Math.ceil(text.length / CHUNK);
  for (let k = 0; k < parts; k++) console.log(`${TAG} ${kind} ${k}/${parts} ${btoa(unescape(encodeURIComponent(text.slice(k * CHUNK, (k + 1) * CHUNK))))}`);
};

export async function run() {
  const T = window.AAF?.terrain;
  if (!T?.analysis) {
    console.log(`${TAG} FAIL the actor tracks need the field site`);
    console.log(`${TAG} done: 0/1 passed`);
    return;
  }
  const [dur, hz] = (new URLSearchParams(location.search).get('tracks') || '120,10').split(',').map(Number);
  const sys = new ActorSystem(T);
  const every = Math.max(1, Math.round(STEP_HZ / hz));
  const tracks = sys.actors.map((a) => ({ id: a.id, kind: a.kind, cls: a.K.cls, speed: a.K.speed, samples: [] }));
  const events = [];
  // The vehicle's axle must stay level whatever its heading: pitch about its
  // own x, not the world's (which rolled it driving east).
  let roll = 0;
  let pitched = 0;
  const record = (t) =>
    sys.actors.forEach((a, i) => {
      const r = (v, k = 1000) => Math.round(v * k) / k;
      // [t, x, z, yaw, pitch, holding]: mapled metres, WebXR heading; the stage takes its own ground height.
      tracks[i].samples.push([r(t, 100), r(a.x), r(a.z), r(a.yaw, 1e4), r(a.obj.rotation.x, 1e4), a.holding ? 1 : 0]);
    });
  record(0);
  const steps = Math.round(dur * STEP_HZ);
  for (let n = 1; n <= steps; n++) {
    for (const ev of sys.update(1 / STEP_HZ)) events.push({ t: Math.round((n / STEP_HZ) * 100) / 100, ...ev });
    if (n % every === 0) record(n / STEP_HZ);
    const v = sys.actors.find((a) => a.kind === 'vehicle');
    if (v) {
      v.obj.updateMatrixWorld(true);
      const e = v.obj.matrixWorld.elements;
      roll = Math.max(roll, Math.abs(e[1]) / Math.hypot(e[0], e[1], e[2]));
      pitched = Math.max(pitched, Math.abs(v.obj.rotation.x));
    }
  }
  send('tracks', JSON.stringify({ format: ['t', 'x', 'z', 'yaw', 'pitch', 'holding'], hz: STEP_HZ / every, durationS: dur, stepHz: STEP_HZ, actors: tracks, deconflict: events }));

  // One mesh per kind, at rest (the gait is not exported), as GLB.
  const exporter = new GLTFExporter();
  const seen = new Set();
  for (const a of sys.actors) {
    if (seen.has(a.kind)) continue;
    seen.add(a.kind);
    const obj = a.obj.clone(true);
    obj.position.set(0, 0, 0);
    obj.rotation.set(0, 0, 0);
    obj.updateMatrixWorld(true);
    const glb = await exporter.parseAsync(obj, { binary: true });
    const bytes = new Uint8Array(glb);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    send(`model:${a.kind}`, btoa(bin));
  }
  // The viewpoints and their cameras.
  const A = window.AAF;
  const S = A.synthetic;
  const [nViews, seed] = (new URLSearchParams(location.search).get('views') || '4,7').split(',').map(Number);
  const cams = [];
  if (S && A.desktop) {
    document.getElementById('btn-desktop')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const r6 = (v) => Math.round(v * 1e6) / 1e6;
    for (const v of batchViews(A, T, { views: nViews, seed })) {
      A.desktop.teleport(v.x, v.z, v.lookX, v.lookZ);
      A.desktop.pitch = v.pitch;
      await new Promise((r) => setTimeout(r, 120));
      A.engine.renderFrame?.();
      for (const rig of ['eye', 'quadruped', 'humanoid', 'uav']) {
        const cam = rig === 'eye' ? A.engine.camera : S.rigCamera(rig);
        if (!cam) continue;
        cam.updateMatrixWorld(true);
        const p = cam.getWorldPosition(cam.position.clone());
        const q = cam.getWorldQuaternion(cam.quaternion.clone());
        // Height over the WebXR ground: the bays stand on levelled pads the twin's ground does not have.
        cams.push({ view: v.id, rig, position: p.toArray().map(r6), quaternion: q.toArray().map(r6), fovDeg: cam.fov, aboveGroundM: r6(p.y - T.groundY(p.x, p.z)), near: cam.near, far: cam.far });
      }
    }
  }
  send('views', JSON.stringify({ seed, views: nViews, note: 'three.js world frame (x east, y up, z south); camera looks down its -Z, fov vertical', cameras: cams }));
  const viewsOk = cams.length >= 4 * 4;
  console.log(`${TAG} ${viewsOk ? 'ok  ' : 'FAIL'} ${cams.length} rig cameras at ${new Set(cams.map((c) => c.view)).size} batch viewpoints`);

  const level = roll < 1e-6 && pitched > 0.01;
  console.log(`${TAG} ${level ? 'ok  ' : 'FAIL'} the vehicle pitches on its own axle and never rolls  pitch to ${((pitched * 180) / Math.PI).toFixed(1)}°, roll ${((Math.asin(Math.min(1, roll)) * 180) / Math.PI).toFixed(3)}°`);
  const ok = viewsOk && level && tracks.length >= 3 && tracks.every((t) => t.samples.length === Math.floor(steps / every) + 1);
  console.log(`${TAG} ${ok ? 'ok  ' : 'FAIL'} ${tracks.length} actors, ${tracks[0]?.samples.length} samples each, ${events.length} right-of-way events`);
  console.log(`${TAG} done: ${ok ? 1 : 0}/1 passed`);
}

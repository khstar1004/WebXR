/**
 * Take a picture of a bay.
 *
 *   node dev/screenshot.mjs                  # bay 1, procedural hall
 *   node dev/screenshot.mjs --bay 7 --site   # bay 7 in the captured site
 *
 * Runs inside `page-smoke.mjs`: enters the desktop view, walks to the bay's
 * stand point, looks at the bench, lets the textures and shaders settle, then
 * renders one frame and streams the JPEG back through the console in chunks
 * `screenshot.mjs` reassembles. Also counts shader compile errors on the
 * way, which nothing else catches -- a broken GLSL patch renders magenta and
 * every other smoke still passes.
 */
const TAG = '[smoke]';

export async function run() {
  const A = window.AAF;
  const q = new URLSearchParams(location.search);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const errors = [];
  const origErr = console.error;
  console.error = (...a) => {
    const s = a.map(String).join(' ');
    if (/Shader Error|THREE\.WebGLProgram|WebGL:/.test(s)) errors.push(s.slice(0, 200));
    origErr.apply(console, a);
  };

  document.getElementById('btn-desktop')?.click();
  await sleep(400);

  const bay = Number(q.get('bay') || 1) - 1;
  const st = A.factory.stations[bay];
  const sp = st.standPoint;
  const p = st.position;
  // stand a little further back than the task does, to get the whole bench
  const back = Number(q.get("back") ?? 0.6);
  const dx = sp.x - p.x;
  const dz = sp.z - p.z;
  const len = Math.hypot(dx, dz) || 1;
  A.desktop.teleport(sp.x + (dx / len) * back, sp.z + (dz / len) * back, p.x, p.z);
  A.desktop.pitch = Number(q.get('pitch') || -0.3);

  // Let a few frames run so lazily-uploaded textures land and the shadow map
  // settles, then draw the frame we keep in the same task as the readback.
  await sleep(Number(q.get('settle') || 2500));
  const dt = 1 / 60;
  A.engine.frame = null;
  A.engine.renderFrame();
  const url = A.engine.renderer.domElement.toDataURL('image/jpeg', 0.85);
  const b64 = url.slice(url.indexOf(',') + 1);
  const CH = 6000;
  const n = Math.ceil(b64.length / CH);
  for (let i = 0; i < n; i++) console.log(`${TAG} img ${i}/${n} ${b64.slice(i * CH, (i + 1) * CH)}`);

  const ok = errors.length === 0;
  console.log(`${TAG} ${ok ? 'ok  ' : 'FAIL'} no shader errors${ok ? '' : '  ' + errors[0]}`);
  console.log(`${TAG} done: ${ok ? 1 : 0}/1 passed`);
  void dt;
}

/**
 * Line the authored models up in front of the camera and photograph them.
 *
 *   node dev/screenshot.mjs --gallery --query "ids=radioShell,meterShell,cardBoard"
 *
 * The one question a manifest cannot answer is which way a scan faces, and
 * the hybrid builders bolt their parts onto the +Z face. Each model is fitted
 * into a 0.5 m box, stood on the floor in a row facing the operator, and
 * captioned, so `SHELL_YAW` in props.js can be filled in by looking.
 */
import { watchShaders, capture, finish, sleep } from './shot-util.js';

export async function run() {
  const A = window.AAF;
  const q = new URLSearchParams(location.search);
  const errors = watchShaders();
  document.getElementById('btn-desktop')?.click();
  await sleep(300);

  // The app's own props module: a fresh import here is a second instance
  // whose model registry is empty.
  const P = A.props;
  const { makeLabel } = await import('/src/world/materials.js');
  const THREE = await import('three');

  const ids = (q.get('ids') || 'radioShell,meterShell,cardBoard,sensorHead').split(',');
  const size = Number(q.get('size') || 0.5);
  const cols = Number(q.get('cols') || 6);
  // Stand well back from bay 1 and look at it: the spawn is inside the hub.
  const st = A.factory.stations[0];
  const dx = st.standPoint.x - st.position.x;
  const dz = st.standPoint.z - st.position.z;
  const len = Math.hypot(dx, dz) || 1;
  A.desktop.teleport(st.standPoint.x + (dx / len) * 3.2, st.standPoint.z + (dz / len) * 3.2, st.position.x, st.position.z);
  const head = A.engine.headPosition(new THREE.Vector3());
  head.set(st.standPoint.x + (dx / len) * 3.2, 1.62, st.standPoint.z + (dz / len) * 3.2);
  const yaw = A.desktop.yaw;
  const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const base = head.clone().addScaledVector(fwd, 2.2);
  base.y = 0;
  const rows = Math.ceil(ids.length / cols);
  ids.forEach((id, i) => {
    const m = P.authored(id, size, size, size);
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = (c - (cols - 1) / 2) * (size + 0.12);
    const z = r * (size + 0.3);
    const p = base.clone().addScaledVector(right, x).addScaledVector(fwd, z);
    const holder = new THREE.Group();
    holder.position.copy(p);
    holder.position.y = r * 0.0;
    holder.rotation.y = yaw + Number(q.get("ry") || 0); // model +Z faces the operator, unless turned to inspect
    if (m) holder.add(m);
    else holder.add(P.box(0.1, 0.1, 0.1, undefined));
    const l = makeLabel(id, { width: size, height: size * 0.18, color: '#ffffff', bg: '#101418', px: 96 });
    l.position.set(0, size + 0.08, 0);
    holder.add(l);
    A.engine.scene.add(holder);
  });
  A.desktop.pitch = Number(q.get('pitch') || -0.25);
  void rows;
  await sleep(Number(q.get('settle') || 2500));
  capture(A.engine);
  finish(errors);
}

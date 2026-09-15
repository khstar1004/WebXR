import * as THREE from 'three';
import { makeLabel } from './materials.js';

/**
 * Stencilled markings on the issued equipment.
 *
 * Every crate, pack and rack in a real depot carries its nomenclature, and a
 * hall full of unmarked green boxes is the second-loudest tell after sharp
 * edges that nothing here was ever issued to anyone. These are painted on
 * after the bays are built, matched by the prop's group name so neither the
 * procedural builders nor the downloaded models have to know about them.
 *
 * Each entry: the text, where on the box it goes (`face`: +z front, -z back,
 * +y top, +x / -x sides), the fraction of the face it may span, and the ink.
 * A prop can carry more than one; a name not in the table is left alone.
 */

const INK = '#d9d2b8';
const DIM = '#9a9478';

const TABLE = {
  battery_fresh: [{ text: 'BB-2590/U  ·  24 V', sub: 'LOT 0924-A  ·  충전', face: '+z', span: 0.8, y: 0.55 }],
  battery_dead: [{ text: 'BB-2590/U  ·  24 V', sub: 'LOT 0819-C  ·  방전 · 회수', face: '+z', span: 0.8, y: 0.55, color: DIM }],
  ugv: [
    { text: 'UGV-03', sub: '정비대대 · 무인체계반', face: '+x', span: 0.45, y: 0.62 },
    { text: 'UGV-03', sub: '정비대대 · 무인체계반', face: '-x', span: 0.45, y: 0.62 },
  ],
  rack: [{ text: 'COMMS RACK  FLD-1', sub: '회선 카드 4  ·  취급주의', face: '+z', span: 0.7, y: 0.92 }],
  cart: [{ text: '정비반  ·  MAINT', sub: '공구 반납 필', face: '+z', span: 0.7, y: 0.5 }],
  medcase: [{ text: '구급낭  ·  CLS VIII', sub: 'IFAK-M  ·  응급', face: '+z', span: 0.85, y: 0.5, color: '#f0dcdc' }],
  crate: [{ text: '보급품  ·  CLASS IX', sub: '수량 확인 후 개봉', face: '+z', span: 0.8, y: 0.62 }],
  mast: [{ text: 'SENSOR MAST  SM-2', sub: '접지 확인 후 통전', face: '+z', span: 0.6, y: 0.78 }],
  genset: [{ text: 'MEP-803A  ·  10 kW', sub: '주전원 차단 후 개방', face: '+x', span: 0.7, y: 0.5 }],
  cradle: [{ text: 'AN/PRC  ·  COMMS', sub: '', face: '+z', span: 0.8, y: 0.5, color: DIM }],
  lockers: [{ text: '개인 장구 보관', sub: '잠금 확인', face: '+z', span: 0.5, y: 0.82 }],
  shelf: [{ text: '보급 선반  ·  SUPPLY', sub: '', face: '+z', span: 0.6, y: 0.94, color: DIM }],
};

const _box = new THREE.Box3();
const _size = new THREE.Vector3();

/**
 * @param {THREE.Object3D} root  the scene, or any subtree
 * @returns {number} markings placed
 */
export function applyMarkings(root) {
  let n = 0;
  const targets = [];
  root.traverse((o) => {
    if (o.userData.marked || !TABLE[o.name]) return;
    // The name may be reused by a child (a model's inner group); take the
    // outermost carrier only.
    let p = o.parent;
    while (p) {
      if (TABLE[p.name] && p.name === o.name) return;
      p = p.parent;
    }
    targets.push(o);
  });
  for (const o of targets) {
    o.userData.marked = true;
    o.updateWorldMatrix(true, true);
    // bounds in the prop's own frame: undo its world transform on the box
    _box.setFromObject(o);
    if (_box.isEmpty()) continue;
    const inv = new THREE.Matrix4().copy(o.matrixWorld).invert();
    const local = _box.clone().applyMatrix4(inv);
    local.getSize(_size);
    for (const m of TABLE[o.name]) {
      const mesh = mark(m, local, _size);
      if (!mesh) continue;
      mesh.userData.noDress = true;
      o.add(mesh);
      n++;
    }
  }
  return n;
}

function mark(m, box, size) {
  const axis = m.face[1];
  const sign = m.face[0] === '-' ? -1 : 1;
  // width/height available on that face, in the prop's frame
  const faceW = axis === 'x' ? size.z : axis === 'z' ? size.x : size.x;
  const faceH = axis === 'y' ? size.z : size.y;
  if (faceW < 0.12 || faceH < 0.06) return null;
  const w = faceW * (m.span ?? 0.7);
  const h = Math.min(w * 0.28, faceH * 0.5);
  const label = makeLabel(m.text, {
    width: w,
    height: h,
    color: m.color || INK,
    sub: m.sub || null,
    subColor: DIM,
    px: 128,
  });
  label.material.transparent = true;
  label.material.opacity = 0.86;
  label.material.polygonOffset = true;
  label.material.polygonOffsetFactor = -1;
  const cy = box.min.y + faceH * (m.y ?? 0.5);
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  const off = 0.003;
  if (axis === 'z') {
    label.position.set(cx, cy, sign > 0 ? box.max.z + off : box.min.z - off);
    label.rotation.y = sign > 0 ? 0 : Math.PI;
  } else if (axis === 'x') {
    label.position.set(sign > 0 ? box.max.x + off : box.min.x - off, cy, cz);
    label.rotation.y = sign > 0 ? Math.PI / 2 : -Math.PI / 2;
  } else {
    label.position.set(cx, box.max.y + off, cz);
    label.rotation.x = -Math.PI / 2;
  }
  return label;
}

import * as THREE from 'three';
import { authored } from './props.js';

/**
 * What stands around a bay that the task never touches.
 *
 * A bench with exactly the four objects the task needs on it is a test rig;
 * a bench with a jerrycan under it, a hand truck parked behind the sign and a
 * caged lamp over the work is a place people use. All of it is photographed
 * (Poly Haven, CC0) and none of it is interactive, so it costs draw calls and
 * nothing else. Positions are bay-local: +Z faces the operator, the sign post
 * stands at z = -0.92, the bench (where a task has one) at z = 0.3, and the
 * cleared footprint on the captured site is 3.4 m square -- so everything
 * here keeps to |x|, |z| <= 1.5 and stays off the stand point.
 *
 * Every entry is optional: a model that is not in the manifest is skipped, so
 * an asset-free checkout still builds an (emptier) hall.
 *
 *   id   manifest id (see tools/fetch-assets.mjs)
 *   at   [x, z, yaw]
 *   fit  [maxW, maxH, maxD] the model is scaled into
 *   on   index of an earlier entry in the same list to stand on top of
 *   hang top edge height: the model hangs down from there (ceiling fixtures)
 */
const BY_BAY = {
  1: [
    { id: 'jerrycan', at: [1.25, -1.3, 0.3], fit: [0.5, 0.55, 0.5] },
    { id: 'cardboardBox', at: [-1.25, -1.32, -0.2], fit: [0.6, 0.5, 0.6] },
    { id: 'spray', at: [-0.95, -1.3, 0.0], fit: [0.1, 0.2, 0.1] },
  ],
  2: [
    { id: 'wheelchair', at: [1.3, -1.05, -0.7], fit: [1.0, 1.1, 1.0] },
    { id: 'crutches', at: [-1.35, -1.3, 0.2], fit: [0.5, 1.4, 0.5] },
    { id: 'plasticTub', at: [-0.9, -1.35, 0.1], fit: [0.6, 0.45, 0.6] },
    { id: 'medTape', at: [-0.9, -1.35, 0], fit: [0.08, 0.05, 0.08], on: 2 },
  ],
  3: [
    { id: 'tyre', at: [-1.35, -1.25, 0.4], fit: [0.7, 0.7, 0.7] },
    { id: 'toolChest', at: [1.3, -1.2, -0.2], fit: [0.75, 0.7, 0.6] },
    { id: 'oilTin', at: [1.2, -1.25, 0.5], fit: [0.14, 0.22, 0.14], on: 1 },
    { id: 'gloves', at: [1.45, -1.1, -0.9], fit: [0.3, 0.1, 0.3], on: 1 },
  ],
  4: [
    { id: 'woodCrate', at: [0.35, -1.35, 0.05], fit: [1.3, 0.55, 0.6] },
    { id: 'gear_binoculars', at: [0.1, -1.35, 0.4], fit: [0.3, 0.2, 0.3], on: 0 },
    { id: 'gear_gasmask', at: [0.65, -1.3, -0.5], fit: [0.3, 0.32, 0.3], on: 0 },
    { id: 'clipboard', at: [-0.3, -1.3, 0.9], fit: [0.3, 0.05, 0.4], on: 0 },
    { id: 'boots', at: [-1.2, -1.3, 0.6], fit: [0.4, 0.4, 0.4] },
  ],
  5: [
    { id: 'cardboardBox', at: [-1.2, -1.3, 0.1], fit: [0.6, 0.5, 0.6] },
    { id: 'cardboardBox', at: [-1.2, -1.3, -0.4], fit: [0.55, 0.45, 0.55], on: 0 },
    { id: 'sandbag', at: [1.4, -1.2, 0.5], fit: [0.7, 0.3, 0.5] },
    { id: 'sandbag', at: [1.35, -1.25, -0.4], fit: [0.7, 0.3, 0.5], on: 2 },
    { id: 'woodCrate', at: [0.4, -1.4, 0.0], fit: [1.2, 0.5, 0.55] },
  ],
  6: [
    { id: 'ladder', at: [1.4, -1.25, 0.15], fit: [0.8, 2.2, 0.8] },
    { id: 'gensetShell', at: [-1.3, -1.15, 0.5], fit: [0.9, 0.7, 0.9] },
    { id: 'powerBox', at: [0.9, -1.4, 0.0], fit: [0.45, 0.55, 0.45] },
    { id: 'spray', at: [-1.3, -1.15, 0.2], fit: [0.1, 0.2, 0.1], on: 1 },
  ],
  7: [
    { id: 'compressor', at: [1.45, -1.15, -0.35], fit: [1.0, 1.1, 1.0] },
    { id: 'weldingCart', at: [-1.45, -1.25, 0.4], fit: [0.9, 1.3, 0.9] },
    { id: 'propaneTank', at: [0.95, -1.4, 0.0], fit: [0.4, 0.6, 0.4] },
    { id: 'floorSign', at: [-0.7, -1.4, 0.6], fit: [0.4, 0.7, 0.4] },
    { id: 'jerrycanPlastic', at: [0.4, -1.42, -0.2], fit: [0.4, 0.4, 0.4] },
  ],
  8: [
    { id: 'metalRack', at: [0.05, -1.42, 0], fit: [1.5, 1.9, 0.6] },
    { id: 'handTruck', at: [-1.45, -1.2, 0.5], fit: [0.7, 1.4, 0.7] },
    { id: 'jerrycanPlastic', at: [1.35, -1.3, 0.2], fit: [0.4, 0.4, 0.4] },
    { id: 'cardboardBox', at: [1.4, -0.75, -0.3], fit: [0.5, 0.45, 0.5] },
    { id: 'pliers', at: [1.4, -0.75, 0.3], fit: [0.2, 0.05, 0.2], on: 3 },
  ],
};

/**
 * What is unloaded next to a field station: crates, jerrycans, sandbags --
 * the same photographed library, but nothing that belongs indoors. Same
 * bay-local frame as above; the tarp is 3.6 m square.
 */
const FIELD_BY_BAY = {
  1: [
    { id: 'jerrycan', at: [1.35, -1.35, 0.4], fit: [0.5, 0.55, 0.5] },
    { id: 'woodCrate', at: [-1.3, -1.35, 0.3], fit: [1.1, 0.5, 0.55] },
  ],
  2: [
    { id: 'medCase', at: [-1.35, -1.3, 0.2], fit: [0.6, 0.4, 0.5] },
    { id: 'crutches', at: [1.35, -1.3, -0.3], fit: [0.5, 1.4, 0.5] },
    { id: 'plasticTub', at: [1.2, -1.4, 0.6], fit: [0.6, 0.45, 0.6] },
  ],
  3: [
    { id: 'ammoBox', at: [1.35, -1.35, 0.2], fit: [0.5, 0.35, 0.4] },
    { id: 'cardboardBox', at: [-1.3, -1.3, 0.1], fit: [0.6, 0.5, 0.6] },
    { id: 'sandbag', at: [-1.25, -0.6, 0.4], fit: [0.7, 0.3, 0.5] },
  ],
  4: [
    { id: 'sandbag', at: [1.4, -1.3, 0.2], fit: [0.7, 0.3, 0.5] },
    { id: 'sandbag', at: [1.35, -1.3, -0.4], fit: [0.7, 0.3, 0.5], on: 0 },
    { id: 'boots', at: [-1.3, -1.3, 0.5], fit: [0.4, 0.4, 0.4] },
  ],
  5: [
    { id: 'crate', at: [-1.35, -1.35, 0.2], fit: [0.7, 0.5, 0.5] },
    { id: 'crate', at: [-1.35, -1.35, -0.1], fit: [0.62, 0.44, 0.44], on: 0 },
    { id: 'propaneTank', at: [1.35, -1.4, 0.0], fit: [0.4, 0.6, 0.4] },
    { id: 'gloves', at: [1.2, -1.0, 0.5], fit: [0.3, 0.1, 0.3] },
  ],
  6: [
    { id: 'jerrycanPlastic', at: [-1.35, -1.3, 0.3], fit: [0.4, 0.4, 0.4] },
    { id: 'tyre', at: [1.35, -1.3, 0.3], fit: [0.7, 0.7, 0.7] },
    { id: 'handTruck', at: [1.4, -0.5, 1.4], fit: [0.7, 1.4, 0.7] },
  ],
  7: [
    { id: 'woodCrate', at: [1.35, -1.4, -0.2], fit: [1.1, 0.5, 0.55] },
    { id: 'clipboard', at: [1.3, -1.35, 0.8], fit: [0.3, 0.05, 0.4], on: 0 },
    { id: 'toolbox', at: [-1.35, -1.3, 0.3], fit: [0.5, 0.3, 0.3] },
  ],
  8: [
    { id: 'ammoBox', at: [-1.35, -1.35, 0.2], fit: [0.5, 0.35, 0.4] },
    { id: 'ammoBox', at: [-1.35, -1.35, -0.2], fit: [0.5, 0.35, 0.4], on: 0 },
    { id: 'sandbag', at: [1.35, -1.3, 0.3], fit: [0.7, 0.3, 0.5] },
    { id: 'gear_gasmask', at: [1.2, -0.8, 0.5], fit: [0.3, 0.32, 0.3] },
  ],
};

/** One caged lamp over every bench; the office ceiling is 2.6 m, the hangar 6. */
const OVERHEAD = { id: 'cagedLight', at: [0, 0.25, 0], fit: [0.5, 0.8, 0.5] };

const _b = new THREE.Box3();
const _s = new THREE.Vector3();

/**
 * @param {import('./Factory.js').Station} station
 * @param {'office'|'field'} [style]
 * @returns {number} models placed
 */
export function dressStation(station, style = 'office') {
  const g = station.group;
  const field = style === 'field';
  const list = (field ? FIELD_BY_BAY : BY_BAY)[station.index] || [];
  const placed = [];
  let n = 0;

  for (const e of list) {
    const m = authored(e.id, ...e.fit);
    placed.push(m);
    if (!m) continue;
    const [x, z, ry = 0] = e.at;
    m.position.set(x, 0, z);
    m.rotation.y += ry;
    if (e.on !== undefined && placed[e.on]) {
      // stand on the earlier entry: its top, measured after placement
      _b.setFromObject(placed[e.on]);
      m.position.y = isFinite(_b.max.y) ? _b.max.y : 0;
    }
    m.userData.dressing = true;
    g.add(m);
    n++;
  }

  // No ceiling to hang a lamp from in a field.
  const lamp = field ? null : authored(OVERHEAD.id, ...OVERHEAD.fit);
  if (lamp) {
    _b.setFromObject(lamp);
    _b.getSize(_s);
    const top = station.compact ? 2.42 : 3.3;
    lamp.position.set(OVERHEAD.at[0], top - _s.y, OVERHEAD.at[1]);
    lamp.userData.dressing = true;
    g.add(lamp);
    n++;
  }
  return n;
}

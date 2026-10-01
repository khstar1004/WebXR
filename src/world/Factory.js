import * as THREE from 'three';
import { LAYOUT, PALETTE, BRAND } from '../config.js';
import { mat, glow, M, makeLabel } from './materials.js';
import { concreteDetail } from './textures.js';
import { surfacesReady } from './pbr.js';
import { dressStation } from './dressing.js';
import { box, cyl, sph, anchor, crate, shelfUnit, lockerBank, stool } from './props.js';

// Where the key light sits relative to its target while it follows the
// operator, and the screen axes of the shadow camera that offset implies. The
// direction is fixed, so the basis is computed once; `followShadow` needs it
// to move the shadow box in whole texels.
const SHADOW_OFFSET = new THREE.Vector3(7, 15, 6);
const _shadowDir = SHADOW_OFFSET.clone().negate().normalize();
const _shadowR = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), _shadowDir).normalize();
const _shadowU = new THREE.Vector3().crossVectors(_shadowDir, _shadowR).normalize();

/* ---------------------------------------------------------------- */
/* floor texture                                                     */
/* ---------------------------------------------------------------- */

function floorTexture() {
  const S = 1024;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#1b2027';
  g.fillRect(0, 0, S, S);

  // concrete speckle
  for (let i = 0; i < 5200; i++) {
    const a = Math.random() * 0.05;
    g.fillStyle = `rgba(${Math.random() > 0.5 ? '255,255,255' : '0,0,0'},${a})`;
    const r = Math.random() * 3 + 1;
    g.fillRect(Math.random() * S, Math.random() * S, r, r);
  }
  // expansion joints
  g.strokeStyle = 'rgba(0,0,0,.35)';
  g.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    const p = (i / 4) * S;
    g.beginPath();
    g.moveTo(p, 0);
    g.lineTo(p, S);
    g.moveTo(0, p);
    g.lineTo(S, p);
    g.stroke();
  }

  // Wear, not decoration: oil drips, scuffed traffic lanes and tyre marks are
  // what stops a big flat plane from reading as a grey rectangle.
  for (let i = 0; i < 16; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const r = 14 + Math.random() * 46;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = Math.random() > 0.5;
    grd.addColorStop(0, dark ? 'rgba(10,13,16,.20)' : 'rgba(96,86,64,.10)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.5 + Math.random() * 0.6), Math.random() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  for (let i = 0; i < 9; i++) {
    g.strokeStyle = `rgba(24,28,33,${0.03 + Math.random() * 0.045})`;
    g.lineWidth = 10 + Math.random() * 20;
    g.beginPath();
    const y = Math.random() * S;
    g.moveTo(-20, y);
    g.bezierCurveTo(S * 0.3, y + (Math.random() - 0.5) * 90, S * 0.7, y + (Math.random() - 0.5) * 90, S + 20, y + (Math.random() - 0.5) * 60);
    g.stroke();
  }
  for (let i = 0; i < 140; i++) {
    g.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`;
    const x = Math.random() * S;
    const y = Math.random() * S;
    g.fillRect(x, y, 1 + Math.random() * 22, 1);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 7);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Painted bay marking: number, hazard border, name strip. */
function bayDecal(index, title, en, w = 5.2, d = 4.2) {
  const cv = document.createElement('canvas');
  cv.width = 640;
  cv.height = Math.round((640 * d) / w);
  const g = cv.getContext('2d');
  const H = cv.height;

  g.fillStyle = 'rgba(20,26,32,.55)';
  g.fillRect(0, 0, 640, H);

  // hazard border
  g.strokeStyle = '#c9a227';
  g.lineWidth = 10;
  g.setLineDash([26, 16]);
  g.strokeRect(14, 14, 640 - 28, H - 28);
  g.setLineDash([]);

  // giant bay number
  g.fillStyle = 'rgba(201,162,39,.22)';
  g.font = '900 220px "SF Mono",ui-monospace,Consolas,monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(index).padStart(2, '0'), 320, H * 0.46);

  g.fillStyle = '#e6edf4';
  g.font = '800 46px "Pretendard","Noto Sans KR",system-ui,sans-serif';
  g.fillText(title, 320, H * 0.76);
  g.fillStyle = '#8b9aab';
  g.font = '500 25px "SF Mono",ui-monospace,Consolas,monospace';
  g.fillText(en, 320, H * 0.88);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, depthWrite: false }),
  );
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 1;
  return m;
}

/**
 * The ground sheet under a field station: olive tarp, hazard tape border, the
 * station number and name stencilled on. Drawn a hair above the pad so the
 * levelled ground shows through nothing but the tarp.
 */
function fieldMat(index, title, en, w = 3.6, d = 3.6) {
  const cv = document.createElement('canvas');
  cv.width = 768;
  cv.height = Math.round((768 * d) / w);
  const g = cv.getContext('2d');
  const H = cv.height;
  g.fillStyle = '#3f4a35';
  g.fillRect(0, 0, 768, H);
  // weave and wear
  for (let i = 0; i < 4200; i++) {
    g.fillStyle = `rgba(${Math.random() > 0.5 ? '255,255,235' : '0,0,0'},${Math.random() * 0.06})`;
    g.fillRect(Math.random() * 768, Math.random() * H, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
  for (let i = 0; i < 10; i++) {
    const x = Math.random() * 768;
    const y = Math.random() * H;
    const r = 30 + Math.random() * 90;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(60,48,30,.22)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // hazard tape
  g.save();
  g.lineWidth = 16;
  g.strokeStyle = '#d8b530';
  g.setLineDash([34, 22]);
  g.strokeRect(18, 18, 768 - 36, H - 36);
  g.restore();
  // seam lines
  g.strokeStyle = 'rgba(0,0,0,.18)';
  g.lineWidth = 2;
  for (let i = 1; i < 4; i++) {
    g.beginPath();
    g.moveTo((768 / 4) * i, 0);
    g.lineTo((768 / 4) * i, H);
    g.stroke();
  }
  g.fillStyle = 'rgba(232,227,210,.28)';
  g.font = '900 250px "SF Mono",ui-monospace,Consolas,monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(index).padStart(2, '0'), 384, H * 0.44);
  g.fillStyle = 'rgba(232,227,210,.7)';
  g.font = '800 44px "Pretendard","Noto Sans KR",system-ui,sans-serif';
  g.fillText(title, 384, H * 0.74);
  g.fillStyle = 'rgba(216,181,48,.8)';
  g.font = '600 24px "SF Mono",ui-monospace,Consolas,monospace';
  g.fillText(en, 384, H * 0.85);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.96, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1 }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.012;
  m.receiveShadow = true;
  m.renderOrder = 1;
  m.userData.isLabel = true;
  return m;
}

/** Collapse N identical boxes into one draw call. */
function instanced(geo, material, positions) {
  const m = new THREE.InstancedMesh(geo, material, positions.length);
  const mx = new THREE.Matrix4();
  positions.forEach((p, i) => m.setMatrixAt(i, mx.makeTranslation(p[0], p[1], p[2])));
  m.instanceMatrix.needsUpdate = true;
  m.castShadow = false;
  m.receiveShadow = true;
  m.frustumCulled = false;
  return m;
}

/* ---------------------------------------------------------------- */
/* Station                                                           */
/* ---------------------------------------------------------------- */

export class Station {
  /**
   * @param {object} spec  task descriptor (see tasks/index.js)
   * @param {[number,number]} pos  bay centre on the floor
   */
  /**
   * @param {object} spec  task descriptor
   * @param {[number,number]} pos  bay centre on the floor
   * @param {{rot?:number, compact?:boolean, y?:number}} opts
   *   rot -- yaw the bay faces (defaults to facing the middle of the hall)
   *   compact -- tighter footprint, for bays installed inside a real location
   */
  constructor(spec, pos, opts = {}) {
    this.spec = spec;
    this.id = spec.id;
    this.index = spec.index;
    this.compact = !!opts.compact;
    /** A field station: a tarp on levelled ground instead of a booth in an office. */
    this.field = !!opts.field;
    this.group = new THREE.Group();
    this.group.name = 'station_' + spec.id;

    const [x, z] = pos;
    const y = opts.y || 0;
    this.position = new THREE.Vector3(x, y, z);
    this.rot = opts.rot !== undefined ? opts.rot : Math.atan2(-x, -z);
    this.group.position.set(x, y, z);
    this.group.rotation.y = this.rot;

    // Local +Z is the direction the bay faces, so the operator stands there.
    const forward = new THREE.Vector3(Math.sin(this.rot), 0, Math.cos(this.rot));
    this.standPoint = new THREE.Vector3(x, y, z).addScaledVector(forward, this.compact ? 1.25 : 1.55);

    this.cleared = false;
    this.build();
  }

  build() {
    const g = this.group;
    const s = this.spec;
    if (this.compact) return this.buildBooth();

    const K = 1;
    g.add(bayDecal(this.index, s.title, `${s.mission?.officialId || ''} ${s.en}`.trim(), 5.2, 4.2));

    const frameX = 2.3;
    const frameH = 3.0;
    const frameZ = -1.6;
    for (const sx of [-1, 1]) {
      g.add(box(0.09, frameH, 0.09, M.metalDark, sx * frameX, frameH / 2, frameZ));
    }
    g.add(box(frameX * 2 + 0.09, 0.09, 0.09, M.metalDark, 0, frameH, frameZ));

    const boardY = 2.35;
    g.add(box(4.3, 1.1, 0.06, mat(0x141a20, 0.85, 0.2), 0, boardY, frameZ));
    const sign = makeLabel(s.title, {
      width: 4.05,
      height: 0.95,
      color: '#e6edf4',
      sub: `${s.mission?.officialId || String(this.index).padStart(2, '0')}  ${s.en}`,
      accent: s.color || '#39d98a',
      bg: '#0d1319',
      px: 300,
    });
    sign.position.set(0, boardY, frameZ + 0.035);
    g.add(sign);

    const chips = makeLabel(s.primitives.join('  ·  ').toUpperCase(), {
      width: 4.0,
      height: 0.2,
      color: '#31c8ff',
      px: 180,
      font: 600,
    });
    chips.position.set(0, boardY - 0.63, frameZ + 0.035);
    g.add(chips);

    const pylon = new THREE.Group();
    pylon.add(cyl(0.09, 2.1, M.metalDark, 0, 1.05, 0));
    pylon.add(cyl(0.16, 0.05, M.metalDark, 0, 0.025, 0));
    this.lamp = cyl(0.11, 0.22, glow(0xffb547, 0.9), 0, 2.2, 0);
    pylon.add(this.lamp);
    pylon.add(cyl(0.13, 0.03, M.metalDark, 0, 2.33, 0));
    pylon.position.set(2.55, 0, -0.4);
    g.add(pylon);
    this.halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.16, toneMapped: false }),
    );
    this.halo.position.set(2.55, 2.2, -0.4);
    g.add(this.halo);

    this.buildPedestal(-2.3, 0.55, 0.5);
    this.root = new THREE.Group();
    this.root.name = 'stationRoot_' + this.id;
    g.add(this.root);

    if (this.index % 2 === 0) {
      const c = crate(0.62, 0.44, 0.44, PALETTE.oliveDark);
      c.position.set(-2.9, 0, -1.1);
      c.rotation.y = 0.4;
      g.add(c);
    } else {
      const c = crate(0.5, 0.36, 0.36, PALETTE.olive);
      c.position.set(2.9, 0, -1.2);
      c.rotation.y = -0.3;
      g.add(c);
      const c2 = crate(0.5, 0.36, 0.36, PALETTE.oliveDark);
      c2.position.set(2.9, 0.36, -1.2);
      c2.rotation.y = -0.15;
      g.add(c2);
    }
  }

  /**
   * The booth: what a bay looks like once eight of them stand in one room.
   *
   * Everything that made sense alone in a hangar -- a five-metre floor decal, a
   * gantry, a two-metre status pylon -- turns into noise when repeated eight
   * times at four-metre pitch. What is left is one slim sign that doubles as
   * the status light, and the bay number painted on the floor.
   */
  buildBooth() {
    const g = this.group;
    const s = this.spec;
    const accent = new THREE.Color(s.color || '#39d98a');

    if (this.field) {
      // A ground sheet pegged out over the levelled pad, with the station
      // number stencilled on it: what a field station is before anything is
      // unloaded onto it. Hazard tape round the edge, four stakes.
      g.add(fieldMat(this.index, s.title, `${s.mission?.officialId || ''} ${s.en}`.trim(), 3.6, 3.6));
      const stake = mat(0x4a4036, 0.85, 0.1);
      for (const [x, z] of [[-1.75, -1.75], [1.75, -1.75], [-1.75, 1.75], [1.75, 1.75]]) {
        g.add(cyl(0.022, 0.42, stake, x, 0.18, z));
      }
    } else {
      // a painted number on the floor instead of a hazard-taped rectangle
      const num = makeLabel(String(this.index).padStart(2, '0'), {
        width: 0.44,
        height: 0.36,
        color: 'rgba(255,255,255,.32)',
        px: 200,
        font: 800,
      });
      num.rotation.x = -Math.PI / 2;
      num.position.set(-1.28, 0.006, 1.05);
      g.add(num);
    }

    // sign post behind the desk, with the status band across its head
    const postH = 1.98;
    g.add(box(0.055, postH, 0.055, M.metalDark, -0.82, postH / 2, -0.92));
    g.add(box(0.055, postH, 0.055, M.metalDark, 0.82, postH / 2, -0.92));
    g.add(box(1.76, 0.05, 0.09, M.metalDark, 0, postH, -0.92));

    const panel = box(1.72, 0.42, 0.045, mat(0x11161c, 0.8, 0.25), 0, postH - 0.26, -0.92);
    g.add(panel);
    const sign = makeLabel(s.title, {
      width: 1.66,
      height: 0.38,
      color: '#e9eef4',
      sub: `${s.mission?.officialId || String(this.index).padStart(2, '0')}   ${s.en}`,
      bg: '#11161c',
      px: 320,
    });
    sign.position.set(0, postH - 0.26, -0.895);
    g.add(sign);

    // the status band is the only coloured thing in the booth
    this.lamp = box(1.72, 0.05, 0.05, glow(accent.getHex(), 0.95), 0, postH - 0.5, -0.9);
    g.add(this.lamp);
    this.halo = new THREE.Mesh(
      new THREE.PlaneGeometry(1.9, 0.34),
      new THREE.MeshBasicMaterial({
        color: accent, transparent: true, opacity: 0.1, toneMapped: false, depthWrite: false,
      }),
    );
    this.halo.position.set(0, postH - 0.5, -0.87);
    g.add(this.halo);

    this.buildPedestal(-1.12, 0.62, 0.32);

    // A stool per booth: cheap once merged, and it is what makes a row of
    // workstations look staffed rather than staged. The task lamp is added with
    // the bench, since it has to stand on one. Nobody sits at a field station.
    if (!this.field) {
      const st = stool();
      st.position.set(1.02, 0, 0.72);
      st.rotation.y = -0.5;
      g.add(st);
    }

    this.root = new THREE.Group();
    this.root.name = 'stationRoot_' + this.id;
    g.add(this.root);
  }

  /** Start plinth: a post with a green button on an angled head. */
  buildPedestal(x, z, ry) {
    const ped = new THREE.Group();
    ped.add(cyl(0.14, 0.04, M.metalDark, 0, 0.02, 0));
    ped.add(cyl(0.05, 0.92, M.metalDark, 0, 0.46, 0));
    const head = box(0.26, 0.07, 0.2, mat(0x22282f, 0.7, 0.4), 0, 0.95, 0);
    head.rotation.x = -0.3;
    ped.add(head);
    this.startBtn = cyl(0.05, 0.032, mat(0x1e7a4a, 0.5, 0.2), 0, 0.995, 0.02);
    this.startBtn.rotation.x = -0.3;
    ped.add(this.startBtn);
    const lbl = makeLabel('START', { width: 0.17, height: 0.045, color: '#39d98a', px: 120 });
    lbl.position.set(0, 0.972, 0.13);
    lbl.rotation.x = -Math.PI / 2 + 0.3;
    ped.add(lbl);
    // REPLAY: a smaller button on the face of the post, under the head, that
    // brings the humanoid to this bay's work point and plays the last run
    // back at the bench. Front-mounted so it pushes into the post; START
    // keeps the top, where the hand lands first.
    this.replayBtn = cyl(0.03, 0.03, mat(0x1f5d8a, 0.5, 0.2), 0, 0.8, 0.05);
    this.replayBtn.rotation.x = Math.PI / 2;
    ped.add(this.replayBtn);
    const rlbl = makeLabel('REPLAY', { width: 0.11, height: 0.03, color: '#31c8ff', px: 100 });
    rlbl.position.set(0, 0.745, 0.052);
    ped.add(rlbl);
    ped.position.set(x, 0, z);
    ped.rotation.y = ry;
    this.group.add(ped);
    this.pedestal = ped;
  }

  setState(state) {
    // idle | active | cleared
    const c = state === 'cleared' ? 0x39d98a : state === 'active' ? 0x31c8ff : 0x6b7783;
    this.lamp.material = glow(c, 0.95);
    this.halo.material.color.setHex(c);
    this.halo.material.opacity = state === 'idle' ? 0.06 : 0.2;
    this.cleared = state === 'cleared';
  }
}

/* ---------------------------------------------------------------- */
/* Factory hall                                                      */
/* ---------------------------------------------------------------- */

export class Factory {
  /**
   * @param {THREE.Scene} scene
   * @param {object[]} taskSpecs
   * @param {{site?:import('./Site.js').Site}} opts
   *   With a site, the hangar shell and background dressing are skipped -- the
   *   real location provides them -- and the bays are installed at the
   *   coordinates the site nominates.
   */
  constructor(scene, taskSpecs, opts = {}) {
    this.scene = scene;
    this.site = opts.site || null;
    this.colliders = [];
    this.stations = [];
    this.root = new THREE.Group();
    this.root.name = 'factory';
    scene.add(this.root);
    // Which texel cell the shadow box last snapped to; see `followShadow`.
    this._shadowCell = new THREE.Vector2(NaN, NaN);

    if (this.site) {
      // No hub: the lab has a wall board at the head of the aisle instead, and
      // a plinth in the middle of a four-metre aisle is just an obstacle.
      this.colliders.push(...this.site.colliders);
      this.buildLighting();
    } else {
      this.buildShell();
      this.buildLighting();
      this.buildHub();
      this.buildDressing();
    }
    // The shell, hub and background dressing never need to cast -- dropping
    // them halves the shadow pass. Stations and task props are built after
    // this line and keep their shadows, which is where they actually read.
    this.root.traverse((o) => {
      if (o.isMesh) o.castShadow = false;
    });
    this.buildStations(taskSpecs);
  }

  /* ---- shell ---------------------------------------------------- */

  buildShell() {
    const { hallW: W, hallD: D, hallH: H } = LAYOUT;

    // A photographed hangar slab when the surface library is in; the painted
    // canvas otherwise. The slab is lighter than the old canvas on purpose --
    // the moody blue-black floor was hiding the fact that it was a flat colour.
    let floorMat;
    if (surfacesReady()) {
      floorMat = mat(0x5e6062, 0.93, 0.02, { detail: 'concrete' });
    } else {
      const concrete = concreteDetail();
      concrete.normalMap.repeat.set(9, 7);
      concrete.roughnessMap.repeat.set(9, 7);
      floorMat = new THREE.MeshStandardMaterial({
        map: floorTexture(),
        normalMap: concrete.normalMap,
        roughnessMap: concrete.roughnessMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughness: 0.95,
        metalness: 0.02,
      });
    }
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.root.add(floor);
    this.colliders.push(floor);
    this.floor = floor;

    // central lane markings
    const laneMat = glow(0xc9a227, 0.16);
    for (const sx of [-1, 1]) {
      const lane = new THREE.Mesh(new THREE.PlaneGeometry(0.12, D - 2), laneMat);
      lane.rotation.x = -Math.PI / 2;
      lane.position.set(sx * 5.4, 0.004, 0);
      this.root.add(lane);
    }

    // walls
    const wallMat = mat(PALETTE.wall, 0.92, 0.06, { side: THREE.DoubleSide, detail: 'wall' });
    const mk = (w, h, d, x, y, z, ry = 0) => {
      const m = box(w, h, d, wallMat, x, y, z);
      m.rotation.y = ry;
      m.receiveShadow = true;
      this.root.add(m);
      return m;
    };
    mk(W, H, 0.3, 0, H / 2, -D / 2);
    mk(W, H, 0.3, 0, H / 2, D / 2);
    mk(0.3, H, D, -W / 2, H / 2, 0);
    mk(0.3, H, D, W / 2, H / 2, 0);

    // Corrugated ribs: 68 identical boxes, so one InstancedMesh instead of 68
    // draw calls. Same trick is used for the roof trusses below.
    const ribMat = mat(PALETTE.wallTrim, 0.88, 0.12);
    const ribs = [];
    for (let i = 0; i < 34; i++) {
      const x = -W / 2 + 0.6 + i * ((W - 1.2) / 33);
      ribs.push([x, H / 2, -D / 2 + 0.2]);
      ribs.push([x, H / 2, D / 2 - 0.2]);
    }
    this.root.add(
      instanced(new THREE.BoxGeometry(0.09, H - 0.4, 0.12), ribMat, ribs),
    );
    for (const sz of [-1, 1]) {
      this.root.add(box(W, 0.5, 0.14, mat(0x3a4640, 0.9, 0.05), 0, 1.05, sz * (D / 2 - 0.22)));
    }
    for (const sx of [-1, 1]) {
      this.root.add(box(0.14, 0.5, D, mat(0x3a4640, 0.9, 0.05), sx * (W / 2 - 0.22), 1.05, 0));
    }

    // ceiling + trusses
    const ceil = box(W, 0.3, D, mat(0x0e1319, 0.95, 0.05), 0, H + 0.15, 0);
    this.root.add(ceil);
    const chords = [];
    const posts = [];
    for (let i = 0; i < 7; i++) {
      const z = -D / 2 + 2 + i * ((D - 4) / 6);
      chords.push([0, H - 0.35, z], [0, H - 0.95, z]);
      for (let j = 0; j < 16; j++) {
        posts.push([-(W - 1) / 2 + j * ((W - 1) / 15), H - 0.65, z]);
      }
    }
    this.root.add(instanced(new THREE.BoxGeometry(W - 1, 0.1, 0.1), M.truss, chords));
    this.root.add(instanced(new THREE.BoxGeometry(0.06, 0.6, 0.06), M.truss, posts));

    // roll-up door on the far wall, for a sense of scale
    const door = new THREE.Group();
    door.add(box(4.4, 4.0, 0.12, mat(0x2a3138, 0.85, 0.25), 0, 2.0, 0));
    for (let i = 0; i < 12; i++) {
      door.add(box(4.4, 0.05, 0.16, mat(0x1d2329, 0.9, 0.3), 0, 0.2 + i * 0.33, 0));
    }
    door.add(box(4.9, 0.25, 0.2, M.metalDark, 0, 4.15, 0));
    door.position.set(0, 0, -LAYOUT.hallD / 2 + 0.18);
    this.root.add(door);
  }

  /* ---- lighting -------------------------------------------------- */

  /**
   * Keep the key light's shadow box over the operator.
   *
   * A directional light has no position of its own -- only a direction -- so
   * moving it with the head costs nothing optically, and it means a 14 m box at
   * 2048 px follows you around a 40 m building instead of being stretched over
   * all of it.
   */
  followLight(head) {
    const key = this.keyLight;
    if (!key || !this.lightOffset) return;
    key.target.position.set(head.x, 0, head.z);
    key.position.copy(key.target.position).add(this.lightOffset);
    key.target.updateMatrixWorld();
  }

  buildLighting() {
    const { hallW: W, hallD: D, hallH: H } = LAYOUT;

    // A real location carries its own look, so it only wants a key for contact
    // shadows plus a soft fill -- no fake high-bay fixtures, no dark hangar
    // hemisphere fighting the office's white walls.
    if (this.site) {
      // Outdoors the site says what the sky is doing (see Terrain.lighting):
      // a sun and a sky hemisphere in the weather's colour. Indoors, a warm
      // key for contact shadows and a soft fill under the office's own look.
      const L = this.site.lighting || null;
      const hemi = L
        ? new THREE.HemisphereLight(L.hemi.sky, L.hemi.ground, L.hemi.intensity)
        : new THREE.HemisphereLight(0xf0f4f8, 0x6b6259, 1.0);
      this.root.add(hemi);
      this.hemisphereLight = hemi;
      const key = new THREE.DirectionalLight(L ? L.sun.color : 0xfff4e2, L ? L.sun.intensity : 1.35);
      key.position.set(-18, 7, -1);
      key.castShadow = true;
      // 1024, not 2048, and a 10 m box rather than 14. Because the box follows
      // the operator (see `followLight`) the texels land where they are looked
      // at, so the smaller map is not visibly softer -- and the shadow pass was
      // measured at 3.0 ms of a 7.9 ms frame, the single largest line item
      // after the office geometry itself.
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 1;
      key.shadow.camera.far = 26;
      const S = 5.0;
      Object.assign(key.shadow.camera, { left: -S, right: S, top: S, bottom: -S });
      key.shadow.camera.updateProjectionMatrix();
      key.shadow.bias = -0.0006;
      key.shadow.normalBias = 0.018;
      this.root.add(key, key.target);
      this.keyLight = key;
      // The bays are spread over 40 m of floor, so a fixed shadow box either
      // covers the building at uselessly low resolution or covers one room and
      // leaves the other seven bays with no contact shadow at all. Move the box
      // with the operator instead and keep it small: see `followLight()`.
      this.lightOffset = L
        ? new THREE.Vector3(L.sun.dir[0], L.sun.dir[1], L.sun.dir[2]).multiplyScalar(12)
        : new THREE.Vector3(-7, 6, -3);
      const fill = new THREE.DirectionalLight(L ? L.hemi.sky : 0xd8e6f5, L ? 0.25 : 0.5);
      fill.position.set(6, 6, 8);
      this.root.add(fill);
      this.fillLight = fill;
      return;
    }

    // Three lights, total. WebGL forward rendering pays for every light on
    // every fragment of every object, so the high-bay fixtures are faked with
    // unlit emissive panels rather than real point lights -- which is also
    // what keeps this comfortable at 72/90 Hz on a Quest.
    this.root.add(new THREE.HemisphereLight(0xaec6de, 0x33302c, 1.15));

    // A single 36 m shadow map over the whole hall works out to a few
    // centimetres per texel, which is mush at bench distance. Instead the
    // shadow volume is small and rides with the operator: crisp contact
    // shadows where you are working, none at the far wall where nobody looks.
    const key = new THREE.DirectionalLight(0xfff1d8, 2.0);
    key.position.set(9, 15, 7);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 46;
    const S = 8.5;
    Object.assign(key.shadow.camera, { left: -S, right: S, top: S, bottom: -S });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.018;
    this.root.add(key);
    this.root.add(key.target);
    this.keyLight = key;

    const fill = new THREE.DirectionalLight(0x7fa6cc, 0.72);
    fill.position.set(-10, 9, -9);
    this.root.add(fill);

    // overhead high-bay fixtures -- emissive only
    const stripMat = glow(0xffeccd, 0.95);
    const strips = [];
    const housings = [];
    for (let ix = 0; ix < 4; ix++) {
      for (let iz = 0; iz < 3; iz++) {
        const x = -W / 2 + W * ((ix + 0.5) / 4);
        const z = -D / 2 + D * ((iz + 0.5) / 3);
        strips.push([x, H - 1.1, z]);
        housings.push([x, H - 1.0, z]);
      }
    }
    this.root.add(instanced(new THREE.BoxGeometry(2.6, 0.06, 0.4), stripMat, strips));
    this.root.add(instanced(new THREE.BoxGeometry(2.8, 0.16, 0.55), M.truss, housings));
  }

  /* ---- central hub ----------------------------------------------- */

  buildHub() {
    const hub = new THREE.Group();

    // raised platform
    const plat = new THREE.Mesh(
      new THREE.CylinderGeometry(3.1, 3.25, 0.07, 48),
      mat(0x232a33, 0.85, 0.15),
    );
    plat.position.y = 0.035;
    plat.receiveShadow = true;
    hub.add(plat);
    this.colliders.push(plat);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(3.12, 0.025, 6, 64),
      glow(0x31c8ff, 0.55),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.075;
    hub.add(ring);
    this.hubRing = ring;

    // central column
    hub.add(cyl(0.28, 2.5, mat(0x1b2129, 0.8, 0.35), 0, 1.32, 0));
    hub.add(cyl(0.42, 0.08, M.metalDark, 0, 0.11, 0));
    hub.add(cyl(0.42, 0.08, M.metalDark, 0, 2.58, 0));

    // four-sided mission board
    this.boardFaces = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const face = new THREE.Group();
      // Four faces form a closed box: any wider and they would intersect each
      // other at the corners and you would read the far side through the near.
      const panel = box(1.16, 1.25, 0.04, mat(0x0d1319, 0.8, 0.2), 0, 0, 0);
      face.add(panel);
      const lbl = makeLabel('임무 선택', {
        width: 1.08,
        height: 1.15,
        color: '#e6edf4',
        sub: `${BRAND.short} · MISSION BOARD`,
        accent: '#39d98a',
        bg: '#0d1319',
        px: 340,
      });
      lbl.position.z = 0.025;
      face.add(lbl);
      face.position.set(Math.sin(a) * 0.58, 1.85, Math.cos(a) * 0.58);
      face.rotation.y = a;
      hub.add(face);
      this.boardFaces.push({ face, lbl });
    }

    // hanging banner overhead
    const banner = makeLabel(BRAND.name, {
      width: 7.5,
      height: 0.95,
      color: '#31c8ff',
      sub: `${BRAND.en}  ·  ${BRAND.taglineEn}`,
      bg: '#0a0f14',
      accent: '#31c8ff',
      px: 300,
    });
    banner.position.set(0, 4.35, 0);
    hub.add(banner);
    // A second, cross-facing banner reads as a bright hairline when seen
    // edge-on from the floor, so one banner it is.
    for (const sx of [-1, 1]) {
      hub.add(box(0.03, 0.85, 0.03, M.metalDark, sx * 3.7, 4.8, 0));
    }

    if (this.site) {
      // Small enough to walk around: the aisle between the two rows is only
      // about four metres wide.
      const [hx, hz, hs] = this.site.spec.hub;
      hub.position.set(hx, this.site.spec.floorY, hz);
      hub.scale.setScalar(hs);
    } else {
      hub.position.set(0, 0, 0);
    }
    this.root.add(hub);
    this.hub = hub;
  }

  setHubText(title, sub) {
    if (!this.boardFaces) return;
    for (const b of this.boardFaces) {
      const fresh = makeLabel(title, {
        width: 1.08,
        height: 1.15,
        color: '#e6edf4',
        sub,
        accent: '#39d98a',
        bg: '#0d1319',
        px: 340,
      });
      b.lbl.material.map = fresh.material.map;
      b.lbl.material.needsUpdate = true;
      fresh.geometry.dispose();
    }
  }

  /* ---- background dressing --------------------------------------- */

  buildDressing() {
    const { hallW: W, hallD: D } = LAYOUT;
    const put = (o, x, z, ry = 0) => {
      o.position.set(x, 0, z);
      o.rotation.y = ry;
      this.root.add(o);
      return o;
    };

    put(shelfUnit(1.8, 2.2, 0.5), -W / 2 + 0.85, -4.5, Math.PI / 2);
    put(shelfUnit(1.8, 2.2, 0.5), -W / 2 + 0.85, -2.4, Math.PI / 2);
    put(shelfUnit(1.8, 2.2, 0.5), W / 2 - 0.85, 3.2, -Math.PI / 2);
    put(lockerBank(4), -W / 2 + 0.6, 4.6, Math.PI / 2);
    put(lockerBank(3), W / 2 - 0.6, -3.4, -Math.PI / 2);

    // crate stacks in the corners
    const stacks = [
      [-W / 2 + 2.2, -D / 2 + 2.0],
      [W / 2 - 2.2, -D / 2 + 2.0],
      [-W / 2 + 2.2, D / 2 - 2.0],
      [W / 2 - 2.2, D / 2 - 2.0],
    ];
    stacks.forEach(([x, z], i) => {
      let y = 0;
      const n = 2 + (i % 2);
      for (let k = 0; k < n; k++) {
        const c = crate(0.78, 0.5, 0.56, k % 2 ? PALETTE.olive : PALETTE.oliveDark);
        c.position.set(x + (Math.random() - 0.5) * 0.12, y, z + (Math.random() - 0.5) * 0.12);
        c.rotation.y = (Math.random() - 0.5) * 0.5;
        this.root.add(c);
        y += 0.5;
      }
    });

    // ceiling conduit runs
    for (const sx of [-1, 1]) {
      const pipe = cyl(0.07, D - 2, mat(0x3a4048, 0.7, 0.6), sx * 8.5, LAYOUT.hallH - 1.7, 0);
      pipe.rotation.x = Math.PI / 2;
      this.root.add(pipe);
      const pipe2 = cyl(0.05, D - 2, mat(0x5a4b30, 0.75, 0.4), sx * 8.5, LAYOUT.hallH - 1.9, 0.2);
      pipe2.rotation.x = Math.PI / 2;
      this.root.add(pipe2);
    }

    // floor safety text near the spawn
    const warn = makeLabel('SAFETY GLASSES REQUIRED BEYOND THIS POINT', {
      width: 4.6,
      height: 0.34,
      color: '#c9a227',
      px: 220,
      font: 700,
    });
    warn.rotation.x = -Math.PI / 2;
    warn.position.set(0, 0.008, 4.2);
    this.root.add(warn);
  }

  /* ---- stations --------------------------------------------------- */

  buildStations(specs) {
    if (this.site) {
      const slots = this.site.spec.stations;
      const field = this.site.spec.kind === 'terrain';
      specs.forEach((spec, i) => {
        const slot = slots[i % slots.length];
        const st = new Station(spec, [slot.x, slot.z], {
          rot: slot.rot,
          compact: true,
          field,
          // The levelled pad under a field station, the floor slab indoors.
          y: this.site.groundY ? this.site.groundY(slot.x, slot.z) : this.site.spec.floorY,
        });
        this.root.add(st.group);
        this.stations.push(st);
        dressStation(st, field ? 'field' : 'office');
        st.setState('idle');
      });
      return;
    }

    // Eight bays in a ring, hub in the middle -- every station is a short walk.
    const slots = [
      [-12.4, -8.2],
      [-4.3, -10.4],
      [4.3, -10.4],
      [12.4, -8.2],
      [-12.4, 8.2],
      [-4.3, 10.4],
      [4.3, 10.4],
      [12.4, 8.2],
    ];
    specs.forEach((spec, i) => {
      const st = new Station(spec, slots[i % slots.length]);
      this.root.add(st.group);
      this.stations.push(st);
      dressStation(st);
      st.setState('idle');
    });
  }

  /**
   * Keep the shadow volume centred on wherever the operator is standing.
   *
   * Snapped to the shadow map's own texel grid, not placed at the head. On a
   * monitor the head only moves when the operator walks, so a shadow box that
   * tracks it exactly is fine. In a headset the head never holds still -- it
   * sways a few millimetres every frame just standing there -- and dragging
   * the box along with it slid the texel grid under every shadow edge by a
   * fraction of a texel each frame. The edges crawled and shimmered, which is
   * the kind of thing a first-time visitor cannot name but does notice. So the
   * box is only ever moved in whole texels along the light's own axes, where a
   * texel is exactly the projection of one map pixel: the grid never lands
   * anywhere it was not before, and the shadows hold still until the operator
   * actually walks a texel.
   */
  followShadow(pos) {
    const k = this.keyLight;
    if (!k) return;
    const cam = k.shadow.camera;
    const texel = (cam.right - cam.left) / k.shadow.mapSize.x;
    // Project the wanted target onto the light's screen axes, round, and take
    // the difference back into world space.
    const r = pos.x * _shadowR.x + pos.z * _shadowR.z;
    const u = pos.x * _shadowU.x + pos.z * _shadowU.z;
    const ri = Math.round(r / texel);
    const ui = Math.round(u / texel);
    // Same cell as last frame: nothing to do, and no matrix to rebuild. This is
    // the common case in a headset -- it is the sway.
    if (ri === this._shadowCell.x && ui === this._shadowCell.y) return;
    this._shadowCell.set(ri, ui);
    const dr = ri * texel - r;
    const du = ui * texel - u;
    const tx = pos.x + dr * _shadowR.x + du * _shadowU.x;
    const ty = dr * _shadowR.y + du * _shadowU.y;
    const tz = pos.z + dr * _shadowR.z + du * _shadowU.z;
    k.target.position.set(tx, ty, tz);
    k.position.set(tx + SHADOW_OFFSET.x, ty + SHADOW_OFFSET.y, tz + SHADOW_OFFSET.z);
    k.target.updateMatrixWorld();
  }

  update(dt, t) {
    if (this.hubRing) this.hubRing.material.opacity = 0.35 + Math.sin(t * 1.6) * 0.18;
  }

  /** Nearest station to a world position, plus its distance. */
  nearest(pos) {
    let best = null;
    let bd = Infinity;
    for (const s of this.stations) {
      const d = s.standPoint.distanceTo(pos);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return { station: best, dist: bd };
  }
}

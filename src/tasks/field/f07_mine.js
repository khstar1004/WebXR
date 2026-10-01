import * as THREE from 'three';
import { P, mineDetector, markerFlag, fieldButton, fieldPlacard, worldAt } from './helpers.js';
import { mat, M, glow, makeLabel } from '../../world/materials.js';
import { setLamp } from '../helpers.js';

/**
 * FIELD 07 -- LANE SWEEP (M003 도구 사용)
 *
 * A six-by-four lane, three mines under it in places drawn per run, a
 * detector and a bag of flags. Sweep, find, mark, clear. The tool is what
 * this is about: a policy has to learn to *hold* the detector head over the
 * ground, and the recording is the head's path relative to what it found.
 */
const MINES = 3;
const LANE = { w: 6, d: 4, z0: 3 };
const _hp = new THREE.Vector3();

export default {
  id: 'f07_mine',
  index: 7,
  title: '지뢰 탐지 및 표지',
  en: 'LANE SWEEP',
  taxonomy: 'M003',
  desc: '탐지기로 6×4 m 통로를 훑어 매설 지뢰 3개를 찾고, 위치마다 표지 깃발을 꽂은 뒤 통로 개척을 보고한다.',
  primitives: ['grasp', 'inspect', 'place', 'classify', 'press'],
  color: '#e8503a',
  difficulty: 3,
  par: 130,
  load: 3,
  targets: 'EOD 로봇 · 지뢰탐지 UGV (도구 사용)',

  build(ctx) {
    const { root, world } = ctx;
    fieldPlacard(ctx, '지뢰 탐지 및 표지', 'M003 · LANE SWEEP · 3 MINES', { x: 1.3, z: 0.9 });

    // the lane: four stakes and white tape, on the ground out front
    const stake = mat(0x4a4036, 0.85, 0.1);
    const tape = glow(0xe6edf4, 0.85);
    const corners = [
      [-LANE.w / 2, LANE.z0],
      [LANE.w / 2, LANE.z0],
      [LANE.w / 2, LANE.z0 + LANE.d],
      [-LANE.w / 2, LANE.z0 + LANE.d],
    ];
    const laneGroup = new THREE.Group();
    laneGroup.name = 'mine_lane';
    corners.forEach(([x, z], i) => {
      const p = worldAt(ctx, x, z);
      laneGroup.add(P.cyl(0.02, 0.6, stake, p.x, p.y + 0.3, p.z));
      const [nx, nz] = corners[(i + 1) % 4];
      const q = worldAt(ctx, nx, nz);
      const len = p.distanceTo(q);
      const seg = P.box(0.03, 0.05, len, tape, (p.x + q.x) / 2, (p.y + q.y) / 2 + 0.55, (p.z + q.z) / 2);
      seg.lookAt(q.x, q.y + 0.55, q.z);
      laneGroup.add(seg);
    });
    const sign = makeLabel('MINES · 지뢰 지대', { width: 1.6, height: 0.3, color: '#e8503a', px: 220, font: 800 });
    const sp = worldAt(ctx, 0, LANE.z0 - 0.5);
    sign.position.set(sp.x, sp.y + 0.02, sp.z);
    sign.rotation.x = -Math.PI / 2;
    sign.rotation.z = ctx.station.rot;
    laneGroup.add(sign);
    world.scene.add(laneGroup);
    (ctx.station.extras ||= []).push(laneGroup);

    // kit: detector and three flags on a crate
    const crate = P.crate(0.9, 0.5, 0.55);
    crate.position.set(-0.9, 0, 0.2);
    root.add(crate);
    const top = P.box(0.9, 0.01, 0.55, new THREE.MeshBasicMaterial({ visible: false }), -0.9, 0.505, 0.2);
    top.visible = false;
    root.add(top);
    world.addCollider(top);
    const det = mineDetector();
    det.position.set(-0.9, 0.51, 0.2);
    det.rotation.y = 0.4;
    root.add(det);
    const gDet = world.addGrabbable(det, { tag: 'detector', label: '지뢰 탐지기', mass: 2.4 });
    const flags = [];
    for (let i = 0; i < MINES; i++) {
      const f = markerFlag();
      f.position.set(0.5 + i * 0.16, 0.0, 0.7);
      root.add(f);
      flags.push(world.addGrabbable(f, { tag: 'flag' + i, label: `표지 깃발 ${i + 1}`, mass: 0.1 }));
    }
    // the mines: hidden until found; each is a snap zone for a flag
    const mines = [];
    for (let i = 0; i < MINES; i++) {
      const a = P.anchor('mine' + i, 0, 0.01, 0);
      world.scene.add(a);
      (ctx.station.extras ||= []).push(a);
      const z = world.addZone(a, {
        accepts: flags.map((f) => f.tag),
        // A marker is planted into a patch of soil, not a precision socket.
        // Leave enough tolerance for the flag's delayed light-mass follow to
        // settle inside the ring under low frame rates and wind-heavy runs.
        radius: 0.32,
        label: 'mine_zone' + i,
        lock: true,
        primitive: 'classify',
        requireUpright: true,
      });
      z.enabled = false;
      if (z.ghost) z.ghost.visible = false;
      // a small disc that appears where the detector found it
      const mark = new THREE.Mesh(
        new THREE.RingGeometry(0.22, 0.28, 24),
        new THREE.MeshBasicMaterial({ color: 0xe8503a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
      );
      mark.rotation.x = -Math.PI / 2;
      mark.position.y = 0.03;
      mark.visible = false;
      a.add(mark);
      mines.push({ anchor: a, zone: z, mark, found: false });
    }
    const clear = fieldButton(ctx, 0.9, 0.35, 'lane_clear', 'CLEAR');
    const lamp = det.userData.parts.lamp;
    const headA = det.userData.anchors.head;

    ctx.refs = { gDet, flags, mines, clear };

    return {
      arm() {
        // Fresh positions each run, kept a metre and a half apart.
        const placed = [];
        for (const m of mines) {
          let lx = 0;
          let lz = 0;
          for (let tries = 0; tries < 40; tries++) {
            lx = -LANE.w / 2 + 0.6 + ctx.run.rand() * (LANE.w - 1.2);
            lz = LANE.z0 + 0.6 + ctx.run.rand() * (LANE.d - 1.2);
            if (placed.every((p) => Math.hypot(p[0] - lx, p[1] - lz) > 1.5)) break;
          }
          placed.push([lx, lz]);
          m.anchor.position.copy(worldAt(ctx, lx, lz, 0.01));
          m.found = false;
          m.zone.enabled = false;
          m.mark.visible = false;
          if (m.zone.ghost) m.zone.ghost.visible = false;
        }
        ctx.state.found = 0;
        ctx.state.sweep = 0;
      },
      reset() {
        gDet.reset();
        flags.forEach((f) => f.reset());
        mines.forEach((m) => {
          m.zone.clear();
          m.zone.enabled = false;
          m.mark.visible = false;
          m.found = false;
        });
        clear.button.reset();
        setLamp(lamp, 0x2a2f36, 1);
        ctx.state.found = 0;
      },
      update(dt) {
        if (!ctx.api.isActive() || !gDet.held) {
          if (!gDet.held) setLamp(lamp, 0x2a2f36, 1);
          return;
        }
        headA.getWorldPosition(_hp);
        ctx.state.sweep += dt;
        let nearest = Infinity;
        for (const m of mines) {
          const d = Math.hypot(_hp.x - m.anchor.position.x, _hp.z - m.anchor.position.z);
          nearest = Math.min(nearest, d);
          if (!m.found && d < 0.45 && _hp.y - m.anchor.position.y < 0.55) {
            m.found = true;
            m.zone.enabled = true;
            m.mark.visible = true;
            if (m.zone.ghost) m.zone.ghost.visible = true;
            ctx.state.found++;
            world.emit('inspect', { object: 'mine' + mines.indexOf(m), primitive: 'inspect', n: ctx.state.found, found: true });
            ctx.api.ok(`지뢰 탐지 ${ctx.state.found}/${MINES}`, '깃발로 표지하십시오');
          }
        }
        // The lamp reads the field: dark far away, amber close, red over one.
        const k = Math.max(0, 1 - nearest / 1.2);
        setLamp(lamp, nearest < 0.45 ? 0xff5f6d : k > 0.2 ? 0xffb547 : 0x2a2f36, 1);
      },
      steps: [
        {
          id: 'take_detector',
          label: '탐지기 들기',
          hint: '탄약상자 위 탐지기를 집으십시오',
          on: (e, d) => e === 'grasp' && d.object === 'detector',
        },
        {
          id: 'sweep',
          label: '통로를 훑어 지뢰 3개 탐지',
          hint: '탐지 헤드를 지면 가까이 대고 흰 테이프 안을 천천히 훑으십시오 · 램프가 붉어지면 탐지',
          need: MINES,
          on: (e, d) => e === 'inspect' && d.found === true,
        },
        {
          id: 'mark',
          label: '탐지 위치 3곳에 표지 깃발 꽂기',
          hint: '탐지기를 내려놓고 깃발을 붉은 링 안에 세우십시오',
          need: MINES,
          anyOrder: true,
          on: (e, d) => e === 'snap' && String(d.zone).startsWith('mine_zone'),
        },
        {
          id: 'clear',
          label: '통로 개척 보고 (CLEAR)',
          hint: '상자 옆 CLEAR 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'lane_clear',
          done: () => ctx.api.event('lane', { mines: MINES, sweep_s: Math.round(ctx.state.sweep * 10) / 10 }),
        },
      ],
    };
  },
};

import * as THREE from 'three';
import { P, gate, fieldButton, fieldPlacard, worldAt } from './helpers.js';
import { mat, M, glow, makeLabel } from '../../world/materials.js';

/**
 * FIELD 08 -- POSITION ENTRY (W001 전신 복합)
 *
 * Whole body, in sequence: approach the bunker, work the door latch, step
 * inside, pick up and read the item on the table, come out, call it clear.
 * Locomotion and manipulation in one episode, which is the point of the
 * W series -- the seam between the two is where single-purpose policies fail.
 */
const _v = new THREE.Vector3();
const _h = new THREE.Vector3();

export default {
  id: 'f08_entry',
  index: 8,
  title: '진지 진입',
  en: 'POSITION ENTRY',
  taxonomy: 'W001',
  desc: '진지 출입문의 빗장을 열고 진입하여 내부의 문서 상자를 확인한 뒤 나와서 진입 완료를 보고한다.',
  primitives: ['carry', 'latch', 'grasp', 'inspect', 'press'],
  color: '#8fd45f',
  difficulty: 2,
  par: 80,
  load: 0,
  targets: '휴머노이드 (전신 복합 · CQB)',

  build(ctx) {
    const { root, world } = ctx;
    fieldPlacard(ctx, '진지 진입', 'W001 · POSITION ENTRY', { x: 1.3, z: 0.9 });

    // The position: a sandbagged shelter 4 x 3 m, out front, door facing us.
    const wallM = mat(0x8a7a52, 0.95, 0.02, { detail: 'fabric' });
    const shelter = new THREE.Group();
    shelter.name = 'bunker';
    const W = 4.2;
    const D = 3.2;
    const H = 2.15;
    const bagRun = (len, along, x, z, rotY) => {
      const n = Math.round(len / 0.58);
      for (let row = 0; row < 8; row++) {
        for (let i = 0; i < n; i++) {
          const off = -len / 2 + 0.29 + i * 0.58 + (row % 2 ? 0.29 : 0);
          if (off + 0.29 > len / 2 + 0.05) continue;
          const b = P.box(0.56, 0.26, 0.4, wallM, 0, 0, 0);
          b.position.set(x + (along === 'x' ? off : 0), 0.13 + row * 0.26, z + (along === 'z' ? off : 0));
          b.rotation.y = rotY;
          b.castShadow = true;
          shelter.add(b);
        }
      }
    };
    // back and sides; the front has the doorway in it
    bagRun(W, 'x', 0, -D / 2, 0);
    bagRun(D, 'z', -W / 2, 0, Math.PI / 2);
    bagRun(D, 'z', W / 2, 0, Math.PI / 2);
    bagRun(1.5, 'x', -W / 2 + 0.75, D / 2, 0);
    bagRun(1.5, 'x', W / 2 - 0.75, D / 2, 0);
    // roof: timbers and a tarp
    const roof = P.box(W + 0.4, 0.08, D + 0.4, mat(0x3f4a35, 0.96, 0), 0, H + 0.04, 0);
    roof.castShadow = true;
    shelter.add(roof);
    for (let i = 0; i < 5; i++) shelter.add(P.box(0.12, 0.12, D + 0.3, mat(0x6b5535, 0.9, 0), -W / 2 + 0.4 + i * (W - 0.8) / 4, H - 0.06, 0));
    // the door: a timber frame and a plank door that swings on a latch
    const frame = M.metalDark;
    shelter.add(P.box(0.08, H, 0.08, frame, -0.6, H / 2, D / 2));
    shelter.add(P.box(0.08, H, 0.08, frame, 0.6, H / 2, D / 2));
    shelter.add(P.box(1.28, 0.08, 0.08, frame, 0, H - 0.04, D / 2));
    const door = new THREE.Group();
    const plank = mat(0x6b5535, 0.9, 0);
    for (let i = 0; i < 5; i++) door.add(P.box(0.2, H - 0.2, 0.04, plank, 0.12 + i * 0.22, (H - 0.2) / 2, 0));
    door.add(P.box(1.08, 0.08, 0.05, frame, 0.56, 0.4, 0.03));
    door.add(P.box(1.08, 0.08, 0.05, frame, 0.56, H - 0.6, 0.03));
    const bar = P.box(0.22, 0.06, 0.05, mat(0xb08a4a, 0.4, 0.8), 0.98, H / 2, 0.04);
    door.add(bar);
    door.position.set(-0.56, 0.02, D / 2 + 0.03);
    shelter.add(door);
    // inside: a table with the document case, and a lamp
    const table = P.box(0.9, 0.04, 0.5, mat(0x6b5535, 0.9, 0), 0, 0.74, -0.7);
    shelter.add(table);
    for (const [x, z] of [[-0.4, -0.9], [0.4, -0.9], [-0.4, -0.5], [0.4, -0.5]]) shelter.add(P.box(0.05, 0.72, 0.05, frame, x, 0.36, z));
    const tableTop = P.box(0.9, 0.01, 0.5, new THREE.MeshBasicMaterial({ visible: false }), 0, 0.765, -0.7);
    tableTop.visible = false;
    shelter.add(tableTop);
    world.addCollider(tableTop);
    const lamp = P.sph(0.07, glow(0xffe0a0, 0.95), 0, H - 0.35, 0);
    shelter.add(lamp);
    const light = new THREE.PointLight(0xffd9a0, 6, 6, 2);
    light.position.set(0, H - 0.4, 0);
    shelter.add(light);
    const stencil = makeLabel('OP · 진지 3', { width: 0.9, height: 0.25, color: '#e6edf4', px: 200, font: 800 });
    stencil.position.set(0, H - 0.35, D / 2 + 0.25);
    shelter.add(stencil);

    const at = worldAt(ctx, 0, 7.5);
    shelter.position.copy(at);
    shelter.rotation.y = ctx.station.rot + Math.PI; // door toward the station
    world.scene.add(shelter);
    (ctx.station.extras ||= []).push(shelter);
    shelter.updateMatrixWorld(true);

    // The walls are walls: the walk mask learns them, doorway excepted, so
    // the only way in is through the door -- on foot, by stick or by arc.
    const mask = ctx.site?.mask;
    if (mask) {
      const yaw = shelter.rotation.y;
      const wall = (lx, lz, w, d) => {
        _v.set(lx, 0, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(at);
        mask.blockRect(_v.x, _v.z, yaw, w, d);
      };
      wall(0, -D / 2, W, 0.5);
      wall(-W / 2, 0, 0.5, D);
      wall(W / 2, 0, 0.5, D);
      wall(-W / 2 + 0.75, D / 2, 1.5, 0.5);
      wall(W / 2 - 0.75, D / 2, 1.5, 0.5);
    }

    const latch = world.addLatch(door, {
      axis: new THREE.Vector3(0, 1, 0),
      openAngle: -Math.PI * 0.55,
      label: 'bunker_door',
      radius: 0.1,
    });

    // the document case on the table, and where it goes back
    const docs = P.authored('clipboard', 0.3, 0.05, 0.4) || P.crate(0.3, 0.06, 0.4, 0x353b2d);
    tableTop.getWorldPosition(_v);
    docs.position.set(_v.x, _v.y + 0.005, _v.z);
    world.scene.add(docs);
    const gDocs = world.addGrabbable(docs, { tag: 'intel_docs', label: '문서 상자', mass: 0.6 });

    const outside = gate(ctx, 0, 5.1, { label: 'DOOR', sub: 'ENTRY POINT', radius: 1.3, color: '#8fd45f', flag: false });
    const inside = gate(ctx, 0, 8.0, { label: 'IN', radius: 1.2, color: '#8fd45f', flag: false });
    const clear = fieldButton(ctx, 1.4, 4.6, 'entry_clear', 'CLEAR');

    ctx.refs = { latch, gDocs, outside, inside, clear };

    return {
      reset() {
        latch.reset();
        gDocs.reset();
        clear.button.reset();
        outside.setState('idle');
        inside.setState('idle');
        ctx.state.insT = 0;
        ctx.state.inspected = false;
      },
      update(dt) {
        if (!ctx.api.isActive() || ctx.state.inspected) return;
        if (!gDocs.held) {
          ctx.state.insT = 0;
          return;
        }
        gDocs.object.getWorldPosition(_v);
        ctx.api.head(_h);
        if (_v.distanceTo(_h) > 0.55) {
          ctx.state.insT = 0;
          return;
        }
        ctx.state.insT = (ctx.state.insT || 0) + dt;
        if (ctx.state.insT > 0.6) {
          ctx.state.inspected = true;
          gDocs.highlight(0x39d98a, 0.7);
          world.emit('inspect', { object: 'intel_docs', primitive: 'inspect', n: 1 });
          ctx.api.ok('문서 확인', 'INTEL · READ');
        }
      },
      steps: [
        {
          id: 'approach',
          label: '진지 출입문 앞으로 접근',
          hint: '녹색 링(DOOR)까지 이동하십시오',
          enter: () => outside.setState('active'),
          check: () => outside.check(),
          done: () => outside.setState('done'),
        },
        {
          id: 'open',
          label: '빗장을 열어 문 개방',
          hint: '문의 놋쇠 빗장을 클릭/잡아 젖히십시오',
          on: (e, d) => e === 'latch' && d.id === 'bunker_door' && d.state === 'open',
          done: () => inside.setState('active'),
        },
        {
          id: 'enter',
          label: '진지 내부로 진입',
          hint: '열린 문을 지나 안쪽 링(IN)까지 들어가십시오',
          check: () => inside.check(),
          done: () => inside.setState('done'),
        },
        {
          id: 'inspect',
          label: '탁자 위 문서 상자를 들어 확인',
          hint: '문서 상자를 집어 얼굴 가까이 가져가십시오',
          on: (e, d) => e === 'inspect' && d.object === 'intel_docs',
        },
        {
          id: 'exit',
          label: '진지 밖으로 이탈',
          hint: '문서를 내려놓고 문 밖 링(DOOR)으로 나오십시오',
          enter: () => outside.setState('active'),
          check: () => outside.check() && !gDocs.held,
          done: () => outside.setState('done'),
        },
        {
          id: 'clear',
          label: '진입 완료 보고 (CLEAR)',
          hint: '문 옆 CLEAR 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'entry_clear',
        },
      ],
    };
  },
};

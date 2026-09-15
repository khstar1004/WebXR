import * as THREE from 'three';
import * as P from '../world/props.js';
import { placard, shuffle } from './helpers.js';
import { makeLabel, glow, M, mat } from '../world/materials.js';

const POOL = ['magazine', 'ifak', 'compass', 'flashlight', 'canteen', 'nvg'];
const KIT_MASS = { magazine: 0.5, ifak: 0.45, compass: 0.12, flashlight: 0.25, canteen: 1.1, nvg: 0.6 };
const POUCH_NAMES = ['좌상 파우치', '우상 파우치', '좌하 파우치', '우하 파우치'];

/**
 * TASK 05 -- LOADOUT PREPARATION
 * Same grasp-and-place shape as the medkit, but the destination is
 * position-specific: the checklist says which pouch, not just which item.
 * That turns a sort into an alignment problem.
 */
export default {
  id: 't05_loadout',
  index: 5,
  title: '개인 장구 결속',
  en: 'LOADOUT PREPARATION',
  desc: '결속표에 지정된 파우치 위치에 맞추어 개인 장구를 전투조끼에 장착한다.',
  primitives: ['grasp', 'align', 'sort', 'place', 'press'],
  color: '#9c8b66',
  difficulty: 2,
  par: 65,

  build(ctx) {
    const { root, world } = ctx;

    // ---- vest on a stand ------------------------------------------------
    const vest = P.vestRig();
    vest.position.set(0, 0.6, -0.15);
    root.add(vest);

    // ---- supply bench ----------------------------------------------------
    const b = P.workbench(1.7, 0.7, 0.92);
    b.position.set(0, 0, 1.15);
    b.rotation.y = Math.PI;
    root.add(b);
    world.addCollider(b.userData.top);
    const y = b.userData.surfaceY;

    const items = {};
    POOL.forEach((kind, i) => {
      const m = P.gearItem(kind);
      const col = i % 3;
      const row = Math.floor(i / 3);
      m.position.set(-0.55 + col * 0.55, y, 1.32 - row * 0.28);
      root.add(m);
      items[kind] = world.addGrabbable(m, {
        tag: 'kit_' + kind,
        label: m.userData.spec.label,
        mass: KIT_MASS[kind] ?? 0.4,
      });
    });

    // ---- checklist board --------------------------------------------------
    const board = new THREE.Group();
    board.add(P.box(1.05, 0.7, 0.03, glow(0x0d1319), 0, 0, 0));
    board.add(P.box(1.1, 0.04, 0.06, M.metalDark, 0, 0.36, 0));
    board.add(P.cyl(0.04, 1.35, M.metalDark, 0, -1.0, 0));
    board.add(P.cyl(0.22, 0.03, M.metalDark, 0, -1.66, 0));
    const clLabel = makeLabel('결속표', {
      width: 1.0,
      height: 0.64,
      color: '#e6edf4',
      sub: 'PRESS TO REVEAL',
      accent: '#9c8b66',
      bg: '#0d1319',
      px: 380,
    });
    clLabel.position.z = 0.017;
    board.add(clLabel);
    board.position.set(-1.55, 1.72, 0.25);
    board.rotation.y = 0.6;
    root.add(board);

    const btnMesh = P.cyl(0.032, 0.018, mat(0x1e7a4a, 0.5, 0.2), -1.32, 0.94, 0.62);
    root.add(btnMesh);
    root.add(P.cyl(0.045, 0.008, M.metalDark, -1.32, 0.93, 0.62));
    root.add(P.cyl(0.05, 0.9, M.metalDark, -1.32, 0.47, 0.62));
    const clBtn = world.addButton(btnMesh, { label: 'checklist', radius: 0.06, travel: 0.01 });

    placard(ctx, '개인 장구 결속', 'MOLLE POUCH ASSIGNMENT', { x: 1.35, y: 0.94, z: 0.75, w: 0.6 });

    // ---- pouch zones ------------------------------------------------------
    const zones = vest.userData.anchors.slots.map((a, i) =>
      world.addZone(a, {
        accepts: POOL.map((k) => 'kit_' + k),
        radius: 0.13,
        label: 'pouch' + i,
        lock: true,
        primitive: 'place',
        onSnap: (g, z) => {
          const want = ctx.state.assign?.[i];
          if (g.tag === want) return;
          ctx.api.fail(`${POUCH_NAMES[i]} 지정 품목이 아닙니다`);
          setTimeout(() => {
            z.contents = z.contents.filter((c) => c !== g);
            g.reset();
          }, 280);
        },
      }),
    );

    // ---- readiness button ---------------------------------------------------
    const rdyMesh = P.cyl(0.035, 0.02, mat(0x8a2b2b, 0.5, 0.2), 1.35, 0.94, 0.45);
    root.add(rdyMesh);
    root.add(P.cyl(0.05, 0.008, M.metalDark, 1.35, 0.93, 0.45));
    root.add(P.cyl(0.05, 0.9, M.metalDark, 1.35, 0.47, 0.45));
    const rdyLbl = makeLabel('READY', { width: 0.14, height: 0.04, color: '#ffb547', px: 110 });
    rdyLbl.rotation.x = -Math.PI / 2;
    rdyLbl.position.set(1.35, 0.935, 0.56);
    root.add(rdyLbl);
    const rdyBtn = world.addButton(rdyMesh, { label: 'loadout_ready', radius: 0.06, travel: 0.011 });

    const setChecklist = (lines) => {
      const fresh = makeLabel(lines[0], {
        width: 1.0,
        height: 0.64,
        color: '#e6edf4',
        sub: lines.slice(1).join('   '),
        accent: '#9c8b66',
        bg: '#0d1319',
        px: 380,
      });
      clLabel.material.map = fresh.material.map;
      clLabel.material.needsUpdate = true;
      fresh.geometry.dispose();
    };

    ctx.refs = { items, zones, clBtn, rdyBtn, setChecklist };

    /* ---------------------------------------------------------------- */

    return {
      arm() {
        const pick = ctx.run.shuffle(POOL).slice(0, 4);
        ctx.state.assign = pick.map((k) => 'kit_' + k);
        ctx.state.assignNames = pick.map((k) => P.GEAR[k].label);
        setChecklist(['결속표', '? · ? · ? · ?']);
      },

      reset() {
        Object.values(items).forEach((g) => g.reset());
        zones.forEach((z) => z.clear());
        clBtn.reset();
        rdyBtn.reset();
        setChecklist(['결속표', 'PRESS TO REVEAL']);
      },

      steps: [
        {
          id: 'read_checklist',
          label: '결속표 확인',
          hint: '좌측 녹색 버튼을 눌러 파우치별 지정 품목을 확인하십시오',
          on: (e, d) => e === 'press' && d.id === 'checklist',
          done: () => {
            const names = ctx.state.assignNames;
            setChecklist([
              '결속표',
              `좌상 ${names[0]}`,
              `우상 ${names[1]}`,
              `좌하 ${names[2]}`,
              `우하 ${names[3]}`,
            ]);
            ctx.api.ok('결속표 확인', names.join(' / '));
          },
        },
        {
          id: 'fill_pouches',
          label: '4개 파우치에 지정 품목 결속',
          hint: '위치가 다르면 반려됩니다 — 좌/우, 상/하를 확인하십시오',
          need: 4,
          on: (e, d) => {
            if (e !== 'snap' || !String(d.zone).startsWith('pouch')) return false;
            const i = Number(String(d.zone).slice(5));
            return ctx.state.assign?.[i] === d.object;
          },
        },
        {
          id: 'ready_call',
          label: '결속 완료 보고 (READY)',
          hint: '우측 READY 버튼을 눌러 결속 완료를 보고하십시오',
          on: (e, d) => e === 'press' && d.id === 'loadout_ready',
        },
      ],
    };
  },
};

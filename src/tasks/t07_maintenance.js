import * as THREE from 'three';
import * as P from '../world/props.js';
import { placard, setLamp } from './helpers.js';
import { makeLabel, M, mat } from '../world/materials.js';

/**
 * TASK 07 -- FIELD GENERATOR MAINTENANCE
 * The long one. Tool use gates the whole sequence: the bolts only turn while
 * the wrench is in hand, which is exactly the kind of precondition a robot
 * policy has to learn.
 */
export default {
  id: 't07_maintenance',
  index: 7,
  title: '야전 발전기 정비',
  en: 'FIELD GENERATOR MAINTENANCE',
  desc: '주전원을 차단하고 렌치로 점검구 볼트를 풀어 덮개를 탈거한 뒤 오염 여과기를 교체하고 원상 복구 후 전원을 복구한다.',
  primitives: ['knob_turn', 'grasp', 'screw', 'extract', 'place', 'insert', 'align'],
  color: '#c9a227',
  difficulty: 3,
  par: 125,

  build(ctx) {
    const { root, world } = ctx;

    // ---- the generator -------------------------------------------------
    const gen = P.genset();
    gen.position.set(0, 0, -0.35);
    root.add(gen);
    const parts = gen.userData.parts;
    const anchors = gen.userData.anchors;

    // ---- tool cart ------------------------------------------------------
    const cart = P.toolCart();
    cart.position.set(-1.55, 0, 0.8);
    cart.rotation.y = 0.45;
    root.add(cart);
    world.addCollider(cart.userData.top);
    const cy = cart.userData.surfaceY;

    placard(ctx, '발전기 정비', 'MEP-803A · FILTER SERVICE', { x: 1.5, y: 0.88, z: 0.7, w: 0.62 });

    const wr = P.wrench();
    wr.position.set(-1.75, cy, 0.62);
    wr.rotation.set(Math.PI / 2, 0, 0.3);
    root.add(wr);
    const gWrench = world.addGrabbable(wr, {
      tag: 'wrench',
      label: '조합 렌치',
      mass: 0.35,
      // handle in the palm, head forward and up: how a wrench is carried
      grip: { euler: [0.35, 0.4, -0.25], pos: [0, -0.03, -0.1] },
    });

    const fresh = P.filterCartridge(false);
    fresh.position.set(-1.35, cy, 0.95);
    root.add(fresh);
    const gFresh = world.addGrabbable(fresh, { tag: 'filter_new', label: '신품 여과기', mass: 0.8 });

    const clog = P.filterCartridge(true);
    root.add(clog);
    const gClog = world.addGrabbable(clog, { tag: 'filter_old', label: '오염 여과기', mass: 0.9 });

    const panel = P.accessPanel();
    root.add(panel);
    const gPanel = world.addGrabbable(panel, { tag: 'access_panel', label: '점검구 덮개', mass: 1.6 });

    // ---- main isolator: the lock-out that heads every generator card -------
    // Nothing on a running genset gets opened. The isolator lives beside the
    // gauge; it starts ON, has to be turned OFF before a bolt will move, and
    // ON again once the cover is back -- which is the last step of the job.
    const isoMesh = new THREE.Group();
    isoMesh.name = 'isolator';
    // the rotary itself, lying along +Z, with a pointer that turns with it
    isoMesh.add(P.cyl(0.03, 0.03, mat(0x8a2b2b, 0.55, 0.25), 0, 0, 0).rotateX(Math.PI / 2));
    isoMesh.add(P.box(0.006, 0.026, 0.008, mat(0xe8e3d2, 0.5, 0.1), 0, 0.016, 0.017));
    isoMesh.position.set(0.4, 0.79, 0.375);
    gen.add(isoMesh);
    gen.add(P.cyl(0.04, 0.006, M.metalDark, 0.4, 0.79, 0.362).rotateX(Math.PI / 2));
    const isoLbl = makeLabel('MAIN  ON / OFF', { width: 0.12, height: 0.03, color: '#dfe7ef', px: 96 });
    isoLbl.position.set(0.4, 0.745, 0.376);
    gen.add(isoLbl);
    const isolator = world.addKnob(isoMesh, {
      axis: new THREE.Vector3(0, 0, 1),
      min: 0,
      max: Math.PI / 2,
      start: Math.PI / 2,
      detents: 1,
      label: 'gen_main',
      radius: 0.06,
    });

    // ---- destinations -----------------------------------------------------
    const tray = P.crate(0.72, 0.16, 0.5, 0x3a4048);
    tray.position.set(1.5, 0, 1.1);
    tray.rotation.y = -0.4;
    root.add(tray);
    world.addCollider(tray.userData.top);
    const trayAnchor = P.anchor('tray', 1.5, 0.18, 1.1);
    trayAnchor.rotation.set(Math.PI / 2, 0, -0.4);
    root.add(trayAnchor);
    const zTray = world.addZone(trayAnchor, {
      accepts: 'access_panel',
      radius: 0.34,
      label: 'parts_tray',
      primitive: 'place',
    });
    const trayLbl = makeLabel('부품 임시 거치', { width: 0.5, height: 0.12, color: '#c9a227', px: 200 });
    trayLbl.rotation.x = -Math.PI / 2;
    trayLbl.position.set(1.5, 0.005, 1.5);
    root.add(trayLbl);

    const waste = P.bin(0x6b5a3a, '폐기물', 'WASTE');
    waste.position.set(-1.9, 0, 1.35);
    waste.rotation.y = 0.5;
    root.add(waste);
    const zWaste = world.addZone(waste.userData.anchors.drop, {
      accepts: 'filter_old',
      radius: 0.3,
      label: 'waste_bin',
      primitive: 'place',
    });

    const zFilter = world.addZone(anchors.filterBay, {
      accepts: 'filter_new',
      radius: 0.14,
      label: 'filter_bay',
      lock: true,
      primitive: 'insert',
      alignTol: 0.6,
    });
    const zPanel = world.addZone(anchors.panelMount, {
      accepts: 'access_panel',
      radius: 0.17,
      label: 'panel_mount',
      lock: true,
      primitive: 'insert',
      // four bolt holes: it fits one way
      alignTol: 0.5,
    });

    // ---- bolts become rotary controls ---------------------------------------
    const bolts = parts.bolts.map((b, i) =>
      world.addKnob(b, {
        axis: new THREE.Vector3(0, 0, 1),
        min: 0,
        max: Math.PI * 4,
        detents: 8,
        label: 'bolt' + i,
        radius: 0.055,
        gain: 1.4,
      }),
    );

    ctx.refs = { gen, parts, anchors, bolts, isolator, gWrench, gFresh, gClog, gPanel, zTray, zWaste, zFilter, zPanel };

    /* ---------------------------------------------------------------- */

    // Park the panel and the clogged filter in their installed poses.
    const seat = (g, a) => {
      a.updateWorldMatrix(true, false);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      a.matrixWorld.decompose(p, q, new THREE.Vector3());
      world.scene.attach(g.object);
      g.object.position.copy(p);
      g.object.quaternion.copy(q);
      g.homePos.copy(p);
      g.homeQuat.copy(q);
      g.homeParent = world.scene;
      g.gravity = false;
    };

    return {
      arm() {
        seat(gPanel, anchors.panelMount);
        seat(gClog, anchors.filterBay);
        ctx.state.phase = 'remove';
        ctx.state.out = new Set();
        ctx.state.in = new Set();
      },

      reset() {
        gWrench.reset();
        gFresh.reset();
        [gPanel, gClog].forEach((g) => {
          g.reset();
        });
        seat(gPanel, anchors.panelMount);
        seat(gClog, anchors.filterBay);
        gPanel.frozen = true;
        gClog.frozen = false;
        [zTray, zWaste, zFilter, zPanel].forEach((z) => z.clear());
        zFilter.enabled = false;
        zPanel.enabled = false;
        bolts.forEach((k) => {
          k.reset();
          k.object.visible = true;
          k.enabled = false;
        });
        isolator.reset();
        setLamp(parts.gauge, 0xff5f6d, 0.9);
        ctx.state.phase = 'remove';
        ctx.state.out = new Set();
        ctx.state.in = new Set();
        ctx.state.restoring = false;
        ctx.state.done = false;
      },

      update(dt) {
        const holdingWrench = world.hands.active.some((h) => h.held === gWrench);
        const st = ctx.state;
        // Locked out while the isolator is off. The gauge goes dark with it.
        const lockedOut = isolator.normalized < 0.1;
        if (lockedOut !== st.lockedOut) {
          st.lockedOut = lockedOut;
          setLamp(parts.gauge, lockedOut ? 0x2a2f36 : st.done ? 0x39d98a : 0xff5f6d, 0.9);
        }

        for (let i = 0; i < bolts.length; i++) {
          const k = bolts[i];
          if (st.phase === 'remove') {
            k.enabled = holdingWrench && lockedOut && !st.out.has(i);
            if (!st.out.has(i) && k.normalized > 0.95) {
              st.out.add(i);
              k.object.visible = false;
              k.enabled = false;
              k.highlight(null);
              world.emit('screw', { id: k.label, action: 'out', n: st.out.size, primitive: 'screw' });
              if (st.out.size === 4) gPanel.frozen = false;
            }
          } else if (st.phase === 'tighten') {
            k.enabled = holdingWrench && !st.in.has(i);
            if (!st.in.has(i) && k.normalized < 0.05) {
              st.in.add(i);
              k.enabled = false;
              k.highlight(null);
              world.emit('screw', { id: k.label, action: 'in', n: st.in.size, primitive: 'screw' });
            }
          } else {
            k.enabled = false;
          }
        }
      },

      onComplete() {
        ctx.state.done = true;
        setLamp(parts.gauge, 0x39d98a, 0.95);
      },

      steps: [
        {
          id: 'lockout',
          label: '주전원 차단 (MAIN → OFF)',
          hint: '발전기 우측 상단의 붉은 주전원 스위치를 OFF까지 돌리십시오 — 차단 전에는 볼트가 풀리지 않습니다',
          on: (e, d) => e === 'knob_turn' && d.id === 'gen_main' && d.norm < 0.1,
          done: () => ctx.api.ok('주전원 차단', 'LOCK-OUT · SAFE TO OPEN'),
        },
        {
          id: 'unbolt',
          label: '렌치로 점검구 볼트 4개 해체',
          hint: '카트의 렌치를 든 채 볼트를 조준하고 휠을 굴리십시오 — 렌치 없이는 돌아가지 않습니다',
          need: 4,
          enter: () => {
            ctx.state.phase = 'remove';
            ctx.refs.gPanel.frozen = true;
          },
          on: (e, d) => e === 'screw' && d.action === 'out',
        },
        {
          id: 'remove_panel',
          label: '덮개를 부품 거치대로 이동',
          hint: '덮개를 떼어 우측 부품 거치대에 올려두십시오',
          on: (e, d) => e === 'snap' && d.zone === 'parts_tray',
          enter: () => {
            ctx.state.phase = 'idle';
            ctx.refs.gPanel.frozen = false;
          },
        },
        {
          id: 'discard_filter',
          label: '오염 여과기 탈거 후 폐기',
          hint: '내부의 갈색 여과기를 꺼내 좌측 폐기물통에 넣으십시오',
          on: (e, d) => e === 'snap' && d.zone === 'waste_bin',
        },
        {
          id: 'install_filter',
          label: '신품 여과기 장착',
          hint: '카트의 흰색 여과기를 하우징에 정렬해 삽입하십시오',
          enter: () => {
            ctx.refs.zFilter.enabled = true;
          },
          on: (e, d) => e === 'snap' && d.zone === 'filter_bay',
        },
        {
          id: 'refit_panel',
          label: '점검구 덮개 재장착',
          hint: '거치대의 덮개를 다시 발전기 점검구에 맞추십시오',
          enter: () => {
            ctx.refs.zPanel.enabled = true;
            ctx.refs.zTray.contents = [];
          },
          on: (e, d) => e === 'snap' && d.zone === 'panel_mount',
          done: () => {
            ctx.refs.bolts.forEach((k) => {
              k.object.visible = true;
            });
          },
        },
        {
          id: 'rebolt',
          label: '볼트 4개 체결',
          hint: '렌치를 든 채 휠을 반대로 굴려 볼트를 끝까지 조이십시오',
          need: 4,
          enter: () => {
            ctx.state.phase = 'tighten';
          },
          on: (e, d) => e === 'screw' && d.action === 'in',
        },
        {
          id: 'restore_power',
          label: '주전원 복구 (MAIN → ON)',
          hint: '덮개가 체결됐으니 주전원 스위치를 ON으로 되돌리십시오',
          enter: () => {
            ctx.state.phase = 'idle';
            ctx.state.restoring = true;
          },
          // Only once the cover is back on. Without the guard the very first
          // click off ON (norm 0.94) reads as "restored" to the order check
          // and the lock-out itself gets scored as jumping ahead.
          on: (e, d) => e === 'knob_turn' && d.id === 'gen_main' && d.norm > 0.9 && !!ctx.state.restoring,
        },
      ],
    };
  },
};

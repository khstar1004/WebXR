import * as THREE from 'three';
import * as P from '../world/props.js';
import { placard, setLamp } from './helpers.js';
import { makeLabel, glow, M, mat } from '../world/materials.js';

/**
 * TASK 03 -- UGV BATTERY SWAP
 * The richest manipulation sequence in the hall: latch, two-handed extraction,
 * a carry, a keyed insertion, latch again, then a power-up check.
 */
export default {
  id: 't03_ugv',
  index: 3,
  title: '무인차량 배터리 교체',
  en: 'UGV BATTERY SWAP',
  desc: '정비 해치를 열고 방전 배터리를 회수함에 반납한 뒤 충전 배터리를 장착하고 기동을 확인한다.',
  primitives: ['latch', 'extract', 'carry', 'align', 'insert', 'press'],
  color: '#31c8ff',
  difficulty: 2,
  par: 60,

  build(ctx) {
    const { root, world } = ctx;

    // ---- the vehicle -------------------------------------------------
    const ugv = P.ugv();
    // Bay, latch and status light all face the operator; nothing about this
    // task should require walking around the vehicle.
    ugv.position.set(0, 0, -0.35);
    root.add(ugv);
    const parts = ugv.userData.parts;
    world.addCollider(parts.bayFloor);

    // ---- tool cart with the fresh pack --------------------------------
    const cart = P.toolCart();
    cart.position.set(-1.5, 0, 0.85);
    cart.rotation.y = 0.4;
    root.add(cart);
    world.addCollider(cart.userData.top);

    placard(ctx, '배터리 교체', 'BB-2590 · SWAP PROCEDURE', { x: -2.05, y: 0.87, z: 0.55, w: 0.6 });

    const fresh = P.ugvBattery(true);
    fresh.position.set(-1.5, 0.87, 0.85);
    fresh.rotation.y = 0.4;
    root.add(fresh);

    const dead = P.ugvBattery(false);
    // starts seated in the bay
    const bayW = ugv.userData.anchors.bay;
    root.add(dead);

    // A BB-2590 pack is 1.4 kg; a UGV traction pack is several of those in a
    // case. Heavy enough that it trails the hand and lands without a bounce.
    const gFresh = world.addGrabbable(fresh, { tag: 'batt_fresh', label: '충전 배터리', mass: 5.5 });
    const gDead = world.addGrabbable(dead, { tag: 'batt_dead', label: '방전 배터리', mass: 5.5 });

    // ---- recovery bin ---------------------------------------------------
    const recovery = P.bin(0x8a3a3a, '폐배터리 회수', 'RECOVERY');
    recovery.position.set(1.75, 0, 0.95);
    recovery.rotation.y = -0.4;
    root.add(recovery);
    const zRecover = world.addZone(recovery.userData.anchors.drop, {
      accepts: 'batt_dead',
      radius: 0.32,
      label: 'battery_recovery',
      primitive: 'place',
    });

    // ---- hatch latch + bay socket + start button -------------------------
    const latch = world.addLatch(parts.lid, {
      axis: new THREE.Vector3(1, 0, 0),
      openAngle: -1.95,
      label: 'ugv_hatch',
      radius: 0.14,
    });

    const zBay = world.addZone(bayW, {
      accepts: 'batt_fresh',
      radius: 0.14,
      label: 'ugv_battery_bay',
      lock: true,
      primitive: 'insert',
      // contacts on the bottom: it seats one way up only
      alignTol: 0.55,
    });

    // power-up button on the rear deck
    const btnMesh = P.cyl(0.026, 0.016, mat(0x1e7a4a, 0.5, 0.2), -0.27, 0.665, 0.3);
    ugv.add(btnMesh);
    ugv.add(P.cyl(0.036, 0.006, M.metalDark, -0.27, 0.657, 0.3));
    const btn = world.addButton(btnMesh, { label: 'ugv_power', radius: 0.055, travel: 0.009 });

    ctx.refs = { ugv, parts, gFresh, gDead, zBay, zRecover, latch, btn, bayW };

    /* ---------------------------------------------------------------- */

    const seatDead = () => {
      // Park the depleted pack in the bay without registering it as zone
      // content, so it reads as "installed" but is freely extractable.
      bayW.updateWorldMatrix(true, false);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      bayW.matrixWorld.decompose(p, q, new THREE.Vector3());
      world.scene.attach(dead);
      dead.position.copy(p);
      dead.quaternion.copy(q);
      gDead.homePos.copy(dead.position);
      gDead.homeQuat.copy(dead.quaternion);
      gDead.homeParent = world.scene;
    };

    return {
      arm() {
        seatDead();
      },

      reset() {
        gFresh.reset();
        gDead.reset();
        zBay.clear();
        zBay.enabled = false;
        zRecover.clear();
        latch.reset();
        btn.reset();
        setLamp(parts.status, 0xff5f6d, 0.9);
        seatDead();
      },

      onComplete() {
        setLamp(parts.status, 0x39d98a, 0.95);
      },

      steps: [
        {
          id: 'open_hatch',
          label: '정비 해치 개방',
          hint: '차량 상단 해치 손잡이를 클릭(VR: 손으로 터치)하여 여십시오',
          on: (e, d) => e === 'latch' && d.id === 'ugv_hatch' && d.state === 'open',
        },
        {
          id: 'recover_dead',
          label: '방전 배터리 탈거 후 회수함 반납',
          hint: '베이의 붉은 배터리를 꺼내 우측 회수함에 넣으십시오',
          on: (e, d) => e === 'snap' && d.zone === 'battery_recovery',
          enter: () => {
            ctx.refs.zBay.enabled = false;
          },
        },
        {
          id: 'install_fresh',
          label: '충전 배터리 장착',
          hint: '정비 카트의 녹색 배터리를 베이에 정렬해 삽입하십시오',
          enter: () => {
            ctx.refs.zBay.enabled = true;
          },
          on: (e, d) => e === 'snap' && d.zone === 'ugv_battery_bay',
        },
        {
          id: 'close_hatch',
          label: '정비 해치 폐쇄',
          hint: '해치를 다시 닫아 고정하십시오',
          on: (e, d) => e === 'latch' && d.id === 'ugv_hatch' && d.state === 'closed',
        },
        {
          id: 'power_up',
          label: '기동 점검 버튼 작동',
          hint: '해치 옆 데크의 녹색 기동 버튼을 누르십시오',
          // Energising with the hatch open is the one thing this procedure
          // exists to prevent; it is refused and scored as a safety fault.
          on: (e, d) => {
            if (e !== 'press' || d.id !== 'ugv_power') return false;
            if (ctx.refs.latch.open) {
              ctx.api.fail('해치 개방 상태에서 기동 금지', 'safety');
              return false;
            }
            return true;
          },
          done: () => setLamp(ctx.refs.parts.status, 0x39d98a, 0.95),
        },
      ],
    };
  },
};

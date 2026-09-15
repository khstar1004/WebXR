import * as THREE from 'three';
import * as P from '../world/props.js';
import { placard, setLamp } from './helpers.js';
import { makeLabel, glow, M, mat } from '../world/materials.js';

const KINDS = ['power', 'data', 'antenna', 'ground'];
const KO = { power: '전원', data: '데이터', antenna: '안테나', ground: '접지' };

/**
 * TASK 06 -- SENSOR MAST CABLING
 * Four keyed connectors, four colour-coded ports. Short reach, tight
 * tolerance -- the cleanest source of alignment/insertion trajectories here.
 */
export default {
  id: 't06_cable',
  index: 6,
  title: '감시장비 결선',
  en: 'SENSOR MAST CABLING',
  desc: '색상별 케이블 4본을 마스트 패치 패널의 대응 포트에 결선하고 도통 시험 후 계통을 점검한다.',
  primitives: ['grasp', 'align', 'plug', 'place', 'press'],
  color: '#31c8ff',
  difficulty: 2,
  par: 60,

  build(ctx) {
    const { root, world } = ctx;

    // ---- mast ------------------------------------------------------
    const mast = P.sensorMast();
    mast.position.set(0, 0, -0.3);
    root.add(mast);
    const parts = mast.userData.parts;

    // ---- cable cart -------------------------------------------------
    const cart = P.toolCart();
    cart.position.set(-1.35, 0, 0.85);
    cart.rotation.y = 0.5;
    root.add(cart);
    world.addCollider(cart.userData.top);
    const cy = cart.userData.surfaceY;

    placard(ctx, '감시장비 결선', 'COLOUR-KEYED CONNECTORS', { x: 1.45, y: 0.95, z: 0.6, w: 0.62 });

    const plugs = {};
    KINDS.forEach((k, i) => {
      const c = P.cablePlug(k);
      c.position.set(-1.6 + i * 0.17, cy, 0.72 + (i % 2) * 0.16);
      root.add(c);
      plugs[k] = world.addGrabbable(c, { tag: 'plug_' + k, label: KO[k] + ' 케이블', mass: 0.15 });
    });

    // ---- ports ------------------------------------------------------
    const reject = (g, z) =>
      setTimeout(() => {
        z.contents = z.contents.filter((c) => c !== g);
        g.reset();
      }, 280);
    const zones = {};
    KINDS.forEach((k) => {
      zones[k] = world.addZone(mast.userData.anchors.ports[k], {
        accepts: KINDS.map((x) => 'plug_' + x),
        radius: 0.075,
        label: 'port_' + k,
        lock: true,
        primitive: 'plug',
        // a connector goes in straight or not at all
        alignTol: 0.6,
        onSnap: (g, z) => {
          const right = g.tag === 'plug_' + k;
          if (right && k === 'power' && !ctx.state.connected?.has('ground')) {
            // Field rule for any mast: ground strap first, power last. Landing
            // power on an unbonded mast is the fault, not the wrong port.
            ctx.api.fail('접지 결선 전 전원 결선 금지', 'safety');
            reject(g, z);
            return;
          }
          world.emit('plug', { object: g.tag, port: k, correct: right, primitive: 'plug' });
          if (right) {
            ctx.state.connected?.add(k);
            return;
          }
          ctx.api.fail(`${KO[k]} 포트에 잘못된 커넥터`);
          reject(g, z);
        },
      });
    });

    // ---- continuity tester + its test point ---------------------------
    const meter = P.testMeter();
    meter.position.set(-1.15, cy, 1.0);
    root.add(meter);
    const gMeter = world.addGrabbable(meter, {
      tag: 'test_meter',
      label: '도통 시험기',
      mass: 0.5,
      // held like a meter: display tipped up toward the eye
      grip: { euler: [-0.55, 0, 0], pos: [0, -0.02, -0.06] },
    });

    const tp = P.anchor('testpoint', 0, 0.82, 0.16);
    mast.add(tp);
    mast.add(P.box(0.12, 0.09, 0.02, mat(0x22272b, 0.75, 0.35), 0, 0.82, 0.07));
    const tpl = makeLabel('TEST', { width: 0.1, height: 0.03, color: '#ffb547', px: 90 });
    tpl.position.set(0, 0.88, 0.081);
    mast.add(tpl);
    const zMeter = world.addZone(tp, {
      accepts: 'test_meter',
      radius: 0.16,
      label: 'mast_testpoint',
      primitive: 'place',
    });

    // ---- system check button -------------------------------------------
    const btnMesh = P.cyl(0.028, 0.018, mat(0x1e7a4a, 0.5, 0.2), 0.135, 0.94, 0.075);
    btnMesh.rotation.x = Math.PI / 2;
    mast.add(btnMesh);
    const btn = world.addButton(btnMesh, {
      label: 'mast_check',
      radius: 0.055,
      travel: 0.008,
      axis: new THREE.Vector3(0, 0, -1),
    });

    ctx.refs = { mast, parts, plugs, zones, gMeter, zMeter, btn };

    /* ---------------------------------------------------------------- */

    return {
      arm() {
        ctx.state.connected = new Set();
      },

      reset() {
        ctx.state.connected = new Set();
        Object.values(plugs).forEach((g) => g.reset());
        gMeter.reset();
        Object.values(zones).forEach((z) => z.clear());
        zMeter.clear();
        btn.reset();
        setLamp(parts.status, 0x2a2f36, 0.9);
        const fresh = makeLabel('0.00', { width: 0.1, height: 0.035, color: '#39d98a', px: 128 });
        meter.userData.parts.display.material.map = fresh.material.map;
        meter.userData.parts.display.material.needsUpdate = true;
        fresh.geometry.dispose();
      },

      steps: [
        {
          id: 'connect_all',
          label: '색상별 케이블 4본 결선 — 접지 먼저, 전원 마지막',
          hint: '황-접지를 먼저 결선하십시오. 그 다음 청-데이터 / 녹-안테나, 적-전원은 마지막입니다',
          need: 4,
          on: (e, d) => e === 'plug' && d.correct,
          done: () => setLamp(ctx.refs.parts.status, 0xffb547, 0.9),
        },
        {
          id: 'continuity',
          label: '도통 시험기를 TEST 단자에 접속',
          hint: '카트의 노란 시험기를 들어 마스트의 TEST 표시 지점에 대십시오',
          on: (e, d) => e === 'snap' && d.zone === 'mast_testpoint',
          done: () => {
            const m = ctx.refs.gMeter.object.userData.parts.display;
            const fresh = makeLabel('12.4V', { width: 0.1, height: 0.035, color: '#39d98a', px: 128 });
            m.material.map = fresh.material.map;
            m.material.needsUpdate = true;
            fresh.geometry.dispose();
            ctx.api.ok('도통 양호', '12.4 V · 0.3 Ω');
          },
        },
        {
          id: 'system_check',
          label: '계통 점검 버튼 작동',
          hint: '패치 패널 우측 녹색 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'mast_check',
          done: () => setLamp(ctx.refs.parts.status, 0x39d98a, 0.95),
        },
      ],
    };
  },
};

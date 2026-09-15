import * as THREE from 'three';
import * as P from '../world/props.js';
import { placard } from './helpers.js';
import { makeLabel, M, mat } from '../world/materials.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/**
 * TASK 08 -- COMMS RACK FAULT ISOLATION
 * Diagnosis before manipulation: probe all four cards, decide which one is
 * dead, pull only that one. Picking the wrong card is a scored error, which
 * makes the decision itself part of the annotated episode.
 */
export default {
  id: 't08_fault',
  index: 8,
  title: '통신 장비 고장 진단',
  en: 'FAULT ISOLATION',
  desc: '시험기로 회선 카드 4매를 점검해 고장 카드를 식별하고 예비 카드로 교체한 뒤 계통을 재기동한다.',
  primitives: ['grasp', 'inspect', 'classify', 'extract', 'insert', 'press'],
  color: '#ff5f6d',
  difficulty: 3,
  par: 95,

  build(ctx) {
    const { root, world } = ctx;

    const rack = P.commsRack();
    rack.position.set(0, 0, -0.45);
    root.add(rack);
    const slots = rack.userData.anchors.slots;
    const readout = rack.userData.parts.readout;

    const cart = P.toolCart();
    cart.position.set(-1.5, 0, 0.75);
    cart.rotation.y = 0.5;
    root.add(cart);
    world.addCollider(cart.userData.top);
    const cy = cart.userData.surfaceY;

    placard(ctx, '고장 진단', 'PROBE · ISOLATE · REPLACE', { x: 1.5, y: 0.9, z: 0.7, w: 0.62 });

    // ---- four installed cards, exactly one dead -----------------------
    // Which card has failed is decided per run in arm(), not here: baking it in
    // meant every visitor after the first already knew the answer was LC-03.
    let FAULT = 2;
    const cards = [];
    for (let i = 0; i < 4; i++) {
      const c = P.lineCard(i, i === FAULT);
      root.add(c);
      const g = world.addGrabbable(c, { tag: 'card' + i, label: `회선카드 LC-0${i + 1}`, mass: 0.4 });
      g.faulty = i === FAULT;
      g.slotIndex = i;
      g.gravity = false;
      cards.push(g);
    }

    // The spare card is 0.7 m across and lies flat. Parked 0.29 m from the test
    // meter it did not overlap it, but its bounding volume sat across the line
    // of sight to it -- so reaching for the meter picked up the card instead.
    // Two hand-sized objects on one cart need the length of the larger one
    // between them, not the width of a hand.
    const spare = P.lineCard(4, false);
    spare.position.set(-1.62, cy + 0.09, 0.42);
    spare.rotation.y = 0.5;
    root.add(spare);
    const gSpare = world.addGrabbable(spare, { tag: 'card_spare', label: '예비 회선카드', mass: 0.4 });

    const meter = P.testMeter();
    meter.position.set(-1.0, cy, 1.16);
    root.add(meter);
    const gMeter = world.addGrabbable(meter, {
      tag: 'test_meter2',
      label: '회선 시험기',
      mass: 0.5,
      grip: { euler: [-0.55, 0, 0], pos: [0, -0.02, -0.06] },
    });

    // ---- fault bin ------------------------------------------------------
    const bin = P.bin(0x8a3a3a, '고장품 반납', 'FAULTY RETURN');
    bin.position.set(1.7, 0, 1.1);
    bin.rotation.y = -0.45;
    root.add(bin);
    const zFault = world.addZone(bin.userData.anchors.drop, {
      accepts: ['card0', 'card1', 'card2', 'card3'],
      radius: 0.34,
      label: 'fault_bin',
      primitive: 'classify',
      onSnap: (g, z) => {
        world.emit('classify', { object: g.tag, bin: 'fault_bin', correct: !!g.faulty, primitive: 'classify' });
        if (g.faulty) return;
        ctx.api.fail(`${g.label}은(는) 정상입니다`);
        setTimeout(() => {
          z.contents = z.contents.filter((c) => c !== g);
          g.reset();
        }, 300);
      },
    });

    // ---- one zone per rack slot, for the spare -----------------------------
    const slotZones = slots.map((a, i) =>
      world.addZone(a, {
        accepts: 'card_spare',
        radius: 0.15,
        label: 'rack_slot' + i,
        lock: true,
        primitive: 'insert',
        // card-edge guides: it has to go in flat
        alignTol: 0.5,
      }),
    );

    // ---- restart button ------------------------------------------------------
    const btnMesh = P.cyl(0.03, 0.018, mat(0x1e7a4a, 0.5, 0.2), 0.3, 1.17, 0.15);
    rack.add(btnMesh);
    rack.add(P.cyl(0.042, 0.006, M.metalDark, 0.3, 1.162, 0.15));
    const btn = world.addButton(btnMesh, { label: 'rack_restart', radius: 0.055, travel: 0.009 });

    const setReadout = (txt, color = '#31c8ff') => {
      const fresh = makeLabel(txt, { width: 0.66, height: 0.085, color, px: 260 });
      readout.material.map = fresh.material.map;
      readout.material.needsUpdate = true;
      fresh.geometry.dispose();
    };

    ctx.refs = { rack, cards, gSpare, gMeter, zFault, slotZones, btn, setReadout, FAULT, slots };

    /* ---------------------------------------------------------------- */

    const seatCards = () => {
      cards.forEach((g, i) => {
        const a = slots[i];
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
      });
    };

    return {
      arm() {
        ctx.state.probed = new Set();
        ctx.state.probeT = 0;
        // Draw the failed card fresh. The whole task is "find which one",
        // so a fixed answer is not a task at all on the second visit.
        FAULT = ctx.run.int(cards.length);
        ctx.refs.FAULT = FAULT;
        cards.forEach((g, i) => {
          const bad = i === FAULT;
          g.faulty = bad;
          g.object.userData.setFaulty?.(bad);
        });
        setReadout('SYSTEM FAULT', '#ff5f6d');
        seatCards();
      },

      reset() {
        cards.forEach((g) => {
          g.reset();
          g.gravity = false;
        });
        gSpare.reset();
        gMeter.reset();
        zFault.clear();
        slotZones.forEach((z) => {
          z.clear();
          z.enabled = false;
        });
        btn.reset();
        seatCards();
        setReadout('SYSTEM FAULT', '#ff5f6d');
        ctx.state.probed = new Set();
      },

      update(dt) {
        const st = ctx.state;
        if (!st.probed) return;
        const held = world.hands.active.some((h) => h.held === gMeter);
        if (!held) {
          st.probeT = 0;
          st.probeOn = null;
          return;
        }
        gMeter.object.getWorldPosition(_v);
        let near = null;
        let nd = 0.3;
        for (const g of cards) {
          const d = g.object.getWorldPosition(_v2).distanceTo(_v);
          if (d < nd) {
            nd = d;
            near = g;
          }
        }
        if (!near) {
          st.probeT = 0;
          st.probeOn = null;
          return;
        }
        if (st.probeOn !== near) {
          st.probeOn = near;
          st.probeT = 0;
        }
        st.probeT += dt;
        if (st.probeT > 0.55 && !st.probed.has(near.tag)) {
          st.probed.add(near.tag);
          const v = near.faulty ? '0.00V  NO LINK' : `${(11.6 + Math.random() * 0.9).toFixed(1)}V  OK`;
          setReadout(`${near.label.slice(-5)}  ${v}`, near.faulty ? '#ff5f6d' : '#39d98a');
          near.highlight(near.faulty ? 0xff5f6d : 0x39d98a, 0.65);
          world.emit('inspect', {
            object: near.tag,
            faulty: near.faulty,
            primitive: 'inspect',
            n: st.probed.size,
          });
          ctx.api.ok(near.faulty ? '무응답 회선' : '정상', `${near.label} · ${st.probed.size}/4`);
        }
      },

      steps: [
        {
          id: 'probe_all',
          label: '시험기로 회선카드 4매 점검',
          hint: '카트의 시험기를 들고 각 카드에 0.5초 이상 접촉하십시오',
          need: 4,
          on: (e) => e === 'inspect',
        },
        {
          id: 'pull_faulty',
          label: '고장 카드 탈거 후 반납함 투입',
          hint: '무응답으로 판정된 카드만 뽑아 우측 반납함에 넣으십시오',
          on: (e, d) => e === 'classify' && d.bin === 'fault_bin' && d.correct,
        },
        {
          id: 'insert_spare',
          label: '예비 카드를 빈 슬롯에 장착',
          hint: '비어 있는 슬롯 위치를 확인하고 예비 카드를 밀어 넣으십시오',
          enter: () => {
            ctx.refs.slotZones[ctx.refs.FAULT].enabled = true;
          },
          on: (e, d) => e === 'snap' && d.zone === 'rack_slot' + ctx.refs.FAULT,
        },
        {
          id: 'restart',
          label: '계통 재기동',
          hint: '랙 상단의 녹색 재기동 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'rack_restart',
          done: () => ctx.refs.setReadout('ALL LINKS OK', '#39d98a'),
        },
      ],
    };
  },
};

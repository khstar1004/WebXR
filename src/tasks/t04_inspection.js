import * as THREE from 'three';
import * as P from '../world/props.js';
import { addBench, placard, shuffle } from './helpers.js';

const KINDS = ['helmet', 'magazine', 'canteen', 'nvg', 'ifak', 'flashlight'];
// kg, loaded: a full canteen and a ballistic helmet are the heavy ones
const GEAR_MASS = { helmet: 1.4, magazine: 0.5, canteen: 1.1, nvg: 0.6, ifak: 0.45, flashlight: 0.25 };
// Only the count that a fresh bay starts with; which items actually carry the
// marker is drawn per run in arm(), and so is how many.
const DEFECTIVE = [1, 3, 4];

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/**
 * TASK 04 -- EQUIPMENT INSPECTION & CLASSIFICATION
 * Fault markers sit on the underside of each item, so the operator has to lift
 * and rotate every piece before deciding. That rotation is the point: it is the
 * hardest primitive to collect from a keyboard, and the easiest to collect here.
 */
export default {
  id: 't04_inspection',
  index: 4,
  title: '장비 검수 및 분류',
  en: 'EQUIPMENT INSPECTION',
  desc: '개인 장구 6점을 눈높이까지 들어 확인하고 사용가능/정비필요로 분류한다. 결함 표식은 바닥면에 있다.',
  primitives: ['grasp', 'rotate', 'inspect', 'classify', 'place'],
  color: '#ffb547',
  difficulty: 2,
  par: 75,

  build(ctx) {
    const { root, world } = ctx;
    const y = addBench(ctx, { w: 2.4 });

    placard(ctx, '장비 검수', 'LIFT · ROTATE · CLASSIFY', { x: -0.95, y: y, z: 0.0, w: 0.62 });

    const slots = [
      [-0.72, 0.56], [0, 0.56], [0.72, 0.56],
      [-0.72, 0.12], [0, 0.12], [0.72, 0.12],
    ];

    const gear = [];
    KINDS.forEach((kind, i) => {
      const defective = DEFECTIVE.includes(i);
      const m = P.gearItem(kind, defective);
      m.position.set(slots[i][0], y, slots[i][1]);
      root.add(m);
      const g = world.addGrabbable(m, {
        tag: 'gear_' + kind,
        label: m.userData.spec.label,
        mass: GEAR_MASS[kind] ?? 0.4,
      });
      g.defective = defective;
      gear.push(g);
    });

    // ---- classification bins -------------------------------------------
    const binPass = P.bin(0x2f6b46, '사용 가능', 'SERVICEABLE');
    binPass.position.set(-1.7, 0, 1.15);
    binPass.rotation.y = 0.45;
    root.add(binPass);

    const binFail = P.bin(0x8a3a3a, '정비 필요', 'UNSERVICEABLE');
    binFail.position.set(1.7, 0, 1.15);
    binFail.rotation.y = -0.45;
    root.add(binFail);

    const mkZone = (bin, label, wantDefective) =>
      world.addZone(bin.userData.anchors.drop, {
        accepts: KINDS.map((k) => 'gear_' + k),
        radius: 0.34,
        multi: 6,
        slotStep: 0.14,
        label,
        primitive: 'classify',
        onSnap: (g, z) => {
          const right = g.defective === wantDefective;
          world.emit('classify', {
            object: g.tag,
            bin: label,
            correct: right,
            primitive: 'classify',
          });
          if (right) return;
          ctx.api.fail(`${g.label} 분류 오류`);
          setTimeout(() => {
            z.contents = z.contents.filter((c) => c !== g);
            g.reset();
          }, 300);
        },
      });

    const zPass = mkZone(binPass, 'bin_pass', false);
    const zFail = mkZone(binFail, 'bin_fail', true);

    ctx.refs = { gear, zPass, zFail };

    /* ---------------------------------------------------------------- */

    return {
      arm() {
        ctx.state.inspected = new Set();
        // How many are defective is drawn too, not just which: a fixed count
        // lets you classify the last item by elimination without looking at it.
        const n = ctx.run.expert ? 3 + ctx.run.int(3) : 2 + ctx.run.int(2);
        const bad = ctx.run.some(KINDS.length, n);
        gear.forEach((g, i) => {
          g.defective = bad.has(i);
          g.object.userData.setDefective?.(g.defective);
        });
        // Reshuffle where each item sits so repeat visitors cannot memorise it.
        //
        // Shuffle the *world* home poses the props already have, not the local
        // coordinates they were authored at: grabbables live in world space,
        // and a bay installed on a site has had its layout compacted, so the
        // authored numbers no longer describe where anything is.
        ctx.refs.slots ||= gear.map((g) => g.homePos.clone());
        const order = ctx.run.shuffle(ctx.refs.slots);
        gear.forEach((g, i) => {
          g.homePos.copy(order[i]);
          g._insT = 0;
        });
      },

      reset() {
        gear.forEach((g) => {
          g.reset();
          g._insT = 0;
        });
        zPass.clear();
        zFail.clear();
        ctx.state.inspected = new Set();
      },

      update(dt) {
        if (!ctx.state.inspected) return;
        const head = world.engine.headPosition(_v);
        for (const g of gear) {
          if (!g.held) {
            g._insT = 0;
            continue;
          }
          const d = g.object.getWorldPosition(_v2).distanceTo(head);
          if (d > 0.55) {
            g._insT = 0;
            continue;
          }
          g._insT = (g._insT || 0) + dt;
          if (g._insT > 0.6 && !ctx.state.inspected.has(g.tag)) {
            ctx.state.inspected.add(g.tag);
            g.highlight(g.defective ? 0xff5f6d : 0x39d98a, 0.7);
            world.emit('inspect', {
              object: g.tag,
              defective: g.defective,
              primitive: 'inspect',
              n: ctx.state.inspected.size,
            });
            ctx.api.ok(
              g.defective ? '결함 발견' : '이상 없음',
              `${g.label} · ${ctx.state.inspected.size}/6`,
            );
          }
        }
      },

      steps: [
        {
          id: 'inspect_all',
          label: '장비 6점을 눈높이까지 들어 검수',
          hint: '집어서 얼굴 가까이 가져가고 R키로 돌려 바닥면을 확인하십시오',
          need: 6,
          on: (e) => e === 'inspect',
        },
        {
          id: 'classify_all',
          label: '사용가능 / 정비필요 통으로 분류',
          hint: '결함 표식이 있는 품목은 우측 붉은 통으로',
          need: 6,
          // Inspect-then-bin, item by item, is a perfectly good way to work
          // this bench; a bin decision made early is banked, not penalised.
          anyOrder: true,
          on: (e, d) => e === 'classify' && d.correct,
        },
      ],
    };
  },
};

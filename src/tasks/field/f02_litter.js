import * as THREE from 'three';
import { P, gate, fieldButton, fieldPlacard, worldAt } from './helpers.js';
import { makeLabel } from '../../world/materials.js';

/**
 * FIELD 02 -- CASUALTY EVACUATION (W002 다중 협동)
 *
 * A litter with a casualty on it, at the aid tent; carry it to the landing
 * zone west of the camp and call the lift. One person can do it here; two
 * can do it together over the party, and the header says which it was --
 * a multi-agent policy is trained on the second kind and needs to know.
 */
export default {
  id: 'f02_litter',
  index: 2,
  title: '들것 후송',
  en: 'CASUALTY EVACUATION',
  taxonomy: 'W002',
  desc: '구호소의 들것을 들어 착륙 지점(LZ)까지 운반하고 후송을 요청한다. 2인 협동 시 협동 데이터로 기록된다.',
  primitives: ['grasp', 'carry', 'place', 'press'],
  color: '#ffb547',
  difficulty: 2,
  par: 70,
  load: 80,
  targets: '휴머노이드 · 양팔 군수지원 로봇 (멀티 에이전트)',

  build(ctx) {
    const { root, world } = ctx;
    fieldPlacard(ctx, '들것 후송', 'W002 · CASEVAC · LZ 18 m', { x: 1.3, z: 0.9 });

    // the aid post: a litter on two trestles, casualty aboard
    const lit = P.litter();
    lit.position.set(0.1, 0.02, -0.2);
    lit.rotation.y = Math.PI / 2;
    root.add(lit);
    const gLitter = world.addGrabbable(lit, { tag: 'litter', label: '들것 (환자)', mass: 12 });

    // The LZ: out on the open ground west of the tent rows, marked the way
    // one is -- a ring, a flag, and the call button beside it.
    const lz = gate(ctx, -15, 3, { label: 'LZ', sub: 'LANDING ZONE', radius: 2.2, color: '#ffb547' });
    // the H, painted on the ground the way a landing zone is marked
    const H = makeLabel('H', { width: 1.6, height: 1.6, color: 'rgba(255,255,255,.55)', px: 256, font: 900 });
    H.rotation.x = -Math.PI / 2;
    H.position.copy(lz.pos).add(new THREE.Vector3(0, 0.035, 0));
    H.rotation.z = ctx.station.rot;
    world.scene.add(H);
    (ctx.station.extras ||= []).push(H);
    const drop = P.anchor('lz_drop', 0, 0.02, 0);
    drop.position.copy(worldAt(ctx, -15, 3, 0.02));
    drop.rotation.y = ctx.station.rot + Math.PI / 2;
    world.scene.add(drop);
    (ctx.station.extras ||= []).push(drop);
    const zLZ = world.addZone(drop, {
      accepts: 'litter',
      radius: 0.9,
      label: 'lz_drop',
      lock: true,
      primitive: 'place',
      requireUpright: true,
    });
    const call = fieldButton(ctx, -13.4, 4.6, 'evac_call', 'CALL', { color: 0x8a2b2b, textColor: '#ffb547' });

    ctx.refs = { gLitter, zLZ, lz, call };

    return {
      reset() {
        gLitter.reset();
        zLZ.clear();
        call.button.reset();
        lz.setState('idle');
        ctx.state.lifted = 0;
      },
      steps: [
        {
          id: 'lift',
          label: '들것 들어올리기',
          hint: '들것 손잡이를 잡으십시오 (동료가 있으면 반대쪽을 함께)',
          on: (e, d) => e === 'grasp' && d.object === 'litter',
          done: () => {
            ctx.state.lifted++;
            lz.setState('active');
          },
        },
        {
          id: 'carry',
          label: 'LZ까지 운반하여 내려놓기',
          hint: '주황 깃발의 LZ 링 안에 들것을 바르게 내려놓으십시오',
          on: (e, d) => e === 'snap' && d.zone === 'lz_drop',
          done: () => {
            lz.setState('done');
            ctx.api.event('casevac', { lifts: ctx.state.lifted });
          },
        },
        {
          id: 'call',
          label: '후송 요청 (CALL)',
          hint: 'LZ 옆 붉은 CALL 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'evac_call',
        },
      ],
    };
  },
};

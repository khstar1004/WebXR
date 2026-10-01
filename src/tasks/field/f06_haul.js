import * as THREE from 'three';
import { P, pallet, gate, fieldButton, fieldPlacard, worldAt } from './helpers.js';

/**
 * FIELD 06 -- LOADED CLIMB (L003 험지 극복)
 *
 * Two loads -- a 20 kg jerrycan and a 12 kg ammunition box -- from the supply
 * point at the foot of the slope to the pallet up it, one at a time, over
 * whatever the ground is. The slope profile under the carry is sampled and
 * written into the episode: this is the "20 kg up a grade" sample the
 * quadruped bounty asks for, measured rather than claimed.
 */
export default {
  id: 'f06_haul',
  index: 6,
  title: '하중 운반 등판',
  en: 'LOADED CLIMB',
  taxonomy: 'L003',
  desc: '보급점의 유류통(20 kg)과 탄약상자(12 kg)를 차례로 경사면 위 팔레트까지 운반한다. 등판 경사 프로파일이 기록된다.',
  primitives: ['grasp', 'carry', 'place', 'press'],
  color: '#9c8b66',
  difficulty: 3,
  par: 120,
  load: 20,
  targets: '사족보행 로봇 (군장 운반) · 휴머노이드 하체',

  build(ctx) {
    const { root, world, site } = ctx;
    fieldPlacard(ctx, '하중 운반 등판', 'L003 · LOADED CLIMB · 18 m', { x: 1.3, z: 0.9 });

    // the supply point, on the station pad
    const supply = pallet(ctx, 0.9, 0.4, { w: 1.2, d: 1.0 });
    const jerry = P.authored('jerrycan', 0.5, 0.55, 0.5) || P.crate(0.36, 0.5, 0.2, 0x4a5240);
    jerry.position.copy(supply.pos).add(new THREE.Vector3(0, 0.15, 0));
    jerry.position.x += 0.28;
    world.scene.add(jerry);
    const ammo = P.authored('ammoBox', 0.5, 0.35, 0.4) || P.crate(0.5, 0.3, 0.3, 0x353b2d);
    ammo.position.copy(supply.pos).add(new THREE.Vector3(-0.3, 0.15, 0.1));
    world.scene.add(ammo);
    const gJerry = world.addGrabbable(jerry, { tag: 'haul_jerry', label: '유류통 20 kg', mass: 9 });
    const gAmmo = world.addGrabbable(ammo, { tag: 'haul_ammo', label: '탄약상자 12 kg', mass: 6 });

    // the drop, up the slope
    const drop = pallet(ctx, 0, 18, { w: 1.3, d: 1.0 });
    const dz = P.anchor('haul_drop', 0, 0.02, 0);
    dz.position.copy(drop.pos).add(new THREE.Vector3(0, 0.15, 0));
    dz.rotation.y = ctx.station.rot;
    world.scene.add(dz);
    (ctx.station.extras ||= []).push(dz);
    const zone = world.addZone(dz, {
      accepts: ['haul_jerry', 'haul_ammo'],
      radius: 0.36,
      label: 'haul_drop',
      multi: 2,
      slotStep: 0.5,
      lock: true,
      primitive: 'place',
    });
    const top = gate(ctx, 0, 16.6, { label: 'DROP', sub: 'SUPPLY POINT', radius: 2.0, color: '#9c8b66' });
    const done = fieldButton(ctx, 1.1, 17.2, 'haul_done', 'DONE');

    // the climb, measured once: height gained and the steepest grade on it
    const a = worldAt(ctx, 0.9, 0.4);
    const b = drop.pos;
    let steep = 0;
    for (let i = 0; i <= 20; i++) {
      const x = a.x + ((b.x - a.x) * i) / 20;
      const z = a.z + ((b.z - a.z) * i) / 20;
      steep = Math.max(steep, site?.slopeAt?.(x, z) ?? 0);
    }
    const climb = { rise_m: Math.round((b.y - a.y) * 100) / 100, run_m: Math.round(Math.hypot(b.x - a.x, b.z - a.z) * 10) / 10, max_slope_deg: Math.round(steep * 57.3 * 10) / 10 };

    ctx.refs = { gJerry, gAmmo, zone, top, done, climb };

    const carryStep = (g, ko, id) => [
      {
        id: `lift_${id}`,
        label: `${ko} 들기`,
        hint: `보급 팔레트의 ${ko}을(를) 집으십시오`,
        on: (e, d) => e === 'grasp' && d.object === g.tag,
        done: () => top.setState('active'),
      },
      {
        id: `deliver_${id}`,
        label: `${ko}을(를) 경사면 위 팔레트에 내려놓기`,
        hint: '흙색 깃발의 팔레트까지 올라가 내려놓으십시오 — 놓치면 다시 집으면 됩니다',
        on: (e, d) => e === 'snap' && d.zone === 'haul_drop' && d.object === g.tag,
        done: () => {
          ctx.api.event('haul', { object: g.tag, ...climb, surface: site?.surfaceAt?.(b.x, b.z) ?? 'floor' });
          ctx.api.ok(`${ko} 인계`, `+${climb.rise_m} m · 최대 ${climb.max_slope_deg}°`);
        },
      },
    ];

    return {
      reset() {
        gJerry.reset();
        gAmmo.reset();
        zone.clear();
        done.button.reset();
        top.setState('idle');
        ctx.state.drops = 0;
      },
      update() {
        if (!ctx.api.isActive()) return;
        for (const g of [gJerry, gAmmo]) {
          const was = g._fieldHeld;
          g._fieldHeld = !!g.held;
          if (was && !g.held && !g.lockedIn && g.object.position.distanceTo(g.homePos) > 0.6) {
            ctx.state.drops = (ctx.state.drops || 0) + 1;
            ctx.api.fail('낙하 — 다시 집어 운반하십시오 (복구 데이터로 기록)', 'procedure');
            ctx.api.event('slip', { object: g.tag, n: ctx.state.drops });
          }
        }
      },
      steps: [
        ...carryStep(gJerry, '유류통', 'jerry'),
        ...carryStep(gAmmo, '탄약상자', 'ammo'),
        {
          id: 'done',
          label: '운반 완료 보고 (DONE)',
          hint: '팔레트 옆 DONE 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'haul_done',
          done: () => top.setState('done'),
        },
      ],
    };
  },
};

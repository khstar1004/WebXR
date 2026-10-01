import { P, shell155, shellRack, fieldPlacard, fieldButton } from './helpers.js';
import { mat, M } from '../../world/materials.js';

/**
 * FIELD 05 -- 155 mm SHELL LOADING (M001 고하중 조작)
 *
 * The example the dataset card was written around: four 155 mm projectiles
 * off a pallet and into a keyed rack, by hand, in whatever weather the day
 * drew. A shell dropped is not a failed run; it is the recovery sample the
 * card asks for, and it is scored and kept as one.
 */
const N = 4;

export default {
  id: 'f05_shell',
  index: 5,
  title: '155mm 포탄 적재',
  en: '155MM SHELL LOADING',
  taxonomy: 'M001',
  desc: '탄약 취급 안전을 확인한 뒤 팔레트의 155mm 포탄 4발을 적재대의 지정 요람에 탄두 방향을 맞춰 적재하고 완료를 보고한다.',
  primitives: ['grasp', 'carry', 'align', 'place', 'press'],
  color: '#c8703a',
  difficulty: 3,
  par: 110,
  load: 43,
  targets: '양팔 군수지원 로봇 · 휴머노이드 (고하중 조작)',

  build(ctx) {
    const { root, world, site } = ctx;
    fieldPlacard(ctx, '155mm 포탄 적재', 'M001 · SHELL LOADING · 43 KG', { x: 1.3, z: 0.9 });

    // the pallet, right; the rack, left -- a carry of two metres per shell
    const wood = mat(0x8a6f45, 0.9, 0.02);
    const pal = P.box(1.3, 0.14, 1.1, wood, 1.15, 0.07, 0.2);
    root.add(pal);
    const palTop = P.box(1.3, 0.01, 1.1, mat(0x8a6f45, 0.9, 0.02), 1.15, 0.145, 0.2);
    palTop.visible = false;
    root.add(palTop);
    world.addCollider(palTop);
    const shells = [];
    for (let i = 0; i < N; i++) {
      const s = shell155(`HE-${i + 1}`);
      s.position.set(0.72 + i * 0.28, 0.15, 0.2);
      root.add(s);
      // 43 kg in the recording; the hold is tuned so it can actually be
      // carried at arm's length in a headset, and still trails like a load.
      shells.push(world.addGrabbable(s, { tag: 'shell' + i, label: `155mm 포탄 ${i + 1}`, mass: 18 }));
    }
    const rack = shellRack(N);
    rack.position.set(-1.05, 0, 0.1);
    root.add(rack);
    // Keyed: a shell laid in backwards or across the cradle does not seat.
    // The pallet and the rack agree on "forward", so a shell carried level
    // seats; one turned in the hands has to be turned back.
    const slots = rack.userData.anchors.slots.map((a, i) =>
      world.addZone(a, {
        accepts: shells.map((g) => g.tag),
        radius: 0.16,
        label: 'shell_slot' + i,
        lock: true,
        primitive: 'place',
        alignTol: 0.55,
        keyed: true,
      }),
    );
    const safety = fieldButton(ctx, 0.15, -0.9, 'shell_safety', 'SAFE', { color: 0x8a6d1c, textColor: '#ffd24a' });
    const done = fieldButton(ctx, -1.9, -0.6, 'shell_done', 'DONE');

    ctx.refs = { shells, slots, safety, done };

    return {
      arm() {
        // Rain: wet steel. Every cradle asks for a closer, straighter fit.
        const wet = site?.weather?.wet ?? 0;
        for (const z of slots) z.radius = 0.16 * (1 - 0.25 * wet);
        ctx.state.drops = 0;
      },
      reset() {
        shells.forEach((g) => g.reset());
        slots.forEach((z) => z.clear());
        safety.button.reset();
        done.button.reset();
        ctx.state.drops = 0;
      },
      steps: [
        {
          id: 'safety',
          label: '탄약 취급 안전 확인 (SAFE)',
          hint: '팔레트 앞 노란 SAFE 버튼을 눌러 신관·안전핀 상태를 확인하십시오',
          on: (e, d) => e === 'press' && d.id === 'shell_safety',
        },
        {
          id: 'load',
          label: '포탄 4발을 요람에 탄두 방향 맞춰 적재',
          hint: '포탄을 들어 적재대 요람 사이에 눕히십시오 · 탄두가 앞을 향해야 안착됩니다',
          need: N,
          on: (e, d) => e === 'snap' && String(d.zone).startsWith('shell_slot'),
        },
        {
          id: 'done',
          label: '적재 완료 보고 (DONE)',
          hint: '적재대 뒤 DONE 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'shell_done',
          done: () => ctx.api.event('loaded', { shells: N, drops: ctx.state.drops, weather: site?.weather?.id ?? 'indoor' }),
        },
      ],
      update() {
        if (!ctx.api.isActive()) return;
        // A shell let go outside a cradle, on the way: dropped. Counted as a
        // procedure fault so the run is filed as `recovered`, not `success`.
        for (const g of shells) {
          const was = g._fieldHeld;
          g._fieldHeld = !!g.held;
          if (was && !g.held && !g.lockedIn) {
            const onPallet = g.object.position.distanceTo(g.homePos) < 0.45;
            if (!onPallet) {
              ctx.state.drops++;
              ctx.api.fail('포탄 낙하 — 다시 들어 적재하십시오 (복구 데이터로 기록)', 'procedure');
              ctx.api.event('slip', { object: g.tag, n: ctx.state.drops });
            }
          }
        }
      },
    };
  },
};

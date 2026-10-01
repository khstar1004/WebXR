import * as THREE from 'three';
import { gate, fieldButton, fieldPlacard, crateDesk } from './helpers.js';

/**
 * FIELD 01 -- ROAD MARCH (L001 기초 보행)
 *
 * The reference locomotion task: walk the patrol road the twin authored
 * for its quadruped, through four gates and back, and report. Nothing is
 * picked up. What the episode carries is the head's path over measured
 * ground -- slope, surface and pace at every gate -- which is the ground
 * truth a legged policy is trained against.
 */
const _h = new THREE.Vector3();

export default {
  id: 'f01_patrol',
  index: 1,
  title: '순찰로 기동',
  en: 'ROAD MARCH',
  taxonomy: 'L001',
  desc: '캠프 서쪽 순찰로를 따라 통과점 4곳을 차례로 지나 복귀하고 보고한다. 지형·노면·보행 속도가 함께 기록된다.',
  primitives: ['carry', 'press'],
  color: '#31c8ff',
  difficulty: 1,
  par: 80,
  load: 0,
  targets: '사족보행 로봇 · UGV · 휴머노이드 하체',

  build(ctx) {
    const { world, site } = ctx;
    crateDesk(ctx, 0.9, 0.35);
    fieldPlacard(ctx, '순찰로 기동', 'L001 · ROAD MARCH · 4 GATES', { x: 1.3, z: 0.9 });

    // Gates along the twin's own patrol polyline, from the point nearest the
    // station outward: the road is the road, not a line we drew.
    const route = site?.meta?.routes?.[0]?.points || [];
    const st = ctx.station.position;
    let start = 0;
    let best = Infinity;
    route.forEach(([x, z], i) => {
      const d = Math.hypot(x - st.x, z - st.z);
      if (d < best) {
        best = d;
        start = i;
      }
    });
    const along = [7, 16, 27, 40]; // metres down the road from the station
    const gates = [];
    let run = 0;
    let k = start;
    for (const target of along) {
      while (k < route.length - 1 && run < target) {
        run += Math.hypot(route[k + 1][0] - route[k][0], route[k + 1][1] - route[k][1]);
        k++;
      }
      const [gx, gz] = route[Math.min(k, route.length - 1)];
      gates.push(
        gate(ctx, gx, gz, {
          world: true,
          label: `CP ${gates.length + 1}`,
          sub: 'CHECKPOINT',
          radius: 1.7,
          color: '#31c8ff',
        }),
      );
    }
    const home = gate(ctx, 0, 1.4, { label: 'RTB', sub: 'RETURN', radius: 1.5, color: '#39d98a', flag: false });
    const report = fieldButton(ctx, -0.9, 0.35, 'patrol_report', 'REPORT');

    ctx.refs = { gates, home, report };

    const gateStep = (i) => ({
      id: `gate_${i + 1}`,
      label: `통과점 ${i + 1} 도달`,
      hint: i === 0 ? '푸른 깃발의 통과점까지 순찰로를 따라 이동하십시오' : `다음 통과점 ${i + 1}까지 계속 이동하십시오`,
      enter: () => gates[i].setState('active'),
      check: () => gates[i].check(),
      done: () => {
        gates[i].setState('done');
        const p = gates[i].pos;
        // The context a locomotion sample needs: where, how steep, on what.
        ctx.api.event('gate', {
          gate: i + 1,
          pos: [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, Math.round(p.z * 100) / 100],
          slope_deg: Math.round((site?.slopeAt?.(p.x, p.z) ?? 0) * 57.3 * 10) / 10,
          surface: site?.surfaceAt?.(p.x, p.z) ?? 'floor',
          t: Math.round(ctx.state.t * 10) / 10,
          pace_mps: Math.round((ctx.state.pace || 0) * 100) / 100,
        });
        ctx.api.ok(`통과점 ${i + 1}`, `${(site?.surfaceAt?.(p.x, p.z) ?? '').toUpperCase()} · ${Math.round((site?.slopeAt?.(p.x, p.z) ?? 0) * 57.3)}°`);
      },
    });

    return {
      arm() {
        ctx.state.t = 0;
        ctx.state.pace = 0;
        ctx.state.dist = 0;
        ctx.state._last = null;
      },
      reset() {
        gates.forEach((g) => g.setState('idle'));
        home.setState('idle');
        report.button.reset();
        ctx.state._last = null;
      },
      update(dt) {
        if (!ctx.api.isActive()) return;
        ctx.state.t = (ctx.state.t || 0) + dt;
        // Pace from the head, smoothed: what "walk" means in this recording.
        ctx.api.head(_h);
        if (ctx.state._last) {
          const v = Math.hypot(_h.x - ctx.state._last.x, _h.z - ctx.state._last.z) / Math.max(1e-3, dt);
          ctx.state.pace += (Math.min(v, 8) - ctx.state.pace) * Math.min(1, dt * 2);
          ctx.state.dist += Math.hypot(_h.x - ctx.state._last.x, _h.z - ctx.state._last.z);
        }
        ctx.state._last = { x: _h.x, z: _h.z };
      },
      steps: [
        gateStep(0),
        gateStep(1),
        gateStep(2),
        gateStep(3),
        {
          id: 'return',
          label: '스테이션으로 복귀',
          hint: '녹색 링(RTB)까지 되돌아오십시오',
          enter: () => home.setState('active'),
          check: () => home.check(),
          done: () => {
            home.setState('done');
            ctx.api.event('march', { dist_m: Math.round(ctx.state.dist), t: Math.round(ctx.state.t * 10) / 10 });
          },
        },
        {
          id: 'report',
          label: '기동 완료 보고 (REPORT)',
          hint: '탄약상자 옆 REPORT 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'patrol_report',
        },
      ],
    };
  },
};

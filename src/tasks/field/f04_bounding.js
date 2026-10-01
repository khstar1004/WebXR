import * as THREE from 'three';
import { cover, gate, fieldButton, fieldPlacard, crouchTimer, headAboveGround } from './helpers.js';
import { makeLabel } from '../../world/materials.js';

/**
 * FIELD 04 -- BOUNDING OVERWATCH (L002 전술 기동)
 *
 * Cover to cover across open ground: get behind the sandbags, low, hold
 * for a second, move to the next. Between the second and third cover the
 * ground is exposed and the head must stay under the line -- standing up
 * there is a safety fault, and the fault is the data: a policy that has
 * never been penalised for silhouetting will silhouette.
 *
 * The lane is painted; the observer is not. Every exposure fault, and the
 * end-of-move report, also records whether the twin's range observation post
 * could actually see the head -- terrain and canopy between them, over the
 * measured ground (`FieldAnalysis.exposure`) -- so a fault in dead ground is
 * told apart from one in plain view.
 */
const LOW_HOLD_S = 1.0;
const EXPOSED_HEAD_M = 1.3;

export default {
  id: 'f04_bounding',
  index: 4,
  title: '엄폐 이동',
  en: 'BOUNDING OVERWATCH',
  taxonomy: 'L002',
  desc: '엄폐물 3곳을 차례로 옮겨가며 낮은 자세를 유지한다. 노출 구간에서 머리를 들면 안전 위반으로 기록된다.',
  primitives: ['carry', 'press'],
  color: '#ffd24a',
  difficulty: 2,
  par: 75,
  load: 0,
  targets: '사족보행 로봇 · 휴머노이드 (전술 기동)',

  build(ctx) {
    const site = ctx.site;
    const headWorld = new THREE.Vector3();
    const seenNow = () => {
      if (!site?.analysis) return null;
      ctx.api.head(headWorld);
      const e = site.analysis.exposure(headWorld.x, headWorld.z, Math.max(0.3, headAboveGround(ctx)));
      return e && { op_visible: e.visible, op_distance_m: Math.round(e.distanceM), op_foliage_m: Math.round(e.foliageM * 10) / 10 };
    };
    fieldPlacard(ctx, '엄폐 이동', 'L002 · BOUNDING · 3 COVERS', { x: 1.3, z: 0.9 });
    const A = cover(ctx, -3.2, 6, { label: 'A', kind: 'sandbag', width: 2.6 });
    const B = cover(ctx, 3.4, 12, { label: 'B', kind: 'jersey', width: 2.4 });
    const C = cover(ctx, -2.4, 19, { label: 'C', kind: 'sandbag', width: 3.0 });
    // the exposed lane between B and C, painted on the ground
    const lane = makeLabel('노출 구간 · 자세 낮춤', { width: 2.4, height: 0.4, color: '#e8503a', px: 220, font: 800 });
    lane.rotation.x = -Math.PI / 2;
    const mid = A.pos.clone().lerp(C.pos, 0.5);
    mid.copy(B.behind).lerp(C.behind, 0.5);
    lane.position.set(mid.x, mid.y + 0.03, mid.z);
    lane.rotation.z = ctx.station.rot;
    ctx.world.scene.add(lane);
    (ctx.station.extras ||= []).push(lane);
    const clear = fieldButton(ctx, -3.6, 18.2, 'bound_clear', 'CLEAR', { height: 0.55 });
    const timer = crouchTimer();
    const covers = [A, B, C];

    ctx.refs = { covers, clear, timer };

    const coverStep = (i, ko) => ({
      id: `cover_${ko}`,
      label: `엄폐물 ${ko} 뒤에서 낮은 자세 유지 (1초)`,
      hint: i === 0 ? '엄폐물 A 뒤로 이동해 Ctrl(앉기)로 머리를 낮추십시오 · VR: 실제로 웅크리십시오' : `엄폐물 ${ko}로 이동해 다시 낮은 자세를 유지하십시오`,
      enter: () => {
        timer.reset();
        ctx.state.phase = i;
        ctx.state.exposed = 0;
      },
      check: (dt) => timer.update(dt, covers[i].lowAt()) >= LOW_HOLD_S,
      done: () => {
        ctx.api.event('cover', { cover: ko, t: Math.round((ctx.state.t || 0) * 10) / 10 });
        ctx.api.ok(`엄폐 ${ko} 확보`, i < 2 ? `다음: ${['B', 'C'][i]}` : 'ALL COVERS');
      },
    });

    return {
      arm() {
        ctx.state.t = 0;
        ctx.state.phase = -1;
        ctx.state.exposed = 0;
        ctx.state.faults = 0;
        ctx.state.seen = 0;
        ctx.state._warned = -1e9;
      },
      reset() {
        clear.button.reset();
        timer.reset();
        ctx.state.phase = -1;
      },
      update(dt) {
        if (!ctx.api.isActive()) return;
        ctx.state.t = (ctx.state.t || 0) + dt;
        // Between B and C the ground is open: the head above the line for
        // more than a moment is silhouetting, and it is scored as such.
        if (ctx.state.phase === 2 && !C.nearAt(1.6) && !B.nearAt(1.6)) {
          const high = headAboveGround(ctx) > EXPOSED_HEAD_M;
          ctx.state.exposed = high ? ctx.state.exposed + dt : 0;
          if (ctx.state.exposed > 0.8 && ctx.state.t - ctx.state._warned > 3) {
            ctx.state._warned = ctx.state.t;
            ctx.state.faults++;
            const seen = seenNow();
            if (seen) {
              ctx.state.seen = (ctx.state.seen || 0) + (seen.op_visible ? 1 : 0);
              ctx.api.event('exposure', seen);
            }
            ctx.api.fail('노출 — 노출 구간에서 자세를 낮추십시오', 'safety');
          }
        }
      },
      steps: [
        coverStep(0, 'A'),
        coverStep(1, 'B'),
        coverStep(2, 'C'),
        {
          id: 'clear',
          label: '이동 완료 보고 (CLEAR)',
          hint: '엄폐물 C 옆 낮은 CLEAR 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'bound_clear',
          done: () => ctx.api.event('bound', { faults: ctx.state.faults, faults_seen_by_op: ctx.state.seen || 0, ...(seenNow() || {}) }),
        },
      ],
    };
  },
};

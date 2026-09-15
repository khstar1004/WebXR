import * as THREE from 'three';
import * as P from '../world/props.js';
import { addBench, placard, shuffle } from './helpers.js';
import { makeLabel, glow, M, mat } from '../world/materials.js';

const ALL = ['bandage', 'tourniquet', 'saline', 'gauze', 'splint', 'syringe'];
// kg -- a saline bag is the one thing in the kit with any weight to it
const MED_MASS = { bandage: 0.08, tourniquet: 0.1, saline: 0.55, gauze: 0.05, splint: 0.3, syringe: 0.04 };

/**
 * TASK 02 -- CASUALTY KIT RESUPPLY
 * The original "move the medkit" idea, grown into a real annotation task:
 * read a manifest, pick only the listed items, load them, then carry the kit
 * to the casualty collection point.
 */
export default {
  id: 't02_medkit',
  index: 2,
  title: '응급 구급낭 보급',
  en: 'CASUALTY KIT RESUPPLY',
  desc: '보급 목록을 확인하고 지정된 의약품만 골라 구급낭에 적재한 뒤 환자 후송점까지 운반한다.',
  primitives: ['grasp', 'sort', 'place', 'carry', 'press'],
  color: '#ff5f6d',
  difficulty: 1,
  par: 55,

  build(ctx) {
    const { root, world } = ctx;
    const y = addBench(ctx, { w: 2.3 });

    // ---- supply shelf with all six items ---------------------------
    const rack = P.shelfUnit(1.5, 1.25, 0.4);
    rack.position.set(-1.75, 0, -0.15);
    rack.rotation.y = 0.5;
    root.add(rack);

    const items = {};
    ALL.forEach((kind, i) => {
      const m = P.medItem(kind);
      const col = i % 3;
      const row = Math.floor(i / 3);
      m.position.set(-0.62 + col * 0.31, y, 0.62 - row * 0.24);
      root.add(m);
      items[kind] = world.addGrabbable(m, {
        tag: 'med_' + kind,
        label: m.userData.spec.label,
        mass: MED_MASS[kind] ?? 0.2,
      });
    });

    // ---- the kit itself ---------------------------------------------
    const kit = P.medCase();
    kit.position.set(0.62, y, 0.3);
    root.add(kit);
    const gKit = world.addGrabbable(kit, { tag: 'medcase', label: '구급낭', mass: 2.4 });

    // One zone with four slots, not four zones: sibling sockets this close
    // would otherwise compete for the same item and strand it.
    const kitSlots = P.anchor('kitSlots', 0, 0.055, 0);
    kit.add(kitSlots);
    const slotZones = [
      world.addZone(kitSlots, {
        accepts: ALL.map((k) => 'med_' + k),
        radius: 0.24,
        multi: 4,
        slotStep: 0.17,
        label: 'medcase_slots',
        lock: true,
        primitive: 'place',
        onSnap: (g, z) => {
          if (ctx.state.manifest?.includes(g.tag)) return;
          // Not on the manifest -- kick it back to the shelf.
          ctx.api.fail(`${g.label}은(는) 목록에 없습니다`);
          setTimeout(() => {
            z.contents = z.contents.filter((c) => c !== g);
            g.reset();
          }, 260);
        },
      }),
    ];

    // ---- manifest placard with a reveal button -----------------------
    const board = new THREE.Group();
    board.add(P.box(0.78, 0.5, 0.02, glow(0x0d1319), 0, 0.25, 0));
    board.add(P.box(0.82, 0.03, 0.05, M.metalDark, 0, 0.51, 0));
    const mfLabel = makeLabel('보급 목록', {
      width: 0.72,
      height: 0.44,
      color: '#e6edf4',
      sub: 'PRESS TO REVEAL',
      accent: '#ff5f6d',
      bg: '#0d1319',
      px: 320,
    });
    mfLabel.position.set(0, 0.25, 0.012);
    board.add(mfLabel);
    board.position.set(-0.05, y + 0.02, -0.05);
    board.rotation.x = -0.16;
    root.add(board);

    const mfBtnMesh = P.cyl(0.032, 0.018, mat(0x1e7a4a, 0.5, 0.2), 0.3, y + 0.01, 0.66);
    root.add(mfBtnMesh);
    root.add(P.cyl(0.046, 0.006, M.metalDark, 0.3, y + 0.002, 0.66));
    const mfBtn = world.addButton(mfBtnMesh, { label: 'manifest', radius: 0.055, travel: 0.01 });

    // ---- casualty collection point ------------------------------------
    const lit = P.litter();
    lit.position.set(1.85, 0, 0.75);
    lit.rotation.y = -0.55;
    root.add(lit);

    const dropAnchor = P.anchor('delivery', 1.85, 0.56, 0.75);
    dropAnchor.rotation.y = -0.55;
    root.add(dropAnchor);
    const zDeliver = world.addZone(dropAnchor, {
      accepts: 'medcase',
      radius: 0.34,
      label: 'ccp_delivery',
      primitive: 'place',
    });
    const dz = makeLabel('CCP', { width: 0.5, height: 0.16, color: '#ff5f6d', px: 160 });
    dz.rotation.x = -Math.PI / 2;
    dz.position.set(1.85, 0.005, 1.5);
    root.add(dz);

    const setManifestText = (lines) => {
      const fresh = makeLabel(lines[0], {
        width: 0.72,
        height: 0.44,
        color: '#e6edf4',
        sub: lines.slice(1).join('  ·  '),
        accent: '#ff5f6d',
        bg: '#0d1319',
        px: 320,
      });
      mfLabel.material.map = fresh.material.map;
      mfLabel.material.needsUpdate = true;
      fresh.geometry.dispose();
    };

    ctx.refs = { items, gKit, slotZones, zDeliver, mfBtn, setManifestText };

    /* ---------------------------------------------------------------- */

    return {
      arm() {
        // A fresh manifest each attempt keeps repeat visitors interested, and
        // an expert run asks for five of the six -- which means the one item
        // you must *not* load is the thing to spot, rather than the four you
        // must.
        const n = ctx.run.expert ? 5 : 4;
        const pick = ctx.run.shuffle(ALL).slice(0, n);
        ctx.state.manifest = pick.map((k) => 'med_' + k);
        ctx.state.manifestNames = pick.map((k) => P.MED_ITEMS[k].label);
        setManifestText(['보급 목록', ...pick.map(() => '?')]);
      },

      reset() {
        Object.values(items).forEach((g) => g.reset());
        gKit.reset();
        slotZones.forEach((z) => z.clear());
        zDeliver.clear();
        mfBtn.reset();
        setManifestText(['보급 목록', 'PRESS TO REVEAL']);
      },

      steps: [
        {
          id: 'read_manifest',
          label: '보급 목록 확인 (녹색 버튼)',
          hint: '작업대 위 녹색 버튼을 눌러 이번 보급 목록을 확인하십시오',
          on: (e, d) => e === 'press' && d.id === 'manifest',
          done: () => {
            setManifestText(['보급 목록', ...ctx.state.manifestNames]);
            ctx.api.ok('목록 확인', ctx.state.manifestNames.join(' / '));
          },
        },
        {
          id: 'load_items',
          label: '목록의 품목을 구급낭에 적재',
          hint: '목록에 없는 품목을 넣으면 반려됩니다',
          need: (c) => c.state.manifest?.length || 4,
          on: (e, d) =>
            e === 'snap' &&
            d.zone === 'medcase_slots' &&
            ctx.state.manifest.includes(d.object),
        },
        {
          id: 'deliver',
          label: '구급낭을 환자 후송점(CCP)으로 운반',
          hint: '구급낭을 들고 들것 옆 CCP 표시로 가져가십시오',
          on: (e, d) => e === 'snap' && d.zone === 'ccp_delivery',
        },
      ],
    };
  },
};

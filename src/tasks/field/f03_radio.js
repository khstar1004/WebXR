import * as THREE from 'three';
import { P, fieldPlacard } from './helpers.js';
import { makeLabel, glow } from '../../world/materials.js';
import { setLamp } from '../helpers.js';

/**
 * FIELD 03 -- FIELD COMMS (M002 정밀 조작)
 *
 * The radio task from the office, taken outside and made about the dial:
 * fit the whip, tune to the channel the net calls, key the handset and hold.
 * The fine control here is the frequency knob -- eight detents and a target
 * drawn per run -- which is exactly the dexterity an EOD manipulator lacks.
 */
const CHANNELS = 8;

export default {
  id: 'f03_radio',
  index: 3,
  title: '야전 통신 개통',
  en: 'FIELD COMMS',
  taxonomy: 'M002',
  desc: '탄약상자 위 무전기에 안테나를 체결하고 지정 채널로 맞춘 뒤 송신 버튼을 눌러 개통을 보고한다.',
  primitives: ['grasp', 'align', 'plug', 'knob_turn', 'press'],
  color: '#39d98a',
  difficulty: 2,
  par: 55,
  load: 2,
  targets: 'EOD 로봇 · 양팔 조작 로봇 (정밀 조작)',

  build(ctx) {
    const { root, world, site } = ctx;
    // a crate for a bench
    const c = P.crate(0.9, 0.62, 0.55);
    c.position.set(0, 0, 0.3);
    root.add(c);
    const top = P.box(0.9, 0.01, 0.55, new THREE.MeshBasicMaterial({ visible: false }), 0, 0.625, 0.3);
    top.visible = false;
    root.add(top);
    world.addCollider(top);
    const y = 0.625;

    const cradle = P.radioCradle();
    cradle.position.set(0, y, 0.28);
    root.add(cradle);
    const radio = P.radio();
    radio.position.set(0, y + 0.036, 0.28);
    root.add(radio);
    const parts = radio.userData.parts;
    fieldPlacard(ctx, '야전 통신 개통', 'M002 · FIELD COMMS', { x: 1.3, z: 0.9 });

    const ant = P.antenna();
    ant.position.set(0.55, y + 0.016, 0.4);
    ant.rotation.z = -Math.PI / 2;
    root.add(ant);
    const gAnt = world.addGrabbable(ant, { tag: 'fld_antenna', label: '안테나', mass: 0.2 });
    const zAnt = world.addZone(radio.userData.anchors.antenna, {
      accepts: 'fld_antenna',
      radius: 0.08,
      label: 'fld_antenna_port',
      lock: true,
      primitive: 'plug',
      alignTol: 0.7,
    });

    // the dial: eight channels, one detent each
    const knob = world.addKnob(parts.knob, {
      axis: new THREE.Vector3(0, 1, 0),
      min: 0,
      max: 2.6,
      detents: CHANNELS - 1,
      label: 'fld_freq',
      radius: 0.06,
    });
    const ptt = world.addButton(parts.button, {
      label: 'fld_ptt',
      radius: 0.05,
      travel: 0.008,
      axis: new THREE.Vector3(0, 0, -1),
    });
    // the net's call sign board, so the target channel is read, not remembered
    const board = new THREE.Group();
    board.add(P.box(0.5, 0.3, 0.015, glow(0x0d1319), 0, 0.15, 0));
    const boardLbl = makeLabel('통신 지시', { width: 0.46, height: 0.26, color: '#e6edf4', sub: '—', accent: '#39d98a', bg: '#0d1319', px: 220 });
    boardLbl.position.set(0, 0.15, 0.009);
    board.add(boardLbl);
    board.position.set(-0.62, y, 0.2);
    board.rotation.y = 0.35;
    board.rotation.x = -0.2;
    root.add(board);

    const setDisplay = (txt, color = '#39d98a') => {
      const fresh = makeLabel(txt, { width: 0.095, height: 0.03, color, px: 128 });
      parts.display.material.map = fresh.material.map;
      parts.display.material.needsUpdate = true;
      fresh.geometry.dispose();
    };
    const setBoard = (sub) => {
      const fresh = makeLabel('통신 지시', { width: 0.46, height: 0.26, color: '#e6edf4', sub, accent: '#39d98a', bg: '#0d1319', px: 220 });
      boardLbl.material.map = fresh.material.map;
      boardLbl.material.needsUpdate = true;
      fresh.geometry.dispose();
    };
    const channelOf = (norm) => Math.round(norm * (CHANNELS - 1)) + 1;
    // The handset on this crate to the relay mast, over the hillside.
    const linkHere = () => {
      const p = ctx.station.position;
      return site?.analysisAt?.(p.x, p.z)?.link || null;
    };

    ctx.refs = { radio, parts, knob, ptt, zAnt, gAnt, setDisplay };

    return {
      arm() {
        // Never channel 1: the dial starts there, and a target you are
        // already on is not a tuning task.
        ctx.state.target = 2 + ctx.run.int(CHANNELS - 1);
        ctx.state.callsign = ctx.run.pick(['독수리', '까치', '매', '올빼미', '두루미']);
        const link = (ctx.state.link = linkHere());
        const p = ctx.station.position;
        const ew = (ctx.state.ew = site?.analysisAt?.(p.x, p.z)?.ew || null);
        // Under the EW drill the board says it is jamming, not the terrain, and
        // where the quiet ground is -- the twin's discrimination, in one line.
        const shelter = ew?.cause === 'JAMMED' ? site.defiladeFrom?.(p.x, p.z) : null;
        ctx.state.defilade = shelter;
        setBoard(
          `${ctx.state.callsign} 망 · CH ${String(ctx.state.target).padStart(2, '0')}` +
            (ew?.cause === 'JAMMED'
              ? ` · 전자 방해 +${ew.noise_rise_db} dB · 유효 ${ew.effective}%${shelter ? ` · 엄폐 ${shelter.ko}` : ''}`
              : link
                ? ` · 중계소 ${link.quality}% ${link.ko}`
                : ''),
        );
        ctx.state.tx = 0;
      },
      reset() {
        gAnt.reset();
        zAnt.clear();
        knob.reset();
        ptt.reset();
        setLamp(parts.lamp, 0x2a2f36, 1);
        setDisplay('- - -', '#3a4048');
        ctx.state.linked = false;
        ctx.state.tx = 0;
      },
      update(dt) {
        if (!ctx.api.isActive()) return;
        const ch = channelOf(knob.normalized);
        if (ctx.state.shown !== ch) {
          ctx.state.shown = ch;
          setDisplay(`CH ${String(ch).padStart(2, '0')}`, ch === ctx.state.target ? '#39d98a' : '#ffb547');
        }
        if (ctx.state.keyed) {
          ctx.state.tx += dt;
          const on = Math.floor(performance.now() / 300) % 2 === 0;
          setLamp(parts.lamp, on ? 0xff5f6d : 0x2a2f36, 1);
        }
      },
      steps: [
        {
          id: 'antenna',
          label: '안테나 체결',
          hint: '안테나를 세워 무전기 상단 포트에 정렬해 끼우십시오',
          on: (e, d) => e === 'snap' && d.zone === 'fld_antenna_port',
          done: () => setDisplay('CH 01', '#ffb547'),
        },
        {
          id: 'tune',
          label: '지시 채널로 다이얼 조정',
          hint: '지시판의 채널 번호까지 노브를 돌리십시오 (휠 / VR: 노브를 잡고 비틀기)',
          on: (e, d) => e === 'knob_turn' && d.id === 'fld_freq' && channelOf(d.norm) === ctx.state.target,
          done: () => ctx.api.ok(`CH ${String(ctx.state.target).padStart(2, '0')} 동조`, `${ctx.state.callsign} 망`),
        },
        {
          id: 'key',
          label: '송신(PTT) 누름',
          hint: '무전기 전면의 붉은 버튼을 눌러 송신하십시오',
          on: (e, d) => e === 'press' && d.id === 'fld_ptt' && channelOf(knob.normalized) === ctx.state.target,
          done: () => {
            ctx.state.keyed = true;
            ctx.state.tx = 0;
          },
        },
        {
          id: 'hold',
          label: '개통 보고 송신 (2초)',
          hint: '송신 중 — 잠시 대기하십시오',
          check: () => ctx.state.tx >= 2,
          done: () => {
            ctx.state.keyed = false;
            ctx.state.linked = true;
            setLamp(parts.lamp, 0x39d98a, 1);
            const link = ctx.state.link;
            setDisplay(link ? `LINK ${link.quality}` : 'LINK OK', link && link.state !== 'direct' ? '#ffb547' : '#39d98a');
            ctx.api.event('comms', {
              channel: ctx.state.target,
              callsign: ctx.state.callsign,
              ...(link ? { relay_quality: link.quality, relay_state: link.state, relay_distance_m: link.distance_m, foliage_m: link.foliage_m, diffraction_db: link.diffraction_db } : {}),
              ...(ctx.state.ew ? { link_cause: ctx.state.ew.cause, noise_rise_db: ctx.state.ew.noise_rise_db, link_effective: ctx.state.ew.effective, defilade: ctx.state.defilade ? { move_m: ctx.state.defilade.moveM, bearing_deg: ctx.state.defilade.bearingDeg, link: ctx.state.defilade.link } : null } : {}),
            });
          },
        },
      ],
    };
  },
};

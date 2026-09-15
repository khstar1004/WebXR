import * as THREE from 'three';
import * as P from '../world/props.js';
import { addBench, placard, setLamp } from './helpers.js';
import { makeLabel } from '../world/materials.js';

/**
 * TASK 01 -- TACTICAL RADIO PREP
 * The reference task: one short sequence that exercises grasp, alignment,
 * insertion, a rotary control and a button press.
 */
export default {
  id: 't01_radio',
  index: 1,
  title: '전술 무전기 준비',
  en: 'TACTICAL RADIO PREP',
  desc: '배터리를 삽입하고 안테나를 체결한 뒤 전원을 올려 통신 점검까지 완료한다.',
  primitives: ['grasp', 'align', 'insert', 'knob_turn', 'press'],
  color: '#39d98a',
  difficulty: 1,
  par: 40,

  build(ctx) {
    const { root, world } = ctx;
    const y = addBench(ctx);

    const cradle = P.radioCradle();
    cradle.position.set(0, y, 0.28);
    root.add(cradle);

    const radio = P.radio();
    radio.position.set(0, y + 0.036, 0.28);
    root.add(radio);
    const parts = radio.userData.parts;

    placard(ctx, '무전기 준비', 'AN/PRC — COMMS CHECK', { x: -0.72, y: y, z: 0.1 });

    // ---- loose components ------------------------------------------
    const battery = P.radioBattery();
    battery.position.set(-0.45, y, 0.55);
    root.add(battery);

    const ant = P.antenna();
    ant.position.set(0.42, y + 0.016, 0.56);
    ant.rotation.z = -Math.PI / 2;
    root.add(ant);

    const gBattery = world.addGrabbable(battery, { tag: 'radio_battery', label: '무전기 배터리', mass: 0.45 });
    const gAnt = world.addGrabbable(ant, { tag: 'radio_antenna', label: '안테나', mass: 0.2 });

    // ---- fixtures ---------------------------------------------------
    // Both sockets are keyed in real life: the pack goes in one way, the
    // whip screws on upright. The attitude tolerance is what makes "align"
    // a step the operator actually performs rather than a word in the log.
    const zBattery = world.addZone(radio.userData.anchors.battery, {
      accepts: 'radio_battery',
      radius: 0.075,
      label: 'radio_battery_bay',
      lock: true,
      primitive: 'insert',
      alignTol: 0.6,
    });
    const zAnt = world.addZone(radio.userData.anchors.antenna, {
      accepts: 'radio_antenna',
      radius: 0.08,
      label: 'radio_antenna_port',
      lock: true,
      primitive: 'insert',
      alignTol: 0.7,
    });

    const knob = world.addKnob(parts.knob, {
      axis: new THREE.Vector3(0, 1, 0),
      min: 0,
      max: 2.35,
      detents: 3,
      label: 'radio_power',
      radius: 0.06,
    });

    const btn = world.addButton(parts.button, {
      label: 'comms_check',
      radius: 0.05,
      travel: 0.008,
      axis: new THREE.Vector3(0, 0, -1),
    });

    const setDisplay = (txt, color = '#39d98a') => {
      const fresh = makeLabel(txt, { width: 0.095, height: 0.03, color, px: 128 });
      parts.display.material.map = fresh.material.map;
      parts.display.material.needsUpdate = true;
      fresh.geometry.dispose();
    };

    ctx.refs = { radio, parts, knob, btn, zBattery, zAnt, gBattery, gAnt, setDisplay };

    /* ---------------------------------------------------------------- */

    return {
      reset() {
        gBattery.reset();
        gAnt.reset();
        zBattery.clear();
        zAnt.clear();
        knob.reset();
        btn.reset();
        setLamp(parts.lamp, 0x2a2f36, 1);
        setDisplay('- - -', '#3a4048');
        ctx.state.powered = false;
      },

      update(dt) {
        if (ctx.state.powered) {
          const on = Math.floor(performance.now() / 500) % 2 === 0;
          setLamp(parts.lamp, ctx.state.linked ? 0x39d98a : on ? 0xffb547 : 0x2a2f36, 1);
        }
      },

      steps: [
        {
          id: 'insert_battery',
          label: '배터리를 무전기에 삽입',
          hint: '배터리를 집어 무전기 하단 베이에 가져가면 자동으로 결합됩니다',
          on: (e, d) => e === 'snap' && d.zone === 'radio_battery_bay',
          done: () => ctx.refs.setDisplay('PWR OFF', '#8b9aab'),
        },
        {
          id: 'attach_antenna',
          label: '안테나 체결',
          hint: '안테나를 세워 무전기 상단 좌측 포트에 정렬해 끼우십시오 (R+마우스로 회전)',
          on: (e, d) => e === 'snap' && d.zone === 'radio_antenna_port',
        },
        {
          id: 'power_on',
          label: '전원 노브를 ON 위치까지 회전',
          hint: '노브에 조준선을 맞추고 마우스 휠을 굴려 끝까지 돌리십시오 (VR: 노브를 잡고 손목을 비트십시오)',
          on: (e, d) => e === 'knob_turn' && d.id === 'radio_power' && d.norm > 0.9,
          done: () => {
            ctx.state.powered = true;
            ctx.refs.setDisplay('CH 04', '#39d98a');
            ctx.api?.ok?.('전원 ON', 'SQUELCH OPEN');
          },
        },
        {
          id: 'comms_check',
          label: '통신 점검(CHK) 버튼 누름',
          hint: '무전기 전면의 붉은 CHK 버튼을 누르십시오',
          on: (e, d) => e === 'press' && d.id === 'comms_check',
          done: () => {
            ctx.state.linked = true;
            setLamp(ctx.refs.parts.lamp, 0x39d98a, 1);
            ctx.refs.setDisplay('LINK OK', '#39d98a');
          },
        },
      ],
    };
  },
};

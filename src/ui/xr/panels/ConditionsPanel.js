import { Panel3D } from '../Panel3D.js';
import { C, rgba } from '../ui2d.js';

/**
 * Live field-condition director.
 *
 * This is an operational control, not a graphics menu: every selection is
 * applied through TerrainSite.setConditions(), which also feeds the logger.
 * Short incidents are bounded and restore the operator's previous baseline.
 */
export class ConditionsPanel extends Panel3D {
  constructor({ get, setPreset, adjust, trigger, clear, getScenario, selectScenario, acknowledgeScenario, getSun, setClock, getLayer, setLayer, getEw, setEw, getCasualty, casualtyAction, getSafety, safetyStop, available = true }) {
    super({
      id: 'conditions',
      title: '환경 · 시정 통제',
      sub: 'LIVE CONDITIONS DIRECTOR',
      serial: 'PNL-ENV-08',
      callsign: 'AR-07 / 환경통제',
      width: 1.12,
      aspect: 1.06,
      res: 1120,
      accent: C.warn,
    });
    this.get = get;
    this.setPreset = setPreset;
    this.adjust = adjust;
    this.trigger = trigger;
    this.clear = clear;
    this.getScenario = getScenario;
    this.selectScenario = selectScenario;
    this.acknowledgeScenario = acknowledgeScenario;
    this.getSun = getSun;
    this.setClock = setClock;
    this.getLayer = getLayer;
    this.setLayer = setLayer;
    this.getEw = getEw;
    this.setEw = setEw;
    this.getCasualty = getCasualty;
    this.casualtyAction = casualtyAction;
    this.getSafety = getSafety;
    this.safetyStop = safetyStop;
    this.available = available;
    this._t = 0;
  }

  tick(dt) {
    this._t += dt;
    if (this._t > 0.2) {
      this._t = 0;
      this.markDirty();
    }
  }

  paint(d) {
    const x = this.x0;
    const w = this.cw;
    const s = this.get?.() || {};
    const event = s.conditionEvent;
    const scenario = this.getScenario?.() || {};
    let y = this.y0 + 8;

    if (!this.available) {
      d.fillRR(x, y, w, 160, 10, 'rgba(0,0,0,0.34)');
      d.strokeRR(x, y, w, 160, 10, C.rim, 1.2);
      d.text('양평 야전 데이터 수집소에서 사용할 수 있습니다', x + 24, y + 55, {
        size: 24, weight: 800, color: C.text, max: w - 48,
      });
      d.text('YANGPYEONG FIELD SITE REQUIRED', x + 24, y + 96, {
        size: 15, weight: 700, mono: true, track: 1.6, color: C.faint,
      });
      return;
    }

    const vis = Math.round(s.visibility || 0);
    const severity = vis < 20 ? C.bad : vis < 80 ? C.warn : C.ok;
    d.fillRR(x, y, w, 126, 10, rgba(severity, 0.09));
    d.strokeRR(x, y, w, 126, 10, rgba(severity, 0.62), 1.4);
    d.lamp(x + 22, y + 26, true, severity, 7);
    d.text(event ? event.ko : `${s.ko || '환경'} 기준`, x + 42, y + 28, {
      size: 22, weight: 800, color: event ? C.bad : C.text,
    });
    d.stencil(event ? `${event.en} · ${Math.max(0, event.remaining).toFixed(1)} S` : `${String(s.en || '').toUpperCase()} · BASELINE`, x + 42, y + 52, {
      size: 12, color: event ? C.bad : C.faint, track: 1.8,
    });
    d.stat(x + 44, y + 96, `${vis} m`, 'USEFUL VISIBILITY', severity, 31);
    d.stat(x + 260, y + 96, `${Math.round((s.rainRate || 0) * 100)}%`, 'RAIN', C.accent, 25);
    d.stat(x + 405, y + 96, `${Math.round((s.wind || 0) * 100)}%`, 'WIND', C.sand, 25);
    d.stat(x + 550, y + 96, `${Math.round((s.dust || 0) * 100)}%`, 'DUST', C.warn, 25);
    d.stat(x + 695, y + 96, `${Math.round((s.light || 0) * 100)}%`, 'LIGHT', C.ok, 25);
    y += 146;

    d.caption('기준 기상 · BASELINE PRESET', x, y + 6);
    y += 28;
    const presets = [
      ['clear', '맑음'], ['overcast', '흐림'], ['rain', '우천'],
      ['fog', '안개'], ['snow', '눈'], ['dust', '먼지'], ['night', '야간'],
    ];
    const gap = 9;
    const bw = (w - gap * (presets.length - 1)) / presets.length;
    presets.forEach(([id, label], i) => {
      d.btn(`preset:${id}`, x + i * (bw + gap), y, bw, 48, label, {
        kind: s.preset === id && !event ? 'primary' : 'ghost', color: C.warn, size: 16,
      });
    });
    y += 70;

    // The clock: the NOAA sun for 양평 on this date, and what it leaves a camera.
    const sun = this.getSun?.();
    if (sun) {
      const oc = sun.optical === 'GO' ? C.ok : sun.optical === 'LIMITED' ? C.warn : C.bad;
      d.caption(`현지 시각 · ${sun.date} ${sun.clock} KST · 태양 고도 ${sun.sun_alt_deg}° 방위 ${sun.sun_az_deg}°`, x, y + 6);
      d.stencil(`${sun.ko} · ${sun.lux >= 10 ? Math.round(sun.lux).toLocaleString() : sun.lux} LX · EO ${sun.optical}`, x + w, y + 6, {
        size: 12, color: oc, track: 1.2, align: 'right',
      });
      y += 28;
      const hours = [['05:40', 340], ['07:00', 420], ['10:30', 630], ['13:00', 780], ['17:00', 1020], ['18:30', 1110], ['21:00', 1260]];
      const hw = (w - gap * (hours.length - 1)) / hours.length;
      hours.forEach(([label, minute], i) => {
        d.btn(`clock:${minute}`, x + i * (hw + gap), y, hw, 44, label, {
          kind: sun.clock === label ? 'primary' : 'ghost', color: C.sand, size: 15,
        });
      });
      y += 64;
    }

    d.caption('수집 시나리오 · NEXT RUN PROFILE', x, y + 5);
    y += 28;
    const profiles = [
      ['manual', '수동'], ['baseline', '기준'], ['degraded', '지속 저시정'], ['visibility', '시야 상실'],
      ['storm', '폭우'], ['night', '야간 상실'], ['compound', '복합'],
    ];
    const sw = (w - gap * (profiles.length - 1)) / profiles.length;
    profiles.forEach(([id, label], i) => {
      d.btn(`scenario:${id}`, x + i * (sw + gap), y, sw, 48, label, {
        kind: scenario.selected === id ? 'primary' : 'ghost', color: C.ok, size: 15,
      });
    });
    y += 58;
    const run = scenario.run;
    d.stencil(
      scenario.assignment
        ? `배정 ${scenario.assignment.officialId || scenario.assignment.taskId} · ${String(scenario.assignment.profileId).toUpperCase()} · ${scenario.assignment.current}/${scenario.assignment.target}`
        : run ? `${run.id} · ${String(run.profileId || '').toUpperCase()} · ${String(run.status || '').toUpperCase()}` : '시나리오는 다음 임무 시작 시 시드와 함께 고정됩니다',
      x, y + 12, { size: 11, color: scenario.assignment || run ? C.ok : C.faint, track: 1.1, max: w },
    );
    y += 34;

    d.caption('실시간 미세 조정 · LIVE OVERRIDE', x, y + 5);
    y += 28;
    const controls = [
      ['visibility', '시정', `${vis} m`, 25],
      ['rainRate', '강수', `${Math.round((s.rainRate || 0) * 100)}%`, 0.1],
      ['wind', '풍속', `${Math.round((s.wind || 0) * 100)}%`, 0.1],
      ['dust', '분진', `${Math.round((s.dust || 0) * 100)}%`, 0.1],
      ['light', '조도', `${Math.round((s.light || 0) * 100)}%`, 0.1],
    ];
    const cw = (w - 12 * (controls.length - 1)) / controls.length;
    controls.forEach(([key, label, value], i) => {
      const cx = x + i * (cw + 12);
      d.fillRR(cx, y, cw, 104, 8, 'rgba(0,0,0,0.30)');
      d.strokeRR(cx, y, cw, 104, 8, C.rim, 1);
      d.stencil(label, cx + 12, y + 22, { size: 12, color: C.faint, track: 1.2 });
      d.text(value, cx + cw / 2, y + 50, { size: 20, weight: 800, mono: true, align: 'center' });
      d.btn(`adjust:${key}:-`, cx + 10, y + 63, (cw - 26) / 2, 31, '−', { size: 20 });
      d.btn(`adjust:${key}:+`, cx + 16 + (cw - 26) / 2, y + 63, (cw - 26) / 2, 31, '+', { size: 20 });
    });
    y += 126;

    d.caption('상황 주입 · BOUNDED INCIDENT', x, y + 5);
    y += 29;
    const incidents = [
      ['whiteout', '시야 상실 · 8초', C.bad],
      ['rainBurst', '돌풍성 폭우 · 10초', C.accent],
      ['blackout', '조명 상실 · 7초', C.warn],
    ];
    const iw = (w - 30) / 4;
    incidents.forEach(([id, label, color], i) => {
      d.btn(`event:${id}`, x + i * (iw + 10), y, iw, 54, label, {
        kind: event?.id === id ? 'primary' : 'ghost', color, size: 15,
      });
    });
    d.btn('event:clear', x + 3 * (iw + 10), y, iw, 54, '상황 해제', {
      kind: event ? 'ghost' : 'disabled', color: C.dim, size: 15,
    });
    y += 72;

    const ew = this.getEw?.();
    if (ew) {
      // The EW drill: a declared emitter, its noise through the real terrain.
      const lv = ['OFF', '훈련 −10 dBm', '집중 방해 +10 dBm'][ew.level || 0];
      // The KASROS casualty drill shares the row: one button that reports,
      // authorises and stands down in turn.
      const cas = this.getCasualty?.();
      const saf = this.getSafety?.();
      const cols = 1 + (cas ? 1 : 0) + (saf ? 1 : 0);
      const ew2 = (w - gap * (cols - 1)) / cols;
      d.btn('ew:toggle', x, y, ew2, 46, `전자전 훈련 · ${lv} (EW DRILL)`, {
        kind: ew.active ? 'primary' : 'ghost', color: C.bad, size: 15,
      });
      if (saf) {
        d.btn('safety:stop', x + (ew2 + gap) * (cols - 1), y, ew2, 46, saf.stopped ? '비상 정지 해제' : `비상 정지 · ${saf.ko}`, {
          kind: saf.stopped ? 'primary' : 'ghost', color: C.bad, size: 15,
        });
      }
      if (cas) {
        const label = !cas.state ? '사상자 발생 · KASROS' : cas.state === 'ASSIGNED' ? `출동 승인 · ${cas.responder ?? '자산 없음'}` : cas.state === 'ONSCENE' ? '인계 완료 · 상황 종료' : `수송 중 · ${cas.name} · 종료`;
        d.btn('casualty:act', x + ew2 + gap, y, ew2, 46, label, {
          kind: cas.state ? 'primary' : 'ghost', color: C.warn, size: 15,
        });
      }
      y += 62;
    }

    if (scenario.incident) {
      const acknowledged = scenario.incident.acknowledged_s != null;
      d.btn('scenario:ack', x, y, 300, 44, acknowledged ? '상황 인지 완료' : '상황 인지 · 계속 수행', {
        kind: acknowledged ? 'disabled' : 'primary', color: C.ok, size: 16,
      });
      d.stencil(
        `${scenario.incident.id} · ${acknowledged ? `ACK ${scenario.incident.ack_latency_s} S` : 'ACK REQUIRED'}`,
        x + 320, y + 27, { size: 12, color: acknowledged ? C.ok : C.bad, track: 1.4, max: w - 320 },
      );
      y += 58;
    }

    if (this.getLayer) {
      // The twin's analysis over the ground -- the same overlay as X on a desk.
      const cur = this.getLayer();
      d.caption('트윈 분석 레이어 · TWIN ANALYSIS OVERLAY', x, y + 5);
      y += 28;
      const layers = [['off', '끔'], ['mob:HUMANOID', '휴머노이드'], ['mob:QUADRUPED', '사족'], ['mob:UGV', 'UGV'], ['comms', '통신'], ['viewshed', 'OP 가시권'], ['ew', '전자 방해']];
      const lw = (w - gap * (layers.length - 1)) / layers.length;
      layers.forEach(([id, label], i) => {
        d.btn(`layer:${id}`, x + i * (lw + gap), y, lw, 44, label, {
          kind: (cur ?? 'off') === id ? 'primary' : 'ghost', color: C.accent, size: 15,
        });
      });
      y += 64;
    }

    d.text('모든 변경은 환경 변경 이벤트와 프레임별 env 스냅샷으로 동시 기록됩니다', x, y, {
      size: 15, color: C.faint, max: w,
    });
  }

  onSelect(id) {
    if (!this.available) return false;
    let m = /^preset:(\w+)$/.exec(id);
    if (m) return !!this.setPreset?.(m[1]);
    m = /^scenario:(\w+)$/.exec(id);
    if (m) return m[1] === 'ack' ? !!this.acknowledgeScenario?.() : !!this.selectScenario?.(m[1]);
    if (id === 'safety:stop') return !!this.safetyStop?.();
    if (id === 'casualty:act') return !!this.casualtyAction?.();
    if (id === 'ew:toggle') return !!this.setEw?.(((this.getEw?.()?.level || 0) + 1) % 3);
    m = /^clock:(\d+)$/.exec(id);
    if (m) return !!this.setClock?.(Number(m[1]));
    m = /^layer:([\w:]+)$/.exec(id);
    if (m) return !!this.setLayer?.(m[1] === 'off' ? null : m[1]);
    m = /^adjust:(\w+):([+-])$/.exec(id);
    if (m) return !!this.adjust?.(m[1], m[2] === '+' ? 1 : -1);
    m = /^event:(\w+)$/.exec(id);
    if (!m) return false;
    return m[1] === 'clear' ? !!this.clear?.() : !!this.trigger?.(m[1]);
  }
}

/**
 * What the operator's robot does when the relay can no longer reach it.
 *
 * A teleoperation frame is a command the robot is assumed to receive. Under a
 * jammer or behind a ridge it does not, and a demonstration that keeps
 * labelling those frames as delivered teaches a policy that a command sent is
 * a command obeyed. The operations console answers the robot's question --
 * "nobody is talking to me; what was I told to do about that?" -- with a
 * contingency armed in advance; this is its model, ported from the twin's
 * `app/lost-comms.ts` (the E of a PACE plan, FM 6-02 / ATP 6-02.53), for the
 * one asset this app drives:
 *
 *  - a contingency is armed while the link is good, never commanded after;
 *    out of contact with nothing armed is UNCOMMANDED, the state to avoid;
 *  - loss is confirmed over 6 s, recovery over 10 s, so one bad sample does
 *    not send the robot autonomous and a marginal link cannot flap it;
 *  - the plan is ranked: finish a nearly done route, return to where contact
 *    was last measured, move to a predicted covered point, hold;
 *  - a contingency running past five minutes degrades to HOLD.
 *
 * The battery rung of the twin's ranking is left out: this app has no
 * endurance model to price a return with. With only a predicted link and no
 * independent telemetry channel, reachability rests on the link figure alone
 * -- the twin's rule for a simulated asset.
 *
 * Pure module: the clock is an argument.
 */

export const LOST_COMMS_POLICY = {
  usableLinkQuality: 45,
  directLinkQuality: 80,
  lossConfirmMs: 6_000,
  restoreConfirmMs: 10_000,
  contingencyMaxMs: 300_000,
  routeAlmostDoneM: 120,
};

export const CONTACT_STATES = ['IN_CONTACT', 'DEGRADED', 'AUTONOMOUS', 'UNCOMMANDED'];
export const CONTACT_KO = { IN_CONTACT: '교신 양호', DEGRADED: '교신 저하', AUTONOMOUS: '교신 두절 · 자율', UNCOMMANDED: '교신 두절 · 지정 없음' };
export const ACTIONS = ['CONTINUE_THEN_HOLD', 'RETURN_TO_CONTACT', 'MOVE_TO_RELAY', 'HOLD'];
export const ACTION_KO = { CONTINUE_THEN_HOLD: '임무 계속 후 정지', RETURN_TO_CONTACT: '최종 교신 지점 복귀', MOVE_TO_RELAY: '예상 통달 지점 이동', HOLD: '현 위치 정지' };

/** Which contingency the robot should carry, every rung stating what it turned on. */
export function planContingency({ routeRemainingM, lastContactPosition, predictedContactPoint }, policy = LOST_COMMS_POLICY) {
  if (routeRemainingM > 0 && routeRemainingM < policy.routeAlmostDoneM) {
    return { action: 'CONTINUE_THEN_HOLD', basis: `승인된 경로 잔여 ${Math.round(routeRemainingM)} m — 완료 후 정지가 중단보다 회수하기 쉽습니다` };
  }
  if (lastContactPosition) return { action: 'RETURN_TO_CONTACT', basis: '최종 교신 지점은 실제로 통달이 확인된 곳입니다' };
  if (predictedContactPoint) return { action: 'MOVE_TO_RELAY', basis: '지형 분석이 통달을 예측한 지점' };
  return { action: 'HOLD', basis: '복귀 지점도 예측 통달 지점도 없습니다' };
}

/**
 * One robot's contact, folded a sample at a time. `step()` returns the events
 * the sample produced (LOST is reported as AUTONOMOUS or UNCOMMANDED once
 * confirmed; RESTORED once recovery is; EXPIRED when a contingency times out).
 */
export class ContactMonitor {
  constructor(policy = LOST_COMMS_POLICY) {
    this.policy = policy;
    this.reset();
  }

  reset() {
    this.state = 'IN_CONTACT';
    this.armed = null;
    this.action = 'HOLD';
    this.lastContact = null;
    this.lastContactAt = null;
    this.lostSince = null;
    this.expired = false;
    this._lostAt = null;
    this._restoredAt = null;
    this.link = 100;
  }

  /** Arm the plan while the robot can still hear it. Refused out of contact. */
  arm(nowMs, input = {}) {
    if (this.state === 'AUTONOMOUS' || this.state === 'UNCOMMANDED') return null;
    const plan = planContingency({ ...input, lastContactPosition: input.position || this.lastContact }, this.policy);
    this.armed = { ...plan, armedAt: nowMs, armedLink: this.link };
    this.action = plan.action;
    return this.armed;
  }

  get out() {
    return this.state === 'AUTONOMOUS' || this.state === 'UNCOMMANDED';
  }

  step(nowMs, { linkQuality, position }) {
    const P = this.policy;
    const events = [];
    this.link = linkQuality;
    if (linkQuality >= P.usableLinkQuality) {
      this._lostAt = null;
      if (this.out) {
        this._restoredAt ??= nowMs;
        if (nowMs - this._restoredAt < P.restoreConfirmMs) return events;
        this._restoredAt = null;
        const outS = Math.round((nowMs - this.lostSince) / 1000);
        events.push({ kind: 'RESTORED', detail: this.state === 'AUTONOMOUS' ? `${outS}초간 자율 · ${ACTION_KO[this.action]} 수행` : `${outS}초간 교신 두절 · 사전 지정 없음`, out_s: outS });
        this.lostSince = null;
        this.expired = false;
      }
      this.state = linkQuality < P.directLinkQuality ? 'DEGRADED' : 'IN_CONTACT';
      this.lastContact = position ? { x: position.x, z: position.z } : this.lastContact;
      this.lastContactAt = nowMs;
      this.action = this.armed?.action ?? 'HOLD';
      return events;
    }
    this._restoredAt = null;
    this._lostAt ??= nowMs;
    if (!this.out) {
      if (nowMs - this._lostAt < P.lossConfirmMs) {
        this.state = 'DEGRADED';
        return events;
      }
      this.lostSince = this._lostAt;
      this.state = this.armed ? 'AUTONOMOUS' : 'UNCOMMANDED';
      this.action = this.armed ? this.armed.action : 'HOLD';
      const ago = this.lastContactAt != null ? Math.round((nowMs - this.lastContactAt) / 1000) : null;
      events.push({
        kind: this.state,
        detail: this.armed ? `${ACTION_KO[this.action]} 개시 · 최종 교신 ${ago != null ? `${ago}초 전` : '기록 없음'}` : '사전 지정 없이 교신이 끊겼습니다',
        last_contact: this.lastContact,
      });
      return events;
    }
    if (!this.expired && nowMs - this.lostSince > P.contingencyMaxMs) {
      this.expired = true;
      this.action = 'HOLD';
      events.push({ kind: 'EXPIRED', detail: `자율 수행 ${Math.round(P.contingencyMaxMs / 1000)}초 초과 — 정지로 전환` });
    }
    return events;
  }

  /** For the frame record: [state code, action code]. */
  get codes() {
    return [CONTACT_STATES.indexOf(this.state), ACTIONS.indexOf(this.action)];
  }
}

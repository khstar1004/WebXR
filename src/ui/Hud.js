/** Which signal colour an event answers to. */
const FAMILY = {
  grasp: 'ev-grip',
  release: 'ev-grip',
  snap: 'ev-grip',
  extract: 'ev-grip',
  press: 'ev-ctrl',
  knob_turn: 'ev-ctrl',
  knob_grab: 'ev-ctrl',
  knob_release: 'ev-ctrl',
  latch: 'ev-ctrl',
  plug: 'ev-ctrl',
  screw: 'ev-ctrl',
  error: 'ev-bad',
};

const TOAST_MARK = { ok: '\u2713', info: 'i', warn: '\u25B2', bad: '\u2715' };

/**
 * Display names. Slicing `episode_end` to nine characters gives `EPISODE_E`,
 * which is worse than useless in a column that narrow -- these are the
 * abbreviations the log would actually be printed with.
 */
const LABEL = {
  episode_start: 'START',
  episode_end: 'END',
  step_start: 'STEP',
  step_complete: 'STEP \u2713',
  knob_turn: 'KNOB',
  knob_grab: 'KNOB',
  knob_release: 'KNOB',
  task_custom: 'TASK',
};

/**
 * DOM overlay HUD. Only visible in the desktop preview -- in an XR session the
 * same information is mirrored onto the in-world panel, since a DOM overlay is
 * not composited into the headset view.
 */
export class Hud {
  constructor() {
    this.el = {
      hud: document.getElementById('hud'),
      cross: document.getElementById('crosshair'),
      task: document.getElementById('task-panel'),
      title: document.querySelector('.tp-title'),
      id: document.querySelector('.tp-id'),
      timer: document.querySelector('.tp-timer'),
      steps: document.querySelector('.tp-steps'),
      hint: document.querySelector('.tp-hint'),
      prompt: document.getElementById('prompt'),
      toasts: document.getElementById('toast-wrap'),
      frames: document.getElementById('dp-frames'),
      events: document.getElementById('dp-events'),
      objects: document.getElementById('dp-objects'),
      rec: document.getElementById('dp-rec'),
      bar: document.getElementById('dp-bar'),
      log: document.getElementById('dp-log'),
      list: document.getElementById('mission-list'),
      grid: document.querySelector('.ml-grid'),
      result: document.getElementById('result'),
    };
    this._logLines = [];
    this._toastT = new Map();
  }

  show() {
    this.el.hud.classList.remove('hidden');
  }
  setXR(on) {
    this.el.hud.classList.toggle('xr', on);
  }

  /* ---- crosshair -------------------------------------------------- */

  setCrosshair(state) {
    const c = this.el.cross;
    c.classList.toggle('hot', state === 'hot');
    c.classList.toggle('hold', state === 'hold');
  }

  /**
   * Move the crosshair off centre. In third person the aim ray still leaves
   * the operator's eye, so where you are pointing is somewhere else on screen
   * entirely; the reticle has to go there or the bays are unplayable.
   * @param {{x:number,y:number,behind:boolean}|null} ndc null re-centres it
   */
  setCrosshairAt(ndc) {
    const c = this.el.cross;
    if (!ndc || ndc.behind) {
      if (this._aimOff) {
        c.style.left = '';
        c.style.top = '';
        this._aimOff = false;
      }
      c.style.visibility = ndc && ndc.behind ? 'hidden' : '';
      return;
    }
    this._aimOff = true;
    c.style.visibility = '';
    c.style.left = `${(ndc.x * 0.5 + 0.5) * 100}%`;
    c.style.top = `${(-ndc.y * 0.5 + 0.5) * 100}%`;
  }

  setThirdPerson(on) {
    this.el.hud.classList.toggle('third', on);
    if (!on) this.setCrosshairAt(null);
  }

  /** Watching, not working: no reticle, since there is no hand behind it. */
  setSpectator(on) {
    this.el.hud.classList.toggle('spectate', on);
    if (!on) this.setLowerThird(null);
  }

  /**
   * The audience caption. Written only when a field actually changes, since
   * it is refreshed on a timer and a DOM rewrite every tick is a flicker.
   * @param {null|{signal:'live'|'stale'|'down', note?:string, name:string, mode?:string, task?:string, step?:string, label?:string, time?:number|null}} s
   */
  setLowerThird(s) {
    const el = this.el.lt || (this.el.lt = document.getElementById('lower-third'));
    if (!el) return;
    if (!s) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    if (el.dataset.signal !== s.signal) el.dataset.signal = s.signal;
    const set = (sel, text) => {
      const n = el.querySelector(sel);
      if (n && n.textContent !== text) n.textContent = text;
    };
    set('.lt-sig', s.signal === 'live' ? (s.note ? `LIVE · ${s.note}` : 'LIVE') : s.note || '');
    set('.lt-name', s.name || '');
    set('.lt-mode', s.mode || '');
    set('.lt-task', s.task || '');
    set('.lt-idx', s.step || '');
    set('.lt-label', s.label || '');
    set('.lt-time', s.time == null ? '' : `${s.time.toFixed(1)}s`);
    el.classList.toggle('no-step', !s.label);
    el.classList.toggle('over', !!s.over);
    const mic = el.querySelector('.lt-mic');
    if (mic) {
      mic.classList.toggle('hidden', s.mic == null);
      if (s.mic != null) mic.style.setProperty('--lvl', String(Math.min(1, s.mic).toFixed(2)));
    }
  }

  /** The terrain line on the facility plate (outdoor sites); empty hides it. */
  setField(text) {
    const el = this.el.field || (this.el.field = document.getElementById('site-tag-field'));
    if (!el) return;
    el.classList.toggle('hidden', !text);
    if (el.textContent !== text) el.textContent = text || '';
  }

  /** Show or hide the frame around the headset's-eye inset. */
  /** The key list for the monitor; toggles, returns the new state. */
  toggleHelp(force) {
    const el = this.el.help || (this.el.help = document.getElementById('help-overlay'));
    if (!el) return false;
    const on = force === undefined ? el.classList.contains('hidden') : !!force;
    el.classList.toggle('hidden', !on);
    return on;
  }

  setInset(on) {
    const el = this.el.inset || (this.el.inset = document.getElementById('pov-inset'));
    el?.classList.toggle('hidden', !on);
  }

  /**
   * The command strip. Callers pass a single run of markup; it is split on the
   * separators they already use and each piece becomes its own segment, so the
   * strip reads as a row of grouped controls rather than one long sentence --
   * without every call site having to know that.
   */
  setPrompt(html) {
    const p = this.el.prompt;
    if (!html) {
      p.classList.add('hidden');
      return;
    }
    if (this._promptSrc !== html) {
      this._promptSrc = html;
      const segs = html
        .split(/(?:&nbsp;|\s)*(?:&nbsp;|·)(?:&nbsp;|\s)*/g)
        .map((t) => t.trim())
        .filter(Boolean);
      p.innerHTML = segs.map((t) => `<span class="seg">${t}</span>`).join('');
    }
    p.classList.remove('hidden');
  }

  /* ---- task panel -------------------------------------------------- */

  showTask(spec, steps) {
    this.el.task.classList.remove('hidden');
    this.el.id.textContent = spec.mission?.officialId
      ? `TASK ${String(spec.index).padStart(2, '0')} · ${spec.mission.officialId}`
      : `TASK ${String(spec.index).padStart(2, '0')}`;
    this.el.title.textContent = spec.title;
    this.updateSteps(steps, steps[0]?.hint || '');
  }

  hideTask() {
    this.el.task.classList.add('hidden');
  }

  updateSteps(steps, hint) {
    this.el.steps.innerHTML = steps
      .map((s, i) => {
        const cls = s.state === 'done' ? 'done' : s.state === 'active' ? 'active' : '';
        const mark = s.state === 'done' ? '&#10003;' : i + 1;
        return `<li class="${cls}"><span class="bx">${mark}</span><span>${s.label}</span></li>`;
      })
      .join('');
    this.setHint(hint);
  }

  setHint(t) {
    this.el.hint.textContent = t || '';
  }
  setTimer(t) {
    this.el.timer.textContent = t.toFixed(1) + 's';
  }

  /* ---- toasts ------------------------------------------------------ */

  /**
   * @param {'info'|'warn'|'bad'|''} kind severity; drives the rail and glyph
   */
  toast(msg, kind = '', sub = '') {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.innerHTML =
      `<i class="t-mark">${TOAST_MARK[kind] || TOAST_MARK.ok}</i>` +
      `<div class="t-body"><b></b>${sub ? '<small></small>' : ''}</div>` +
      `<i class="t-timer"></i>`;
    // Text goes in as text: a task label or an object tag is data, and data
    // does not get to bring markup into the overlay with it.
    d.querySelector('b').textContent = msg;
    if (sub) d.querySelector('small').textContent = sub;
    this.el.toasts.appendChild(d);
    setTimeout(() => {
      d.classList.add('out');
      setTimeout(() => d.remove(), 320);
    }, 2100);
    while (this.el.toasts.children.length > 4) this.el.toasts.firstChild.remove();
    // The headset cannot see any of the above; whoever is drawing the in-world
    // copy hangs off this.
    this.onToast?.(msg, kind, sub);
  }

  /* ---- data panel --------------------------------------------------- */

  setStats(s) {
    this._num(this.el.frames, s.frames);
    this._num(this.el.events, s.events);
    this._num(this.el.objects, s.tracked);
    this.el.rec.textContent = s.recording ? '기록 중' : s.episodes ? `${s.episodes} EP` : '대기';
    this.el.rec.classList.toggle('live', !!s.recording);
    this.el.bar.style.width = `${Math.min(100, (s.frames % 90) / 0.9)}%`;
  }

  /**
   * Write a counter and flash it when it actually moved. Counters that only
   * ever tick silently give no sense that anything is being collected; ones
   * that flash on every frame are noise. This flashes on change only.
   */
  _num(el, v) {
    const next = String(v ?? 0);
    if (el.textContent === next) return;
    el.textContent = next;
    const cell = el.parentElement;
    cell.classList.remove('bump');
    void cell.offsetWidth; // restart the animation
    cell.classList.add('bump');
  }

  /**
   * The event ledger.
   *
   * This used to stringify the whole payload and slice it at 34 characters,
   * which is how `episode_end result:success,steps:5,errors:0,rank` ends up
   * running off the edge of a panel. An event has exactly two things worth
   * reading at a glance -- what happened and what it happened to -- so that is
   * what a row carries, in two columns that cannot overflow, coloured by which
   * family the event belongs to and dimmed as it ages.
   */
  pushLog(name, data) {
    const d = data || {};
    const family = FAMILY[name] || 'ev-flow';
    // On a failure the reason is the story; everywhere else it is the object.
    const subject =
      family === 'ev-bad'
        ? d.reason || d.id || d.task || ''
        : d.object || d.id || d.tag || d.step || d.zone || d.task || '';
    // at most two qualifiers, and only ones that change what the event means
    const quals = [d.result, d.rank, d.state, d.primitive !== name ? d.primitive : null]
      .filter(Boolean)
      .slice(0, 2);
    this._logLines.unshift({
      name: LABEL[name] || String(name).toUpperCase().slice(0, 9),
      detail: [subject, ...quals].filter(Boolean).join('  ·  ').slice(0, 40),
      family,
    });
    if (this._logLines.length > 9) this._logLines.pop();

    this.el.log.replaceChildren(
      ...this._logLines.map((l, i) => {
        const li = document.createElement('li');
        li.className = l.family;
        li.style.setProperty('--i', i);
        const b = document.createElement('b');
        b.textContent = l.name;
        const span = document.createElement('span');
        span.textContent = l.detail;
        li.append(b, span);
        return li;
      }),
    );
  }

  /* ---- mission list --------------------------------------------------- */

  buildList(specs, records, onPick) {
    this.el.grid.innerHTML = '';
    specs.forEach((s) => {
      const rec = records[s.id];
      const card = document.createElement('div');
      card.className = 'ml-card' + (rec ? ' cleared' : '');
      card.innerHTML = `
        <div class="c-id">${this.bayLabel || 'BAY'} ${String(s.index).padStart(2, '0')}</div>
        <div class="c-t">${s.title}</div>
        <div class="c-en">${s.en}</div>
        <div class="c-d">${s.desc}</div>
        <div class="c-p">${s.primitives.map((p) => `<span>${p}</span>`).join('')}</div>
        <div class="c-m">
          <span>난이도 ${'●'.repeat(s.difficulty)}${'○'.repeat(3 - s.difficulty)}</span>
          <span>${rec ? `최고 ${rec.time.toFixed(1)}s · ${rec.rank}` : `목표 ${s.par}s`}</span>
        </div>`;
      card.onclick = () => onPick(s);
      this.el.grid.appendChild(card);
    });
  }

  /**
   * The bounties on the mission board: accepted ones first, with progress.
   * @param {Array<{id:string,title:string,accepted:boolean,done:boolean,count:number,target:number,frac:number,reward:{mileage:number}}>} quests
   */
  buildQuests(quests) {
    const el = this.el.quests || (this.el.quests = document.getElementById('ml-quests'));
    if (!el) return;
    const list = (quests || []).filter((q) => q.accepted);
    el.classList.toggle('hidden', !list.length);
    el.replaceChildren();
    if (!list.length) return;
    const head = document.createElement('div');
    head.className = 'mq-head';
    head.textContent = `수락한 소요 공고 · ${list.length} · O 키로 보드 열기`;
    el.append(head);
    for (const q of list) {
      const div = document.createElement('div');
      div.className = 'mq' + (q.done ? ' done' : '');
      const b = document.createElement('b');
      b.textContent = q.title;
      const s = document.createElement('span');
      s.textContent = `${q.id} · ${q.count}/${q.target}${q.done ? ` · 보상 ${q.reward.mileage} 마일리지` : ''}`;
      const bar = document.createElement('i');
      bar.style.setProperty('--p', `${Math.round(q.frac * 100)}%`);
      div.append(b, s, bar);
      el.append(div);
    }
  }

  toggleList(force) {
    const el = this.el.list;
    const willShow = force ?? el.classList.contains('hidden');
    el.classList.toggle('hidden', !willShow);
    return willShow;
  }
  get listOpen() {
    return !this.el.list.classList.contains('hidden');
  }

  /* ---- result card ------------------------------------------------------ */

  showResult(r) {
    const el = this.el.result;
    el.querySelector('.rs-rank').textContent = r.rank;
    el.querySelector('.rs-name').textContent = `${r.spec.title} · ${r.spec.en}`;
    el.querySelector('h3').textContent = r.best ? '임무 완료 — 신기록' : '임무 완료';
    const q = r.quality;
    el.querySelector('.rs-stats').innerHTML = `
      <div><b>${r.time.toFixed(1)}s</b><span>TIME</span></div>
      <div><b>${r.errors}</b><span>ERRORS</span></div>
      <div><b>${r.frames}</b><span>FRAMES</span></div>
      ${q ? `<div class="rs-q rs-q-${q.grade}"><b>${q.grade} ${q.score}</b><span>DATA QC</span></div>` : ''}`;
    el.querySelector('.rs-prim').innerHTML = r.primitives.map((p) => `<span>${p}</span>`).join('');
    el.classList.remove('hidden');
  }
  hideResult() {
    this.el.result.classList.add('hidden');
  }
  get resultOpen() {
    return !this.el.result.classList.contains('hidden');
  }
}

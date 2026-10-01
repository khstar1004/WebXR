import { classOf } from './Taxonomy.js';

/**
 * The bounty board: demand meets supply.
 *
 * The Pangyo centre posts what it needs -- "five hundred hours of a loaded
 * climb on snow, for a mountain quadruped" -- and a field squad accepts it,
 * collects against it, and is paid in mileage and leave when the count is
 * met. This is the exchange the fab exists to run; the studio is the part
 * that happens to have cameras in it.
 *
 * A quest names a class, the tasks that produce it, a target and its
 * conditions. Episodes are matched as they are filed: the right site, the
 * right task, a grade good enough to train on, and -- where the bounty says
 * so -- a share of recovered runs, because a policy trained only on clean
 * demonstrations has never seen a slip.
 */

const GRADE_RANK = { A: 3, B: 2, C: 1, X: 0 };

/** @type {Quest[]} */
export const QUESTS = [
  {
    id: 'Q-L003-01',
    title: '산악 견마로봇 · 하중 등판 하체 데이터',
    requester: '판교 AI 센터 · 로보틱스 정책팀',
    purpose: '차세대 산악용 견마로봇 보행 정책: 20 kg 군장 경사 이동',
    taxonomy: ['L003'],
    site: 'yangpyeong',
    tasks: ['f06_haul'],
    target: 6,
    conditions: { minGrade: 'B', recovered: 1 },
    reward: { mileage: 120, leave: '포상휴가 1일' },
    equipment: '야외용 IMU 모션캡처 슈트 2세트 (판교 Fab 보관분 탁송)',
    deadline: 'D+30',
  },
  {
    id: 'Q-L001-02',
    title: '야지 기초 보행 · 엄폐 이동',
    requester: '판교 AI 센터 · 기동 데이터팀',
    purpose: 'UGV/휴머노이드 하체 기초 보행 및 전술 기동 사전학습',
    taxonomy: ['L001', 'L002'],
    site: 'yangpyeong',
    tasks: ['f01_patrol', 'f04_bounding'],
    target: 8,
    conditions: { minGrade: 'C' },
    reward: { mileage: 80, leave: null },
    equipment: '헬멧 마운트 1인칭 카메라 4대',
    deadline: 'D+21',
  },
  {
    id: 'Q-M001-03',
    title: 'K9 155mm 포탄 인력 적재 · 우천 포함',
    requester: '방산기업 컨소시엄 · 군수 양팔 로봇',
    purpose: '고하중 조작 정책: 미끄러짐/낙하 후 복구 데이터 필수',
    taxonomy: ['M001'],
    site: 'yangpyeong',
    tasks: ['f05_shell'],
    target: 5,
    conditions: { minGrade: 'B', recovered: 1 },
    reward: { mileage: 150, leave: '포상휴가 1일' },
    equipment: 'Xsens IMU 슈트 (100 Hz) · GoPro 1인칭',
    deadline: 'D+14',
  },
  {
    id: 'Q-M003-04',
    title: '지뢰 탐지기 도구 사용 데이터',
    requester: '판교 AI 센터 · EOD 로봇팀',
    purpose: '탐지 헤드 궤적과 발견 위치의 상관 학습',
    taxonomy: ['M003'],
    site: 'yangpyeong',
    tasks: ['f07_mine'],
    target: 4,
    conditions: { minGrade: 'B' },
    reward: { mileage: 100, leave: null },
    equipment: '탐지기 헤드 IMU 태그',
    deadline: 'D+21',
  },
  {
    id: 'Q-W001-05',
    title: '전신 복합 · 진지 진입 / 들것 후송',
    requester: '판교 AI 센터 · 휴머노이드팀',
    purpose: '이동-조작 이음새 데이터 (CQB 진입, 2인 협동 운반)',
    taxonomy: ['W001', 'W002'],
    site: 'yangpyeong',
    tasks: ['f08_entry', 'f02_litter'],
    target: 6,
    conditions: { minGrade: 'C' },
    reward: { mileage: 110, leave: null },
    equipment: '2인 동기 IMU 슈트 세트',
    deadline: 'D+30',
  },
  {
    id: 'Q-M002-06',
    title: '정밀 조작 · 통신장비 / 결속',
    requester: '판교 AI 센터 · 조작 정책팀',
    purpose: 'EOD 매니퓰레이터 정밀 조작: 다이얼·커넥터·결속',
    taxonomy: ['M002'],
    site: 'pangyo',
    tasks: ['t01_radio', 'f03_radio', 't06_cable', 't05_loadout'],
    target: 6,
    conditions: { minGrade: 'B' },
    reward: { mileage: 90, leave: null },
    equipment: '판교 Room B 텔레옵스 암',
    deadline: 'D+14',
  },
  {
    id: 'Q-M003-07',
    title: '공구 사용 · 발전기 정비 절차',
    requester: '방산기업 컨소시엄 · 정비 로봇',
    purpose: '렌치 사용과 잠금(lock-out) 절차 준수 데이터',
    taxonomy: ['M003'],
    site: 'pangyo',
    tasks: ['t07_maintenance'],
    target: 3,
    conditions: { minGrade: 'B' },
    reward: { mileage: 100, leave: null },
    equipment: '판교 Room B',
    deadline: 'D+21',
  },
];

/**
 * @typedef {object} Quest
 * @property {string} id
 * @property {string} title
 * @property {string} requester
 * @property {string} purpose
 * @property {string[]} taxonomy
 * @property {'pangyo'|'yangpyeong'} site
 * @property {string[]} tasks
 * @property {number} target episodes
 * @property {{minGrade?:string, recovered?:number, weather?:string}} conditions
 * @property {{mileage:number, leave:string|null}} reward
 */

export class QuestBoard {
  /** @param {string} siteId the map this session is on */
  constructor(siteId) {
    this.siteId = siteId;
    /** id -> {accepted:number, count:number, recovered:number, episodes:string[], done:number|null} */
    this.state = new Map();
    this.rewards = [];
    this._listeners = [];
    this._load();
  }

  on(fn) {
    this._listeners.push(fn);
  }
  _emit() {
    this._listeners.forEach((f) => f(this));
  }

  /** Bounties open on this site, with their progress. */
  get list() {
    return QUESTS.filter((q) => q.site === this.siteId).map((q) => this.view(q));
  }

  /** Every bounty on the board, any site. */
  get all() {
    return QUESTS.map((q) => this.view(q));
  }

  view(q) {
    const s = this.state.get(q.id) || null;
    return {
      ...q,
      accepted: !!s,
      count: s?.count || 0,
      recovered: s?.recovered || 0,
      done: !!s?.done,
      frac: Math.min(1, (s?.count || 0) / q.target),
      here: q.site === this.siteId,
    };
  }

  get(id) {
    const q = QUESTS.find((x) => x.id === id);
    return q ? this.view(q) : null;
  }

  accept(id) {
    const q = QUESTS.find((x) => x.id === id);
    if (!q || this.state.has(id)) return false;
    this.state.set(id, { accepted: Date.now(), count: 0, recovered: 0, episodes: [], done: null });
    this.save();
    this._emit();
    return true;
  }

  abandon(id) {
    const s = this.state.get(id);
    if (!s || s.done) return false;
    this.state.delete(id);
    this.save();
    this._emit();
    return true;
  }

  /** Total mileage and leave earned so far. */
  get ledger() {
    return {
      mileage: this.rewards.reduce((s, r) => s + (r.mileage || 0), 0),
      leave: this.rewards.filter((r) => r.leave).map((r) => r.leave),
      count: this.rewards.length,
    };
  }

  /**
   * Offer a filed episode to every accepted bounty.
   * @param {object} ep the episode (result, outcome, quality, task)
   * @param {{weather?:string}} [o]
   * @returns {{quest:Quest, count:number, completed:boolean, reward?:object}[]} what moved
   */
  match(ep, { weather = null } = {}) {
    if (!ep) return [];
    const moved = [];
    const grade = ep.quality?.grade || 'X';
    const finished = ep.result === 'success';
    for (const q of QUESTS) {
      const s = this.state.get(q.id);
      if (!s || s.done) continue;
      if (!q.tasks.includes(ep.task)) continue;
      const code = classOf(ep.task) || ep.taxonomy;
      if (q.taxonomy.length && code && !q.taxonomy.includes(code) && !q.tasks.includes(ep.task)) continue;
      if (!finished) continue;
      if ((GRADE_RANK[grade] ?? 0) < (GRADE_RANK[q.conditions?.minGrade || 'C'] ?? 1)) continue;
      if (q.conditions?.weather && weather !== q.conditions.weather) continue;
      s.count++;
      if (ep.outcome === 'recovered') s.recovered++;
      s.episodes.push(ep.id);
      const needRec = q.conditions?.recovered || 0;
      const completed = s.count >= q.target && s.recovered >= needRec;
      let reward;
      if (completed) {
        s.done = Date.now();
        reward = { quest: q.id, title: q.title, at: s.done, ...q.reward };
        this.rewards.push(reward);
      }
      moved.push({ quest: this.view(q), count: s.count, completed, reward, needRecovered: needRec, recovered: s.recovered });
    }
    if (moved.length) {
      this.save();
      this._emit();
    }
    return moved;
  }

  save() {
    try {
      localStorage.setItem(
        'aaf.quests',
        JSON.stringify({ state: [...this.state.entries()], rewards: this.rewards }),
      );
    } catch {
      /* quota */
    }
  }

  _load() {
    try {
      const raw = JSON.parse(localStorage.getItem('aaf.quests') || 'null');
      if (!raw) return;
      for (const [id, s] of raw.state || []) if (QUESTS.some((q) => q.id === id)) this.state.set(id, s);
      this.rewards = Array.isArray(raw.rewards) ? raw.rewards : [];
    } catch {
      /* corrupt store */
    }
  }

  clear() {
    this.state.clear();
    this.rewards = [];
    try {
      localStorage.removeItem('aaf.quests');
    } catch {
      /* private mode */
    }
    this._emit();
  }
}

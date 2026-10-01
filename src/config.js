// Central tuning + palette. Everything visual/behavioural that you may want to
// tweak during an exhibition lives here.

/**
 * Facility identity. The map you collect in is the *Pangyo Data Collection
 * Fab* -- a captured office floor at Pangyo fitted out as a robot-learning data
 * fab. Every title card, board, panel stamp and dataset header reads from
 * here, so renaming the place is a one-line change.
 */
export const BRANDS = {
  pangyo: {
    id: 'pangyo_fab',
    site: 'pangyo',
    name: '판교 데이터 수집 FAB',
    en: 'PANGYO DATA COLLECTION FAB',
    short: 'PANGYO FAB',
    code: 'PG-FAB',
    unit: 'AR-07 / MLOPS',
    tagline: '당신의 손동작이 로봇 학습 데이터가 됩니다',
    taglineEn: 'YOUR HANDS BECOME ROBOT TRAINING DATA',
    location: '경기 성남시 판교 · 캡처 오피스 1F',
    line: 'BAY 01 – 08 · 70 m 동선',
    h1: ['판교 데이터 수집', 'FAB'],
    plate: 'PG-FAB · AR-07 · MLOPS',
    sub: '판교 오피스 캡처 공간에 세운 로봇 학습 데이터 팹 · 8개 임무 베이',
    brief: ['팹 8개 베이에서 지정된 작업을 수행한다.', '머리·양손 25관절·물체 자세를 30 Hz로 채집한다.', '수행 직후 행동 구간에 라벨을 부여하고 판정한다.'],
    where: '8 BAYS · PANGYO 1F',
  },
  yangpyeong: {
    id: 'yangpyeong_field',
    site: 'yangpyeong',
    name: '양평 훈련장 야전 데이터 수집소',
    en: 'YANGPYEONG FIELD DATA STATION',
    short: 'YANGPYEONG FIELD',
    code: 'YP-FLD',
    unit: 'AR-07 / 데이터라벨링분대',
    tagline: '당신의 걸음과 손동작이 야전 로봇 학습 데이터가 됩니다',
    taglineEn: 'YOUR FIELD ACTIONS BECOME ROBOT TRAINING DATA',
    location: '경기 양평 훈련장 · 디지털 트윈 지형 193 m',
    line: 'STATION 01 – 08 · 330 m 야지 순환',
    h1: ['양평 훈련장', '야전 데이터 수집소'],
    plate: 'YP-FLD · AR-07 · FIELD',
    sub: '측량된 훈련장 지형 위에 세운 야전 수집소 · 8개 스테이션 · 기동·조작·전신',
    brief: ['캠프·모터풀·사격장 8개 스테이션에서 야전 과업을 수행한다.', '머리·양손·물체 자세와 지형·기상 맥락을 함께 채집한다.', '전술 행동 데이터셋 카드로 자동 패키징하고 소요 공고에 매칭한다.'],
    where: '8 STATIONS · YANGPYEONG FIELD',
  },
};

/** The brand in force. Mutated in place by `applyBrand` so every reader sees the switch. */
export const BRAND = { ...BRANDS.pangyo };

/** Pick the facility for this session. Called once, before anything stamps a card. */
export function applyBrand(siteId) {
  Object.assign(BRAND, BRANDS[siteId] || BRANDS.pangyo);
  return BRAND;
}

export const PALETTE = {
  floor: 0x1b2027,
  floorLine: 0x3d4a56,
  wall: 0x232a33,
  wallTrim: 0x2f3944,
  truss: 0x171c22,
  metal: 0x6f7a86,
  metalDark: 0x3a434e,
  olive: 0x4a5240,
  oliveDark: 0x353b2d,
  tan: 0x9c8b66,
  rubber: 0x1a1d21,
  accent: 0x39d98a,
  accent2: 0x31c8ff,
  warn: 0xffb547,
  bad: 0xff5f6d,
  red: 0xc0392b,
  white: 0xd8dee6,
};

export const LAYOUT = {
  hallW: 34, // x extent
  hallD: 26, // z extent
  hallH: 6.2,
  spawn: [0, 0, 0],
};

export const TUNING = {
  eyeHeight: 1.62,
  crouchEyeHeight: 1.06, // hold Ctrl -- gets you under low headers and racks
  crouchSpeed: 1.35,
  walkSpeed: 3.0,
  runSpeed: 5.6,
  mouseSens: 0.0022,
  desktopHoldDist: 0.56, // metres in front of camera
  desktopHoldRange: [0.34, 1.05], // arm's reach plus a lean; beyond this you walk
  grabRange: 3.2, // desktop ray pick range
  handGrabRadius: 0.16, // VR direct-grab proximity
  snapAssist: 1.25, // multiplier on every snap zone radius (raise to make easier)
  logHz: 30,
  stationRadius: 3.6, // how close you must be for the station to arm
};

// Action primitives -- the vocabulary this factory annotates.
// These are the labels that end up in the exported dataset.
export const PRIMITIVES = {
  GRASP: 'grasp',
  RELEASE: 'release',
  TRANSLATE: 'translate',
  ROTATE: 'rotate',
  ALIGN: 'align',
  INSERT: 'insert',
  EXTRACT: 'extract',
  PLACE: 'place',
  CARRY: 'carry',
  PRESS: 'press',
  KNOB_TURN: 'knob_turn',
  LATCH: 'latch',
  PLUG: 'plug',
  SCREW: 'screw',
  INSPECT: 'inspect',
  CLASSIFY: 'classify',
  SORT: 'sort',
};

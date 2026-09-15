// Central tuning + palette. Everything visual/behavioural that you may want to
// tweak during an exhibition lives here.

/**
 * Facility identity. The map you collect in is the *Pangyo Data Collection
 * Fab* -- a captured office floor at Pangyo fitted out as a robot-learning data
 * fab. Every title card, board, panel stamp and dataset header reads from
 * here, so renaming the place is a one-line change.
 */
export const BRAND = {
  id: 'pangyo_fab',
  name: '판교 데이터 수집 FAB',
  en: 'PANGYO DATA COLLECTION FAB',
  short: 'PANGYO FAB',
  code: 'PG-FAB',
  unit: 'AR-07 / MLOPS',
  tagline: '당신의 손동작이 로봇 학습 데이터가 됩니다',
  taglineEn: 'YOUR HANDS BECOME ROBOT TRAINING DATA',
  location: '경기 성남시 판교 · 캡처 오피스 1F',
};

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

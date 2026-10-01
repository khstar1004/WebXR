/**
 * The Army dynamic-data taxonomy: which robot a demonstration is for.
 *
 * The 기계연 platform files its categories C001, C002... and a consumer can
 * ask for "all of C003". Physical action data needs the same handle, and the
 * natural axis is the *body* that will run the policy: a quadruped's legs,
 * a manipulator's arms, a humanoid's whole frame. Three series, eight
 * classes, every task in both facilities filed under exactly one of them.
 *
 * Nothing here is decorative: the class rides in the episode header, the
 * dataset card is titled by it, and the bounty board matches on it.
 */

export const SERIES = {
  L: {
    id: 'L',
    ko: '하체 · 기동',
    en: 'Locomotion',
    domain: '기동',
    targets: '사족보행 로봇(견마형) · 무인 차량(UGV) · 휴머노이드 하체',
    capture: '판교 Room A 광학 MoCap 또는 야전 IMU 슈트',
    color: '#31c8ff',
  },
  M: {
    id: 'M',
    ko: '상체 · 조작',
    en: 'Manipulation',
    domain: '군수',
    targets: '폭발물 처리(EOD) 로봇 · 군수 지원 양팔 로봇',
    capture: '판교 Room B 텔레옵스 마스터-슬레이브 암',
    color: '#ffb02e',
  },
  W: {
    id: 'W',
    ko: '전신 · 협동',
    en: 'Whole-body & Multi-agent',
    domain: '전술',
    targets: '휴머노이드 전신 · 다중 에이전트 정책',
    capture: '판교 Room A + 야전 IMU (2인 이상 동기 수집)',
    color: '#8fd45f',
  },
};

export const CLASSES = {
  L001: { series: 'L', ko: '기초 보행', en: 'Basic gait', examples: '평지 이동 · 구보 · 정지' },
  L002: { series: 'L', ko: '전술 기동', en: 'Tactical movement', examples: '포복 · 엄폐물 이동 · 지그재그 회피' },
  L003: { series: 'L', ko: '험지 극복', en: 'Rough terrain', examples: '산악 · 진흙/눈길 · 참호 건너기' },
  M001: { series: 'M', ko: '고하중 조작', en: 'Heavy handling', examples: '탄약통 들기 · 유류 드럼 굴리기 · 타이어 교체' },
  M002: { series: 'M', ko: '정밀 조작', en: 'Fine manipulation', examples: '무전기 다이얼 · 총기 분해/결합 · 커넥터 체결' },
  M003: { series: 'M', ko: '도구 사용', en: 'Tool use', examples: '절단기 · 지뢰 탐지기 · 렌치' },
  W001: { series: 'W', ko: '전신 복합', en: 'Whole-body sequence', examples: '이동 후 문 열고 진입 (CQB)' },
  W002: { series: 'W', ko: '다중 협동', en: 'Multi-agent', examples: '2인 들것 운반 · 협동 적재' },
};

/** The indoor bays, filed after the fact. Field tasks name their own class. */
export const TASK_CLASS = {
  t01_radio: 'M002',
  t02_medkit: 'M002',
  t03_ugv: 'M001',
  t04_inspection: 'M002',
  t05_loadout: 'M002',
  t06_cable: 'M002',
  t07_maintenance: 'M003',
  t08_fault: 'M002',
};

/** Provenance and coverage of the supplied source taxonomy. */
export const DEFENCE_TASK_TAXONOMY = {
  title: '국방 로봇 임무 행동 분류표',
  version: 'v1',
  total: 216,
  platforms: { humanoid: 86, uav: 38, quadruped: 37, ugv: 55 },
  categories: { basic: 66, combat: 59, noncombat: 91 },
  columns: ['robot_type', 'category', 'function', 'task', 'behavior_sequence', 'tool_sensor', 'object_obstacle'],
  mapping: 'selected_executable_analogue',
};

/**
 * Operational mission definitions selected from the supplied 216-row defence
 * robot task taxonomy. The old L/M/W class remains the learning-body axis;
 * these records add the official mission/platform axis required to reproduce,
 * assess, and govern a collection run.
 *
 * Only rows that the current physical FAB can demonstrate are mapped here.
 * `relatedIds` identify downstream robot consumers without claiming that this
 * browser simulation controls those platforms or their named sensors.
 */
export const MISSION_TASKS = {
  t01_radio: {
    officialId: 'C-H001', relatedIds: ['N-H022'], platform: '휴머노이드', category: '전투', function: '지휘통제',
    officialTask: '지휘소 장비 설치 지원', capability: '통신장비 조립·개통',
    sequence: ['장비 식별', '지정 위치 운반', '거치', '연결부 정렬', '케이블 연결', '연결상태 보고'],
    sensors: ['RGB-D', '로봇손', '힘토크센서', '통신모듈'],
    objects: ['전술 무전기', '배터리', '안테나'], obstacles: ['배선 혼잡', '주변 장비'], conditions: ['비통전 조립', '채널 지시 변화'],
    metrics: ['결합 성공', '연결 순서 준수', '개통 확인', '완료시간'], stop: ['오결합 반복', '부품 낙하', '안전 순서 위반'],
  },
  t02_medkit: {
    officialId: 'N-H040', relatedIds: ['N-U022', 'C-D015'], platform: '휴머노이드', category: '비전투', function: '의료지원',
    officialTask: '응급물품 인계', capability: '품목 식별·피킹·운반·인계',
    sequence: ['요청 수신', '품목 식별', '물품 파지', '의료요원 접근', '인계', '수령 확인'],
    sensors: ['RGB-D', '로봇손', '코드리더'],
    objects: ['응급키트', '포장 의약품', '인계 지점'], obstacles: ['침상', '의료장비', '오품목'], conditions: ['목록 변화', '가림', '제한 시간'],
    metrics: ['품목 정확도', '누락·오적재', '인계 성공', '완료시간'], stop: ['오염 구역 접촉', '필수품 누락', '물품 낙하'],
  },
  t03_ugv: {
    officialId: 'N-H023', relatedIds: ['B-U004'], platform: '휴머노이드', category: '비전투', function: '정비',
    officialTask: '장비 배터리 교환', capability: '안전상태 확인·중량물 교체·기동검증',
    sequence: ['장비 정지 확인', '고정부 해제', '배터리 인출', '교체품 정렬', '삽입·고정', '상태 확인'],
    sensors: ['RGB-D', '로봇손', '하중센서', '진단단말'],
    objects: ['보호형 배터리팩', '정비 해치', '회수함'], obstacles: ['장착부 돌출부', '협소 작업영역'], conditions: ['전원 안전상태', '배터리 상태 변화'],
    metrics: ['락·래치 순서', '삽입 정렬오차', '배터리 낙하', '기동 확인'], stop: ['전원 미차단', '배터리 낙하', '래치 미체결'],
  },
  t04_inspection: {
    officialId: 'N-H016', relatedIds: ['C-H010'], platform: '휴머노이드', category: '비전투', function: '정비',
    officialTask: '차량 외관·계기 상태 점검', capability: '다면 관측·결함판독·분류',
    sequence: ['대상 확인', '점검부위 접근', '영상 수집', '계기 판독', '이상 후보 표시', '기록'],
    sensors: ['카메라', '조명', '진단단말'],
    objects: ['개인 장구', '결함 표식', '정상·정비 분류함'], obstacles: ['가림', '반사', '인접 물품'], conditions: ['결함 위치 변화', '저조도', '관측 각도 변화'],
    metrics: ['결함 검출률', '오분류율', '미관측 면', '관측시간'], stop: ['미검수 분류', '대상 낙하'],
  },
  t05_loadout: {
    officialId: 'C-H010', relatedIds: ['N-H029'], platform: '휴머노이드', category: '전투', function: '지속지원',
    officialTask: '보급품 분류와 적재', capability: '목록 기반 피킹·지정 위치 적재',
    sequence: ['품목 인식', '수량 확인', '지정 품목 파지', '적재 위치 정렬', '적재', '목록 갱신'],
    sensors: ['RGB-D', '로봇손', '코드리더', '하중센서'],
    objects: ['전투조끼', '파우치', '결속표'], obstacles: ['인접 파우치', '가림', '유사 품목'], conditions: ['배치 변화', '품목 조합 변화'],
    metrics: ['정위치 적재율', '수량 일치', '오피킹', '완료시간'], stop: ['필수품 누락', '잘못된 슬롯 고정'],
  },
  t06_cable: {
    officialId: 'N-H022', relatedIds: ['C-H001'], platform: '휴머노이드', category: '비전투', function: '정비',
    officialTask: '케이블 연결과 분리', capability: '커넥터 식별·방향 정렬·도통 확인',
    sequence: ['커넥터 인식', '전원상태 확인', '방향 정렬', '삽입·분리', '체결감 확인', '연결상태 기록'],
    sensors: ['RGB-D', '로봇손', '힘토크센서', '전기계측기'],
    objects: ['센서 마스트', '색상별 케이블', '패치 패널'], obstacles: ['배선 혼잡', '협소공간', '오포트'], conditions: ['비통전', '포트 매핑 변화', '가림'],
    metrics: ['포트 정확도', '삽입 정렬오차', '도통 성공', '케이블 손상'], stop: ['통전 상태 작업', '과도한 삽입력', '오결선'],
  },
  t07_maintenance: {
    officialId: 'N-H019', relatedIds: ['N-H017', 'N-H018'], platform: '휴머노이드', category: '비전투', function: '정비',
    officialTask: '필터·소모품 교환', capability: '잠금표시·패널 개방·공구사용·교체·복구',
    sequence: ['대상 확인', '덮개 개방', '기존 부품 분리', '새 부품 정렬', '삽입', '결합 확인'],
    sensors: ['RGB-D', '로봇손', '그리퍼', '힘토크센서'],
    objects: ['발전기 점검패널', '볼트', '여과기', '렌치'], obstacles: ['좁은 장착부', '주변 배선', '오염 부품'], conditions: ['전원 차단', '공구 위치 변화', '볼트 순서 변화'],
    metrics: ['LOTO 순서', '체결 토크·개수', '필터 방향', '원상복구'], stop: ['전원 미차단', '공구 이탈', '패널 미고정'],
  },
  t08_fault: {
    officialId: 'N-H021', relatedIds: ['B-U012'], platform: '휴머노이드', category: '비전투', function: '정비',
    officialTask: '모듈형 부품 교체', capability: '계측·고장격리·모듈교체·재기동',
    sequence: ['대상 확인', '고정부 해제', '기존 모듈 분리', '새 모듈 정렬', '결합', '진단결과 확인'],
    sensors: ['RGB-D', '로봇손', '전동공구', '진단단말'],
    objects: ['회선 카드', '시험기', '예비 모듈'], obstacles: ['인접 카드', '배선', '가림'], conditions: ['고장 위치 변화', '센서오류', '오판독'],
    metrics: ['고장격리 정확도', '건전 카드 오탈거', '교체 성공', '재기동 확인'], stop: ['건전 카드 반복 탈거', '시험 미완료 재기동'],
  },
  f01_patrol: {
    officialId: 'B-H018', relatedIds: ['B-U009', 'C-Q011'], platform: '휴머노이드', category: '기본', function: '보행',
    officialTask: '평지 보행과 방향 전환', capability: '경로 추종·방향전환·지형 적응',
    sequence: ['목표 인식', '보행 시작', '발 교대', '방향 전환', '감속', '정지 확인'],
    sensors: ['RGB-D', 'IMU', '관절엔코더', '발압센서'],
    objects: ['통과점', '복귀 지점', '순찰 경로'], obstacles: ['수목', '경사', '노면 변화'], conditions: ['안개', '우천', '저조도', '통과점 변화'],
    metrics: ['경로 이탈', '통과점 순서', '평균 속도', '충돌', '완료시간'], stop: ['경계 이탈', '반복 충돌', '추적 상실'],
  },
  f02_litter: {
    officialId: 'C-U017', relatedIds: ['N-U023', 'B-H024'], platform: 'UGV', category: '전투', function: '지속지원',
    officialTask: '부상자 후송 지원', capability: '탑재 정렬·고정·저충격 운반·인계',
    sequence: ['인계 요청 수신', '탑승부 정렬', '의료요원 적재 대기', '고정 확인', '저충격 이동', '인계'],
    sensors: ['후송모듈', '진동센서', '카메라', '통신모듈'],
    objects: ['환자 모형', '들것', 'LZ 인계 지점'], obstacles: ['잔해', '노면 요철', '이동인원'], conditions: ['2인 협동', '저시정', '젖은 노면'],
    metrics: ['진동·기울기', '고정 유지', '협동 동기', '인계 성공'], stop: ['들것 전도', '환자 고정 해제', '경계 이탈'],
  },
  f03_radio: {
    officialId: 'C-H001', relatedIds: ['C-Q001'], platform: '휴머노이드', category: '전투', function: '지휘통제',
    officialTask: '지휘소 장비 설치 지원', capability: '야전 통신장비 설치·채널 동조·링크 확인',
    sequence: ['장비 식별', '안테나 연결', '지시 채널 동조', '송신', '링크 확인', '상태 보고'],
    sensors: ['RGB-D', '로봇손', '힘토크센서', '통신모듈'],
    objects: ['야전 무전기', '안테나', '채널 지시판'], obstacles: ['가림', '오채널', '배선'], conditions: ['소음', '저조도', '채널 변화'],
    metrics: ['채널 정확도', '동조시간', '연결 성공', '오송신'], stop: ['지정 외 송신 반복', '안테나 오결합'],
  },
  f04_bounding: {
    officialId: 'B-H006', relatedIds: ['B-H014'], platform: '휴머노이드', category: '기본', function: '자세제어·균형제어',
    officialTask: '엄폐물 모형 주변 자세 조절', capability: '접근·저자세·노출관리·엄폐 간 이동',
    sequence: ['모형 인식', '접근', '몸 낮추기', '정지', '좌우 위치 조절', '높이 조절', '복귀'],
    sensors: ['RGB-D', 'IMU', '관절엔코더', '발압센서'],
    objects: ['엄폐물 모형', '노출 구간', '도착 표식'], obstacles: ['모형 돌출부', '주변 잔해'], conditions: ['저시정', '노면 변화', '엄폐 배치 변화'],
    metrics: ['머리 노출시간', '엄폐 도달', '저자세 안정성', '충돌'], stop: ['지속 노출', '엄폐물 충돌', '경계 이탈'],
  },
  f05_shell: {
    officialId: 'B-H024', relatedIds: ['C-U015'], platform: '휴머노이드', category: '기본', function: '운반',
    officialTask: '양손 물체 운반과 내려놓기', capability: '고하중 양손 파지·방향 정렬·안전 적재',
    sequence: ['대상 확인', '양손 파지', '들어 올림', '보행', '적치면 정렬', '내려놓기', '손 분리 확인'],
    sensors: ['RGB-D', '로봇손', '힘토크센서', 'IMU'],
    objects: ['비활성 훈련용 포탄 모형', '팔레트', '적재 요람'], obstacles: ['주변 적재물', '노면 요철'], conditions: ['가변 하중', '저조도', '젖은 노면'],
    metrics: ['방향·배치오차', '파지 유지', '충격', '적재 수량'], stop: ['모형 낙하', '안전선 침범', '방향 오적재'],
  },
  f06_haul: {
    officialId: 'C-Q014', relatedIds: ['B-Q005', 'B-H024'], platform: '다족형 로봇', category: '전투', function: '지속지원',
    officialTask: '험지 라스트마일 보급', capability: '하중 고정·험지 기동·자세보정·인계',
    sequence: ['화물 고정', '하중 확인', '지정 경로 이동', '자세 보정', '정지', '인계 기록'],
    sensors: ['적재대', '고정장치', 'IMU', 'RGB-D'],
    objects: ['식수통', '보급상자', '상단 팔레트'], obstacles: ['바위', '경사', '진흙'], conditions: ['하중 변화', '우천', '안개', '노면 습윤'],
    metrics: ['하중 유지', '등판시간', '미끄러짐', '경로 이탈', '인계 성공'], stop: ['하중 낙하', '과도한 기울기', '진행 불가'],
  },
  f07_mine: {
    officialId: 'N-U020', relatedIds: ['C-U012'], platform: 'UGV', category: '비전투', function: '안전·공병',
    officialTask: '지뢰 탐지 훈련 지원', capability: '탐지자료 수집·위치라벨·표지·검토요청',
    sequence: ['시험구역 확인', '센서 상태 확인', '탐지자료 수집', '위치·라벨 연결', '결과 기록', '검토 요청'],
    sensors: ['모의 탐지센서', 'GPR', 'GNSS'],
    objects: ['비활성 지뢰 모형', '표지 깃발', '탐지 통로'], obstacles: ['돌', '금속 이물질', '수풀'], conditions: ['통제된 시험장', '탐지 민감도 변화', '저시정'],
    metrics: ['탐지율', '오경보율', '위치오차', '미탐지 구역'], stop: ['비탐지 구역 진입', '표지 없는 통과', '센서 상태 이상'],
  },
  f08_entry: {
    officialId: 'C-H003', relatedIds: ['C-H005', 'C-Q003'], platform: '휴머노이드', category: '전투', function: '정보',
    officialTask: '출입문 조작을 수반한 실내 관측', capability: '문 조작·진입·객체관측·위치기록·복귀',
    sequence: ['출입구 인식', '문 개방', '지정 구역 진입', '영상 수집', '객체·위치 기록', '상황 전송'],
    sensors: ['RGB-D', '로봇손', '열화상카메라', '통신모듈'],
    objects: ['출입문', '문서 상자', '내부 표식'], obstacles: ['문턱', '가구', '협소 통로'], conditions: ['저조도', '연무', '문 상태 변화'],
    metrics: ['문 개방 성공', '관측 누락', '위치 기록', '접촉·충돌', '복귀'], stop: ['문 끼임', '관측 누락', '통신 상실'],
  },
};

for (const [taskId, mission] of Object.entries(MISSION_TASKS)) {
  mission.taskId = taskId;
  mission.controlModes = ['teleoperation', 'shared_autonomy', 'autonomous_eval'];
  mission.evidence = ['synchronized_pose', 'object_state', 'action_event', 'environment', 'outcome', 'intervention'];
  mission.implementation = 'executable_analogue';
  mission.source = DEFENCE_TASK_TAXONOMY;
}

/** Official mission record for a program task/spec. */
export function missionOf(specOrId) {
  const id = typeof specOrId === 'string' ? specOrId : specOrId?.id;
  return id ? MISSION_TASKS[id] || null : null;
}

/** The class code for a task spec (or id), or null. */
export function classOf(specOrId) {
  if (!specOrId) return null;
  if (typeof specOrId === 'string') return TASK_CLASS[specOrId] || null;
  return specOrId.taxonomy || TASK_CLASS[specOrId.id] || null;
}

/** Everything the card says about a class, in one object. */
export function describeClass(code) {
  const c = CLASSES[code];
  if (!c) return null;
  const s = SERIES[c.series];
  return { code, ...c, seriesKo: s.ko, seriesEn: s.en, domain: s.domain, targets: s.targets, capture: s.capture, color: s.color };
}

/**
 * The bracketed dataset code on a card: `[군수-M001]` -- the series' domain
 * and the class, the way the reference platform writes `[군수-C001]`.
 */
export function datasetCode(code) {
  const d = describeClass(code);
  return d ? `[${d.domain}-${code}]` : '[미분류]';
}

export const CLASS_CODES = Object.keys(CLASSES);

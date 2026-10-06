import { episodeEvents, eventsSummary } from './TwinEvents.js';
import { BRAND } from '../config.js';
import { classOf, describeClass, datasetCode, missionOf } from './Taxonomy.js';
import { gradeHistogram } from './Quality.js';
import { coverageMatrix, incidentResponse } from './Coverage.js';

/**
 * The 전술 행동 데이터셋 카드 (Tactical Action Dataset Card).
 *
 * Every dynamic dataset the fab files carries the same five blocks, in the
 * same order, so a consumer at the Pangyo centre can read a field squad's
 * upload the way they read a MoCap room's:
 *
 *   기본 정보   what it is, why it was collected, who collected it
 *   맥락 정보   terrain, weather, load, fatigue -- the conditions
 *   센서 제원   what recorded it and at what rate
 *   데이터 구조 what is in the files
 *   성공/실패   how many runs, how many clean, how many recovered
 *
 * Two grains: a card per episode (its own terrain, its own weather) and a
 * card for the session (the aggregate a bounty is paid against). Every
 * number is read off the recording or the site; nothing is typed in but the
 * unit's name and the day of the exercise, and those come off the address.
 *
 * The "recovery data" the idea insists on is here as a first-class count:
 * a run with a fault in it that still finished is `recovered`, and the card
 * says how many of those it holds, because a policy that has only ever seen
 * clean runs has never seen what to do after a slip.
 */

const pad2 = (n) => String(n).padStart(2, '0');
const r1 = (n) => Math.round(n * 10) / 10;

/** The unit and the exercise day: `?unit=` / `?day=`, remembered per browser. */
export function sessionSettings(query = new URLSearchParams(location.search)) {
  let unit = query.get('unit');
  let day = Number(query.get('day'));
  try {
    if (unit) localStorage.setItem('aaf.session.unit', unit);
    else unit = localStorage.getItem('aaf.session.unit') || '';
    if (day) localStorage.setItem('aaf.session.day', String(day));
    else day = Number(localStorage.getItem('aaf.session.day')) || 1;
  } catch {
    /* private mode */
  }
  return { unit: unit || '데이터라벨링분대 (미지정 부대)', day: Math.max(1, day || 1), t0: Date.now() };
}

/** The ground at a point, as the card describes it. */
export function terrainContext(site, x, z) {
  if (!site) return { site: 'hangar', kind: 'procedural', surface: 'floor', slope_deg: 0 };
  if (site.spec.kind !== 'terrain') {
    return { site: site.spec.id, kind: 'building', surface: 'floor', slope_deg: 0, elevation_m: 0, floor: '판교 캡처 오피스 1F' };
  }
  const y = site.groundY(x, z);
  return {
    site: site.spec.id,
    kind: 'terrain',
    frame: 'mapled',
    at: [r1(x), r1(z)],
    elevation_m: r1(y),
    slope_deg: r1(site.slopeAt(x, z) * 57.2958),
    surface: site.surfaceAt(x, z),
    twin: 'NGII DEM 513² + 정사영상 4096² (ufs-physical-ai-operations)',
    // The twin's own reading of the same point: mobility per platform and the
    // radio link to the relay (src/world/FieldAnalysis.js).
    ...(site.analysisAt ? { analysis: site.analysisAt(x, z) } : {}),
    // How a mission planned on the console would get a machine here from the
    // motor pool: the twin's route server, per platform (src/world/RouteGraph.js).
    ...(site.missionRoutesTo ? { mission_routes: site.missionRoutesTo(x, z) } : {}),
  };
}

/** One line for the mission routes: ETA, energy and road share per platform. */
export function routesLine(m) {
  if (!m) return null;
  const K = { HUMANOID: '휴머노이드', QUADRUPED: '사족', UGV: 'UGV', TRACKED: '궤도' };
  const legs = Object.entries(m.routes || {}).map(([id, r]) => (r ? `${K[id] || id} ${r.eta_s} s · ${r.wh} Wh · 도로 ${r.road_pct}%` : `${K[id] || id} 경로 없음`));
  return `${m.from} → 여기 (${m.regime}): ${legs.join(' / ')}`;
}

/** One line for the twin analysis on a card: place, per-platform class, link. */
export function analysisLine(a) {
  if (!a) return null;
  const K = { GO: 'GO', SLOW_GO: 'SLOW', NO_GO: 'NO-GO' };
  const mob = Object.entries(a.mobility || {})
    // A STEP NO-GO is the one the grade does not explain, so it says so.
    .map(([id, m]) => `${id} ${K[m.cls] || m.cls}${m.limit === 'STEP' ? ` (단차 ${m.step_m} m)` : ''}`)
    .join(' / ');
  const link = a.link ? `중계소 ${a.link.ko} ${a.link.quality} (${a.link.distance_m} m, 수목 ${a.link.foliage_m} m)` : '중계소 없음';
  const place = a.place ? `${a.place.ko}${a.place.inside ? '' : ` ${a.place.d} m 밖`}` : '';
  const gnss = a.gnss ? `GNSS ${a.gnss.ko} ${a.gnss.used}기${a.gnss.hdop != null ? ` HDOP ${a.gnss.hdop}` : ''}` : '';
  return [place, mob, link, gnss].filter(Boolean).join(' · ');
}

/** What recorded the run. */
export function sensorContext({ engine, hands, logger }, requiredModules = []) {
  const xr = engine?.mode === 'xr';
  const handTracked = xr && hands?.xrHands?.some((h) => h.kind === 'hand');
  const platform = xr ? (handTracked ? 'Meta Quest · 핸드트래킹' : 'Meta Quest · 컨트롤러') : '데스크톱 · 마우스/키보드';
  return {
    platform,
    tracking: xr ? (handTracked ? 'hand-tracking' : 'controllers') : 'mouse',
    rate_hz: logger?.interval ? Math.round(1 / logger.interval) : 30,
    channels: [
      '머리 자세 [x y z qx qy qz qw]',
      '양손 자세 + 25관절 스켈레톤 (WebXR joint order)',
      '과업 물체 자세 · 노브/래치 상태',
      ...(logger?._armSpec ? ['Unitree G1 관절 목표 16-DoF (팔 7×2 + 그립 2) + 허리'] : []),
      ...(logger?.terrainAt ? ['지형 고도 · 경사 · 노면'] : []),
      ...(logger?.fieldAt ? ['기동성 등급 (휴머노이드·사족·UGV·궤도) · 발자국 통과성 지수 (경사·단차·거칠기) · 중계소 통신 품질 · GNSS 측위 (지형·수관 차폐, HDOP)'] : []),
      ...(logger?.energyAt ? ['배터리 에너지 (휴머노이드 기준 Wh · 잔량 % · 소비 전력 W)'] : []),
      ...(logger?.localizationAt ? ['측위 추정 오차 (오도메트리 + GNSS 칼만 필터, 1σ · 추측항법 여부 · 계획 여유 대비 등급)'] : []),
      ...(logger?.environmentAt ? ['환경 스냅샷 · 시정 · 강수 · 분진 · 풍속 · 조도'] : []),
    ],
    required_modules: [...new Set(requiredModules)],
    sync: '단일 렌더 루프 타임스탬프 기준 동기 샘플링',
    twin: 'Isaac Sim 매핑용 로봇 기저 자세 [x y z yaw] 프레임별 기록',
    limitations: '카메라 패널 영상은 관측용이며 JSONL 프레임에 영상 픽셀을 내장하지 않음',
  };
}

/** Conditions actually covered by one or more episode frame streams. */
export function environmentContext(episodes, fallback = null) {
  const samples = [];
  const changes = [];
  for (const ep of episodes || []) {
    if (ep.environment) samples.push(ep.environment);
    for (const f of ep.frames || []) if (f.env) samples.push(f.env);
    for (const e of ep.events || []) if (e.e === 'environment_change') changes.push(e.d || {});
  }
  if (!samples.length && fallback) samples.push(fallback);
  const vis = samples.map((s) => Number(s.visibility_m)).filter(Number.isFinite);
  const presets = [...new Set(samples.map((s) => s.preset || s.id).filter(Boolean))];
  const events = [...new Set(samples.map((s) => s.event).filter(Boolean))];
  const max = (key) => samples.reduce((m, s) => Math.max(m, Number(s[key]) || 0), 0);
  const degraded = samples.filter((s) => Number(s.visibility_m) < 80).length;
  const obscured = samples.filter((s) => Number(s.visibility_m) < 20).length;
  return {
    samples: samples.length,
    presets,
    events,
    changes: changes.length,
    min_visibility_m: vis.length ? Math.min(...vis) : null,
    max_rain: r1(max('rain')),
    max_dust: r1(max('dust')),
    max_wind: r1(max('wind')),
    degraded_frames: degraded,
    obscured_frames: obscured,
    degraded_pct: samples.length ? r1((degraded / samples.length) * 100) : 0,
  };
}

/** Fatigue proxy: how long and how much this session has already done. */
export function fatigueContext(session, episodes) {
  const minutes = Math.round((Date.now() - (session?.t0 || Date.now())) / 60000);
  const level = minutes < 15 && episodes < 4 ? '낮음' : minutes < 40 && episodes < 10 ? '중간' : '높음';
  return { day: session?.day || 1, session_min: minutes, episodes, level };
}

/** Counts a dataset is judged by, over a list of episodes. */
export function outcomeContext(episodes) {
  const o = { runs: episodes.length, success: 0, recovered: 0, aborted: 0, rejected: 0, slips: 0, faults: 0, safety: 0, seconds: 0, frames: 0 };
  for (const ep of episodes) {
    o.seconds += ep.duration || 0;
    o.frames += ep.frames?.length || 0;
    if (ep.quality?.grade === 'X') o.rejected++;
    else if (ep.outcome === 'recovered') o.recovered++;
    else if (ep.result === 'success') o.success++;
    else o.aborted++;
    for (const e of ep.events || []) {
      if (e.e === 'task_custom' && e.d?.name === 'slip') o.slips++;
      if (e.e === 'error') o.faults++;
    }
    o.safety += (ep.violations || []).filter((v) => v.kind === 'safety').length;
  }
  o.recoveryFrac = o.runs ? r1((o.recovered / o.runs) * 100) : 0;
  o.grades = gradeHistogram(episodes);
  o.seconds = r1(o.seconds);
  return o;
}

/**
 * @typedef {object} CardContext
 * @property {object|null} site
 * @property {string} siteId
 * @property {object|null} weather
 * @property {object} engine
 * @property {object} hands
 * @property {object} logger
 * @property {object} session  from sessionSettings()
 * @property {(taskId:string)=>object|null} specOf
 * @property {(taskId:string)=>{x:number,z:number}|null} stationOf
 * @property {object|null} [campaign] collection campaign planner
 * @property {object|null} [incidentReviews] independent human incident review
 * @property {object|null} [clean] AutoClean summary for the episode
 */

/**
 * What the episode cost the operator's robot's battery, out of its own frames
 * (`frame.en`, `world/Energy.js`): watt-hours, the state of charge it took,
 * the ground covered and what a hundred metres of it cost. Not a mean draw
 * over the frame clock: a teleport is charged as the walk it skipped, so the
 * energy and the distance agree with each other and not with the clock.
 * Null where the recording has no meter.
 */
export function energyContext(ep) {
  const en = (ep.frames || []).filter((f) => Array.isArray(f.en));
  if (en.length < 2) return null;
  const a = en[0];
  const b = en[en.length - 1];
  const wh = (b.en[0] - a.en[0]) / 100;
  const metres = ((b.en[3] ?? 0) - (a.en[3] ?? 0)) / 10;
  return {
    platform: 'HUMANOID',
    wh: Math.round(wh * 100) / 100,
    soc_used_pct: Math.round((a.en[1] - b.en[1])) / 10,
    soc_end_pct: b.en[1] / 10,
    distance_m: Math.round(metres * 10) / 10,
    wh_per_100m: metres >= 5 ? Math.round((wh / metres) * 1000) / 10 : null,
    peak_w: Math.max(...en.map((f) => f.en[2])),
  };
}

/**
 * How well the robot knew where it was over the episode (`frame.lz`,
 * `world/Localization.js`): worst and last one-sigma, the share of frames
 * spent dead-reckoning, the worst grade against the router's clearance and
 * the longest stretch without a fix. Null where nothing was recorded.
 */
export function localizationContext(ep) {
  const lz = (ep.frames || []).filter((f) => Array.isArray(f.lz));
  if (!lz.length) return null;
  const GRADES = ['OK', 'WARN', 'ERROR'];
  return {
    platform: 'HUMANOID',
    sigma_max_m: Math.max(...lz.map((f) => f.lz[0])) / 100,
    sigma_end_m: lz[lz.length - 1].lz[0] / 100,
    dead_reckoning_frac: Math.round((lz.filter((f) => f.lz[1] === 1).length / lz.length) * 100) / 100,
    grade_worst: GRADES[Math.max(...lz.map((f) => f.lz[2]))],
    longest_without_fix_s: Math.max(...lz.map((f) => f.lz[3])),
  };
}

export function localizationLine(l) {
  return l ? `측위 오차 1σ 최대 ${l.sigma_max_m} m · 종료 ${l.sigma_end_m} m · 추측항법 ${Math.round(l.dead_reckoning_frac * 100)} % · 최악 ${l.grade_worst}${l.longest_without_fix_s > 0 ? ` · 무측위 최장 ${l.longest_without_fix_s} s` : ''}` : null;
}

/** The twin-taxonomy events as one line: count per code, worst severity. */
export function twinEventsLine(t) {
  if (!t) return null;
  if (!t.count) return `없음 (분류 체계 v${t.taxonomy_version})`;
  return `${Object.entries(t.by_code).map(([k, n]) => `${k} ${n}`).join(' · ')} · 최악 ${t.worst} (v${t.taxonomy_version})`;
}

/** One readable line for the energy row. */
export function energyLine(e) {
  return e ? `휴머노이드 ${e.wh} Wh · 배터리 −${e.soc_used_pct} %p (잔량 ${e.soc_end_pct} %) · 이동 ${e.distance_m} m${e.wh_per_100m != null ? ` (${e.wh_per_100m} Wh/100 m)` : ''} · 최대 ${e.peak_w} W` : null;
}

/** One episode's card. */
export function buildEpisodeCard(ep, ctx) {
  const spec = ctx.specOf?.(ep.task) || null;
  const mission = ep.mission || missionOf(spec) || missionOf(ep.task);
  const code = classOf(spec) || classOf(ep.task);
  const cls = describeClass(code);
  const st = ctx.stationOf?.(ep.task);
  const terrain = st ? terrainContext(ctx.site, st.x, st.z) : terrainContext(ctx.site, 0, 0);
  const outcome = outcomeContext([ep]);
  const clean = ep.clean || null;
  const environment = environmentContext([ep], ctx.weather || null);
  const recordedWeather = ep.environment || ctx.weather;
  const response = incidentResponse([ep]);
  return {
    kind: 'episode',
    version: 2,
    basic: {
      id: `${datasetCode(code)} ${ep.id}`,
      code: datasetCode(code),
      taxonomy: code,
      class: cls ? `${cls.ko} (${cls.en})` : '미분류',
      series: cls ? `${cls.seriesKo} · ${cls.seriesEn}` : '',
      name: `${spec?.title || ep.title || ep.task} — ${BRAND.name}`,
      purpose: spec ? `${cls?.targets || ''} 학습용 · ${spec.desc}` : '',
      unit: ctx.session?.unit || '',
      facility: BRAND.en,
      facility_code: BRAND.code,
      collected: ep.started,
      seed: ep.seed ?? null,
      tier: ep.tier ?? 0,
      official_task_id: mission?.officialId || null,
      related_task_ids: mission?.relatedIds || [],
      mission_platform: mission?.platform || null,
      mission_function: mission?.function || null,
      source_taxonomy: mission?.source ? `${mission.source.title} ${mission.source.version}` : null,
    },
    context: {
      terrain,
      weather: recordedWeather ? { id: recordedWeather.id, ko: recordedWeather.ko || recordedWeather.id, en: recordedWeather.en || recordedWeather.id } : { id: 'indoor', ko: '실내', en: 'indoor' },
      environment,
      energy: energyContext(ep),
      localization: localizationContext(ep),
      // The console's event taxonomy over this run's own frames (TwinEvents.js).
      twin_events: ep.frames?.some((f) => f.m) ? eventsSummary(episodeEvents(ep)) : null,
      load_kg: spec?.load ?? 0,
      fatigue: fatigueContext(ctx.session, ctx.logger?.archive?.length || 0),
      augment: ep.augmentEn || 'baseline',
      party: ep.party || null,
      scenario: ep.scenario || null,
      campaign: ep.scenario?.campaign || null,
      response,
      incident_review: ctx.incidentReviews?.summary?.([ep]) || null,
    },
    mission: mission ? {
      official_id: mission.officialId,
      related_ids: mission.relatedIds,
      category: mission.category,
      platform: mission.platform,
      function: mission.function,
      task: mission.officialTask,
      capability: mission.capability,
      sequence: mission.sequence,
      required_modules: mission.sensors,
      objects: mission.objects,
      obstacles: mission.obstacles,
      conditions: mission.conditions,
      metrics: mission.metrics,
      stop: mission.stop,
      control_mode: ep.controlMode || 'teleoperation_demonstration',
      implementation: mission.implementation,
      source: mission.source,
    } : null,
    sensors: sensorContext(ctx, mission?.sensors || []),
    structure: {
      format: 'JSONL (schema 3) → LeRobot v2 via tools/to-lerobot.mjs',
      frames: ep.frames?.length || 0,
      events: ep.events?.length || 0,
      duration_s: ep.duration,
      hz: ep.hz,
      action_space: ep.action_space ? 'unitree_g1 · 16-DoF' : 'none (no robot loaded)',
      segments: ctx.annotations?.get?.(ep.id)?.segments?.length ?? 0,
      clean: clean ? { kept_frac: clean.keptFrac, removed_s: clean.removedS, spans: clean.spans.length, ...clean.counts } : null,
    },
    outcome: { ...outcome, grade: ep.quality?.grade || null, score: ep.quality?.score ?? null, rank: ep.rank || null },
  };
}

/** The session's card: everything filed so far, on this site. */
export function buildSessionCard(ctx) {
  const eps = ctx.logger?.archive || [];
  const byClass = {};
  for (const ep of eps) {
    const code = classOf(ctx.specOf?.(ep.task)) || classOf(ep.task) || 'none';
    byClass[code] = (byClass[code] || 0) + 1;
  }
  const codes = Object.keys(byClass).filter((c) => c !== 'none');
  const lead = codes.sort((a, b) => byClass[b] - byClass[a])[0] || null;
  const cls = lead ? describeClass(lead) : null;
  const [sx, sz] = ctx.site?.spec?.spawn || [0, 0];
  const outcome = outcomeContext(eps);
  const cleaned = eps.filter((e) => e.clean);
  const kept = cleaned.length ? r1((cleaned.reduce((s, e) => s + e.clean.keptFrac, 0) / cleaned.length) * 100) : null;
  const d = new Date();
  const missions = eps.map((ep) => ep.mission || missionOf(ctx.specOf?.(ep.task)) || missionOf(ep.task)).filter(Boolean);
  const missionIds = [...new Set(missions.map((m) => m.officialId))];
  const environment = environmentContext(eps, ctx.weather || null);
  const requiredModules = [...new Set(missions.flatMap((m) => m.sensors || []))];
  const response = incidentResponse(eps);
  const campaignState = ctx.campaign?.state || null;
  const coverage = campaignState?.matrix || coverageMatrix(eps, ctx.specs || [...new Set(eps.map((ep) => ep.task))]);
  const incidentReview = ctx.incidentReviews?.summary?.(eps) || null;
  return {
    kind: 'session',
    version: 2,
    basic: {
      id: `${lead ? datasetCode(lead) : '[혼합]'} ${BRAND.code}-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`,
      code: lead ? datasetCode(lead) : '[혼합]',
      taxonomy: codes.join(' · ') || '—',
      class: cls ? `${cls.ko} (${cls.en})${codes.length > 1 ? ` 외 ${codes.length - 1}종` : ''}` : '미분류',
      series: cls ? `${cls.seriesKo} · ${cls.seriesEn}` : '',
      name: `${BRAND.name} 수집 세션`,
      purpose: cls ? `${cls.targets} 학습용` : '',
      unit: ctx.session?.unit || '',
      facility: BRAND.en,
      facility_code: BRAND.code,
      collected: d.toISOString(),
      byClass,
      official_task_ids: missionIds,
      source_taxonomy: missions[0]?.source ? `${missions[0].source.title} ${missions[0].source.version}` : null,
    },
    context: {
      terrain: terrainContext(ctx.site, sx, sz),
      weather: ctx.weather ? { id: ctx.weather.id, ko: ctx.weather.ko, en: ctx.weather.en } : { id: 'indoor', ko: '실내', en: 'indoor' },
      environment,
      load_kg: Math.max(0, ...eps.map((e) => ctx.specOf?.(e.task)?.load ?? 0)),
      fatigue: fatigueContext(ctx.session, eps.length),
      scenario_profiles: [...new Set(eps.map((ep) => ep.scenario?.profileId).filter(Boolean))],
      response,
      incident_review: incidentReview,
      coverage: {
        score: coverage.score,
        complete_slots: coverage.completeSlots,
        qualified_slots: coverage.qualifiedSlots,
        total_slots: coverage.totalSlots,
        evidence_units: coverage.evidenceUnits,
        target_units: coverage.targetUnits,
        target_per_cell: coverage.target,
        ready_tasks: coverage.readyTasks,
        total_tasks: coverage.rows.length,
        policy: campaignState?.policy ? { id: campaignState.policy.id, label: campaignState.policy.ko } : null,
      },
    },
    mission: {
      official_ids: missionIds,
      platforms: [...new Set(missions.map((m) => m.platform))],
      functions: [...new Set(missions.map((m) => m.function))],
      required_modules: requiredModules,
      source: missions[0]?.source || null,
    },
    sensors: sensorContext(ctx, requiredModules),
    structure: {
      format: 'JSONL (schema 3) → LeRobot v2 via tools/to-lerobot.mjs',
      episodes: eps.length,
      frames: outcome.frames,
      seconds: outcome.seconds,
      hz: eps[0]?.hz || 30,
      segments: eps.reduce((s, e) => s + (ctx.annotations?.get?.(e.id)?.segments?.length || 0), 0),
      clean: kept === null ? null : { kept_pct: kept, episodes: cleaned.length },
    },
    outcome,
  };
}

/** The card as a Markdown document, for the file that travels with the JSONL. */
export function cardMarkdown(card) {
  const b = card.basic;
  const c = card.context;
  const s = card.sensors;
  const st = card.structure;
  const o = card.outcome;
  const row = (k, v) => `| ${k} | ${v ?? '—'} |`;
  const lines = [
    `# 전술 행동 데이터셋 카드 · ${b.id}`,
    '',
    `**${b.name}**  ·  ${b.class}  ·  ${b.series}`,
    '',
    '## 기본 정보',
    '| 항목 | 값 |',
    '| --- | --- |',
    row('데이터셋 명칭', b.name),
    row('분류 코드', `${b.code} (${b.taxonomy})`),
    ...(b.official_task_id ? [row('공식 과업 식별번호', `${b.official_task_id}${b.related_task_ids?.length ? ` · 연계 ${b.related_task_ids.join(', ')}` : ''}`)] : []),
    ...(b.source_taxonomy ? [row('기준 분류표', `${b.source_taxonomy} · 216개 중 실행 유사과업 매핑`)] : []),
    ...(b.official_task_ids?.length ? [row('공식 과업 범위', b.official_task_ids.join(' · '))] : []),
    ...(card.mission?.task ? [row('기준 과업', `${card.mission.platform} · ${card.mission.function} · ${card.mission.task}`)] : []),
    row('수집 목적', b.purpose),
    row('수집 부대', b.unit),
    row('수집 시설', `${b.facility} (${b.facility_code})`),
    row('수집 일시', b.collected),
    ...(b.seed != null ? [row('시드 / 난이도', `${b.seed} / ${b.tier ? '숙련' : '표준'}`)] : []),
    '',
    '## 맥락 정보 (Context)',
    '| 항목 | 값 |',
    '| --- | --- |',
    row('지형', c.terrain.kind === 'terrain' ? `${c.terrain.site} · 고도 ${c.terrain.elevation_m} m · 경사 ${c.terrain.slope_deg}° · 노면 ${c.terrain.surface} · 프레임 ${c.terrain.frame} @ [${c.terrain.at}]` : `${c.terrain.site} · ${c.terrain.floor || c.terrain.surface}`),
    row('디지털 트윈', c.terrain.twin || '—'),
    ...(c.terrain.analysis ? [row('트윈 분석', analysisLine(c.terrain.analysis))] : []),
    ...(c.terrain.mission_routes ? [row('임무 경로', routesLine(c.terrain.mission_routes))] : []),
    ...(c.energy ? [row('에너지', energyLine(c.energy))] : []),
    ...(c.localization ? [row('측위', localizationLine(c.localization))] : []),
    ...(c.twin_events ? [row('트윈 사건', twinEventsLine(c.twin_events))] : []),
    row('기상', `${c.weather.ko} (${c.weather.en})`),
    row('환경 커버리지', c.environment?.samples ? `최저 시정 ${c.environment.min_visibility_m ?? '—'} m · 저시정 ${c.environment.degraded_pct}% · 상황 ${c.environment.events.join(', ') || '없음'} · 변경 ${c.environment.changes}회` : '—'),
    ...(c.scenario ? [row('수집 시나리오', `${c.scenario.label || c.scenario.profileId} · ${c.scenario.id}`)] : []),
    ...(c.campaign ? [row('수집 배정', `${c.campaign.policyLabel} · ${c.campaign.reason} · ${String(c.campaign.profileId).toUpperCase()}`)] : []),
    ...(c.scenario_profiles?.length ? [row('수집 시나리오 범위', c.scenario_profiles.join(' · '))] : []),
    ...(c.coverage ? [row('임무 × 조건 충족도', `${c.coverage.evidence_units}/${c.coverage.target_units} (${c.coverage.score}%) · 임무 ${c.coverage.ready_tasks}/${c.coverage.total_tasks} · 칸당 ${c.coverage.target_per_cell}회`)] : []),
    ...(c.response?.incidents ? [row('상황 대응', `${c.response.incidents}건 · 인지 ${c.response.acknowledged} · 미인지 ${c.response.unacknowledged} · 중앙 ${c.response.median_ack_s ?? '—'}초 · 완수 ${c.response.resilient_completions}`)] : []),
    ...(c.incident_review?.incidents ? [row('상황 AAR', `${c.incident_review.reviewed}/${c.incident_review.incidents} 검토 · 대기 ${c.incident_review.pending} · 오탐 ${c.incident_review.false_positive} · 부적절 ${c.incident_review.unsafe}`)] : []),
    row('하중', `${c.load_kg} kg`),
    row('병사 피로도', `야전 ${c.fatigue.day}일차 · 세션 ${c.fatigue.session_min}분 · ${c.fatigue.episodes}회 수행 · ${c.fatigue.level}`),
    ...(c.augment ? [row('장면 증강', c.augment)] : []),
    ...(c.party ? [row('협동', JSON.stringify(c.party))] : []),
    '',
    '## 센서 제원',
    '| 항목 | 값 |',
    '| --- | --- |',
    row('수집 장비', s.platform),
    row('동기화 주파수', `${s.rate_hz} Hz · ${s.sync}`),
    row('채널', s.channels.join(' / ')),
    row('과업 요구 모듈', s.required_modules.join(' / ') || '없음'),
    row('기록 한계', s.limitations),
    row('Sim2Real', s.twin),
    '',
    '## 데이터 구조',
    '| 항목 | 값 |',
    '| --- | --- |',
    row('포맷', st.format),
    ...(st.episodes != null ? [row('에피소드', st.episodes)] : []),
    row('프레임', st.frames),
    row('이벤트', st.events ?? '—'),
    row('길이', `${st.duration_s ?? st.seconds} s @ ${st.hz} Hz`),
    row('액션 공간', st.action_space ?? 'unitree_g1 · 16-DoF'),
    row('라벨 구간', st.segments),
    row('자동 정제', st.clean ? (st.clean.kept_frac != null ? `${Math.round(st.clean.kept_frac * 100)}% 보존 · ${st.clean.spans} 구간 제외 (${st.clean.removed_s} s)` : `${st.clean.kept_pct}% 보존 (${st.clean.episodes}편)`) : '미실행'),
    ...(card.mission?.metrics ? [row('평가 지표', card.mission.metrics.join(' · ')), row('중단 기준', card.mission.stop.join(' · '))] : []),
    '',
    '## 성공 / 실패',
    '| 항목 | 값 |',
    '| --- | --- |',
    row('시행', o.runs),
    row('성공 (Expert)', o.success),
    row('실패 후 복구 (Recovery)', `${o.recovered} (${o.recoveryFrac}%)`),
    row('중단', o.aborted),
    row('제외 (QC X)', o.rejected),
    row('미끄러짐 / 낙하', o.slips),
    row('절차 오류 / 안전 위반', `${o.faults} / ${o.safety}`),
    row('QC 등급', `A ${o.grades.A} · B ${o.grades.B} · C ${o.grades.C} · X ${o.grades.X}`),
    ...(o.grade ? [row('이 시행', `${o.grade} ${o.score} · ${o.rank || ''}`)] : []),
    '',
    `_// 훈련 시뮬레이션 · UNCLASSIFIED · ${b.facility_code} //_`,
    '',
  ];
  return lines.join('\n');
}

/** Rows for a panel: [section, key, value]. */
export function cardRows(card) {
  const b = card.basic;
  const c = card.context;
  const s = card.sensors;
  const st = card.structure;
  const o = card.outcome;
  const terrain =
    c.terrain.kind === 'terrain'
      ? `${c.terrain.site} · ${c.terrain.elevation_m} m · ${c.terrain.slope_deg}° · ${c.terrain.surface}`
      : `${c.terrain.site} · ${c.terrain.floor || c.terrain.surface}`;
  return [
    ['기본 정보', '명칭', b.name],
    ['기본 정보', '분류', `${b.code} · ${b.class}`],
    ...(b.official_task_id ? [['기본 정보', '공식 과업', `${b.official_task_id} · ${b.mission_platform} · ${b.mission_function}`]] : []),
    ...(b.source_taxonomy ? [['기본 정보', '기준', `${b.source_taxonomy} · 실행 유사과업`]] : []),
    ...(b.official_task_ids?.length ? [['기본 정보', '공식 과업', b.official_task_ids.join(' · ')]] : []),
    ['기본 정보', '목적', b.purpose],
    ['기본 정보', '수집 부대', b.unit],
    ['기본 정보', '시설', `${b.facility} · ${b.facility_code}`],
    ['맥락 정보', '지형', terrain],
    ...(c.terrain.analysis ? [['맥락 정보', '트윈 분석', analysisLine(c.terrain.analysis)]] : []),
    ...(c.terrain.mission_routes ? [['맥락 정보', '임무 경로', routesLine(c.terrain.mission_routes)]] : []),
    ...(c.energy ? [['맥락 정보', '에너지', energyLine(c.energy)]] : []),
    ...(c.localization ? [['맥락 정보', '측위', localizationLine(c.localization)]] : []),
    ...(c.twin_events ? [['맥락 정보', '트윈 사건', twinEventsLine(c.twin_events)]] : []),
    ['맥락 정보', '기상', `${c.weather.ko} · ${c.weather.en}`],
    ['맥락 정보', '환경 범위', c.environment?.samples ? `최저 ${c.environment.min_visibility_m ?? '—'} m · 저시정 ${c.environment.degraded_pct}% · ${c.environment.events.join(', ') || '상황 없음'}` : '—'],
    ...(c.scenario ? [['맥락 정보', '시나리오', `${c.scenario.label || c.scenario.profileId} · ${c.scenario.id}`]] : []),
    ...(c.campaign ? [['맥락 정보', '수집 배정', `${c.campaign.policyLabel} · ${c.campaign.reason}`]] : []),
    ...(c.scenario_profiles?.length ? [['맥락 정보', '시나리오 범위', c.scenario_profiles.join(' · ')]] : []),
    ...(c.coverage ? [['맥락 정보', '임무 × 조건', `${c.coverage.evidence_units}/${c.coverage.target_units} · ${c.coverage.score}% · 칸당 ${c.coverage.target_per_cell}회 · 임무 ${c.coverage.ready_tasks}/${c.coverage.total_tasks}`]] : []),
    ...(c.response?.incidents ? [['맥락 정보', '상황 대응', `${c.response.incidents}건 · ACK ${c.response.acknowledged} · 미인지 ${c.response.unacknowledged} · 중앙 ${c.response.median_ack_s ?? '—'}초`]] : []),
    ...(c.incident_review?.incidents ? [['맥락 정보', '상황 AAR', `${c.incident_review.reviewed}/${c.incident_review.incidents} 검토 · 대기 ${c.incident_review.pending} · 오탐 ${c.incident_review.false_positive}`]] : []),
    ['맥락 정보', '하중', `${c.load_kg} kg`],
    ['맥락 정보', '피로도', `야전 ${c.fatigue.day}일차 · ${c.fatigue.session_min}분 · ${c.fatigue.level}`],
    ['센서 제원', '장비', s.platform],
    ['센서 제원', '주파수', `${s.rate_hz} Hz · 단일 루프 동기`],
    ['센서 제원', '실제 채널', s.channels.join(' · ')],
    ['센서 제원', '요구 모듈', s.required_modules.join(' · ') || '—'],
    ['데이터 구조', '포맷', 'JSONL → LeRobot v2'],
    ['데이터 구조', '규모', st.episodes != null ? `${st.episodes} ep · ${st.frames} f · ${st.seconds} s` : `${st.frames} f · ${st.duration_s} s`],
    ['데이터 구조', '라벨 · 정제', `${st.segments} seg · ${st.clean ? (st.clean.kept_frac != null ? `${Math.round(st.clean.kept_frac * 100)}% 보존` : `${st.clean.kept_pct}% 보존`) : '정제 미실행'}`],
    ...(card.mission?.metrics ? [['데이터 구조', '평가 · 중단', `${card.mission.metrics.join(' · ')} / ${card.mission.stop.join(' · ')}`]] : []),
    ['성공 / 실패', '시행', `${o.runs} · 성공 ${o.success} · 복구 ${o.recovered} · 중단 ${o.aborted} · 제외 ${o.rejected}`],
    ['성공 / 실패', '낙하 · 오류', `${o.slips} 낙하 · ${o.faults} 오류 · ${o.safety} 안전`],
    ['성공 / 실패', 'QC', `A ${o.grades.A} · B ${o.grades.B} · C ${o.grades.C} · X ${o.grades.X}`],
  ];
}

/** Save a card as a .md file beside the dataset. */
export function downloadCard(card, name = 'dataset-card') {
  const blob = new Blob([cardMarkdown(card)], { type: 'text/markdown' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}

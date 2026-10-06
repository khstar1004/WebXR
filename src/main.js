import * as THREE from 'three';
import { Engine } from './core/Engine.js';
import { DesktopControls, slopeFactor } from './core/DesktopControls.js';
import { tryMove, nearestWalkable, Smoother } from './core/Locomotion.js';
import { HandSystem } from './core/Hands.js';
import { InteractionWorld, Knob } from './core/Interactables.js';
import { Operator } from './core/Operator.js';
import { ReplayRobot } from './core/ReplayRobot.js';
import { ThirdPerson } from './core/ThirdPerson.js';
import { ActionLogger } from './data/ActionLogger.js';
import { Factory } from './world/Factory.js';
import { preloadModels } from './world/assets.js';
import { loadSurfaces, surfacesReady } from './world/pbr.js';
// On the handle for the screenshot smokes: a module imported from a test page
// is a second instance with an empty model registry, this one is the real one.
import * as props from './world/props.js';
import { Atmosphere } from './world/Atmosphere.js';
import { Site, PANGYO } from './world/Site.js';
import { TerrainSite, YANGPYEONG, drawWeather, conditionSnapshot } from './world/Terrain.js';
import { BRAND, applyBrand } from './config.js';
import { Comfort } from './core/Comfort.js';
import { Teleport } from './core/Teleport.js';
import { QuestProfile, detectHeadset } from './core/QuestProfile.js';
import { Clearance } from './world/Clearance.js';
import { Wayfinding } from './world/Wayfinding.js';
import { collectProtected, collectExposed, mergeStatics } from './world/mergeStatics.js';
import { applyMarkings } from './world/Markings.js';
import { loadEnvironment, chamferEdges, dressMaterials, tuneShadows, ContactShadows } from './world/Realism.js';
import { TaskEngine } from './tasks/TaskEngine.js';
import { TASKS as PANGYO_TASKS } from './tasks/index.js';
import { FIELD_TASKS } from './tasks/field/index.js';
import { CaptureViz } from './viz/CaptureViz.js';
import { SkeletonScope } from './viz/SkeletonScope.js';
import { DataWall } from './viz/DataWall.js';
import { Hud } from './ui/Hud.js';
import { WorldPanel } from './ui/WorldPanel.js';
import { Audio } from './ui/Audio.js';
import { SpatialUI } from './ui/xr/SpatialUI.js';
import { Keyboard3D } from './ui/xr/Keyboard3D.js';
import { WristMenu } from './ui/xr/WristMenu.js';
import { Toast3D } from './ui/xr/Toast3D.js';
import { StepCard } from './ui/xr/StepCard.js';
import { Party } from './net/Party.js';
import { Voice } from './net/Voice.js';
import { Multiplayer } from './net/Multiplayer.js';
import { Spectator } from './net/Spectator.js';
import { MonitorBridge } from './net/MonitorBridge.js';
import { CapturePanel } from './ui/xr/panels/CapturePanel.js';
import { AnnotatePanel } from './ui/xr/panels/AnnotatePanel.js';
import { DatasetPanel } from './ui/xr/panels/DatasetPanel.js';
import { CameraPanel } from './ui/xr/panels/CameraPanel.js';
import { SettingsPanel } from './ui/xr/panels/SettingsPanel.js';
import { CardPanel } from './ui/xr/panels/CardPanel.js';
import { QuestPanel } from './ui/xr/panels/QuestPanel.js';
import { ConditionsPanel } from './ui/xr/panels/ConditionsPanel.js';
import { CoveragePanel } from './ui/xr/panels/CoveragePanel.js';
import { IncidentReviewPanel } from './ui/xr/panels/IncidentReviewPanel.js';
import { AarPanel } from './ui/xr/panels/AarPanel.js';
import { InterventionPanel } from './ui/xr/panels/InterventionPanel.js';
import { AarReviewStore } from './data/AarReview.js';
import { QuestBoard } from './data/Quests.js';
import { buildEpisodeCard, buildSessionCard, downloadCard, sessionSettings } from './data/DatasetCard.js';
import { ScenarioDirector } from './data/ScenarioDirector.js';
import { CollectionCampaign } from './data/Campaign.js';
import { IncidentReviewStore } from './data/IncidentReview.js';
import { classOf, missionOf } from './data/Taxonomy.js';
import { Panel3D } from './ui/xr/Panel3D.js';
import { setHighContrast as paintHighContrast } from './ui/xr/ui2d.js';
import { MultiCam } from './viz/MultiCam.js';
import { SyntheticCapture } from './viz/SyntheticCapture.js';
import { ContactMonitor, CONTACT_KO, ACTION_KO, LOST_COMMS_POLICY } from './world/LostComms.js';
import { evaluateInterventionQueue, spanOfControlLoad, interventionEdges } from './world/Interventions.js';
import { ActorSystem, ACTOR_KINDS } from './world/Actors.js';
import { ProximityMonitor, LEVEL_KO } from './world/Proximity.js';
import { EnergyMeter, agedPackHealth } from './world/Energy.js';
import { LocalizationTracker, tractionDemand, SOURCE_KO } from './world/Localization.js';
import { CasualtyDrill, casualtyBanner } from './world/Casualty.js';
import { SafetyMonitor, zonesInFrame } from './world/Safety.js';
import { Profiler } from './core/Profiler.js';
import { createPerceptionFrame, stepPerception, observeActors, trackEdges, TRACK_STATE_CODES, STREAM_STATUS_CODES } from './viz/Perception.js';
import { createDetectionMemory, rememberDetections, beliefAt, recordAgeMs, summarizeDetectionMemory, MIN_MEMORY_BELIEF } from './viz/DetectionMemory.js';
import { lineOfSight, VISUAL_FOLIAGE_OPAQUE_M } from './world/FieldAnalysis.js';
import { ribbonGeometry } from './world/Wayfinding.js';
import { makeLabel } from './world/materials.js';
import { deriveChargingStations, energyFieldTo, ChargeController } from './world/Charging.js';
import { DemoTour } from './ui/DemoTour.js';
import { TwinLink } from './net/TwinLink.js';
import { AnnotationStore } from './data/Annotations.js';
import { TUNING, LAYOUT } from './config.js';

/* ================================================================== */
/* bootstrap                                                           */
/* ================================================================== */

/* ================================================================== */
/* which map                                                           */
/* ================================================================== */
//
// Two places to collect in: the captured office at Pangyo and the surveyed
// training area at Yangpyeong. The choice is the first thing on the boot
// card, before a byte of either site is fetched -- they are 12 and 9 MB, and
// nobody should download the one they are not going to stand in. `?site=`
// on the address skips the card, which is how the smokes and a kiosk pin it.

const SITE_IDS = ['pangyo', 'yangpyeong'];

/** @returns {Promise<'pangyo'|'yangpyeong'|'none'>} */
function chooseSite() {
  const q = new URLSearchParams(location.search).get('site');
  if (q === 'none' || SITE_IDS.includes(q)) return Promise.resolve(q);
  const el = document.getElementById('boot');
  const cards = document.querySelectorAll('.map-card');
  // A page without the chooser markup (a test harness, an embed) boots Pangyo.
  if (!el || !cards.length) return Promise.resolve('pangyo');
  el.classList.add('choosing');
  return new Promise((resolve) => {
    for (const btn of cards) {
      btn.addEventListener('click', () => {
        const id = btn.dataset.site;
        if (!SITE_IDS.includes(id)) return;
        // A refresh must come back to the same map; the card is not asked twice.
        setUrl((u) => u.searchParams.set('site', id));
        el.classList.remove('choosing');
        resolve(id);
      });
    }
  });
}

// The field card says what the sky will be doing before anyone commits to it.
{
  const w = drawWeather();
  const el = document.getElementById('mc-weather');
  if (el) el.textContent = `오늘 기상 · ${w.ko} (${w.en.toUpperCase()})`;
}
const siteId = await chooseSite();
applyBrand(siteId === 'yangpyeong' ? 'yangpyeong' : 'pangyo');
fillBrand();

const engine = new Engine(document.getElementById('app'));
// `?tone=agx|neutral|aces` to compare tone curves on the exhibition machine
// without a rebuild; AgX holds highlights on the pale desks better than ACES.
{
  const tone = new URLSearchParams(location.search).get('tone');
  const curves = { agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, aces: THREE.ACESFilmicToneMapping };
  if (tone && curves[tone]) engine.renderer.toneMapping = curves[tone];
}
const desktop = new DesktopControls(engine);
const hands = new HandSystem(engine, desktop);
const thirdPerson = new ThirdPerson(engine);

/* The boot card is static markup until this whole module finishes evaluating,
 * and the two top-level awaits below pull ~15 MB of GLB before that happens.
 * On a headset reaching the dev server over a relay that is minutes of a card
 * that still reads "WebXR 확인 중…", which is indistinguishable from a hang --
 * the first real report of this was someone waiting on exactly that screen.
 * So probe XR and narrate the download here, before anything blocks. The
 * button itself is still armed at the bottom of the file, where its click
 * handler exists; this only ever writes the line underneath it. */
const bootStatus = (() => {
  const el = document.getElementById('vr-status');
  let done = false;
  return {
    say(text) { if (el && !done) el.textContent = text; },
    // Once the real support check downstream has spoken, nothing here should
    // overwrite it -- that line is the one the operator acts on.
    seal() { done = true; },
  };
})();

let bootHasXR = false;
engine
  .supportsVR()
  .then((ok) => {
    bootHasXR = ok;
    bootStatus.say(ok ? '헤드셋 감지됨 · 에셋 받는 중…' : 'WebXR 헤드셋 없음 — 데스크톱으로 체험하세요');
  })
  .catch(() => {});

// Stick locomotion narrows the view; see core/Comfort.js for why.
const comfort = new Comfort(engine);
// The headset gets a cut-down profile: two eyes inside 13.9 ms is a different
// budget from one eye on a monitor. `detailRange` is read by the frame loop.
let detailRange = 5.6;
const questProfile = new QuestProfile(engine, (p) => {
  detailRange = p.detail;
  engine.renderer.shadowMap.needsUpdate = true;
});
// The governor's steps are worth a quiet word: an operator who sees the props
// thin out or the shadows go should know it was the frame budget, not a fault.
questProfile.onLevel = (level, label) => {
  hud.toast(level ? '화질 자동 조정' : '화질 복원', 'info', level ? label.toUpperCase() : 'FULL PROFILE');
  // The woods step down with it: fewer detailed trees, then no undergrowth.
  site?.setQuality?.(level);
};

// The figure you watch in third person: a real Unitree G1, driven by joint
// angle inside the manufacturer's own limits.
//
// Loaded *beside* the boot rather than in front of it. Awaiting it here is the
// obvious thing and it is wrong twice over: the hall does not need the robot to
// exist, and in a production build the await never settled -- the whole
// exhibit sat on a title card because one cosmetic mesh had not arrived. Every
// user of `operator` already handles it being null, so it simply appears when
// it appears.
let operator = null;
Operator.load(engine.rig)
  .then((op) => {
    operator = op;
    hands.operator = op;
    // One arm, two cameras. The glove keeps posing -- it is what the logger
    // samples and where every fingertip test reads from -- but the robot's own
    // arm is the one on screen, from either angle.
    hands.desktopModelVisible = false;
    op.setThirdPerson(thirdPerson.enabled);
    if (engine.mode === 'xr') op.setVisible(false);
  })
  .catch((e) => console.warn('[operator] g1.glb unavailable -- keeping the glove arm', e));

// The robot's joint angles go into the episode next to the hand skeleton; the
// logger picks the operator up off `hands` whenever the model finishes loading.
const logger = new ActionLogger(engine, hands);
const world = new InteractionWorld(engine, hands, logger);
const hud = new Hud();
// A field station is a station, not a bay, on the mission board.
hud.bayLabel = siteId === 'yangpyeong' ? 'STN' : 'BAY';
const audio = new Audio();
const panel = new WorldPanel(engine.scene);
// Every toast also goes out into the room; the copy only draws in a headset,
// where the DOM strip the HUD writes to is not composited at all.
const toast3d = new Toast3D(engine);
// The current step under the gaze, for the headset: see StepCard.js.
const stepCard = new StepCard(engine);
hud.onToast = (msg, kind, sub) => toast3d.push(msg, kind, sub);

/* ================================================================== */
/* site branding                                                       */
/* ================================================================== */

/** Stamp the chosen facility onto the boot card and the HUD plates. */
function fillBrand() {
  const set = (id, text) => {
    const n = document.getElementById(id);
    if (n) n.textContent = text;
  };
  const setHtml = (id, html) => {
    const n = document.getElementById(id);
    if (n) n.innerHTML = html;
  };
  document.title = BRAND.name;
  set('boot-tag-text', BRAND.en.replace(/ /g, ' '));
  set('boot-plate', BRAND.plate);
  setHtml('boot-h1', `${BRAND.h1[0]}<br><span>${BRAND.h1[1]}</span>`);
  setHtml('boot-sub', `${BRAND.sub}<br>${BRAND.tagline}`);
  set('bs-facility', BRAND.name);
  set('bs-site', BRAND.location);
  set('bs-line', BRAND.line);
  const labels = BRAND.site === 'yangpyeong' ? ['임무', '기록', '패키징'] : ['임무', '기록', '판독'];
  setHtml('boot-brief', BRAND.brief.map((l, i) => `<div class="bb-row"><b>${labels[i]}</b><span>${l}</span></div>`).join(''));
  set('boot-handling-plate', `${BRAND.short} · ${BRAND.code} / AR-07 · LEROBOT 30 HZ`);
  set('site-tag-name', BRAND.name);
  set('site-tag-en', `${BRAND.en} · ${BRAND.code}`);
  set('ml-board', `${BRAND.short} · MISSION BOARD`);
}

document.getElementById('boot-remap')?.addEventListener('click', () => {
  setUrl((u) => {
    u.searchParams.delete('site');
    u.searchParams.delete('code');
  });
  location.reload();
});
// Authored GLBs replace any procedural prop they are listed for; with no
// manifest present this resolves instantly and the hall builds itself.
bootStatus.say(bootHasXR ? '헤드셋 감지됨 · 프롭 에셋 받는 중…' : '프롭 에셋 받는 중…');
// The captured surfaces load beside the models: every `mat()` call during the
// build reads them, so they have to be in memory before the first bay stands.
// `?pbr=0` keeps the synthetic grain, for a headset that cannot afford three
// texture reads per map.
const PBR = new URLSearchParams(location.search).get('pbr') !== '0' && detectHeadset() !== 'quest2';
await Promise.all([preloadModels(), PBR ? loadSurfaces() : Promise.resolve(0)]);

// The environment is a captured location by default; ?site=none falls back to
// the procedural hangar, which is still useful for a headset-free kiosk.
const useSite = siteId !== 'none';
let site = null;
if (useSite) {
  try {
    const progress = (ev) => {
      // `lengthComputable` is false when the response is chunked without a
      // Content-Length, which is what a proxy in front of the dev server
      // tends to produce -- fall back to raw bytes so the number still moves.
      // The terrain site reports build stages rather than bytes.
      const mb = (ev.loaded / 1048576).toFixed(1);
      bootStatus.say(
        ev.lengthComputable && ev.total
          ? `${BRAND.name} 불러오는 중 ${Math.round((ev.loaded / ev.total) * 100)}%${ev.total > 100 ? ` · ${mb} MB` : ''}`
          : `${BRAND.name} 불러오는 중 · ${mb} MB`,
      );
    };
    site =
      siteId === 'yangpyeong'
        ? await TerrainSite.load(engine, YANGPYEONG, progress, {
            // `?veg=0`: the bare hillside, for a headless smoke or a weak GPU.
            vegetation: new URLSearchParams(location.search).get('veg') !== '0',
          })
        : await Site.load(engine, PANGYO, progress);
    site.clearZone();
  } catch (e) {
    console.warn('[site] failed to load, falling back to the procedural hall', e);
    site = null;
  }
}
/** The hillside, when the site is one: everything that reads a floor asks it instead. */
const terrain = site?.spec.kind === 'terrain' ? site : null;
const groundAt = (x, z) => (site?.groundY ? site.groundY(x, z) : site?.spec.floorY ?? 0);
if (terrain) {
  console.info(
    `[terrain] ${terrain.weather.en} · ${terrain.spec.walkStats.reachable} cells reachable · ` +
      `${terrain.spec.vegetation?.instances ?? 0} instances`,
  );
}
/** The eight tasks the chosen site stands: field stations, or the office bays. */
const TASKS = terrain ? FIELD_TASKS : PANGYO_TASKS;
// Resolve before the factory paints station signage; TaskEngine reuses the
// same object later for run metadata and evaluation criteria.
for (const spec of TASKS) spec.mission = missionOf(spec);

const factory = new Factory(engine.scene, TASKS, { site });
factory.colliders.forEach((c) => world.addCollider(c));

/**
 * Where the operator may stand, in both views.
 *
 * Set once from the site and read by the desktop controls and the VR stick
 * alike -- they disagreed for a long time, and only the desktop one was right.
 */
let walkTest = null;
const _walkHead = new THREE.Vector3();
let walkBounds = { x0: -LAYOUT.hallW / 2 + 0.9, x1: LAYOUT.hallW / 2 - 0.9,
                   z0: -LAYOUT.hallD / 2 + 0.9, z1: LAYOUT.hallD / 2 - 0.9 };

// Right stick forward: an arc and a disc, release to be there. Reads the same
// mask and rectangle the stick walk does, through closures so it sees them
// once the site has set them. The jump lands with a blink and a tap on the
// controller, which is what tells the hand the stick did something.
const teleport = new Teleport(engine, {
  walkable: (x, z) => (walkTest ? walkTest(x, z) : true),
  bounds: () => walkBounds,
  floorY: site ? site.spec.floorY ?? 0 : 0,
  floorAt: terrain ? groundAt : null,
  onJump: (hand) => {
    comfort.blink(0.22);
    if (hand) hands.pulse(hand, 0.5, 30);
  },
});

if (site) {
  const b = site.spec.bounds;
  desktop.setBounds(b);
  // What crouching opens up, solved from the building's own triangles.
  //
  // Used purely additively. The obvious move was to replace the baked mask with
  // this one, on the theory that per-mesh bounding boxes over-block; measured
  // against it, the rebuild opened 0 m2 and closed 44, so the baked mask is the
  // better answer for standing and keeps it. What the rebuild is good for is
  // the second height band: 22 m2 of low passage that a standing body cannot
  // use and a crouched one can.
  // Only a building has a second height band; a hillside has no headers.
  const clearance = terrain ? null : (() => {
    try {
      const t0 = performance.now();
      const c = Clearance.build(site.root, site.spec.nav, {
        x: site.spec.spawn[0],
        z: site.spec.spawn[1],
      });
      const st = c.stats();
      if (st.crouchM2 < st.standM2) {
        console.warn('[clearance] crouch band is not a superset -- ignoring it');
        return null;
      }
      console.info(
        `[clearance] ${st.triangles} triangles, ${(performance.now() - t0).toFixed(0)} ms; ` +
          `crouching adds passage the baked mask denies`,
      );
      return c;
    } catch (e) {
      console.warn('[clearance] rebuild failed, keeping the baked mask', e);
      return null;
    }
  })();

  walkBounds = { x0: b.x0 + 0.6, x1: b.x1 - 0.6, z0: b.z0 + 0.6, z1: b.z1 - 0.6 };
  walkTest = (x, z) => site.walkable(x, z);
  desktop.setWalkable((x, z) =>
    site.walkable(x, z) || (!!clearance && desktop.crouch > 0.55 && clearance.walkable(x, z, true)),
  );
  // The boom never ducks, so it uses the standing answer -- and the baked mask
  // rather than a raycast through the whole building every frame.
  thirdPerson.setWalkable((x, z) => site.walkable(x, z));
  if (terrain) {
    // The floor is a function here. Every mover keeps writing x and z; the
    // rig's y is settled from the ground under it -- by the desktop controls
    // on a monitor, by the frame loop in a headset -- and free objects fall
    // onto the same surface.
    desktop.setGround(groundAt);
    thirdPerson.setGround(groundAt);
    world.groundAt = groundAt;
  }
  engine.rig.position.set(site.spec.spawn[0], terrain ? groundAt(site.spec.spawn[0], site.spec.spawn[1]) : 0, site.spec.spawn[1]);
  desktop.yaw = site.spec.spawnYaw ?? 0;
  // Indoors there is no air to see through; outdoors there is 193 m of it
  // and then the horizon, so the haze the weather brought is what ends the
  // picture rather than the far plane.
  engine.scene.fog = terrain
    ? new THREE.Fog(terrain.lighting.fog.color, terrain.lighting.fog.near, terrain.lighting.fog.far)
    : null;
  // The sky dome is added below, once the atmosphere exists.
  engine.camera.far = terrain ? 520 : 120;
  engine.camera.updateProjectionMatrix();
  if (terrain) engine.renderer.toneMappingExposure = terrain.lighting.exposure;
}

// Wayfinding. Only on a real site: the procedural hall is one room and you can
// see every bay from the door.
const wayfinding = site
  ? new Wayfinding(engine.scene, {
      legs: site.spec.legs,
      stations: site.spec.stations,
      tasks: TASKS,
      floorY: site.spec.floorY,
      groundAt: terrain ? groundAt : null,
    })
  : null;

const atmosphere = new Atmosphere(engine);
let conditionsPanel = null;
// Office ceilings are 2.6 m; keep the motes under them so they read as dust in
// the room rather than as weather.
// Not on the hillside: motes drifting over a field read as weather, and the
// weather there is the site's own business (see Terrain.js).
if (!terrain) atmosphere.addDust(420, site ? 2.9 : 0);
// The office is open to the sky by design, so there has to be a sky. The
// field's sky is coloured by the weather it drew -- and on a clear or
// overcast day the captured sky below replaces the dome outright.
if (site) atmosphere.addSky(terrain ? terrain.lighting.sky : undefined);
let fieldFallbackEnvironment = null;
let capturedFieldEnvironment = null;
let capturedFieldSky = null;

/** Apply the field director's authoritative state to every visual consumer. */
function applyFieldConditions() {
  if (!terrain) return;
  const L = terrain.lighting;
  const w = terrain.weather;
  // The captured HDRI is a midday sky: past dusk or before the sun is well up
  // it would put noon behind a dawn, so the sun-coloured dome stands in.
  const capturedAllowed = !!capturedFieldSky && w.visibility >= 180 && w.dust < 0.2 && w.rainRate < 0.15 && w.preset !== 'night' && L.daySky !== false && w.precip !== 'snow' && w.precip !== 'sleet';

  engine.scene.fog ||= new THREE.Fog(L.fog.color, L.fog.near, L.fog.far);
  engine.scene.fog.color.set(L.fog.color);
  engine.scene.fog.near = L.fog.near;
  engine.scene.fog.far = L.fog.far;
  engine.renderer.toneMappingExposure = L.exposure;
  engine.scene.environmentIntensity = L.envIntensity;
  engine.scene.environment = capturedAllowed ? capturedFieldEnvironment : fieldFallbackEnvironment;
  engine.scene.background = capturedAllowed ? capturedFieldSky : null;
  engine.scene.backgroundIntensity = (w.preset === 'overcast' ? 0.62 : Math.max(0.25, w.light)) * (L.skyK ?? 1);
  engine.skyBackground = capturedAllowed ? capturedFieldSky : null;
  atmosphere.setSky(L.sky);
  if (atmosphere.sky) atmosphere.sky.visible = !capturedAllowed;

  if (factory.keyLight) {
    factory.keyLight.color.set(L.sun.color);
    factory.keyLight.intensity = L.sun.intensity;
    // The sun's bearing for this date and hour at 양평; followLight carries it.
    factory.lightOffset?.set(L.sun.dir[0], L.sun.dir[1], L.sun.dir[2]).multiplyScalar(12);
  }
  if (factory.hemisphereLight) {
    factory.hemisphereLight.color.set(L.hemi.sky);
    factory.hemisphereLight.groundColor.set(L.hemi.ground);
    factory.hemisphereLight.intensity = L.hemi.intensity;
  }
  if (factory.fillLight) {
    factory.fillLight.color.set(L.hemi.sky);
    factory.fillLight.intensity = 0.10 + 0.20 * w.light;
  }
  audio.style = w.rainRate > 0.08 ? 'rain' : 'field';
  conditionsPanel?.markDirty();
}
// A real interior already has bounced light; the probe only needs to supply
// specular, and too much of it flattens the office's own shading.
//
// Which probe matters more than how much of it. A procedurally generated room
// surrounds every material with the same flat white, and that single fact is
// most of what makes a WebGL scene read as computer graphics -- so the default
// is a captured warehouse, with the procedural room kept as the fallback for
// when the HDRI has not been fetched (`npm run assets:hdri`).
const REAL = new URLSearchParams(location.search).get('real') !== '0';
if (terrain) {
  // Reflections see the same weather as the sky, including with ?real=0.
  const skyScene = new THREE.Scene();
  skyScene.add(atmosphere.sky.clone());
  const pmrem = new THREE.PMREMGenerator(engine.renderer);
  fieldFallbackEnvironment = pmrem.fromScene(skyScene, 0.04, 0.1, engine.camera.far).texture;
  engine.scene.environment = fieldFallbackEnvironment;
  engine.scene.environmentIntensity = terrain.lighting.envIntensity;
  pmrem.dispose();
  // On a clear or overcast day the captured sky replaces both: it is the
  // picture behind the hills (clouds, a sun, a real horizon) and the probe
  // every jerrycan reflects. Rain and fog keep the dome, which the weather
  // colours. The dome-lit probe above stays as the `?real=0` answer and the
  // fallback if the HDRI has not been fetched.
  if (REAL) {
    loadEnvironment(engine, '/hdri/sky_1k.hdr', terrain.lighting.envIntensity, {
      background: true,
      backgroundIntensity: terrain.weather.preset === 'overcast' ? 0.62 : 1,
      rotation: Math.PI * 1.15,
    })
      .then((env) => {
        capturedFieldEnvironment = env;
        capturedFieldSky = engine.skyBackground;
        applyFieldConditions();
      })
      .catch((e) => console.warn('[realism] no sky HDRI -- keeping the dome', e));
  }
  applyFieldConditions();
} else if (REAL) {
  loadEnvironment(engine, '/hdri/warehouse_1k.hdr', site ? 0.62 : 0.3).catch((e) => {
    console.warn('[realism] no HDRI probe -- falling back to the room probe', e);
    atmosphere.addEnvironment(site ? 0.34 : 0.10);
  });
} else {
  atmosphere.addEnvironment(site ? 0.34 : 0.10);
}

// Capture visualisation: sample markers follow the hands live, and the two
// wall screens report what the session has collected so far. Both exist in the
// world rather than the DOM, because in VR the DOM is not there.
const capture = new CaptureViz(engine.scene, logger);
capture.setCamera(engine.viewCamera);
engine.on('viewchange', (cam) => capture.setCamera(cam));
const dataWall = new DataWall(engine.scene, TASKS);
// What the recording actually contains, drawn from the recording itself.
const scope = new SkeletonScope(engine, logger);

// Screens go where the operator will actually be. In the hangar that is the
// far walls; inside a real location it is back-to-back above the hub, because
// the office has no wall the whole floor can see.
if (site) {
  const [bx, by, bz, bry] = site.spec.board;
  dataWall.addScreen([bx, by, bz], bry, 3.4, 1.42);
} else {
  dataWall.addScreen([0, 3.4, LAYOUT.hallD / 2 - 0.24], Math.PI);
  dataWall.addScreen([0, 4.9, -LAYOUT.hallD / 2 + 0.24], 0);
}

// The boom should stop at walls and benches, not sail through them. Colliders
// are already the set of "solid things the world raycasts against", so reuse
// them rather than maintaining a second list that can drift.
thirdPerson.setBlockers([...factory.colliders, site?.root].filter(Boolean));

// The humanoid that plays your work back: a second G1, waist-up on a column
// in the lobby, that runs the joint angles of any recorded episode. It faces
// the spawn, so it is the first thing a visitor meets and the thing they come
// back to after a bay. Loaded beside the boot for the same reason the operator
// is: the hall does not need it to exist.
let replay = null;
{
  const spot = site?.spec.replay || { x: 4.3, z: -3.6 };
  const [sx, sz] = site ? site.spec.spawn : [LAYOUT.spawn[0], LAYOUT.spawn[2]];
  ReplayRobot.load(
    engine.scene,
    { x: spot.x, y: terrain ? groundAt(spot.x, spot.z) : site ? site.spec.floorY ?? 0 : 0, z: spot.z, yaw: Math.atan2(-(sx - spot.x), -(sz - spot.z)) },
    { world },
  )
    .then((r) => {
      replay = r;
      r.setIdle(logger.archive.length);
      // A physical button on its console, like START on a bay: walk up, press.
      // This one performs in place -- the visitor is standing here, not at the
      // bay -- with the props brought into the robot's frame as ghosts.
      world.addButton(r.button, {
        label: 'replay_humanoid',
        radius: 0.09,
        travel: 0.014,
        onPress: () => replayEpisode(null, null, true),
      });
    })
    .catch((e) => console.warn('[replay] g1.glb unavailable -- no replay humanoid', e));
}

/**
 * Play an episode back on the humanoid.
 *
 * By default the robot walks (well, appears) at the spot the episode was
 * recorded from and performs it at that bench, with the props it touched
 * shown as ghosts exactly where they were. `inPlace` keeps it on its lobby
 * column instead and brings the props to it. Pressing while it is running
 * stops it.
 *
 * @param {string|null} id a specific episode, else the latest
 * @param {object|null} station restrict "latest" to runs recorded at this bay
 * @param {boolean} inPlace perform on the lobby column
 * @param {boolean} follow let the annotation bench's playhead drive it
 */
function replayEpisode(id = null, station = null, inPlace = false, follow = false) {
  if (!replay) {
    hud.toast('재현 로봇이 아직 준비되지 않았습니다', 'warn', 'HUMANOID REPLAY · LOADING');
    return true;
  }
  if (replay.busy && !id) {
    replay.stop();
    hud.toast('재현 중지', 'info', 'HUMANOID REPLAY · STOPPED');
    return true;
  }
  let ep;
  if (id) ep = logger.archive.find((e) => e.id === id);
  else if (station) ep = logger.archive.filter((e) => e.task === station.spec.id).at(-1);
  else ep = logger.archive.at(-1);
  if (!ep) {
    hud.toast(
      station ? '이 베이에서 기록된 시행이 없습니다' : '재현할 기록이 없습니다',
      'warn',
      station ? `${station.spec.title} · START로 한 번 수행하십시오` : '임무를 하나 완료하십시오',
    );
    return true;
  }
  if (!replay.play(ep, { inPlace, follow })) {
    hud.toast('이 기록에는 로봇 관절 데이터가 없습니다', 'warn', 'NO ROBOT DOF IN EPISODE');
    return true;
  }
  hud.toast(
    inPlace ? '휴머노이드 재현 시작' : '휴머노이드가 작업 위치에 섭니다',
    'info',
    inPlace
      ? `${ep.title} · ${ep.frames.length} FRAMES · ${ep.duration.toFixed(1)}s`
      : `${ep.title} · ${ep.duration.toFixed(1)}s · 한 걸음 물러서세요`,
  );
  return true;
}

const tasks = new TaskEngine({ world, logger, factory, hud, audio, site });

// Station props are built into rotated groups, so their world matrices have to
// be current before any grabbable is re-parented into world space.
engine.scene.updateMatrixWorld(true);
TASKS.forEach((spec, i) => tasks.register(spec, factory.stations[i]));
const scenarioDirector = new ScenarioDirector({ terrain, logger });
const campaign = new CollectionCampaign({ logger, specs: TASKS, scenarioDirector, siteId });
tasks.prepareScenario = (entry) => scenarioDirector.prepare(entry);
tasks.beforeTaskStop = (outcome) => scenarioDirector.finish(outcome, tasks.time);
// Nomenclature on the issued kit, before the merge folds the crates together.
console.info(`[markings] ${applyMarkings(engine.scene)} stencils`);
engine.scene.updateMatrixWorld(true);

// Round the machined edges before anything is merged: after the merge every
// box is an anonymous BufferGeometry and the parameters needed to rebuild it
// with a chamfer are gone. Untextured boxes only -- see `chamferEdges`.
if (REAL) {
  // Awaited on purpose: the merge is the very next statement, and a chamfer
  // that lands after it finds nothing but anonymous BufferGeometry.
  try {
    console.info(`[realism] chamfered ${await chamferEdges(engine.scene)} edges`);
  } catch (e) {
    console.warn('[realism] chamfer skipped', e);
  }
}

// Compact each bay's scenery into one mesh per material. This runs after every
// task has built and registered its interactables, so `collectProtected` can
// see exactly what must be left alone.
{
  const exposed = collectExposed(engine.scene);
  const stationBits = factory.stations.flatMap((s) => [s.lamp, s.halo, s.startBtn, s.replayBtn]);
  const keep = collectProtected(world, [...exposed, ...stationBits, panel.frame]);
  let before = 0;
  let after = 0;
  // Two passes with a boundary between them. A bay's task props are merged
  // among themselves so distance culling can still drop them as a unit, and the
  // booth shell -- desk, shelf, stool, lamp, sign, pedestal -- is merged across
  // all eight bays at once, because a single stool cannot merge with anything
  // inside its own bay but eight identical stools merge beautifully.
  // Two passes per bay, with a boundary between them.
  //
  // The task's equipment merges among itself so the distance culling below can
  // still drop it as a unit; the booth shell merges separately. Both stay
  // *inside* the bay: merging the eight shells together would give one mesh
  // whose bounding sphere spans the building, and it would then be drawn every
  // frame from anywhere on the floor. With the bays 5-14 m apart, per-bay
  // merging is what lets the frustum throw away the seven you are not at.
  const detailRoots = new Set(factory.stations.map((s) => s.root));
  for (const st of factory.stations) {
    const d = mergeStatics(st.root, keep);
    const shell = mergeStatics(st.group, keep, detailRoots);
    before += d.before + shell.before;
    after += d.after + shell.after;
  }
  console.info(`[merge] static meshes ${before} -> ${after}`);
}

// What each bay drops when you walk away from it.
//
// Not the whole bay: the merge above has already collapsed every inert fixture
// -- bench legs, racks, stands, bin bodies -- into a couple of `merged_static`
// meshes, and those are exactly the parts that have to stay, or the booth reads
// as a signpost standing in an empty room. What goes is the equipment: the
// small, numerous, individually-drawn pieces, plus the grabbables, which live
// on the scene root so that carrying one across the room works.
{
  const _p = new THREE.Vector3();
  for (const st of factory.stations) {
    st.detail = [];
    st.cull = st.root.children.filter((c) => c.name !== 'merged_static');
  }
  for (const g of world.grabbables) {
    let best = null;
    let bestD = Infinity;
    const p = g.homePos || g.object.getWorldPosition(_p);
    for (const st of factory.stations) {
      const d = st.position.distanceTo(p);
      if (d < bestD) { bestD = d; best = st; }
    }
    if (best && bestD < 4) best.detail.push(g);
  }
}

/* ================================================================== */
/* realism pass                                                        */
/* ================================================================== */
//
// Everything below runs on the finished world, so no prop builder has to know
// it exists and `?real=0` puts the scene back exactly as it was.

let contactShadows = null;
if (REAL) {
  // Eight identical stools with identical roughness is a spreadsheet, not a
  // room; and grime collects at the bottom of everything that stands in a
  // workshop.
  const dressed = dressMaterials(engine.scene, { grime: site ? 0.20 : 0.26 });
  const lights = tuneShadows(engine.scene);

  // What the shadow map cannot resolve: the last centimetre of contact. This
  // is the cue the eye uses to decide whether a crate is on the floor or
  // hovering a hand's width above it.
  contactShadows = new ContactShadows(engine.scene, 200);
  for (const g of world.grabbables) contactShadows.add(g.object);
  for (const st of factory.stations) {
    for (const c of st.root.children) contactShadows.add(c, { minSize: 0.22 });
  }
  console.info(`[realism] ${dressed} materials dressed, ${lights} lights tuned, ` +
    `${contactShadows.entries.length} contact shadows`);

  // Screen-space ambient occlusion on the monitor. Never in the headset (see
  // Engine.enablePostFX); `?ao=0` turns it off on a weak desktop GPU.
  if (new URLSearchParams(location.search).get('ao') !== '0') {
    // Not on the hillside by default: outdoors the contact darkening AO buys
    // is worth less than the full-resolution pass it costs, and a laptop GPU
    // already carrying the woods needs the frame more. `?ao=1` forces it.
    const wantAo = terrain ? new URLSearchParams(location.search).get('ao') === '1' : true;
    if (wantAo) engine.enablePostFX({ ao: true }).catch((e) => console.warn('[realism] post-processing unavailable', e));
  }
}

// Every bay gets a physical START button on its pedestal -- and a REPLAY
// button under it that brings the humanoid to this bay's work point to
// perform the last run recorded here, at the bench it was recorded at.
factory.stations.forEach((st) => {
  world.addButton(st.startBtn, {
    label: 'start_' + st.id,
    radius: 0.09,
    travel: 0.014,
    onPress: () => {
      if (tasks.active) return;
      hud.hideResult();
      tasks.start(st);
    },
  });
  world.addButton(st.replayBtn, {
    label: 'replay_' + st.id,
    radius: 0.06,
    travel: 0.01,
    axis: new THREE.Vector3(0, 0, -1),
    onPress: () => replayEpisode(null, st),
  });
});

hud.buildList(TASKS, tasks.records, (spec) => {
  const st = factory.stations.find((s) => s.spec.id === spec.id);
  hud.toggleList(false);
  goToStation(st);
});

/* ================================================================== */
/* spatial console                                                     */
/* ================================================================== */
//
// Everything an operator needs to run a collection session lives in windows
// floating in the room rather than in the DOM overlay, because in a headset
// the DOM overlay does not exist. The same windows serve desktop visitors, so
// there is exactly one console to maintain and it looks identical in both.

const annotations = new AnnotationStore();
const incidentReviews = new IncidentReviewStore();
// The session's after-action review (the twin's aar-review): clips a person judges.
const aarReviews = new AarReviewStore({ siteId });
logger.annotate = (id) => annotations.metaFor(id);
logger.incidentReviewFor = (id) => incidentReviews.exportEpisode(id);
logger.incidentReviewSummary = (episodes) => incidentReviews.summary(episodes);

/* ---- the card and the board ---------------------------------------- */
//
// Every episode is packaged as a 전술 행동 데이터셋 카드 as it is filed --
// terrain, weather, load, fatigue, sensors, outcome -- and offered to the
// bounties this squad has accepted. The card is what the Pangyo centre
// reads; the board is why the squad is out here.
const session = sessionSettings(new URLSearchParams(location.search));
const quests = new QuestBoard(siteId === 'none' ? 'pangyo' : siteId);
const specOf = (taskId) => TASKS.find((t) => t.id === taskId) || null;
const cardContext = () => ({
  site,
  siteId,
  weather: terrain?.weather || null,
  engine,
  hands,
  logger,
  annotations,
  incidentReviews,
  campaign,
  session,
  specOf,
  stationOf: (taskId) => {
    const st = factory.stations.find((s) => s.spec.id === taskId);
    return st ? { x: st.position.x, z: st.position.z } : null;
  },
  specs: TASKS,
});
logger.cardFor = (ep) => buildEpisodeCard(ep, cardContext());
logger.sessionCard = () => buildSessionCard(cardContext());
// ...and on the hillside, the ground under every frame.
if (terrain) logger.terrainAt = (x, z) => terrain.terrainAt(x, z);
if (terrain?.analysis) logger.fieldAt = (x, z) => terrain.fieldAt(x, z);
// ...and what walking it cost: the operator's body track charged to the
// humanoid's pack by the twin's energy model (`world/Energy.js`).
const energy = terrain?.analysis ? new EnergyMeter('HUMANOID') : null;
if (energy) logger.energyAt = () => energy.codes();
// ...and how well it knows where it is (`world/Localization.js`, the twin's
// filter): odometry over the same metres the meter charged, slip from the
// traction the ground asks for, a fix at 1 Hz from the field's own GNSS.
// `?rtk=1` gives the field a correction source.
if (terrain?.analysis) terrain.rtk = new URLSearchParams(location.search).get('rtk') === '1';
const localization = energy ? new LocalizationTracker('HUMANOID') : null;
let localizationClockMs = 0;
let localizationGrade = null;
let localizationJump = 0;
if (localization) logger.localizationAt = () => localization.codes();
function updateEnergy(dt) {
  if (!energy) return;
  const h = engine.headPosition(new THREE.Vector3());
  const before = energy.distanceM;
  energy.step(dt, h.x, h.z, (x, z) => terrain.groundY(x, z), (x, z) => terrain.surfaceAt(x, z));
  localizationClockMs += dt * 1000;
  const slip = tractionDemand('HUMANOID', Math.tan(terrain.slopeAt(h.x, h.z)), terrain.surfaceAt(h.x, h.z));
  const s = localization.step(localizationClockMs, energy.distanceM - before, slip, () => terrain.gnssAt(h.x, h.z)?.sigma_h_m ?? null);
  // The first fix after a dead-reckoned stretch: how far the estimate had been off.
  if (s.poseJumpM > 0 && s.poseJumpM !== localizationJump) logger.event('pose_jump', { jump_m: Math.round(s.poseJumpM * 100) / 100, sigma_m: Math.round(s.sigmaM * 100) / 100 });
  localizationJump = s.poseJumpM;
  if (s.grade !== localizationGrade) {
    if (localizationGrade !== null) logger.event('localization', { grade: s.grade, from: localizationGrade, source: s.source, ko: SOURCE_KO[s.source], sigma_m: Math.round(s.sigmaM * 100) / 100, margin_m: s.marginM, rtk: terrain.rtk });
    localizationGrade = s.grade;
  }
}

/*
 * Lost comms for the operator's robot (the twin's lost-comms.ts): fed the
 * effective relay link at the head every frame on the field's own clock,
 * armed when an episode starts, and recorded on every frame as whether the
 * command could have been delivered at all.
 */
const contact = terrain?.analysis ? new ContactMonitor() : null;
// The field's moving actors (patrol quadruped, utility vehicle, soldiers);
// `?actors=0` leaves the training area empty.
const actors = terrain?.analysis && new URLSearchParams(location.search).get('actors') !== '0' ? new ActorSystem(terrain) : null;
if (actors) {
  engine.scene.add(actors.root);
  logger.actorsAt = () => actors.snapshot();
}
// How close the operator's robot came to every moving actor, and how soon
// it would have touched one (`Proximity.js`): recorded per frame, rising
// levels as events and on the HUD.
const proximity = actors ? new ProximityMonitor() : null;
let proximityClock = 0;
if (proximity) logger.proximityAt = () => proximity.codes((k) => ACTOR_KINDS[k]?.code ?? -1);
function updateProximity(dt) {
  if (!proximity) return;
  proximityClock += dt;
  const h = engine.headPosition(new THREE.Vector3());
  for (const ev of proximity.step(proximityClock, { x: h.x, z: h.z }, actors.actors)) {
    logger.event('proximity', ev);
    if (ev.kind === 'RISE' && ev.level >= 2) {
      hud.toast(`근접 ${LEVEL_KO[ev.level]} · ${ACTOR_KINDS[ev.actor_kind]?.ko ?? ev.actor}`, ev.level >= 3 ? 'warn' : 'info', `${ev.name} · ${ev.clearance_m} M${ev.ttc_s != null ? ` · TTC ${ev.ttc_s} S` : ''}`);
    }
  }
}
/*
 * KASROS casualty drill (`world/Casualty.js`, the twin's casualty-response):
 * one of the soldiers goes down, the console picks the robot that carries the
 * medical kit -- the patrol quadruped first, the operator's humanoid next --
 * the operator authorises, the twin's route server lays the way, and arrival
 * is measured. The patrol robot keeps its own battery for the 25 % rule.
 */
// `?patrolCycles=` gives the patrol robot a pack that has already been through
// that many full equivalents (the twin's Wang et al. fade): it holds less.
const patrolMeter = actors?.get('PATROL-Q1')
  ? new EnergyMeter('QUADRUPED', {
    socPct: Math.min(100, Math.max(1, Number(new URLSearchParams(location.search).get('patrolSoc')) || 100)),
    health: agedPackHealth('QUADRUPED', Math.max(0, Number(new URLSearchParams(location.search).get('patrolCycles')) || 0)),
  })
  : null;
let casualtyClockMs = 0;
const casualty = actors && terrain?.analysis
  ? new CasualtyDrill({
    people: () => actors.actors.filter((a) => a.kind === 'person' && !a.down).map((a) => ({ id: a.id, name: `병력 ${a.id}`, x: a.x, z: a.z })),
    responders: () => {
      const out = [];
      const q = actors.get('PATROL-Q1');
      if (q && !q.down) out.push({ id: q.id, name: '순찰 사족로봇 PATROL-Q1', kind: 'QUADRUPED', battery: patrolMeter.socPct, ready: !patrolCharge?.engaged, position: { x: q.x, z: q.z } });
      if (energy) {
        const h = engine.headPosition(new THREE.Vector3());
        out.push({ id: 'OPERATOR', name: '조작자 휴머노이드', kind: 'HUMANOID', battery: energy.socPct, ready: true, position: { x: h.x, z: h.z } });
      }
      return out;
    },
    plan: (kind, from, to) => terrain.missionRoute(kind, from, to)?.path ?? null,
    send: (r, path, ev) => {
      if (r.id !== 'OPERATOR') actors.dispatch(r.id, path, ev.site.personId);
      else hud.toast(`${ev.site.name}에게 ${ev.payload.name} 수송`, 'warn', `조작자가 대응 자산 · ${Math.round(path.length > 1 ? path.reduce((d, p, i) => (i ? d + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0), 0) : 0)} M`);
    },
    down: (id) => actors.down(id),
    release: (personId, responderId) => {
      actors.release(personId);
      if (responderId && responderId !== 'OPERATOR') actors.release(responderId);
    },
  })
  : null;
if (casualty) logger.casualtyAt = () => casualty.codes();
/*
 * The patrol robot's charging (`world/Charging.js`, the twin's charging
 * network): it goes to the station that gets it back soonest once the charge
 * left over that trip falls to the reserve, charges on the acceptance curve,
 * and returns to its round; standing on a pad anyway is a top-up. While it is
 * tied up with a charge it is not offered for a casualty. `?patrolSoc=` sets
 * its starting charge.
 */
const chargingStations = terrain?.analysis ? deriveChargingStations(terrain.analysis.places, terrain.mask) : [];
if (terrain) terrain.chargingStations = chargingStations;
let chargeFields = null;
const chargeFieldsNow = () => {
  const key = terrain.mobilityKey;
  if (chargeFields?.key !== key) {
    const g = terrain.routeGraph('QUADRUPED');
    chargeFields = { key, list: chargingStations.map((s) => energyFieldTo(g, terrain.field, s, (x, z) => terrain.surfaceAt(x, z))).filter(Boolean) };
  }
  return chargeFields.list;
};
const patrolCharge = patrolMeter && chargingStations.length
  ? new ChargeController({
    kind: 'QUADRUPED',
    fields: chargeFieldsNow,
    soc: () => patrolMeter.socPct,
    addSoc: (pct) => (patrolMeter.socPct = Math.min(100, patrolMeter.socPct + pct)),
    health: () => patrolMeter.health,
    setHealth: (h) => (patrolMeter.health = h),
    position: () => {
      const q = actors.get('PATROL-Q1');
      return { x: q.x, z: q.z };
    },
    go: (path) => actors.dispatch('PATROL-Q1', path, null),
    home: () => {
      const q = actors.get('PATROL-Q1');
      const h = q.home ? q.home.track.at(q.home.s) : null;
      const back = h && terrain.missionRoute('QUADRUPED', { x: q.x, z: q.z }, { x: h.x, z: h.z })?.path;
      if (back) actors.dispatch('PATROL-Q1', [[q.x, q.z], ...back.slice(1, -1), [h.x, h.z]], null);
      else actors.release('PATROL-Q1');
    },
    arrived: () => !!actors.get('PATROL-Q1').mission?.arrived || !actors.get('PATROL-Q1').mission,
    busy: () => casualty?.event?.responderId === 'PATROL-Q1',
    ambientC: () => terrain.weather?.temperatureC ?? 20,
    onEvent: (e) => {
      logger.event('charge', { unit: 'PATROL-Q1', ...e });
      if (e.kind === 'RETURNED') actors.release('PATROL-Q1');
      if (e.kind === 'OPENED') hud.toast(`순찰 사족로봇 충전 · ${e.name}`, 'info', `잔량 ${e.soc}% · 복귀 비용 ${e.trip_pct}%p · ${e.trigger === 'RESERVE' ? '복귀 한계' : e.trigger}`);
      if (e.kind === 'COMPLETED') hud.toast('순찰 사족로봇 충전 완료', 'ok', `${e.soc}% · ${e.delivered_kwh} kWh · ${e.minutes}분 · 팩 수명 −${e.session_fade_pct}%p (잔존 ${e.health_pct}%)`);
    },
  })
  : null;
if (patrolCharge) logger.chargeAt = () => patrolCharge.codes();
/** The twin's marker over the person: two words, one of them an alarm. */
let casualtyMarker = null;
function casualtyMark(ev) {
  if (casualtyMarker) {
    terrain.billboards?.delete(casualtyMarker);
    casualtyMarker.parent?.remove(casualtyMarker);
    casualtyMarker.material?.map?.dispose?.();
    casualtyMarker.geometry?.dispose?.();
    casualtyMarker = null;
  }
  if (!ev) return;
  const done = ev.state === 'ONSCENE';
  casualtyMarker = makeLabel(done ? '환자 인계 완료' : '환자 발생!', {
    width: 2.4, height: 0.62, color: '#ffffff', bg: done ? 'rgba(20,110,70,0.9)' : 'rgba(170,30,40,0.92)',
    sub: `${ev.id} · ${ev.triage} · ${ev.responderName ?? '대응 자산 없음'}`, subColor: '#f3d7d7', px: 200,
  });
  const { x, z } = ev.site.position;
  casualtyMarker.position.set(x, terrain.groundY(x, z) + 2.3, z);
  casualtyMarker.userData.billboard = true;
  engine.scene.add(casualtyMarker);
  (terrain.billboards ??= new Set()).add(casualtyMarker);
}
function casualtyRecord(kind, ev) {
  casualtyMark(ev);
  const b = casualtyBanner(ev);
  logger.event('casualty', {
    kind,
    id: ev.id,
    state: ev.state,
    person: ev.site.personId,
    at: [Math.round(ev.site.position.x * 10) / 10, Math.round(ev.site.position.z * 10) / 10],
    triage: ev.triage,
    responder: ev.responderId ?? null,
    responder_kind: ev.responderKind ?? null,
    remaining_m: ev.remainingM ?? null,
    route_m: casualty.route ? Math.round(casualty.route.lengthM * 10) / 10 : null,
    refused_by: ev.refusedBy ?? [],
    standoff_m: ev.standoffM ?? null,
  });
  hud.toast(b.headline, ev.state === 'ONSCENE' ? 'ok' : 'warn', b.action);
}
/** The panel's one button: report, then authorise, then (once handed over) stand down. */
function casualtyAction() {
  if (!casualty) return false;
  const ev = casualty.event;
  if (!ev) {
    const opened = casualty.report(casualtyClockMs);
    if (opened) casualtyRecord('report', opened);
    return !!opened;
  }
  if (ev.state === 'ASSIGNED') {
    const sent = casualty.authorise(casualtyClockMs);
    casualtyRecord(sent ? 'dispatch' : 'no_route', casualty.event);
    return true;
  }
  const done = casualty.clear();
  casualtyMark(null);
  if (done) logger.event('casualty', { kind: 'clear', id: done.id, state: done.state });
  return !!done;
}
function updateCasualty(dt) {
  if (!casualty) return;
  casualtyClockMs += dt * 1000;
  const q = actors.get('PATROL-Q1');
  if (patrolMeter && q) {
    patrolMeter.temperatureC = patrolCharge?.packTempC ?? terrain.weather?.temperatureC ?? 25;
    patrolMeter.step(dt, q.x, q.z, (x, z) => terrain.groundY(x, z), (x, z) => terrain.surfaceAt(x, z));
  }
  patrolCharge?.step(dt);
  const changed = casualty.step(casualtyClockMs);
  if (changed) casualtyRecord('arrive', changed);
}
/*
 * The safety envelope (`world/Safety.js`, the twin's safety-envelope): the
 * training area's authored keep-out zones painted on the ground, the
 * conditions true at the operator's robot each frame, logged as edges, and a
 * latched emergency stop the panel engages and releases. Nothing here stops
 * the operator's own legs -- the posture is recorded and shown, not enforced.
 */
const safety = terrain?.analysis ? new SafetyMonitor(zonesInFrame(terrain.field.bounds)) : null;
if (safety) {
  logger.safetyAt = () => safety.codes();
  const g = new THREE.Group();
  g.name = 'keepout_zones';
  const COL = { NO_GO: 0xff4d5e, CAUTION: 0xffb547, GEOFENCE: 0x4cc3ff };
  for (const z of safety.zones.filter((q) => q.active)) {
    const ring = [];
    for (let i = 0; i <= 96; i++) ring.push([z.x + Math.cos((i / 96) * Math.PI * 2) * z.r, z.z + Math.sin((i / 96) * Math.PI * 2) * z.r]);
    const strip = new THREE.Mesh(
      ribbonGeometry(ring, z.kind === 'GEOFENCE' ? 0.5 : 0.8, 0, (x, zz) => terrain.groundY(x, zz) + 0.2),
      new THREE.MeshBasicMaterial({ color: COL[z.kind], transparent: true, opacity: z.kind === 'GEOFENCE' ? 0.45 : 0.7, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }),
    );
    strip.userData.zone = z.id;
    g.add(strip);
    if (z.kind === 'GEOFENCE') continue;
    const lbl = makeLabel(`⚠ ${z.korean}`, { width: 3.6, height: 0.9, color: '#ffffff', sub: `${z.label} · ${z.kind === 'NO_GO' ? '접근금지' : '주의'} · 반경 ${Math.round(z.r)} m`, bg: z.kind === 'NO_GO' ? 'rgba(160,25,35,0.9)' : 'rgba(150,95,10,0.9)', px: 180 });
    lbl.position.set(z.x, terrain.groundY(z.x, z.z) + 3.2, z.z);
    lbl.userData.billboard = true;
    lbl.userData.zone = z.id;
    g.add(lbl);
    (terrain.billboards ??= new Set()).add(lbl);
  }
  engine.scene.add(g);
}
function updateSafety() {
  if (!safety) return;
  const h = engine.headPosition(new THREE.Vector3());
  const px = proximity?.nearest;
  const link = terrain.ewAt(h.x, h.z)?.effective ?? terrain.analysis.linkToRelay(h.x, h.z)?.quality ?? 100;
  const d = safety.step({ x: h.x, z: h.z, speedMps: energy?._v ?? 0, obstacleDistanceM: px ? px.clearance : Infinity, obstacleSource: px ? ACTOR_KINDS[px.kind]?.ko ?? px.kind : '', linkQuality: link });
  for (const c of d.raised) {
    logger.event('safety', { edge: 'RAISED', code: c.code, severity: c.severity, ko: c.korean, detail: c.detail, zone: c.zone ?? null, posture: safety.posture.level });
    if (c.severity === 'CRITICAL' && c.code !== 'E_STOP') hud.toast(`안전 · ${c.korean}`, 'warn', c.detail);
  }
  for (const k of d.cleared) logger.event('safety', { edge: 'CLEARED', key: k, posture: safety.posture.level });
}
/** The panel's stop: engage, or release when nothing critical is still true. */
function safetyStop() {
  if (!safety) return false;
  if (!safety.estop.engaged) {
    safety.engage('운용자 비상 정지');
    updateSafety();
    hud.toast('비상 정지', 'warn', '해제 전까지 모든 기동 명령이 차단됩니다 · 다시 누르면 해제');
    return true;
  }
  const r = safety.release();
  updateSafety();
  logger.event('safety', { edge: r.cleared ? 'ESTOP_RELEASED' : 'ESTOP_REFUSED', reason: r.reason });
  hud.toast(r.cleared ? '비상 정지 해제' : '비상 정지 해제 불가', r.cleared ? 'ok' : 'warn', r.reason);
  return true;
}
/*
 * The operator's robot's perception (`viz/Perception.js`, the twin's
 * perception stack): a 10 Hz tracker over the moving actors this camera can
 * really see -- in range, framed, and with the ground and the wood leaving
 * the line open -- and the camera streams' health over the link it has.
 * Tracks and stream state go in every frame; a track appearing or dropped is
 * an event.
 */
let perception = terrain?.analysis && actors ? createPerceptionFrame() : null;
let perceptionClock = 0;
let perceptionTime = 0;
const perceptionSeen = new Map();
const PERCEPTION_HZ = 10;
if (perception) {
  logger.perceptionAt = () => [
    perception.tracks.map((t) => [ACTOR_KINDS[actors.get(t.id)?.kind]?.code ?? -1, TRACK_STATE_CODES[t.state], Math.round(t.confidence * 100), Math.round(t.rangeM * 10), Math.round(t.bearingDeg)]),
    (() => {
      const s = perception.streams;
      const rgb = s.find((x) => x.id === 'rgb-front');
      const lidar = s.find((x) => x.id === 'lidar-360');
      return [STREAM_STATUS_CODES[rgb.status], rgb.fps, Math.round(rgb.latencyMs), STREAM_STATUS_CODES[lidar.status]];
    })(),
  ];
}
function updatePerception(dt) {
  if (!perception) return;
  perceptionClock += dt;
  perceptionTime += dt;
  if (perceptionClock < 1 / PERCEPTION_HZ) return;
  const step = perceptionClock;
  perceptionClock = 0;
  const cam = engine.camera;
  cam.updateMatrixWorld();
  const head = cam.getWorldPosition(new THREE.Vector3());
  const fwd = cam.getWorldDirection(new THREE.Vector3());
  const eye = {
    x: head.x,
    z: head.z,
    yaw: Math.atan2(fwd.x, fwd.z),
    viewProjection: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements,
  };
  const a = terrain.analysis;
  const eyeH = Math.max(0.3, head.y - terrain.groundY(head.x, head.z));
  const clear = (from, to, h) => {
    const los = lineOfSight(terrain.field, from, eyeH, to, h * 0.75, a.canopy, 0.5);
    return !los.blocked && los.foliageM * a.foliage < VISUAL_FOLIAGE_OPAQUE_M;
  };
  const link = terrain.ewAt(head.x, head.z)?.effective ?? a.linkToRelay(head.x, head.z)?.quality ?? 100;
  const contacts = observeActors(actors.actors, eye, clear, link, perceptionSeen, perceptionTime);
  const next = stepPerception(perception, { contacts, linkQuality: link, speedMps: energy?._v ?? 0 }, step);
  for (const e of trackEdges(perception, next)) logger.event('track', e);
  perception = next;
  rememberSeen(next, contacts);
}
/*
 * What the robot's camera has found and still believes (`viz/DetectionMemory.js`,
 * the twin's detection memory). The tracker drops a track a couple of seconds
 * after it leaves the frame; this keeps a world-anchored record of every actor
 * the detector really reported, decaying on the class's own half-life, so the
 * field does not go blank behind the robot. Fed only from tracks the detector
 * saw this tick -- never from coasting ones. A record first made or faded past
 * belief is an event; the counts go in every frame; a remembered actor out of
 * sight is marked where it was seen, fainter as the belief decays.
 */
let detectionMemory = perception ? createDetectionMemory() : null;
const memoryFaded = new Set();
let memoryMarks = null;
let memoryClock = 0;
const MEMORY_COLOR = { PERSON: 0xffd166, VEHICLE: 0x4cc3ff, ROBOT: 0x9bff8a };
const memoryNowMs = () => perceptionTime * 1000;
if (detectionMemory) {
  logger.memoryAt = () => {
    const s = summarizeDetectionMemory(detectionMemory, memoryNowMs());
    return [s.live, s.records, s.totalSightings, Math.round(s.furthestDetectionM * 10)];
  };
  memoryMarks = new THREE.Group();
  memoryMarks.name = 'detection_memory';
  engine.scene.add(memoryMarks);
}
function rememberSeen(frame, contacts) {
  const seen = new Set(contacts.map((c) => c.id));
  const b = terrain.field.bounds;
  const sightings = [];
  for (const t of frame.tracks) {
    if (t.state === 'COASTING' || !seen.has(t.id)) continue;
    const a = actors.get(t.id);
    if (!a) continue;
    sightings.push({
      id: t.id,
      label: t.className,
      korean: ACTOR_KINDS[a.kind]?.ko ?? a.kind,
      className: t.className,
      // Every actor on the range is the unit's own: a training ground, not a contact.
      affiliation: 'friend',
      confidence: t.confidence,
      rangeM: t.rangeM,
      position: { x: a.x, z: a.z },
      mapPercent: { left: ((a.x - b.minX) / (b.maxX - b.minX)) * 100, top: ((a.z - b.minZ) / (b.maxZ - b.minZ)) * 100 },
    });
  }
  const before = new Set(detectionMemory.records.map((r) => r.id));
  detectionMemory = rememberDetections(detectionMemory, { nowMs: memoryNowMs(), observerId: 'operator_robot', cameraView: 'head_rgb', sightings });
  for (const s of sightings) {
    memoryFaded.delete(s.id);
    if (before.has(s.id)) continue;
    const r = detectionMemory.records.find((q) => q.id === s.id);
    logger.event('memory', { edge: 'NEW', id: s.id, class: s.className, ko: s.korean, confidence: Math.round(r.bestConfidence * 100) / 100, range_m: Math.round(s.rangeM * 10) / 10, x: Math.round(s.position.x * 10) / 10, z: Math.round(s.position.z * 10) / 10 });
  }
}
/** Once a second: fade edges, and the marks for what is remembered but out of sight. */
function updateDetectionMemory(dt) {
  if (!detectionMemory) return;
  memoryClock += dt;
  if (memoryClock < 1) return;
  memoryClock = 0;
  const now = memoryNowMs();
  const tracked = new Set(perception.tracks.filter((t) => t.state !== 'COASTING').map((t) => t.id));
  memoryMarks.clear();
  for (const r of detectionMemory.records) {
    const belief = beliefAt(r, now);
    if (belief < MIN_MEMORY_BELIEF) {
      if (!memoryFaded.has(r.id)) {
        memoryFaded.add(r.id);
        logger.event('memory', { edge: 'FADED', id: r.id, class: r.className, best: Math.round(r.bestConfidence * 100) / 100, age_s: Math.round(recordAgeMs(r, now) / 1000), sightings: r.sightings });
      }
      continue;
    }
    if (tracked.has(r.id)) continue;
    memoryMarks.add(memoryMark(r, belief / Math.max(1e-6, r.bestConfidence)));
  }
}
const memoryPost = new THREE.CylinderGeometry(0.07, 0.07, 3, 6).translate(0, 1.5, 0);
const memoryGem = new THREE.OctahedronGeometry(0.5).translate(0, 3.5, 0);
const memoryMats = new Map();
/** A post and a gem where the record was seen; opacity in eighths of what the belief still holds. */
function memoryMark(r, held) {
  const step = Math.max(1, Math.round(held * 8));
  const key = `${r.className}:${step}`;
  let mat = memoryMats.get(key);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({ color: MEMORY_COLOR[r.className] ?? 0xffffff, transparent: true, opacity: 0.15 + 0.7 * (step / 8), depthWrite: false });
    memoryMats.set(key, mat);
  }
  const g = new THREE.Group();
  g.add(new THREE.Mesh(memoryPost, mat), new THREE.Mesh(memoryGem, mat));
  g.position.set(r.position.x, terrain.groundY(r.position.x, r.position.z), r.position.z);
  g.userData.memory = r.id;
  return g;
}
/*
 * Which robot needs the operator now (`world/Interventions.js`, the twin's
 * intervention queue): the operator's humanoid and the patrol quadruped,
 * ranked once a second from what is already measured -- a safety posture that
 * inhibits motion, a link below usable (cut off) or below direct send
 * (queued), the battery bands, a patrol robot no charger is reachable from.
 * The twin's command-delivery and authority flags have no source here: there
 * is no command audit log in this app. Flags are edges in the stream, the
 * counts and the span-of-control load go in every frame.
 */
const interventionsOn = !!(terrain?.analysis && energy && safety && contact);
let interventions = null;
let interventionSpan = null;
let interventionClock = 0;
const linkAt = (x, z) => Math.round(terrain.ewAt(x, z)?.effective ?? terrain.analysis.linkToRelay(x, z)?.quality ?? 100);
function interventionInput() {
  const h = engine.headPosition(new THREE.Vector3());
  const units = [{ id: 'OPERATOR', name: '조작자 휴머노이드', kind: 'HUMANOID', battery: Math.round(energy.socPct), signal: linkAt(h.x, h.z), status: '운용' }];
  const telemetry = [];
  const isolated = [];
  const stranded = [];
  const worst = safety.conditions.find((c) => c.severity === 'CRITICAL');
  const px = proximity?.nearest;
  telemetry.push({
    unitId: 'OPERATOR',
    safetyState: safety.posture.motionInhibited ? 'blocked' : safety.posture.level === 'CAUTION' ? 'caution' : 'clear',
    obstacleSource: worst?.korean,
    obstacleDistanceM: worst && worst.code.startsWith('COLLISION') && px ? px.clearance : undefined,
  });
  if (contact.out) isolated.push('OPERATOR');
  const q = actors?.get('PATROL-Q1');
  if (q && patrolMeter) {
    const signal = linkAt(q.x, q.z);
    units.push({ id: 'PATROL-Q1', name: '순찰 사족로봇', kind: 'QUADRUPED', battery: Math.round(patrolMeter.socPct), signal, status: q.down ? '정지' : '운용' });
    if (signal < LOST_COMMS_POLICY.usableLinkQuality) isolated.push('PATROL-Q1');
    if (patrolCharge && !patrolCharge.engaged) {
      const { best } = patrolCharge.reserve();
      if (!best || best.marginPercent <= 0) stranded.push('PATROL-Q1');
    }
  }
  return { units, telemetry, mesh: { isolatedNodes: isolated }, strandedIds: stranded };
}
if (interventionsOn) {
  logger.interventionAt = () => (interventions ? [interventions.criticalCount, interventions.warningCount, interventions.advisoryCount, interventions.flags[0]?.score ?? -1, Math.round((interventionSpan?.ratio ?? 0) * 100)] : [0, 0, 0, -1, 0]);
}
function updateInterventions(dt) {
  if (!interventionsOn) return;
  interventionClock += dt;
  if (interventions && interventionClock < 1) return;
  interventionClock = 0;
  const input = interventionInput();
  const next = evaluateInterventionQueue(input);
  for (const e of interventionEdges(interventions, next)) {
    const f = e.flag;
    logger.event('intervention', { edge: e.edge, unit: f.unitId, reason: f.reason, severity: f.severity, ...(e.from ? { from: e.from } : {}), title: f.title, detail: f.detail, score: f.score });
    if (e.edge !== 'CLEARED' && f.severity === 'critical') hud.toast(`개입 필요 · ${f.unitName}`, 'warn', `${f.title} · ${f.detail}`);
  }
  interventions = next;
  interventionSpan = spanOfControlLoad(next, input.units.length);
}
let contactClockMs = 0;
let contactBeacon = null;
const contactLink = () => {
  const h = engine.headPosition(new THREE.Vector3());
  const e = terrain.ewAt(h.x, h.z);
  return { linkQuality: e ? e.effective : terrain.analysis.linkToRelay(h.x, h.z).quality, position: { x: h.x, z: h.z } };
};
function showContactBeacon(at) {
  if (!contactBeacon) {
    contactBeacon = new THREE.Group();
    contactBeacon.name = 'last_contact_beacon';
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 4, 8), new THREE.MeshBasicMaterial({ color: 0x4cc3ff }));
    pole.position.y = 2;
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), new THREE.MeshBasicMaterial({ color: 0x4cc3ff }));
    lamp.position.y = 4.1;
    contactBeacon.add(pole, lamp);
    engine.scene.add(contactBeacon);
  }
  contactBeacon.visible = !!at;
  if (at) contactBeacon.position.set(at.x, terrain.groundY(at.x, at.z), at.z);
}
if (contact) {
  logger.contactAt = () => [...contact.codes, contact.out ? 0 : 1];
}
function updateContact(dt) {
  if (!contact) return;
  contactClockMs += dt * 1000;
  for (const ev of contact.step(contactClockMs, contactLink())) {
    logger.event('lost_comms', { ...ev, state: contact.state, action: contact.action });
    if (ev.kind === 'RESTORED') {
      hud.toast('교신 회복', 'info', `RESTORED · ${ev.detail}`);
      showContactBeacon(null);
    } else if (ev.kind === 'EXPIRED') {
      hud.toast('자율 수행 만료 · 정지', 'warn', ev.detail);
    } else {
      hud.toast(`${CONTACT_KO[contact.state]} · ${ACTION_KO[contact.action]}`, 'warn', `LOST COMMS · ${ev.detail}`);
      if (contact.action === 'RETURN_TO_CONTACT') showContactBeacon(contact.lastContact);
    }
  }
}
// `?layer=mob:UGV` (or comms, mob:QUADRUPED...) opens on an analysis overlay.
if (terrain?.analysis) {
  const q = new URLSearchParams(location.search);
  // `?ew=1` opens with the EW drill running (recorded like a panel switch).
  if (q.get('ew') === '1') terrain.setJammer(true, { source: 'url' });
  const want = q.get('layer');
  if (want) terrain.setLayer(want);
}
if (terrain) {
  logger.environmentAt = () => ({
    ...conditionSnapshot(terrain.weather),
    ...terrain.sunSnapshot(),
    event_remaining_s: terrain.conditionEvent ? Math.round(terrain.conditionEvent.remaining * 10) / 10 : null,
  });
  terrain.onEwChange = (state, change) => {
    logger.event('ew_drill', { ...state, ...change });
    hud.toast(state.active ? '전자전 훈련 · 방해원 가동' : '전자전 훈련 종료', state.active ? 'warn' : 'info', state.active ? 'EW DRILL · NOISE FLOOR RAISED · RECORDED' : 'EW DRILL OFF');
    conditionsPanel?.markDirty();
  };
  terrain.onConditionsChange = (snapshot, change) => {
    applyFieldConditions();
    logger.event('environment_change', { ...snapshot, ...terrain.sunSnapshot(), ...change });
    const event = terrain.conditionEvent;
    hud.toast(
      event ? `상황 주입 · ${event.ko}` : `환경 변경 · ${terrain.weather.ko}`,
      event ? 'warn' : 'info',
      `${Math.round(terrain.weather.visibility)} M VIS · RECORDED`,
    );
  };
}
/** Stamp the class onto every episode header as it opens. */
{
  const start0 = logger.start.bind(logger);
  logger.start = (taskId, title, variant) => {
    start0(taskId, title, variant);
    if (logger.episode) {
      logger.episode.taxonomy = classOf(specOf(taskId)) || classOf(taskId);
      logger.episode.mission = logger.episode.mission || missionOf(specOf(taskId)) || missionOf(taskId);
      logger.episode.site = siteId;
      logger.episode.weather = terrain?.weather?.id || 'indoor';
      if (actors) logger.episode.actors = actors.roster;
      // Arm the robot's lost-comms contingency while it can still hear it.
      if (contact) {
        contact.step(contactClockMs, contactLink());
        const armed = contact.arm(contactClockMs, { position: contactLink().position });
        logger.event('contingency_armed', armed ? { action: armed.action, ko: ACTION_KO[armed.action], basis: armed.basis, link: armed.armedLink } : { action: null, reason: 'out_of_contact' });
      }
      logger.episode.unit = session.unit;
    }
  };
}

const spatial = new SpatialUI(engine, hands, {
  audio,
  haptic: (hand, s, ms) => {
    if (engine.mode === 'xr') hands.pulse(hand, s, ms);
  },
});

// The camera rig must not film the console, or the feeds recurse.
const multicam = new MultiCam(engine, hands, { hide: [spatial.root] });
// On the field: RGB + metric depth + semantic/instance labels off the twin (Z).
// The operations console's map, live (`?twin=ws://localhost:8791/twin`,
// with `npm run twin:bridge` feeding the console's Simulation Gateway).
const twinUrl = new URLSearchParams(location.search).get('twin');
const twin = terrain?.analysis && twinUrl
  ? new TwinLink({
      url: twinUrl,
      terrain,
      engine,
      actors: () => actors,
      onConsole: (m) => {
        logger.event('console_command', m);
        hud.toast('관제 콘솔 명령 수신', 'info', `${String(m.type || '').toUpperCase()} · ${m.robot || ''} · RECORDED, NOT EXECUTED`);
      },
    })
  : null;
// The presentation tour (`?demo=1`, or AAF.demo.start()).
const demo = terrain?.analysis
  ? new DemoTour({
      terrain,
      engine,
      desktop,
      factory,
      actors: () => actors,
      caption: (ko, en) => hud.toast(ko, 'info', en),
      event: (name, d) => logger.event(name, d),
    })
  : null;
if (demo && new URLSearchParams(location.search).get('demo') === '1') setTimeout(() => demo.start(), 1500);
const synthetic = terrain
  ? new SyntheticCapture(engine, {
      terrain,
      world,
      factory,
      hands,
      actors: () => actors,
      replay: () => replay,
      hide: [spatial.root],
      context: () => {
        const head = engine.headPosition(new THREE.Vector3());
        return {
          environment: logger.environmentAt?.() ?? null,
          ground: terrain.analysisAt(head.x, head.z),
          episode: logger.episode?.id ?? null,
          task: logger.episode?.task ?? null,
          recording: !!logger.recording,
        };
      },
    })
  : null;
// `?synth=2&synthRig=quadruped`: a sample every 2 s of every recorded episode,
// from a body camera at the platform's height. Off in a headset unless
// `synthXR=1` -- three GPU readbacks would land on a frame the eyes are waiting for.
if (synthetic) {
  const q = new URLSearchParams(location.search);
  synthetic.every = Math.max(0, Number(q.get('synth')) || 0);
  if (q.get('synthRig')) synthetic.rig = q.get('synthRig');
  synthetic.allowXR = q.get('synthXR') === '1';
}

// Where each window parks the first time it is opened.
const SLOT = {
  capture: { angle: -0.74, dist: 1.22, dy: -0.04 },
  settings: { angle: -0.42, dist: 1.18, dy: -0.02 },
  annotate: { angle: 0, dist: 1.42, dy: -0.06 },
  dataset: { angle: 0.74, dist: 1.24, dy: -0.04 },
  cameras: { angle: 0, dist: 1.62, dy: 0.54 },
  conditions: { angle: -0.16, dist: 1.35, dy: 0.08 },
};

function exportDataset() {
  // The synthetic set goes out with the episodes it was captured during.
  const synth = synthetic?.downloadSet() || 0;
  if (logger.download()) {
    const { written, excluded } = logger.lastExport;
    hud.toast('데이터셋 저장됨', 'info', `${written} EPISODES · JSONL${excluded ? ` · ${excluded} EXCLUDED (QC X)` : ''}${synth ? ` · ${synth} SYNTHETIC` : ''}`);
  } else if (logger.archive.length) {
    hud.toast('내보낼 에피소드가 없습니다', 'warn', '모든 기록이 QC X · 너무 짧거나 손 추적 없음');
  } else {
    hud.toast('기록된 에피소드가 없습니다', 'warn');
  }
  return true;
}

const keyboard = new Keyboard3D();
const capturePanel = new CapturePanel({
  store: annotations,
  logger,
  onStart: () => {
    tryStartNearby();
    return true;
  },
  onAbort: () => {
    if (tasks.active) {
      tasks.abort();
      hud.toast('임무 중단', 'warn');
    }
    return true;
  },
  onExport: exportDataset,
});
const annotatePanel = new AnnotatePanel({
  store: annotations,
  capture,
  // Sent from the bench, the robot is the bench's: its transport and scrubber
  // drive the humanoid at the bay.
  onReplay: (id) => replayEpisode(id, null, false, true),
  onReplayStop: () => replayEpisode(),
  robotPlaying: (id) => !!(replay?.busy && replay.playing?.ep.id === id),
  onOpenDataset: () => openPanel('dataset', true),
  // Headset only: on a monitor the dataset browser is the more useful button,
  // and the next bay is a Tab away.
  onNext: () => {
    if (engine.mode !== 'xr') return openPanel('dataset', true);
    annotatePanel.close();
    goToNextBay();
  },
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const datasetPanel = new DatasetPanel({
  store: annotations,
  logger,
  specs: TASKS,
  campaign,
  onOpenEpisode: (id) => {
    const a = annotations.get(id);
    if (!a) return;
    annotatePanel.setEpisode(a, { play: false });
    openPanel('annotate', true);
  },
  onExport: exportDataset,
  onReplay: (id) => replayEpisode(id),
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const SYNTH_MODES = [
  { every: 0, rig: 'eye', label: '자동 OFF' },
  { every: 2, rig: 'eye', label: '자동 2s · 시점' },
  { every: 2, rig: 'quadruped', label: '자동 2s · 사족' },
  { every: 2, rig: 'humanoid', label: '자동 2s · 휴머노이드' },
  { every: 2, rig: 'wrist_right', label: '자동 2s · 손목' },
  { every: 4, rig: 'uav', label: '자동 4s · UAV' },
];
const cameraPanel = new CameraPanel({
  multicam,
  logger,
  store: annotations,
  onSynthetic: synthetic ? () => saveSynthetic() : null,
  synthAuto: synthetic
    ? {
        label: () => (SYNTH_MODES.find((m) => m.every === synthetic.every && m.rig === synthetic.rig) || { label: `자동 ${synthetic.every}s · ${synthetic.rig}` }).label,
        cycle: () => {
          const i = SYNTH_MODES.findIndex((m) => m.every === synthetic.every && m.rig === synthetic.rig);
          const m = SYNTH_MODES[(i + 1) % SYNTH_MODES.length];
          synthetic.every = m.every;
          synthetic.rig = m.rig;
          hud.toast(`합성 자동 수집 · ${m.label}`, 'info', m.every ? `EVERY ${m.every} S WHILE RECORDING · ${m.rig.toUpperCase()}` : 'OFF');
          return true;
        },
      }
    : null,
});
const cardPanel = new CardPanel({
  sessionCard: () => buildSessionCard(cardContext()),
  episodeCard: () => {
    const ep = logger.archive.at(-1);
    return ep ? buildEpisodeCard(ep, cardContext()) : null;
  },
  onExport: (card) => downloadCard(card, card.kind === 'episode' ? 'episode-card' : 'dataset-card'),
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const questPanel = new QuestPanel({
  board: quests,
  onToast: (m, k, s) => hud.toast(m, k, s),
  onGoTo: (taskId) => {
    const st = factory.stations.find((s) => s.spec.id === taskId);
    if (st) goToStation(st);
  },
});
quests.on(() => hud.buildQuests(quests.list));
hud.buildQuests(quests.list);
// 보기 · 접근성: the things a visitor may need before anything else works
// for them, in one window, from inside the headset.
const settingsPanel = new SettingsPanel({
  get: () => ({ ui: view.ui, hc: view.hc, turn: view.turn, eye: view.eyeOffset, hand: view.hand, vignette: view.vignette }),
  set: (key, value) => {
    switch (key) {
      case 'ui':
        setUiScale(Number(value));
        break;
      case 'hc':
        setHighContrast(value === '1');
        break;
      case 'turn':
        setTurnMode(value);
        break;
      case 'eye':
        setEyeOffset(value === 'reset' ? 0 : view.eyeOffset + (value === 'up' ? EYE_STEP : -EYE_STEP));
        break;
      case 'hand':
        setHandedness(value);
        break;
      case 'vignette':
        setVignette(Number(value));
        break;
      default:
        break;
    }
  },
});
const coveragePanel = new CoveragePanel({
  logger,
  specs: TASKS,
  campaign,
  onGoTo: (taskId) => {
    const st = factory.stations.find((s) => s.spec.id === taskId);
    if (st) goToStation(st);
  },
  onAssign: (assignment) => {
    const st = factory.stations.find((s) => s.spec.id === assignment.taskId);
    if (st) goToStation(st);
  },
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const incidentPanel = new IncidentReviewPanel({
  logger,
  reviews: incidentReviews,
  onOpenEpisode: (id) => {
    const ep = logger.archive.find((x) => x.id === id);
    if (!ep) return;
    const ann = annotations.get(id) || annotations.attach(ep, specOf(ep.task));
    annotatePanel.setEpisode(ann, { play: false });
    openPanel('annotate', true);
  },
});
// 임무 후검토: proposals off the recording, clips judged by a person, the
// TC 25-20 narrative, the gates and a sign-off. The task family is the
// episode's own task class; the episode's authored instruction is offered,
// never filled in.
const aarPanel = new AarPanel({
  logger,
  store: aarReviews,
  actionOf: (ep) => (ep ? classOf(specOf(ep.task)) || classOf(ep.task) || null : null),
  instructionOf: (id) => annotations.get(id)?.instruction || null,
  signer: () => session.unit || '운용 지휘관',
  onExport: (pkg) => {
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `aar-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    hud.toast('AAR 반출', 'ok', `구간 ${pkg.clips.length} · 학습 가능 ${pkg.coverage.trainable}`);
  },
  onToast: (m, k, s) => hud.toast(m, k, s),
});
conditionsPanel = new ConditionsPanel({
  available: !!terrain,
  get: () => terrain ? { ...terrain.weather, conditionEvent: terrain.conditionEvent } : {},
  setPreset: (id) => {
    if (!terrain) return false;
    terrain.clearConditionEvent('operator');
    terrain.setConditions(id, { source: 'operator', reason: `preset:${id}` });
    return true;
  },
  adjust: (key, dir) => {
    if (!terrain) return false;
    const step = key === 'visibility' ? 25 : 0.1;
    const patch = { [key]: (terrain.weather[key] || 0) + dir * step };
    if (key === 'rainRate') {
      patch.rain = patch.rainRate > 0.01 ? 1 : 0;
      patch.wet = Math.max(terrain.weather.wet, patch.rainRate);
    }
    terrain.setConditions(patch, { source: 'operator', reason: `adjust:${key}` });
    return true;
  },
  trigger: (id) => terrain?.triggerConditionEvent(id) || false,
  clear: () => terrain?.clearConditionEvent('operator') || false,
  getSun: () => terrain ? { ...terrain.sunSnapshot(), ko: terrain.daylightKo } : null,
  setClock: (minute) => {
    if (!terrain) return false;
    terrain.setClock({ minute }, { source: 'operator' });
    return true;
  },
  getEw: () => (terrain ? { active: terrain.ewActive, level: terrain.ewLevel } : null),
  getSafety: () => (safety ? { level: safety.posture.level, ko: safety.posture.korean, stopped: safety.estop.engaged } : null),
  safetyStop,
  getCasualty: () => (casualty ? { state: casualty.event?.state ?? null, name: casualty.event?.site.name ?? null, responder: casualty.event?.responderName ?? null } : null),
  casualtyAction,
  setEw: (level) => (terrain ? (terrain.setJammer(level), true) : false),
  getLayer: () => terrain?.layer?.id ?? null,
  setLayer: (id) => {
    if (!terrain?.analysis) return false;
    const layer = terrain.setLayer(id);
    logger.event('analysis_layer', { layer: layer?.id ?? null });
    return true;
  },
  getScenario: () => scenarioDirector.state,
  selectScenario: (id) => scenarioDirector.select(id),
  acknowledgeScenario: () => scenarioDirector.acknowledge('continue', tasks.time),
});
const wristMenu = new WristMenu({
  logger,
  store: annotations,
  canStart: () => !tasks.active && !tasks.mirrored && !!armedStation,
  status: () => {
    if (!party.connected) return ['오프라인'];
    const watchers = [...net.peers.values()].filter((p) => p.mode === 'spectator').length;
    return [party.code ? `세션 ${party.code}` : `방 ${party.room}`, `동료 ${net.present.length} · 관전 ${watchers}`];
  },
  onPick: (id) => {
    if (id === 'recenter') return spatial.recenter();
    if (id === 'start') return tryStartNearby();
    if (id === 'abort') return abortTask();
    if (id === 'replay') return replayEpisode();
    if (id === 'next') return goToNextBay();
    if (id === 'peer') return goToPeer();
    if (id === 'voice') return toggleVoice();
    if (id === 'settings') return openPanel('settings');
    return openPanel(id);
  },
});

// 개입 대기열: the queue, with the one action this app has for each row.
const interventionPanel = new InterventionPanel({
  get: () => (interventions ? { queue: interventions, span: interventionSpan, units: interventionInput().units.length } : null),
  actionFor: (g) => {
    if (g.unitId === 'OPERATOR' && safety?.estop.engaged) return { label: '비상 정지 해제' };
    if (g.unitId === 'PATROL-Q1' && patrolCharge && !patrolCharge.engaged && g.flags.some((f) => f.reason === 'BATTERY' || f.reason === 'CHARGE_UNREACHABLE')) return { label: '충전 보내기' };
    return null;
  },
  onAction: (unitId) => {
    if (unitId === 'OPERATOR') return safetyStop();
    if (unitId === 'PATROL-Q1') {
      const ok = patrolCharge?.dispatch('OPERATOR');
      logger.event('intervention', { edge: 'ACTION', unit: unitId, action: 'charge', ok: !!ok });
      if (!ok) hud.toast('충전 보내기 불가', 'warn', '이미 충전 중이거나 다른 임무 중 · 또는 목표 잔량 이상');
      return !!ok;
    }
    return false;
  },
});

for (const p of [capturePanel, annotatePanel, datasetPanel, coveragePanel, incidentPanel, aarPanel, interventionPanel, cameraPanel, settingsPanel, conditionsPanel, cardPanel, questPanel, keyboard, wristMenu]) {
  spatial.add(p);
}
SLOT.card = { angle: 0.74, dist: 1.3, dy: 0.02 };
SLOT.quests = { angle: -0.74, dist: 1.3, dy: 0.02 };
SLOT.coverage = { angle: 0.38, dist: 1.34, dy: 0.06 };
SLOT.incidents = { angle: -0.38, dist: 1.36, dy: 0.06 };
SLOT.aar = { angle: -0.38, dist: 1.36, dy: 0.06 };
SLOT.interventions = { angle: 0.38, dist: 1.3, dy: 0.04 };
// The windows are painted at a fraction of their design resolution in a
// headset (`panelPx` in the profile): the profile's own listener runs first,
// so `active` is already the headset's by the time this reads it.
engine.on('modechange', (m) => spatial.setPixelScale(m === 'xr' ? questProfile.active?.panelPx ?? 0.5 : 1));

// A field taking focus summons the keyboard under the window it belongs to,
// tilted back like something lying on a desk.
spatial.onKeyTargetChange = (target) => {
  keyboard.bind(target);
  if (!target) return;
  spatial.place(keyboard, { dist: 0.78, dy: -0.46 });
  keyboard.group.rotateX(0.5);
  keyboard.pinned = true;
};

/** Toggle one of the console windows, parking a newly opened one in the current view. */
function openPanel(id, forceOpen = false, slot = null) {
  const p = spatial.get(id);
  if (!p) return false;
  if (p.visible && !forceOpen) {
    p.close();
    return true;
  }
  // Opening the annotation bench by hand used to give you an empty bench.
  //
  // An episode only ever arrived by finishing a task or by picking one in the
  // dataset browser, so pressing L before either of those opened a window with
  // no episode in it: fully drawn, completely inert, and no indication of why.
  // If there is a recording to work on, load the most recent one.
  if (id === 'annotate' && !annotatePanel.ann) {
    const latest = annotations.latest;
    if (latest) {
      annotatePanel.setEpisode(latest, { play: false });
    } else {
      hud.toast('라벨할 기록이 없습니다', 'warn', '임무를 하나 완료하십시오');
    }
  }
  if (!p.visible) p.open();
  // A user-dragged window is allowed to stay room-anchored, unless that old
  // position is now behind the operator. Opening a panel should always put a
  // readable surface in the current view, then leave it anchored there.
  const pose = slot || SLOT[id] || { dist: 1.3 };
  if (slot || !p.pinned || !spatial.isReadable(p)) {
    spatial.place(p, pose);
  }
  return true;
}

/* ================================================================== */
/* audio + logging feedback                                            */
/* ================================================================== */

const buzz = (strength, ms) => {
  if (engine.mode !== 'xr') return;
  for (const h of hands.active) if (h.active) hands.pulse(h, strength, ms);
};
// Where a cue comes from: the thing the event names, if it is in the room.
const _cuePos = new THREE.Vector3();
function cueAt(payload) {
  if (Array.isArray(payload?.pos) && payload.pos.length === 3) return _cuePos.fromArray(payload.pos);
  const g = payload?.object ? world.grabbables.find((x) => x.tag === payload.object) : null;
  if (g) return g.object.getWorldPosition(_cuePos);
  const id = payload?.id;
  const c = id
    ? world.buttons.find((b) => b.label === id) || world.latches.find((l) => l.label === id) || world.knobs.find((k) => k.label === id)
    : null;
  const o = c?.object || c?.mesh || null;
  return o?.getWorldPosition ? o.getWorldPosition(_cuePos) : null;
}
world.on('grasp', (p) => {
  audio.playAt('grab', cueAt(p));
  buzz(0.35, 30);
});
world.on('snap', (p) => {
  audio.playAt('snap', cueAt(p));
  buzz(0.8, 70);
});
world.on('press', (p) => {
  audio.playAt('press', cueAt(p));
  buzz(0.5, 25);
});
world.on('latch', (p) => {
  audio.playAt('latch', cueAt(p));
  buzz(0.6, 45);
});
// A knob has detents: every twelve degrees a tick, heard at the knob and
// felt in the hand turning it.
const _detentAt = new Map();
world.on('knob_turn', (p) => {
  const last = _detentAt.get(p.id);
  if (last !== undefined && Math.abs(p.angle - last) < 0.21) return;
  _detentAt.set(p.id, p.angle);
  audio.playAt('detent', cueAt(p));
  buzz(0.18, 10);
});
logger.onEvent((name, data) => {
  hud.pushLog(name, data);
  dataWall.pushEvent(name, data);
  if (name === 'episode_start') capture.clear();
});

// Finishing a task replays it back at you as a ghost skeleton -- the clearest
// way to say "that was data" without a word of explanation -- and files the
// recording on the annotation bench, already cut into proposed action spans.
tasks.onEpisode = (ep, spec) => {
  if (!ep) return;
  const ann = annotations.attach(ep, spec);
  annotatePanel.setEpisode(ann, { play: true });
  // In a headset the bench opens off to the right: dead ahead it stood
  // between the operator and the bay they had just finished, and the result
  // on the signage behind it.
  openPanel('annotate', true, engine.mode === 'xr' ? { angle: 0.62, dist: 1.35, dy: -0.06 } : null);
  hud.toast('라벨링 대기', 'info', `${ann.segments.length} SEGMENTS PROPOSED`);
  // ...and the lobby humanoid lights up: there is a new run to play back.
  replay?.setIdle(logger.archive.length, true);
  coveragePanel.markDirty();
  incidentPanel.markDirty();
  // The card is on the episode already; now the bounties it counts toward.
  for (const m of quests.match(ep, { weather: terrain?.weather?.id || null })) {
    if (m.completed) {
      hud.toast(`소요 공고 완료 · ${m.quest.id}`, 'ok', `보상 ${m.reward.mileage} 마일리지${m.reward.leave ? ` · ${m.reward.leave}` : ''}`);
      audio.play('complete');
    } else {
      const rec = m.needRecovered ? ` · 복구 ${m.recovered}/${m.needRecovered}` : '';
      hud.toast(`퀘스트 진행 ${m.count}/${m.quest.target}${rec}`, 'info', `${m.quest.id} · ${m.quest.title}`);
    }
  }
  if (ep.clean?.spans?.length) {
    hud.toast(`자동 정제 · ${ep.clean.spans.length}구간 제외`, 'warn', `${Math.round(ep.clean.keptFrac * 100)}% 보존 · ${Object.entries(ep.clean.counts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  }
};

// The bay's signage shows the result. It is the only place a headset can read
// it -- the DOM card is for the monitor -- and it stays until the operator
// walks off or presses START again.
tasks.onResult = (r, station) => {
  panel.attachTo(station);
  panel.showResult(r.spec, r);
  stepCard.flashResult(r);
};

/* ================================================================== */
/* party: two operators, one hall                                      */
/* ================================================================== */
//
// Everyone who opens the same address (same `?room=`) shares the hall: hands,
// held objects, snaps, presses, and whichever task is running. The relay is
// part of the dev/preview server; `?party=0` runs alone.

const query = new URLSearchParams(location.search);
const partyOn = query.get('party') !== '0';
// Is this page open in a standalone headset's own browser (Quest, Pico...)?
// Decided by user agent, not by WebXR support: a PC with the Oculus app or
// SteamVR installed answers yes to `immersive-vr` too, and that PC is the
// monitor, not the visor. Reading "headset" off XR support hid the spectate
// button on exactly such PCs and kept the auto-switch from ever firing.
const HEADSET = detectHeadset() !== 'desktop';
// A five-digit session code on the address joins by code instead of by room
// name: that is how a headset and a monitor find each other without anyone
// typing a room name into a headset. Changes when a code is typed or issued
// on this page -- the room is switched in place, never by reload.
let sessionCode = /^\d{5}$/.test(query.get('code') || '') ? query.get('code') : null;
const party = new Party({
  room: (query.get('room') || 'main').slice(0, 40),
  // The map is part of the room: two operators in "main" on different maps
  // would share a hall only one of them can see.
  suffix: siteId === 'yangpyeong' ? '@yp' : '',
  name: (query.get('name') || `OP-${Math.floor(10 + Math.random() * 90)}`).slice(0, 24),
  // A standalone headset not yet in VR says so, so the monitor's card can
  // read "headset in, waiting for the visor" instead of counting a desktop.
  mode: HEADSET ? 'headset' : 'desktop',
  code: sessionCode,
});
// Voice rides the same relay for signalling and comes out of each peer's
// avatar. `headOf` is looked up late: the party is built just below.
const voice = new Voice({
  party,
  engine,
  headOf: (id) => net.headOf(id),
  toast: (m, k, s) => hud.toast(m, k, s),
});
const net = new Multiplayer({ engine, hands, world, tasks, factory, panel, hud, party, voice });
// Multiplayer contributes helper-hand evidence. Preserve it and add the
// completed scenario response report before ActionLogger closes the episode.
{
  const runExtra = tasks.runExtra;
  tasks.runExtra = () => ({
    ...(runExtra?.() || {}),
    scenarioReport: scenarioDirector.report(),
  });
}
// The monitor next to the headset: same room, no hands, the picture drawn
// from whoever is wearing the visor. `?spectate=1` opens straight into it.
const spectator = new Spectator({ engine, net, hands, desktop, hud });
spectator.setTour(factory.stations);
engine.afterRender((r) => spectator.renderInset(r, engine.scene));
for (const ev of ['keydown', 'mousedown', 'mousemove', 'wheel', 'touchstart']) {
  addEventListener(ev, () => spectator.touch(), { passive: true });
}
// A step going green is felt as well as heard: both controllers tick. The
// party hooked this callback first (it reports the step); chain, not replace.
{
  const report = tasks.onStepChange;
  tasks.onStepChange = () => {
    report?.();
    if (engine.mode === 'xr') for (const h of hands.xrHands) hands.pulse(h, 0.5, 70);
  };
}
// Same walk mask as the boom. This used to be set up in the site block above,
// which runs before this line: a `const` read before its declaration throws,
// the module died on the boot card, and neither entry button did anything.
if (site) spectator.setWalkable((x, z) => site.walkable(x, z));
const spectateOnLoad = partyOn && query.get('spectate') === '1';

// When this page is framed by the platform's collection console, stream a
// compact live snapshot up to it. No-op when opened directly.
const monitorBridge = new MonitorBridge({
  engine,
  logger,
  tasks,
  hands,
  net,
  spectator,
  name: (query.get('name') || '').slice(0, 24),
  site: siteId,
});
monitorBridge.start();

/* ---- the boot card's session line ---------------------------------- */
const bootParty = document.getElementById('boot-party');
const bootPartyText = document.getElementById('boot-party-text');
const bootRoom = document.getElementById('boot-room');
const bootVoice = document.getElementById('boot-voice');
const mlPeers = document.getElementById('ml-peers');
if (bootRoom) bootRoom.value = party.room === 'main' ? '' : party.room;

const bootT0 = performance.now();
function refreshBootParty() {
  if (!bootPartyText) return;
  if (!partyOn) {
    bootPartyText.textContent = '협업 세션 꺼짐 (?party=0)';
    bootParty?.classList.add('bp-off');
    return;
  }
  if (party.denied) {
    bootPartyText.innerHTML = `<b>인증코드 ${sessionCode}</b> 가 맞지 않거나 만료됐습니다 · 코드를 다시 확인하세요`;
    bootParty?.classList.add('bp-off');
    return;
  }
  if (!party.connected) {
    // Eight seconds is past the first two reconnect attempts: this is not a
    // slow link, it is a server that is not there, and the card should say so
    // rather than spin.
    bootPartyText.textContent =
      performance.now() - bootT0 > 8000
        ? '릴레이에 연결할 수 없습니다 · 서버(npm run preview)가 켜져 있는지, 주소가 맞는지 확인하세요'
        : sessionCode
          ? `세션 ${sessionCode} 연결 중…`
          : '협업 세션 연결 중…';
    return;
  }
  const who = net.describe();
  const rtt = party.rtt === null ? '' : ` · ${Math.round(party.rtt * 1000)} ms`;
  const where = party.code ? `세션 <b>${party.code}</b>` : `방 <b>${party.room}</b>`;
  bootPartyText.innerHTML =
    `${where} · 접속 <b>${net.count + 1}명</b>` +
    (who ? ` · ${who}` : party.code ? ' · 다른 기기에서 이 코드를 넣으면 함께 들어옵니다' : ' · 같은 주소로 들어오면 함께 작업합니다') +
    rtt;
  renderSessionCode();
  updateBootButtons();
}

/**
 * Which button is lit, decided in one place from three facts: is this browser
 * a headset, is somebody already in a headset, is this a code session.
 *
 *   headset      -> VR. Always. A headset that spectates is a headset wasted,
 *                   so the spectate button is not even shown there.
 *   PC + headset -> spectate, and in a code session it happens by itself:
 *                   the PC made the session to watch it.
 *   PC alone     -> desktop.
 */
let hasVR = null; // unknown until supportsVR answers; true only on a standalone headset
function updateBootButtons() {
  const vr = net.present.find((p) => p.mode === 'vr') || null;
  const headsetIn = vr ? null : net.present.find((p) => p.mode === 'headset') || null;
  // A PC in a coded session is there to watch: it made the code, or typed one.
  const monitor = !HEADSET && !!sessionCode;
  btnVR?.classList.toggle('primary', HEADSET);
  btnSpectate?.classList.toggle('primary', !HEADSET && (!!vr || monitor));
  btnDesktop?.classList.toggle('primary', !HEADSET && !vr && !monitor);
  if (btnSpectate) btnSpectate.hidden = HEADSET;
  if (spectateStatus) {
    spectateStatus.textContent = vr
      ? vr.avatar._has
        ? `${vr.name} 헤드셋 작업 중 · 그 시점을 이 화면에서`
        : `${vr.name} 헤드셋 준비 중 · 첫 포즈가 오면 그 시점으로`
      : headsetIn
        ? `${headsetIn.name} 헤드셋 접속됨 · VR 입장을 기다리는 중`
      : sessionCode
        ? '헤드셋이 이 코드로 VR에 들어오면 자동으로 그 시점을 봅니다'
        : '헤드셋 사용자의 시점을 이 화면에서 · 손 없음';
  }
  maybeAutoSpectate(vr);
}
/**
 * The PC that made the session is the monitor: once the headset is in and
 * has sent a pose, the boot card gets out of the way -- no click at a screen
 * nobody is sitting at. Not before the pose: switching onto a peer that had
 * no head yet put an empty aisle on the screen with a "관전 대상 없음" toast
 * over it, and the moment the headset joined looked like the monitor broke.
 * @param {{id:string, avatar:{_has:boolean}}|null} [vr]
 */
function maybeAutoSpectate(vr = net.present.find((p) => p.mode === 'vr') || null) {
  if (!vr || HEADSET || !sessionCode || spectator.enabled || boot.classList.contains('hidden')) return;
  if (!vr.avatar._has) return;
  enterSpectate();
  spectator.watch(vr.id);
}
// The first pose is what the switch waits for, and poses do not go through
// the peers-changed hook; watch the wire while the card is up.
party.on('pose', () => {
  if (!spectator.enabled && !boot.classList.contains('hidden')) maybeAutoSpectate();
});
net.onPeersChange = () => {
  refreshBootParty();
  // The mission board lists who else is in the hall, with a way to get to them.
  if (!mlPeers) return;
  const peers = net.present;
  mlPeers.classList.toggle('hidden', !peers.length);
  mlPeers.replaceChildren();
  if (!peers.length) return;
  const b = document.createElement('b');
  b.textContent = 'PARTY';
  mlPeers.append(b);
  for (const p of peers) {
    const btn = document.createElement('button');
    btn.textContent = `${p.name} 옆으로`;
    btn.onclick = () => {
      hud.toggleList(false);
      desktop.lock();
      goToPeer(p);
    };
    mlPeers.append(btn);
  }
};
party.on('welcome', refreshBootParty).on('disconnect', refreshBootParty);
party.on('denied', () => {
  refreshBootParty();
  // In the hall already (the relay was restarted under us, say): the boot
  // card is gone, so say it where the operator is looking.
  if (boot.classList.contains('hidden')) {
    hud.toast(`세션 코드 ${sessionCode} 가 더 이상 유효하지 않습니다`, 'bad', '새로고침 후 접속 링크를 다시 만드세요');
  }
});

/* ---- pairing by code ------------------------------------------------- */
//
// One side presses "접속 링크 만들기": the relay issues a five-digit code, this
// page moves into the room behind it, and the plain address goes on the
// clipboard. The other side opens that address and types the code. Either
// side can then be the headset; the other watches.
const bootMake = document.getElementById('boot-make');
const bootMakeText = document.getElementById('boot-make-text');
const bootPair = document.getElementById('boot-pair');
const bootCodeIn = /** @type {HTMLInputElement|null} */ (document.getElementById('boot-code'));
const bootCodeText = document.getElementById('boot-code-text');
const sessionChip = document.getElementById('session-code');
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/**
 * Where the other device should open this page. The headset types this into
 * its own browser, so it is kept as short as it can be: the origin and
 * nothing else -- the code box is already the first thing a headset sees --
 * and `localhost` is swapped for a LAN address the relay reported, since
 * the headset's localhost is the headset.
 */
const isPublicHost = (h) => h.endsWith('.ts.net');
const watchLink = () => {
  // Already on the funnel address: that is the link.
  if (isPublicHost(location.hostname)) return location.origin + '/';
  // The relay knows the funnel even when this page was opened as localhost.
  if (party.publicUrl) return party.publicUrl.replace(/\/?$/, '/');
  // No funnel: a LAN address, for a headset on the same Wi-Fi (self-signed
  // HTTPS, dev:quest) -- the fallback, not the plan.
  const u = new URL(location.origin + '/');
  if (LOOPBACK.has(u.hostname) && party.hosts[0]) u.hostname = party.hosts[0];
  return u.toString();
};
/** True when nothing but this machine could open the address as it stands. */
const linkIsLocalOnly = () => LOOPBACK.has(location.hostname) && !party.publicUrl && !party.hosts[0];
/** True when the link is the public one a headset anywhere can open. */
const linkIsPublic = () => isPublicHost(location.hostname) || !!party.publicUrl;
const shortLink = (url) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};
function renderSessionCode() {
  const code = party.code;
  if (bootMakeText) {
    if (code) {
      const link = watchLink();
      const scheme = link.startsWith('https') ? 'https://' : 'http://';
      let note = '';
      if (linkIsPublic()) {
        note = ' <span class="bp-alt">· Tailscale Funnel · 어디서든 열립니다</span>';
      } else if (linkIsLocalOnly()) {
        note = ' <span class="bp-bad">· 이 주소는 이 PC에서만 열립니다 — <code>tailscale funnel 5173</code> 후 npm run dev:funnel</span>';
      } else {
        // A LAN address only: same Wi-Fi, self-signed certificate.
        const others = LOOPBACK.has(location.hostname)
          ? party.hosts.slice(1).map((h) => `${h}${location.port ? ':' + location.port : ''}`)
          : [];
        note =
          ' <span class="bp-bad">· Funnel이 감지되지 않아 LAN 주소입니다 (같은 Wi-Fi · 인증서 경고) — 어디서든 열리게 하려면 <code>tailscale funnel 5173</code></span>' +
          (others.length ? ` <span class="bp-alt">· 다른 주소: ${others.join(' · ')}</span>` : '');
      }
      bootMakeText.innerHTML =
        `헤드셋 브라우저에서 <b class="bp-link">${scheme}${shortLink(link)}</b> 열고 인증코드 <span class="bp-code">${code}</span>` + note;
    } else {
      bootMakeText.textContent = '이 PC에 세션을 열고 5자리 인증코드를 받습니다 · 헤드셋은 자기 브라우저로 들어옵니다';
    }
  }
  if (bootMake) bootMake.textContent = code ? '접속 링크 복사' : '접속 링크 만들기';
  if (sessionChip) {
    sessionChip.classList.toggle('hidden', !code);
    const b = sessionChip.querySelector('b');
    if (b) b.textContent = code || '—';
  }
}
bootMake?.addEventListener('click', async () => {
  if (party.code) {
    const ok = await copyText(watchLink());
    hud.toast(ok ? '접속 링크 복사됨' : '접속 링크', 'ok', `코드 ${party.code} · ${watchLink().replace(/^https?:\/\//, '').slice(0, 36)}`);
    if (!ok) prompt(`접속 링크 · 인증코드 ${party.code}`, watchLink());
    return;
  }
  if (!party.connected) {
    hud.toast('릴레이에 연결되지 않았습니다', 'warn');
    return;
  }
  bootMake.disabled = true;
  // The link is the origin, known now; the code arrives in a moment. Copy
  // inside the click, where the clipboard is still allowed.
  await copyText(watchLink());
  party.requestCode();
});
/** When the code was typed, for the visor to open on the join that follows; 0 otherwise. */
let vrAfterJoin = 0;
/** Rewrite the address in place: a manual refresh must land in the same session. */
function setUrl(mutate) {
  try {
    const u = new URL(location.href);
    mutate(u);
    history.replaceState(null, '', u.toString());
  } catch {
    /* an opaque origin, or history denied: the session still works */
  }
}
/**
 * Join the session behind `code` on this page, in place. This was a
 * `location.href` reload: on the headset that meant the whole asset download
 * again and a boot card coming back as if nothing had happened, which read
 * as "I typed the code and it refreshed". Only the socket moves now; the
 * world stays. On a headset, typing the code is also the gesture that opens
 * the visor: see `vrAfterJoin`.
 * @param {string} code
 * @param {{gesture?: boolean}} [o] true when called from the visitor's own input
 */
function joinByCode(code, { gesture = false } = {}) {
  if (!partyOn) {
    hud.toast('협업 세션이 꺼져 있습니다 (?party=0)', 'warn');
    return false;
  }
  if (code === sessionCode && (party.connected || (party.ws && !party.denied))) return true; // already here
  sessionCode = code;
  setUrl((u) => {
    for (const k of ['room', 'watch', 'spectate']) u.searchParams.delete(k);
    u.searchParams.set('code', code);
  });
  bootPair?.classList.remove('pair-want');
  if (bootCodeIn) bootCodeIn.value = code;
  if (bootCodeText) bootCodeText.textContent = `세션 ${code} 연결 중…`;
  if (bootRoom) bootRoom.value = '';
  vrAfterJoin = gesture && HEADSET && hasVR ? performance.now() : 0;
  party.switchTo({ code });
  refreshBootParty();
  return true;
}
/** Leave the coded session for a named room, in place. */
function joinRoom(room) {
  if (!partyOn) return;
  sessionCode = null;
  vrAfterJoin = 0;
  setUrl((u) => {
    if (room && room !== 'main') u.searchParams.set('room', room);
    else u.searchParams.delete('room');
    for (const k of ['name', 'code', 'watch']) u.searchParams.delete(k);
  });
  if (bootCodeIn) bootCodeIn.value = '';
  if (bootCodeText) bootCodeText.textContent = '받은 코드를 넣으면 같은 세션에 들어갑니다';
  party.switchTo({ room });
  refreshBootParty();
}
party.on('code', (m) => {
  if (bootMake) bootMake.disabled = false;
  if (!m.code) {
    hud.toast('코드를 받지 못했습니다', 'bad');
    return;
  }
  // Already in a coded room: the relay just repeated the code. Otherwise
  // move into the room behind the new code, right here.
  if (sessionCode === m.code) {
    renderSessionCode();
    return;
  }
  joinByCode(m.code);
  hud.toast('세션 개설', 'ok', `코드 ${m.code} · 접속 링크 복사됨`);
});
party.on('welcome', () => {
  if (!sessionCode) return;
  if (bootCodeText) bootCodeText.innerHTML = `세션 <b>${sessionCode}</b> 연결됨`;
  // The headset typed the code a moment ago: that is the gesture the visor
  // needs, if it is still fresh. Otherwise the VR button is lit and waiting.
  if (vrAfterJoin && performance.now() - vrAfterJoin < 4000) {
    vrAfterJoin = 0;
    startVR({ fallbackToDesktop: false }).then((ok) => {
      if (ok || !vrStatus) return;
      vrStatus.textContent = `세션 ${sessionCode} 연결됨 · 여기를 눌러 VR로 입장`;
      btnVR?.focus();
    });
  }
  vrAfterJoin = 0;
});
party.on('denied', () => {
  // The typed code was refused: say so where it was typed and make retyping
  // one motion. Nothing else has changed; the page is still here.
  if (bootCodeText) bootCodeText.innerHTML = `<span class="bp-bad">인증코드 ${sessionCode} 가 맞지 않거나 만료됐습니다 · 다시 넣으세요</span>`;
  bootPair?.classList.add('pair-want');
  vrAfterJoin = 0;
  if (bootCodeIn && !boot.classList.contains('hidden')) {
    bootCodeIn.focus();
    bootCodeIn.select();
  }
});
document.getElementById('boot-enter')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = (bootCodeIn?.value || '').replace(/\D/g, '');
  if (code.length !== 5) {
    if (bootCodeText) bootCodeText.innerHTML = '<span class="bp-bad">숫자 5자리를 넣으세요</span>';
    bootCodeIn?.focus();
    return;
  }
  joinByCode(code, { gesture: true });
});
bootCodeIn?.addEventListener('keydown', (e) => e.stopPropagation());
// Digits only, and the fifth one is the submit: on a headset keyboard the
// "접속" button is one more thing to aim at.
bootCodeIn?.addEventListener('input', () => {
  const v = bootCodeIn.value.replace(/\D/g, '').slice(0, 5);
  if (v !== bootCodeIn.value) bootCodeIn.value = v;
  if (v.length === 5 && v !== sessionCode) document.getElementById('boot-enter')?.requestSubmit?.();
});
// The headset's keypad: laser clicks instead of the system keyboard (which
// only comes up on a tap and covers half the card). Each click is a gesture,
// so the fifth digit can open the visor directly through the same path.
document.getElementById('boot-pad')?.addEventListener('click', (e) => {
  const k = e.target instanceof Element ? e.target.closest('button')?.dataset.k : undefined;
  if (!k || !bootCodeIn) return;
  const v = bootCodeIn.value.replace(/\D/g, '');
  bootCodeIn.value = k === 'del' ? v.slice(0, -1) : k === 'clr' ? '' : (v + k).slice(0, 5);
  if (bootCodeText && /bp-bad/.test(bootCodeText.innerHTML)) bootCodeText.textContent = 'PC 화면의 인증코드 5자리를 넣으세요';
  bootCodeIn.dispatchEvent(new Event('input', { bubbles: true }));
});
/** The code box is the thing: on the headset always, on a PC when the link said so. */
function wantCode() {
  if (sessionCode) return;
  bootPair?.classList.add('pair-want');
  if (bootCodeText) bootCodeText.textContent = 'PC 화면의 인증코드 5자리를 넣으세요';
  setTimeout(() => bootCodeIn?.focus(), 50);
}
if (query.get('watch') === '1') wantCode();
if (sessionCode && bootCodeIn) bootCodeIn.value = sessionCode;
if (party.denied) refreshBootParty();
renderSessionCode();
const bootTicker = setInterval(() => {
  if (boot.classList.contains('hidden')) clearInterval(bootTicker);
  else refreshBootParty();
}, 2000);

// Joining a different room is a reload with the name in the URL: the world is
// rebuilt from scratch either way, and the address is then the invitation.
const roomUrl = (room) => {
  const u = new URL(location.href);
  if (room && room !== 'main') u.searchParams.set('room', room);
  else u.searchParams.delete('room');
  u.searchParams.delete('name');
  u.searchParams.delete('code'); // a named room, not the coded one
  u.searchParams.delete('watch');
  return u.toString();
};
document.getElementById('boot-join')?.addEventListener('click', () => {
  const room = (bootRoom?.value || '').trim().replace(/[^\w가-힣-]/g, '').slice(0, 24);
  if ((room || 'main') === party.room) return;
  joinRoom(room || 'main');
});
bootRoom?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('boot-join')?.click();
  e.stopPropagation();
});
document.getElementById('boot-copy')?.addEventListener('click', async () => {
  const url = roomUrl(party.room);
  try {
    await navigator.clipboard.writeText(url);
    hud.toast('초대 링크 복사됨', 'ok', url.replace(/^https?:\/\//, '').slice(0, 40));
  } catch {
    prompt('초대 링크', url);
  }
});
// This session's address with `spectate=1` -- by code if that is how we got
// here, by room otherwise: paste it into the monitor's browser and it opens
// on the headset's view without anyone touching the boot card.
document.getElementById('boot-copy-watch')?.addEventListener('click', async () => {
  const u = new URL(location.href);
  u.searchParams.delete('name');
  u.searchParams.delete('watch');
  if (party.code) {
    u.searchParams.delete('room');
    u.searchParams.set('code', party.code);
  }
  u.searchParams.set('spectate', '1');
  const url = u.toString();
  try {
    await navigator.clipboard.writeText(url);
    hud.toast('관전 링크 복사됨', 'ok', url.replace(/^https?:\/\//, '').slice(0, 40));
  } catch {
    prompt('관전 링크', url);
  }
});

if (partyOn) party.connect();
refreshBootParty();
engine.on('modechange', (m) => {
  if (spectator.enabled) return;
  party.setMode(m === 'xr' ? 'vr' : HEADSET ? 'headset' : 'desktop');
});

/* ================================================================== */
/* view settings: eye height, turn style                               */
/* ================================================================== */
//
// The hall is built around a 1.62 m eye and benches at 0.92 m. That is a
// tall operator, and someone who is not one spends the session looking down
// on their own work. The eye can be brought down (or up) and the setting
// kept between visits: on a monitor it moves the camera, in a headset it
// moves the floor, and either way the robot bends its knees to match.
//
// The right stick used to snap the view round in 30-degree steps. Snap is
// the textbook comfort choice and it reads as a stutter to anyone who is not
// prone to sickness, so smooth turning is the default now, with the vignette
// closing while it turns; `?turn=snap` or the A button switches back.

const EYE_MIN = -0.45;
const EYE_MAX = 0.25;
const EYE_STEP = 0.05;
const view = (() => {
  const s = { eyeOffset: 0, turn: 'smooth', hand: 'right', ui: 1, hc: false, vignette: 1 };
  try {
    Object.assign(s, JSON.parse(localStorage.getItem('aaf.view') || '{}'));
  } catch {
    /* no saved view */
  }
  const q = query.get('turn');
  if (q === 'snap' || q === 'smooth') s.turn = q;
  s.eyeOffset = THREE.MathUtils.clamp(Number(s.eyeOffset) || 0, EYE_MIN, EYE_MAX);
  if (s.turn !== 'snap') s.turn = 'smooth';
  const qh = query.get('hand');
  if (qh === 'left' || qh === 'right') s.hand = qh;
  if (s.hand !== 'left') s.hand = 'right';
  // Accessibility, also reachable from the address for an exhibition machine.
  const qu = Number(query.get('ui'));
  if (qu) s.ui = qu;
  s.ui = THREE.MathUtils.clamp(Number(s.ui) || 1, 0.85, 1.5);
  if (query.get('hc') === '1') s.hc = true;
  s.hc = !!s.hc;
  const qv = query.get('vignette');
  if (qv !== null) s.vignette = Number(qv);
  s.vignette = THREE.MathUtils.clamp(Number.isFinite(Number(s.vignette)) ? Number(s.vignette) : 1, 0, 1);
  return s;
})();
function saveView() {
  try {
    localStorage.setItem('aaf.view', JSON.stringify(view));
  } catch {
    /* private mode */
  }
}
/** Every window, card and toast in the room, and the monitor's HUD, this much bigger. */
function setUiScale(k, quiet = false) {
  k = THREE.MathUtils.clamp(Number(k) || 1, 0.85, 1.5);
  view.ui = k;
  saveView();
  Panel3D.uiScale = k;
  stepCard.mesh.scale.setScalar(k);
  toast3d.mesh.scale.setScalar(k);
  document.documentElement.style.setProperty('--ui-scale', String(k));
  if (!quiet) hud.toast(`창·글자 크기 ${Math.round(k * 100)}%`, 'info', 'UI SCALE · 저장됨');
}

/** Brighter ink on opaque glass, in the room and on the monitor. */
function setHighContrast(on, quiet = false) {
  view.hc = !!on;
  saveView();
  paintHighContrast(view.hc);
  Panel3D.highContrast = view.hc;
  document.documentElement.classList.toggle('hc', view.hc);
  for (const p of spatial.panels) p.markDirty();
  stepCard._key = '';
  toast3d._dirty = true;
  if (!quiet) hud.toast(view.hc ? '고대비 켬' : '고대비 끔', 'info', 'HIGH CONTRAST · 저장됨');
}

/** How much the edges close in while moving: 0 off, 1 full. */
function setVignette(v, quiet = false) {
  v = THREE.MathUtils.clamp(Number(v) || 0, 0, 1);
  view.vignette = v;
  saveView();
  comfort.strength = v;
  if (!quiet) hud.toast(v === 0 ? '시야 축소 끔' : v < 1 ? '시야 축소 약하게' : '시야 축소 강하게', 'info', 'VIGNETTE · 저장됨');
}
// Saved choices take effect before the first frame.
setUiScale(view.ui, true);
setHighContrast(view.hc, true);
setVignette(view.vignette, true);

function setEyeOffset(v, quiet = false) {
  view.eyeOffset = Math.round(THREE.MathUtils.clamp(v, EYE_MIN, EYE_MAX) * 100) / 100;
  desktop.eyeOffset = view.eyeOffset;
  saveView();
  if (quiet) return;
  const cm = Math.round(view.eyeOffset * 100);
  hud.toast(
    `시점 높이 ${(TUNING.eyeHeight + view.eyeOffset).toFixed(2)} m`,
    'info',
    `${cm >= 0 ? '+' : ''}${cm} cm · [ ] 조절 · \\ 초기화 · VR: X↓ Y↑`,
  );
}
function setTurnMode(mode, quiet = false) {
  view.turn = mode === 'snap' ? 'snap' : 'smooth';
  saveView();
  turnVel = 0;
  if (!quiet) {
    hud.toast(
      view.turn === 'snap' ? '회전: 스냅 30°' : '회전: 부드럽게',
      'info',
      view.turn === 'snap' ? 'SNAP TURN · A 버튼으로 전환' : 'SMOOTH TURN · A 버튼으로 전환',
    );
  }
}
/**
 * Which hand walks and which hand turns and teleports. The default puts the
 * walk on the left stick and the turn on the right, which is every VR title's
 * default and wrong for roughly one visitor in ten. Swapping is a role swap,
 * not a button swap: the face buttons keep their letters, because the toasts
 * name them.
 */
function setHandedness(hand, quiet = false) {
  view.hand = hand === 'left' ? 'left' : 'right';
  saveView();
  if (!quiet) {
    hud.toast(
      view.hand === 'left' ? '왼손잡이 조작' : '오른손잡이 조작',
      'info',
      view.hand === 'left' ? '왼쪽: 회전·텔레포트 / 오른쪽: 이동' : '왼쪽: 이동 / 오른쪽: 회전·텔레포트',
    );
  }
}
/** The role a physical controller plays under the current handedness. */
const stickRole = (handedness) =>
  view.hand === 'left' ? (handedness === 'left' ? 'right' : 'left') : handedness;
setEyeOffset(view.eyeOffset, true);

/** Mic on if it is off; otherwise a mute toggle. One key, one wrist button. */
function toggleVoice() {
  if (!voice.enabled) voice.enable();
  else voice.toggleMute();
}

/**
 * Walk over to a peer: a step in front of them, facing them. In a headset the
 * *head* is put on the spot, not the rig origin -- the person may be standing
 * a metre off the centre of their guardian -- and the rig is turned about the
 * head so they end up looking at their colleague.
 */
function goToPeer(peer = null) {
  peer = peer || net.nextPeer();
  if (!peer) {
    hud.toast('방에 동료가 없습니다', 'warn', 'PARTY · ALONE');
    return;
  }
  const spot = net.standBeside(peer, walkTest);
  if (!spot) {
    hud.toast(`${peer.name} 옆에 설 자리가 없습니다`, 'warn');
    return;
  }
  if (engine.mode === 'xr') {
    const head = engine.headPosition(_walkHead);
    const rig = engine.rig.position;
    rig.x = spot.x - (head.x - rig.x);
    rig.z = spot.z - (head.z - rig.z);
    engine.camera.updateWorldMatrix(true, false);
    engine.headPosition(_walkHead);
    engine.camera.getWorldQuaternion(_moveQ);
    _moveF.set(0, 0, -1).applyQuaternion(_moveQ).setY(0).normalize();
    const cur = Math.atan2(-_moveF.x, -_moveF.z);
    const want = Math.atan2(-(spot.faceX - _walkHead.x), -(spot.faceZ - _walkHead.z));
    snapTurn(want - cur);
  } else {
    desktop.teleport(spot.x, spot.z, spot.faceX, spot.faceZ);
  }
  hud.toast(`${peer.name} 옆으로 이동`, 'info', 'GO TO PEER · P');
}

/* ================================================================== */
/* navigation                                                          */
/* ================================================================== */

function goToStation(st) {
  if (!st) return;
  if (engine.mode === 'xr') {
    // The head goes on the stand point, not the rig origin, and the operator
    // arrives facing the bench -- the same arithmetic as walking to a peer.
    const head = engine.headPosition(_walkHead);
    const rig = engine.rig.position;
    rig.x = st.standPoint.x - (head.x - rig.x);
    rig.z = st.standPoint.z - (head.z - rig.z);
    engine.camera.updateWorldMatrix(true, false);
    engine.headPosition(_walkHead);
    engine.camera.getWorldQuaternion(_moveQ);
    _moveF.set(0, 0, -1).applyQuaternion(_moveQ).setY(0).normalize();
    const cur = Math.atan2(-_moveF.x, -_moveF.z);
    const want = Math.atan2(-(st.position.x - _walkHead.x), -(st.position.z - _walkHead.z));
    snapTurn(want - cur);
    return;
  }
  desktop.teleport(st.standPoint.x, st.standPoint.z, st.position.x, st.position.z);
}

/** The first bay not yet cleared (bay 01 once they all are), and face it. */
function goToNextBay() {
  const list = factory.stations;
  let i = list.findIndex((s) => !s.cleared);
  if (i < 0) i = 0;
  const st = list[i];
  if (!st) return;
  goToStation(st);
  hud.toast(`${st.spec.title} 베이로 이동`, 'info', st.cleared ? 'ALL CLEARED · BAY 01' : `NEXT · BAY ${String(st.spec.index).padStart(2, '0')}`);
}

/**
 * Abandon the run in progress. The recording is kept and, if it is long
 * enough to be a demonstration of anything, goes to the annotation bench like
 * a finished one; the bay's signage stops mid-step and is cleared.
 */
function abortTask() {
  if (!tasks.active) return false;
  tasks.abort();
  panel.hide();
  hud.toast('임무 중단', 'warn', 'ABORTED · 기록은 라벨링 창에 보존');
  return true;
}

/* ================================================================== */
/* input bindings                                                      */
/* ================================================================== */

desktop.on('keypress', (code) => {
  audio.resume();
  switch (code) {
    case 'KeyE':
      if (hud.resultOpen) {
        hud.hideResult();
        return;
      }
      if (hud.listOpen) {
        hud.toggleList(false);
        desktop.lock();
        return;
      }
      if (spectator.enabled) break; // no hands, no tasks
      tryStartNearby();
      break;
    case 'Tab': {
      const open = hud.toggleList();
      if (open) {
        hud.buildList(TASKS, tasks.records, (spec) => {
          hud.toggleList(false);
          desktop.lock();
          goToStation(factory.stations.find((s) => s.spec.id === spec.id));
        });
        desktop.unlock();
      } else desktop.lock();
      break;
    }
    case 'KeyR':
      if (hud.resultOpen) {
        hud.hideResult();
        tasks.retry();
      }
      break;
    case 'KeyQ':
      abortTask();
      break;
    case 'KeyM':
      audio.muted = !audio.muted;
      hud.toast(audio.muted ? '음소거' : '음향 ON', 'info');
      break;
    case 'KeyV':
      if (spectator.enabled) spectateKey('KeyV');
      else setThirdPerson(!thirdPerson.enabled);
      break;
    /* ---- view --------------------------------------------------------- */
    case 'BracketLeft':
      setEyeOffset(view.eyeOffset - EYE_STEP);
      break;
    case 'BracketRight':
      setEyeOffset(view.eyeOffset + EYE_STEP);
      break;
    case 'Backslash':
      setEyeOffset(0);
      break;
    case 'Slash':
      if (spectator.enabled) hud.toggleHelp();
      break;
    case 'Digit1':
    case 'Digit2':
    case 'Digit3':
    case 'Digit4':
    case 'Digit5':
    case 'Digit6':
    case 'Digit7':
    case 'Digit8':
      if (spectator.enabled) jumpToBay(Number(code.slice(5)) - 1);
      break;
    /* ---- party ---------------------------------------------------- */
    case 'KeyP':
      if (spectator.enabled) spectateKey('KeyP');
      else goToPeer();
      break;
    case 'KeyT':
      toggleVoice();
      break;
    case 'KeyG':
      desktop.freeMove = !desktop.freeMove;
      hud.toast(
        desktop.freeMove ? '통과 이동 ON' : '통과 이동 OFF',
        desktop.freeMove ? 'warn' : 'info',
        desktop.freeMove ? 'WALLS IGNORED · G' : 'WALLS SOLID · G',
      );
      break;
    /* ---- spatial console ---------------------------------------- */
    case 'KeyC':
      openPanel('capture');
      break;
    case 'KeyY':
      openPanel('conditions');
      break;
    case 'KeyL':
      openPanel('annotate');
      break;
    case 'KeyB':
      openPanel('dataset');
      break;
    case 'KeyN':
      openPanel('cameras');
      break;
    case 'KeyO':
      openPanel('quests');
      break;
    case 'KeyF':
      openPanel('card');
      break;
    case 'KeyH':
      spatial.recenter();
      hud.toast('창 모아보기', 'info', 'RECENTER WINDOWS');
      break;
    case 'KeyU':
      spatial.openPanels.forEach((p) => p.close());
      break;
    case 'KeyJ':
      replayEpisode();
      break;
    case 'KeyZ':
      saveSynthetic();
      break;
    case 'KeyX': {
      // The twin's analysis over the hillside: mobility per platform, then
      // radio coverage to the relay, then the photograph alone.
      if (!terrain?.analysis) break;
      const layer = terrain.cycleLayer();
      logger.event('analysis_layer', { layer: layer?.id ?? null });
      hud.toast(layer ? layer.ko : '분석 레이어 끔', 'info', layer ? `${layer.en} · X` : 'ORTHOPHOTO · X');
      break;
    }
    case 'KeyK': {
      const on = scope.toggle();
      hud.toast(
        on ? '액션 데이터 스코프 켜짐' : '액션 데이터 스코프 꺼짐',
        'info',
        on ? 'SKELETON + ROBOT DOF' : 'SCOPE OFF',
      );
      break;
    }
  }
});

/** One synthetic perception sample from the operator's eye, as a file (Z / camera panel). */
function saveSynthetic() {
  if (!synthetic) return false;
  const meta = synthetic.download();
  if (!meta) {
    hud.toast('합성 프레임 없음', 'warn', `${synthetic.rig.toUpperCase()} · NO VIEW (HAND NOT TRACKED)`);
    return false;
  }
  logger.event('synthetic_frame', { id: meta.id, pose: meta.camera.position, classes: meta.semantic.histogram, instances: meta.instance.visible_ids });
  hud.toast('합성 데이터 프레임 저장', 'info', `RGB · DEPTH · SEMANTIC · INSTANCE · ${meta.instance.visible_ids} OBJ`);
  return true;
}

/**
 * Third person is a desktop-only view: in a headset you are already inside the
 * operator's head, and WebXR owns the projection either way.
 */
function setThirdPerson(on) {
  if (engine.mode === 'xr') on = false;
  thirdPerson.setEnabled(on);
  operator?.setThirdPerson(on);
  hud.setThirdPerson(on);
  hud.toast(on ? '3인칭 · UNITREE G1' : '1인칭 시점', 'info', on ? 'THIRD PERSON · V' : 'FIRST PERSON · V');
}

engine.on('modechange', (m) => {
  if (m === 'xr') {
    operator?.setVisible(false);
    if (thirdPerson.enabled) setThirdPerson(false);
  } else {
    operator?.setVisible(true);
  }
});

function tryStartNearby() {
  if (tasks.active) return;
  const head = engine.headPosition(new THREE.Vector3());
  const { station, dist } = factory.nearest(head);
  if (station && dist < TUNING.stationRadius) {
    tasks.start(station);
  } else {
    hud.toast('임무 구역으로 이동하십시오', 'warn', 'WALK INTO A BAY');
  }
}

document.getElementById('rs-retry').onclick = () => {
  hud.hideResult();
  tasks.retry();
  desktop.lock();
};
document.getElementById('rs-close').onclick = () => {
  hud.hideResult();
  desktop.lock();
};
document.getElementById('btn-export').onclick = exportDataset;
document.getElementById('btn-reset-all').onclick = () => {
  localStorage.removeItem('aaf.records');
  tasks.records = {};
  factory.stations.forEach((s, i) => {
    s.setState('idle');
    wayfinding?.setState(i, 'idle');
  });
  hud.buildList(TASKS, tasks.records, (spec) => {
    hud.toggleList(false);
    goToStation(factory.stations.find((s) => s.spec.id === spec.id));
  });
  hud.toast('기록 초기화', 'info');
};

/* ================================================================== */
/* XR locomotion (thumbsticks)                                         */
/* ================================================================== */

// Stick deadzone and the deflection at which a snap turn fires. The turn is
// latched: the stick has to come back inside `SNAP_RELEASE` before it will fire
// again, so holding it over turns you once, not once every 0.3 s until you let
// go -- which is what a cooldown does, and which is how a first-time visitor
// ends up facing the wrong way with no idea what happened.
const STICK_DEAD = 0.15;
const SNAP_FIRE = 0.7;
const SNAP_RELEASE = 0.4;
const SNAP_ANGLE = Math.PI / 6;
let snapArmed = true;
// Smooth turning: deadzone, full-deflection rate, and the response curve
// between them. The angular velocity is eased rather than switched so a turn
// starts and stops as a movement, not a jolt; the vignette narrows with it.
const TURN_DEAD = 0.22;
const TURN_RATE = THREE.MathUtils.degToRad(115);
let turnVel = 0;
// controller face buttons, edge-detected per hand: X/Y (left) move the eye,
// A (right) flips the turn style, B (right) resets the eye
const _btnPrev = { left: [false, false], right: [false, false] };
// Right B held this long during a run abandons it; a tap keeps its old job.
const ABORT_HOLD_S = 0.7;
let bHold = 0;
let bFired = false;

const _turnHead = new THREE.Vector3();
/**
 * Turn the rig about the vertical axis through the *head*, not the rig origin.
 *
 * In a headset the two are different points: someone who has physically
 * stepped a metre across their guardian is a metre from the rig origin, and a
 * snap turn about that origin swings them through an arc -- the room slides
 * sideways as well as turning, which is exactly the vection a snap turn exists
 * to avoid. Rotating about the head keeps the floor under their feet.
 */
function turnAbout(angle) {
  const rig = engine.rig;
  const head = engine.headPosition(_turnHead);
  const dx = rig.position.x - head.x;
  const dz = rig.position.z - head.z;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  rig.position.x = head.x + dx * c + dz * s;
  rig.position.z = head.z - dx * s + dz * c;
  rig.rotation.y += angle;
}

/**
 * A snap is a pivot plus its dressing: the cut is instant, the blink hides it
 * and the tap confirms it. The smooth turn uses the bare pivot every frame --
 * a blink per frame there was a black screen for as long as the stick was
 * held, and the pulse turned into a buzz.
 */
function snapTurn(angle) {
  turnAbout(angle);
  comfort.blink(0.12);
  const turning = hands.xrHands.find((h) => h.id === view.hand && h.active);
  if (turning) hands.pulse(turning, 0.3, 20);
}

/** The eased stick velocity; see core/Locomotion.js. */
const xrVel = new Smoother({ attack: 0.11, release: 0.07 });
const _moveQ = new THREE.Quaternion();
const _moveF = new THREE.Vector3();
const _moveR = new THREE.Vector3();
const _moveV = new THREE.Vector3();

function xrLocomotion(dt) {
  const session = engine.renderer.xr.getSession();
  if (!session) return;

  // While a window is in hand the right stick pushes it away and pulls it
  // back, and you stand still: you are arranging the room, not walking it.
  if (spatial.drag) {
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp || gp.axes.length < 4 || stickRole(src.handedness) !== 'right') continue;
      if (Math.abs(gp.axes[3]) > 0.2) spatial.pushPull(-gp.axes[3] * dt * 1.8);
    }
    return;
  }

  let move = null;
  let turnAxis = 0;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || gp.axes.length < 4) continue;
    const [, , ax, ay] = gp.axes;
    // face buttons (xr-standard: [4] = A/X, [5] = B/Y)
    const prev = _btnPrev[src.handedness];
    if (prev && gp.buttons?.length > 5) {
      const b4 = !!gp.buttons[4]?.pressed;
      const b5 = !!gp.buttons[5]?.pressed;
      if (src.handedness === 'left') {
        if (b4 && !prev[0]) setEyeOffset(view.eyeOffset - EYE_STEP);
        if (b5 && !prev[1]) setEyeOffset(view.eyeOffset + EYE_STEP);
      } else {
        if (b4 && !prev[0]) setTurnMode(view.turn === 'snap' ? 'smooth' : 'snap');
        // B: a tap resets the eye height; held through ABORT_HOLD_S during a
        // task it abandons the run. The hold is what keeps a bumped button
        // from throwing a demonstration away.
        if (b5 && !prev[1]) {
          bHold = 0;
          bFired = false;
        }
        if (b5) {
          bHold += dt;
          if (!bFired && bHold >= ABORT_HOLD_S && tasks.active) {
            bFired = true;
            abortTask();
            hands.pulse(hands.xrHands.find((h) => h.id === 'right'), 0.9, 160);
          }
        } else if (prev[1] && !bFired) setEyeOffset(0);
      }
      prev[0] = b4;
      prev[1] = b5;
    }
    if (stickRole(src.handedness) === 'left') {
      // Analogue: a nudge is a creep, full deflection is a walk. Remapped so
      // the deadzone edge is zero speed rather than a jump to 15 %.
      const mag = Math.hypot(ax, ay);
      if (mag > STICK_DEAD) {
        const k = Math.min(1, (mag - STICK_DEAD) / (1 - STICK_DEAD));
        move = [(ax / mag) * k, (ay / mag) * k];
      }
    } else {
      turnAxis = ax;
      // Forward on the same stick aims a teleport; while it is aiming the
      // sideways axis is ignored, so leaning the stick to aim does not also
      // snap the view round.
      const turnHand = hands.xrHands.find((h) => h.id === (view.hand === 'left' ? 'left' : 'right')) || hands.xrHands[1];
      teleport.input(ax, ay, turnHand);
      if (teleport.aiming) turnAxis = 0;
    }
  }

  if (view.turn === 'snap') {
    if (Math.abs(turnAxis) < SNAP_RELEASE) snapArmed = true;
    else if (snapArmed && Math.abs(turnAxis) > SNAP_FIRE) {
      snapArmed = false;
      snapTurn(-Math.sign(turnAxis) * SNAP_ANGLE);
    }
  } else {
    const mag = Math.abs(turnAxis);
    const k = mag < TURN_DEAD ? 0 : Math.pow((mag - TURN_DEAD) / (1 - TURN_DEAD), 1.6);
    const want = -Math.sign(turnAxis) * k * TURN_RATE;
    turnVel += (want - turnVel) * Math.min(1, dt * 14);
    if (Math.abs(turnVel) > 1e-3) {
      // the same pivot the snap uses: about the head, so the floor stays put
      turnAbout(turnVel * dt);
      comfort.setMoving(true);
    }
  }

  // What the stick asks for, eased the way the desktop walk is: a step that
  // starts and stops over a few frames. With the stick centred the velocity
  // decays to nothing and the loop below simply does not move.
  if (move) {
    engine.camera.getWorldQuaternion(_moveQ);
    const fwd = _moveF.set(0, 0, -1).applyQuaternion(_moveQ).setY(0).normalize();
    const right = _moveR.set(1, 0, 0).applyQuaternion(_moveQ).setY(0).normalize();
    _moveV.set(0, 0, 0).addScaledVector(fwd, -move[1]).addScaledVector(right, move[0]).multiplyScalar(TUNING.walkSpeed * 0.8);
  } else _moveV.set(0, 0, 0);
  const [vx, vz] = xrVel.update(dt, _moveV.x, _moveV.z);
  if (Math.hypot(vx, vz) > 0.02) {
    const p = engine.rig.position;
    // the same grade rule the desktop walk follows: a climb is a climb
    const grade = slopeFactor(terrain ? groundAt : null, p.x, p.z, vx, vz);

    // Test where the *head* would end up, not the rig origin.
    //
    // In a headset those are different points: the operator can physically
    // walk a metre across their guardian without the rig moving at all, so a
    // mask sampled at the rig would clear a doorway the person is nowhere
    // near -- or stop them dead in open floor. Offset by the roomscale
    // displacement and test the body. `tryMove` slides along a wall and
    // deflects round a trunk; `nearestWalkable` steps the body out of a cell
    // it should never have been in (a reload, a guardian walk into a tent).
    const head = engine.headPosition(_walkHead);
    const offX = head.x - p.x;
    const offZ = head.z - p.z;
    const bodyOk = walkTest ? (x, z) => walkTest(x + offX, z + offZ) : null;
    if (bodyOk && !bodyOk(p.x, p.z)) {
      const out = nearestWalkable(bodyOk, p.x, p.z, 3, 0.25);
      if (out) {
        p.x = out.x;
        p.z = out.z;
      }
    }
    const m = tryMove(bodyOk, p.x, p.z, vx * dt * grade, vz * dt * grade);
    p.x = m.x;
    p.z = m.z;

    // The rectangle is the last resort, and it too is about the body.
    const b = walkBounds;
    p.x = THREE.MathUtils.clamp(p.x, b.x0 - offX, b.x1 - offX);
    p.z = THREE.MathUtils.clamp(p.z, b.z0 - offZ, b.z1 - offZ);

    // Comfort vignette: stick locomotion is the single biggest source of
    // sickness for a first-time visitor, and an exhibition queue is nothing
    // but first-time visitors. It opens back up the moment they stop.
    comfort.setMoving(true);
  }
}

/* ================================================================== */
/* frame loop                                                          */
/* ================================================================== */

// Past this a bay shows only its furniture. The headset profile shortens it:
// see core/QuestProfile.js.

// `?stats=1` -- a corner readout of what the frame actually cost. Kept out of
// the HUD on purpose: this is for tuning the exhibition machine, not for the
// visitor, and it should not exist in the build the visitor sees.
const statsEl = (() => {
  if (new URLSearchParams(location.search).get('stats') !== '1') return null;
  const el = document.createElement('div');
  // Count every pass in the frame, not just whichever one happened to run last:
  // the panels and the data wall render their own targets after the main pass,
  // and with autoReset on they would be all the readout ever saw.
  engine.renderer.info.autoReset = false;
  el.style.cssText =
    'position:fixed;left:8px;bottom:8px;z-index:60;font:11px/1.5 ui-monospace,monospace;' +
    'color:#9fe8c4;background:#0a0f14cc;border:1px solid #1d2b25;border-radius:4px;' +
    'padding:5px 8px;white-space:pre;pointer-events:none';
  document.body.appendChild(el);
  return el;
})();
let statsT = 0;
let statsN = 0;
let statsMs = 0;
let statsCalls = 0;
let statsTris = 0;
const _head = new THREE.Vector3();
const _headQ = new THREE.Quaternion();
let wallSince = 0;
let wallWarned = false;
const _rigPos = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _subject = new THREE.Vector3();
const _rotQ = new THREE.Quaternion();
const _rotE = new THREE.Euler(0, 0, 0, 'YXZ');
let armedStation = null;
let _stridePos = null;
let _stride = 0;
let fieldReadT = 0;
/** The eased rig height in a headset; null until the first frame. */
let xrRigY = null;
// How long the operator has been on the same step, for the nudge below.
const STALL_S = 30;
let stepKey = '';
let stepT0 = 0;
let stepNudged = false;

// `?prof=1`: per-section CPU time of the update below (`AAF.prof.report()`).
const prof = new URLSearchParams(location.search).get('prof') === '1' ? new Profiler() : null;
const P = prof ? (name, fn) => prof.time(name, fn) : (name, fn) => fn();
engine.add((dt, t) => {
  if (engine.mode === 'xr') {
    xrLocomotion(dt);
    // The eye-height adjustment, as a floor offset. Everything else that moves
    // the rig writes x and z and leaves y at 0, so it is reasserted here --
    // on top of the ground under the head, on a hillside.
    // ...eased over a few frames on the hillside, so a step across the lip of
    // a pad is a step and not a jolt; a teleport still lands in one go.
    const wantY = view.eyeOffset + (terrain ? groundAt(engine.headPosition(_walkHead).x, _walkHead.z) : 0);
    if (!terrain || xrRigY === null || Math.abs(wantY - xrRigY) > 0.6) xrRigY = wantY;
    else xrRigY += (wantY - xrRigY) * Math.min(1, dt * 14);
    engine.rig.position.y = xrRigY;
  }
  else desktop.update(dt);
  // Footsteps on the monitor: one soft thud per stride, the ear's proof that
  // the floor is there. Not in a headset -- a sound the body did not make is
  // exactly the kind of mismatch that turns a stomach.
  if (engine.mode !== 'xr' && !spectator.enabled) {
    if (!_stridePos) _stridePos = engine.rig.position.clone();
    _stride += Math.hypot(engine.rig.position.x - _stridePos.x, engine.rig.position.z - _stridePos.z);
    _stridePos.copy(engine.rig.position);
    if (_stride > 0.66) {
      _stride = 0;
      // The ground names the sound: gravel on the track, litter on the
      // hillside, a wet squelch in the rain. Indoors, the floor as before.
      audio.play(terrain ? `footstep_${terrain.surfaceAt(engine.rig.position.x, engine.rig.position.z)}` : 'footstep');
    }
  }

  hands.update(dt);
  // A fingertip finding something it can take: a tick, felt, not heard --
  // the hover highlight a monitor gets, in the hand. And the ears go where
  // the picture is: the head, or the head being watched.
  if (engine.mode === 'xr') {
    for (const h of hands.xrHands) {
      const t = h.active && !h.held ? h.hoverTarget : null;
      if (t !== h._hoverWas) {
        h._hoverWas = t;
        if (t) hands.pulse(h, 0.12, 8);
      }
    }
  }
  audio.setListener(spectator.enabled && spectator.target ? spectator.camera : engine.camera);
  // The console gets first refusal on every pointer: a click that lands on a
  // window must not also reach through it into the world behind.
  spatial.update(dt, t);
  // Peers' hands take their latest poses before the world reads any hand.
  net.update(dt);
  // ...and the monitor's camera goes wherever the watched head went.
  spectator.update(dt);
  if (spectator.enabled) {
    updateLowerThird(dt);
    hud.setInset(spectator.insetOn);
  }

  // desktop-only manipulation aids
  if (engine.mode !== 'xr') {
    const h = hands.desktopHand;
    const wheel = desktop.consumeWheel();
    if (wheel) {
      // A window being carried takes the wheel to push and pull itself; then a
      // hovered knob -- including while a tool is carried, which is the only
      // way to run a wrench on desktop.
      if (spatial.pushPull(wheel)) {
        /* the window moved */
      } else if (h.hoverTarget instanceof Knob) world.scrollKnob(h, wheel * 1.6);
      else hands.setHoldDistance(wheel);
    }
    const [rx, ry] = desktop.consumeRotate();
    if ((rx || ry) && h.held) {
      _rotE.set(ry, rx, 0);
      _rotQ.setFromEuler(_rotE);
      h.held._grabOffsetQuat.premultiply(_rotQ);
    }
  }

  // The robot follows the head, and its right arm solves onto the same grab
  // point the glove uses -- so the limb you watch reach into the bay is the one
  // you are actually driving. This runs before anything reads a shoulder off it.
  if (engine.mode !== 'xr') {
    const reach = hands.desktopHand.active ? hands.desktopHand.position : null;
    // A lowered eye is a bent knee on the robot, so the shoulder the arm
    // leaves from comes down with the view instead of looming over it.
    const kneel = THREE.MathUtils.clamp(-view.eyeOffset / (TUNING.eyeHeight - TUNING.crouchEyeHeight), 0, 1);
    operator?.update(
      dt,
      desktop.pitch,
      engine.rig.getWorldPosition(_rigPos),
      reach,
      hands.desktopModel.curl,
      Math.max(desktop.crouch, kneel),
    );
    thirdPerson.update(dt, reach, operator ? operator.headWorld(_subject) : null);

    // A boom that has been squeezed against a wall is inside the robot; drop
    // the body rather than render the inside of its own shoulder.
    operator?.setOccluding(thirdPerson.enabled && thirdPerson.tooClose);
  } else if (operator) {
    // In a headset the robot is not drawn -- you are inside it -- but it is
    // still solved, onto both hands, because its joint angles are what the
    // episode records. Skipping this wrote the rest pose into every VR run.
    const R = hands.xrHands.find((h) => h.id === 'right') || hands.xrHands[1];
    const L = hands.xrHands.find((h) => h.id === 'left') || hands.xrHands[0];
    const grip = (h) => (h?.grab ? 0.85 : 0.25);
    operator.updateXR(
      dt,
      engine.headPosition(_head),
      engine.headQuaternion(_headQ),
      R?.active ? R.position : null,
      L?.active ? L.position : null,
      grip(R),
      grip(L),
    );
  }
  // When the annotation bench is scrubbing the same episode the humanoid is
  // performing, the humanoid follows its playhead: the pose under the bench's
  // cursor is the pose at the bench.
  const robotHasIt = !!(replay?.busy && capture.replaying && capture.replayId === replay.playing?.ep.id);
  if (robotHasIt && replay.playing.follow) replay.seek(capture.replayTime);
  if (capture.replaying) capture.ghost.visible = !(robotHasIt && !replay.playing.inPlace);
  replay?.update(dt);

  world.update(dt);
  tasks.update(dt);
  scenarioDirector.update(dt, tasks);
  P('logger', () => logger.update(dt));
  factory.update(dt, t);
  factory.followShadow(engine.headPosition(_head));
  atmosphere.update(dt);
  P('site', () => site?.update?.(dt, _head));
  contactShadows?.update(site ? site.spec.floorY ?? 0 : 0, terrain ? groundAt : null);
  capture.update(dt);
  scope.update(dt);
  // The guardian is often bigger than the aisle. Someone who walks -- with
  // their legs -- through a partition is now looking at the inside of the
  // building, which the stick and the teleport both refuse but the legs
  // cannot. Close the tunnel hard while the head is in there, and say so once,
  // so they step back rather than wonder why the office has gone wrong.
  if (engine.mode === 'xr' && walkTest) {
    const hp = engine.headPosition(_head);
    const inWall = !walkTest(hp.x, hp.z);
    // Indoors the tunnel closes hard: the head is inside plasterboard. On the
    // hillside a "wall" is a trunk or a tent wall a step away, and blacking
    // the visor out for brushing past a tree is worse than the tree.
    comfort.setBlocked(inWall && !terrain);
    if (inWall) {
      wallSince += dt;
      if (wallSince > 0.6 && !wallWarned) {
        wallWarned = true;
        hud.toast('벽 안입니다', 'warn', '한 걸음 물러서세요 · STEP BACK');
      }
    } else {
      wallSince = 0;
      wallWarned = false;
    }
  }
  comfort.update(dt);
  teleport.update();
  questProfile.tick(dt);
  toast3d.update(dt);
  // What the headset's step card says: the live step, or the bay you are
  // standing in, or nothing.
  if (tasks.active) {
    const s = tasks.steps[tasks.stepIndex];
    // Stuck on a step: say so once, and keep the hint in front of them. A
    // visitor who has stalled is usually looking at the wrong thing, and the
    // hint is written for exactly that.
    const key = `${tasks.active.spec.id}:${tasks.stepIndex}`;
    if (key !== stepKey) {
      stepKey = key;
      stepT0 = tasks.time;
      stepNudged = false;
    }
    const stuck = tasks.time - stepT0;
    if (stuck > STALL_S && !stepNudged) {
      stepNudged = true;
      hud.toast(`이 단계에서 ${STALL_S}초째`, 'warn', s?.hint ? `힌트 · ${s.hint}` : '막히면 손목 메뉴 → 임무 중단');
    }
    stepCard.set({
      kind: 'task',
      title: tasks.active.spec.title,
      step: tasks.stepIndex + 1,
      total: tasks.steps.length,
      label: s?.label || '',
      hint: stuck > STALL_S ? `⏱ ${Math.floor(stuck)}s · ${s?.hint || '막히면 손목 메뉴에서 중단할 수 있습니다'}` : s?.hint || '',
      time: tasks.time,
    });
  } else if (armedStation && !tasks.mirrored) {
    stepCard.set({
      kind: 'armed',
      title: armedStation.spec.title,
      label: armedStation.cleared ? '다시 하면 숙련 단계' : '받침대의 START를 누르면 시작',
      hint: armedStation.cleared ? '손목 메뉴 "임무 시작"도 됩니다' : '또는 손목 메뉴 "임무 시작"',
    });
  } else stepCard.set(null);
  stepCard.update(dt);
  multicam.update(dt);
  if (synthetic && (engine.mode !== 'xr' || synthetic.allowXR)) P('synthetic', () => synthetic.update(dt, logger));
  P('contact', () => updateContact(dt));
  demo?.update(dt);
  twin?.update(dt);
  // Who gave way to whom among the actors goes into the episode stream.
  if (actors) P('actors', () => { for (const ev of actors.update(dt)) logger.event('deconflict', ev); });
  P('casualty+charge', () => updateCasualty(dt));
  P('safety', () => updateSafety());
  P('perception', () => {
    updatePerception(dt);
    updateDetectionMemory(dt);
  });
  P('proximity', () => updateProximity(dt));
  P('energy+localization', () => updateEnergy(dt));
  P('interventions', () => updateInterventions(dt));
  capturePanel.status.task = tasks.active?.spec.title || '';
  dataWall.update(dt, {
    ...logger.totals,
    recording: logger.recording,
    mode: (engine.mode === 'xr'
      ? hands.xrHands.some((h) => h.kind === 'hand') ? 'VR · HAND TRACKING' : 'VR · CONTROLLERS'
      : spectator.enabled ? spectator.label
      : thirdPerson.enabled ? 'DESKTOP · THIRD PERSON' : 'DESKTOP · MOUSE') +
      (net.count ? ` · PARTY ${net.count + 1}${party.rtt === null ? '' : ` · ${Math.round(party.rtt * 1000)} MS`}` : ''),
  });

  /* ---- detail culling ---------------------------------------------- */
  //
  // Standing at one end of the lab you can see all eight bays at once, and
  // their equipment alone was ~300 draw calls for parts too small to read at
  // that distance. What goes is `st.cull` and the bay's grabbables; the merged
  // furniture stays, so the booth still looks like a booth. The bay you are
  // working is always kept.
  engine.headPosition(_head);
  factory.followLight(_head);
  if (terrain) {
    // followLight centres the indoor shadow box at zero; lift it onto the hill.
    const y = groundAt(_head.x, _head.z);
    factory.keyLight.target.position.y = y;
    factory.keyLight.position.y = y + factory.lightOffset.y;
    factory.keyLight.target.updateMatrixWorld();
  }

  // Send the visitor to the first bay they have not cleared. Numbering follows
  // the solved tour, so "the next one" is also the nearest one worth walking to
  // -- and once they detour, the guide line re-aims rather than insisting.
  if (wayfinding) {
    let next = factory.stations.findIndex((s) => !s.cleared);
    if (next < 0) next = factory.stations.length - 1;
    if (wayfinding.target !== next) wayfinding.setTarget(next);
    wayfinding.update(dt);
  }
  for (const st of factory.stations) {
    const near = st.position.distanceTo(_head) < detailRange;
    const want = near || tasks.active?.station === st;
    if (st.detailed !== want) {
      st.detailed = want;
      for (const o of st.cull) o.visible = want;
      for (const g of st.detail) if (!g.held) g.object.visible = want;
    }
  }

  /* ---- station proximity ------------------------------------------ */
  const near = factory.nearest(_head);
  const inRange = near.station && near.dist < TUNING.stationRadius;

  // While a peer's run is mirrored the signage is theirs; do not walk it off
  // to whichever bay this operator happens to be standing in.
  if (!tasks.active && !tasks.mirrored) {
    if (armedStation !== (inRange ? near.station : null)) {
      armedStation?.setState(armedStation.cleared ? 'cleared' : 'idle');
      if (armedStation) {
        wayfinding?.setState(
          factory.stations.indexOf(armedStation),
          armedStation.cleared ? 'cleared' : 'idle',
        );
      }
      armedStation = inRange ? near.station : null;
      if (armedStation && !armedStation.cleared) {
        armedStation.setState('active');
        wayfinding?.setState(factory.stations.indexOf(armedStation), 'active');
      }
      panel.attachTo(armedStation);
      if (armedStation) {
        panel.draw(
          armedStation.spec,
          (tasks.tasks.get(armedStation.spec.id)?.instance.steps || []).map((s) => ({
            ...s,
            state: 'todo',
          })),
          armedStation.spec.desc,
          0,
        );
        panel.tex.needsUpdate = true;
        panel._sig = 'preview';
      }
    }
  }

  /* ---- HUD ---------------------------------------------------------- */
  if (engine.mode !== 'xr') {
    const h = hands.desktopHand;
    hud.setCrosshair(h.held ? 'hold' : h.hoverTarget ? 'hot' : '');
    // The aim ray still leaves the eye, so from the boom the crosshair is no
    // longer in the middle of the picture -- project it or the tasks become
    // guesswork.
    if (thirdPerson.enabled && h.ray) {
      _aim.copy(h.ray.origin).addScaledVector(h.ray.dir, hands.holdDist);
      hud.setCrosshairAt(thirdPerson.projectAim(_aim));
    } else hud.setCrosshairAt(null);

    if (hud.listOpen || hud.resultOpen) hud.setPrompt('');
    else if (spectator.enabled) hud.setPrompt(spectator.promptHtml());
    // The pointer lock lapses on Esc, on a tab switch, on a dev-server
    // reload: the keys do nothing until the canvas is clicked again, and the
    // strip has to say so or the hall reads as frozen.
    else if (!desktop.locked) hud.setPrompt(`<kbd>클릭</kbd> 화면을 클릭하면 조작이 시작됩니다 &nbsp;·&nbsp; 마우스 잠금 해제 상태`);
    else if (tasks.active) {
      hud.setPrompt(
        `<kbd>Q</kbd>중단 &nbsp; <kbd>R</kbd>+마우스 회전 &nbsp; <kbd>휠</kbd>거리 &nbsp; <kbd>Ctrl</kbd>앉기 &nbsp; <kbd>V</kbd>시점 &nbsp; <kbd>Tab</kbd>목록`,
      );
    } else if (inRange) {
      hud.setPrompt(
        `<kbd>E</kbd> ${near.station.spec.title} 시작 &nbsp;·&nbsp; 또는 받침대의 START 버튼을 클릭 &nbsp;·&nbsp; <kbd>Ctrl</kbd> 앉기 &nbsp;·&nbsp; <kbd>G</kbd> 통과 &nbsp;·&nbsp; <kbd>V</kbd> 3인칭`,
      );
    } else {
      hud.setPrompt(
        `<kbd>WASD</kbd> 이동 &nbsp; <kbd>Tab</kbd> 임무 목록 &nbsp; <kbd>C</kbd> 수집 &nbsp; <kbd>Y</kbd> 환경 &nbsp; <kbd>L</kbd> 라벨링 &nbsp; <kbd>B</kbd> 데이터셋 &nbsp; <kbd>N</kbd> 카메라 &nbsp; <kbd>H</kbd> 창 정리`,
      );
    }
  }

  // The ground under the operator, on the facility plate: what the card
  // will say about this spot, read live.
  if (terrain) {
    fieldReadT += dt;
    if (fieldReadT > 0.25) {
      fieldReadT = 0;
      const hp = engine.headPosition(_head);
      const s = terrain.surfaceAt(hp.x, hp.z);
      hud.setField(
        `고도 ${terrain.groundY(hp.x, hp.z).toFixed(1)} m · 경사 ${Math.round(terrain.slopeAt(hp.x, hp.z) * 57.3)}° · ` +
          `노면 ${s === 'road' ? '도로' : s === 'mud' ? '진흙' : s === 'snow' ? '적설' : s === 'ice' ? '빙판' : '야지'} · ${terrain.weather.ko} · 시정 ${Math.round(terrain.weather.visibility)} m${terrain.conditionEvent ? ` · ${terrain.conditionEvent.ko}` : ''}`,
      );
    }
  }

  // A monitor watching a headset shows that recording growing, not its own
  // idle counters -- the runner's counts ride in every task report.
  if (spectator.enabled && net.remoteTask?.stats) hud.setStats({ ...net.remoteTask.stats, recording: true });
  else hud.setStats({ ...logger.stats, recording: logger.recording });

  if (tasks.active) {
    panel.attachTo(tasks.active.station);
    panel.update(
      tasks.active.spec,
      tasks.steps,
      tasks.steps[tasks.stepIndex]?.hint || '',
      tasks.time,
    );
  }

  /* ---- stats readout ------------------------------------------------ */
  // renderer.info holds last frame's numbers at this point, which is what we
  // want: they pair with the interval we just measured.
  if (statsEl) {
    statsMs += dt * 1000;
    statsN++;
    statsT += dt;
    statsCalls += engine.renderer.info.render.calls;
    statsTris += engine.renderer.info.render.triangles;
    engine.renderer.info.reset();
    if (statsT > 0.5) {
      const r = { calls: Math.round(statsCalls / statsN), triangles: statsTris / statsN };
      const ms = statsMs / statsN;
      statsEl.textContent =
        `${ms.toFixed(1)} ms  ${(1000 / ms).toFixed(0)} fps
` +
        `${r.calls} calls  ${(r.triangles / 1000).toFixed(0)}k tris
` +
        `geom ${engine.renderer.info.memory.geometries}  tex ${engine.renderer.info.memory.textures}`;
      statsT = 0;
      statsN = 0;
      statsMs = 0;
      statsCalls = 0;
      statsTris = 0;
    }
  }
});

/* ================================================================== */
/* boot screen                                                         */
/* ================================================================== */

const boot = document.getElementById('boot');
const btnDesktop = document.getElementById('btn-desktop');
const btnVR = document.getElementById('btn-vr');
const vrStatus = document.getElementById('vr-status');
const btnSpectate = document.getElementById('btn-spectate');
const spectateStatus = document.getElementById('spectate-status');

// Every program the first frame would compile -- the terrain with its detail
// maps, a wind shader per canopy material, the shadow variants -- is compiled
// now, while the boot card is still up. Left to the first frame it was a
// 0.6-1.1 s stall on a desktop GPU the moment the hall appeared, during
// which the first key presses went nowhere and the mouse felt stuck.
const shadersReady = engine.renderer.compileAsync
  ? engine.renderer.compileAsync(engine.scene, engine.camera).catch((e) => console.warn('[realism] precompile skipped', e))
  : Promise.resolve();

engine.supportsVR().then((ok) => {
  // Assets are in by the time this runs, so the download narration above is
  // finished with; this is the line the operator acts on.
  bootStatus.seal();
  // "Headset" here means a standalone one browsing on its own. A PC with a
  // VR runtime installed (Link, SteamVR) also answers yes to WebXR, but it is
  // a monitor with a headset attached, not the visitor's device: it keeps the
  // VR button, and stays the monitor for the pairing and the spectating.
  hasVR = ok && HEADSET;
  // A headset's own browser: the pointer is a laser, so the card grows and
  // the keyboard legend goes.
  boot.classList.toggle('headset', HEADSET);
  if (ok) {
    btnVR.disabled = false;
    // A headset opened this page in its own browser. Without a code yet the
    // next thing is to type one; with one, the next thing is the visor.
    vrStatus.textContent = !HEADSET
      ? 'PC VR 런타임 감지됨 · 여기서도 VR로 입장할 수 있습니다'
      : sessionCode
        ? `세션 ${sessionCode} · 여기서 VR로 입장하면 PC가 자동으로 관전합니다`
        : 'Quest Browser 감지됨 · 아래에 PC 화면의 인증코드를 넣으세요';
    // A headset that came in by code has a monitor listening: its voice is
    // the natural thing to send, so the box is ticked before the visor goes
    // on (the mic prompt lands on the click, outside VR, where it is easy).
    if (sessionCode && HEADSET && bootVoice && !bootVoice.checked) {
      bootVoice.checked = true;
      const lbl = document.getElementById('boot-voice-label');
      if (lbl) lbl.textContent = 'PC에 음성 전달';
    }
  } else {
    vrStatus.textContent = HEADSET
      ? 'WebXR을 열 수 없음 — 브라우저 권한/설정을 확인하세요'
      : 'WebXR 헤드셋 없음 — 데스크톱으로 체험하세요';
  }
  // The code box is the headset's next move whether or not XR answered yet.
  if (!sessionCode && HEADSET) wantCode();
  updateBootButtons();
  // A monitor opened on the spectate link needs no click: nothing it does
  // asks for a gesture (no pointer lock, no mic), and the exhibition screen
  // has no keyboard at it anyway. A headset is never a monitor, whatever the
  // link said -- it gets the boot card with VR lit.
  if (spectateOnLoad && !HEADSET && !boot.classList.contains('hidden')) enterSpectate();
});

function enterHall(withConsole = true) {
  boot.classList.add('hidden');
  hud.show();
  audio.resume();
  // If the precompile is still running the first frame will wait on it; say so
  // rather than showing a frozen picture.
  shadersReady.then?.(() => {}, () => {});
  // Inside the click: the audio graph needs a gesture, and so does the mic.
  voice.resume();
  if (bootVoice?.checked && partyOn) voice.enable();
  engine.start();
  // The console comes up with the room: the first thing a visitor sees is the
  // rig looking at itself through its own cameras.
  if (!withConsole) return;
  hud.toast(`${BRAND.name} 입장`, 'info', `${BRAND.en} · ${site ? BRAND.where : 'FALLBACK HANGAR'}`);
  if (terrain) {
    hud.toast(`기상 ${terrain.weather.ko}`, 'info', `WEATHER · ${terrain.weather.en.toUpperCase()} · 카드에 기록됩니다`);
    // Wind in the trees, rain on the tarp: the field has a sound the office
    // does not, and it is the cheapest thing that says "outside".
    audio.style = terrain.weather.rain ? 'rain' : 'field';
    audio.ambient(true);
  }
  openPanel('capture', true);
  openPanel('cameras', true);
  spatial.recenter();
}

/**
 * Watch the room instead of working in it. The windows stay closed: they
 * would hang around the desktop rig, which is not where the camera is.
 */
function enterSpectate() {
  if (spectator.enabled) return;
  spectator.setEnabled(true);
  party.setMode('spectator');
  operator?.setVisible(false);
  hud.setSpectator(true);
  // Until there is somebody to watch the monitor walks the hall itself.
  desktop.enabled = true;
  enterHall(false);
  hud.toast('관전 모드', 'info', 'SPECTATOR · 헤드셋 시점을 이 화면에');
  // Hear the operator without asking this screen for a microphone. A page
  // that opened itself (the spectate link, the auto-switch) has had no
  // gesture yet, so the audio graph is asleep until somebody touches it.
  voice.listen();
  if (voice.listener.context?.state === 'suspended') {
    hud.toast('소리를 들으려면 화면을 한 번 클릭하세요', 'info', 'AUDIO · CLICK ONCE');
    const wake = () => {
      audio.resume();
      voice.resume();
    };
    addEventListener('pointerdown', wake, { once: true });
    addEventListener('keydown', wake, { once: true });
  }
  // An exhibition monitor must not doze off. The lock lapses with the tab,
  // so it is taken again whenever the page comes back into view.
  const lock = async () => {
    try {
      wakeLock = await navigator.wakeLock?.request('screen');
    } catch {
      /* denied, or not a secure context */
    }
  };
  lock();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && spectator.enabled) lock();
  });
  // ...and a cursor parked on the picture is not part of the show.
  let idleT = null;
  const park = () => {
    document.body.classList.remove('cursor-idle');
    clearTimeout(idleT);
    idleT = setTimeout(() => document.body.classList.add('cursor-idle'), 3000);
  };
  addEventListener('mousemove', park);
  park();
}
let wakeLock = null;

/* ---- recording the monitor's picture --------------------------------- */
//
// The spectator view is the highlight reel of an exhibition: what the visitor
// saw and did, from their own eyes or over their shoulder. R records the
// canvas (with the operator's voice mixed in when we are hearing it) and
// hands back a WebM when stopped. The DOM captions are not in the picture;
// the recording is the room, not the dashboard.
let screenRecorder = null;
let screenChunks = [];
function toggleScreenRecording() {
  if (screenRecorder) {
    screenRecorder.stop();
    return false;
  }
  if (typeof MediaRecorder !== 'function' || !engine.renderer.domElement.captureStream) {
    hud.toast('이 브라우저는 화면 녹화를 지원하지 않습니다', 'warn');
    return false;
  }
  const stream = engine.renderer.domElement.captureStream(30);
  try {
    const ctx = voice.listener.context;
    if (ctx && voice.listener.gain) {
      const dest = ctx.createMediaStreamDestination();
      voice.listener.gain.connect(dest);
      for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
    }
  } catch {
    /* video only */
  }
  const type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  try {
    screenRecorder = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 6e6 } : undefined);
  } catch (e) {
    hud.toast('녹화를 시작할 수 없습니다', 'bad', String(e?.message || e).slice(0, 40));
    return false;
  }
  screenChunks = [];
  const started = new Date();
  screenRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size) screenChunks.push(e.data);
  };
  screenRecorder.onstop = () => {
    const blob = new Blob(screenChunks, { type: type || 'video/webm' });
    const name = `aaf-watch-${started.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.webm`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    screenRecorder = null;
    hud.el.hud.classList.remove('recording');
    hud.toast('녹화 저장됨', 'ok', `${name} · ${(blob.size / 1e6).toFixed(1)} MB`);
  };
  screenRecorder.start(1000);
  hud.el.hud.classList.add('recording');
  hud.toast('화면 녹화 시작', 'warn', 'REC · R 로 정지 · WebM');
  return true;
}
const screenRecording = () => !!screenRecorder;

/** The audience caption, refreshed ten times a second while spectating. */
let ltAcc = 0;
function updateLowerThird(dt) {
  ltAcc += dt;
  if (ltAcc < 0.1) return;
  ltAcc = 0;
  const p = spectator.target;
  const rt = net.remoteTask;
  const entry = rt ? net._entry(rt.id) : null;
  let signal = 'live';
  let note = '';
  if (!party.connected) {
    signal = 'down';
    note = party.denied ? '세션 코드 만료 · 새로고침' : '릴레이 재접속 중';
  } else if (p) {
    const age = net.ageOf(p.id);
    if (age > 1.5) {
      signal = 'stale';
      note = `신호 지연 ${age.toFixed(1)}s`;
    }
  }
  // Healthy: say how far away the relay is, since that is the picture's lag.
  if (signal === 'live' && party.rtt !== null) note = `${Math.round(party.rtt * 1000)} ms`;
  const i = rt?.steps ? rt.steps.findIndex((s) => s.state === 'active') : -1;
  hud.setLowerThird({
    signal,
    note,
    // The clock goes red past the task's own par, stretched the way the rank does.
    over: !!(entry && rt && rt.time + (net._now - (rt.at ?? net._now)) > (entry.spec.par || 45) * 1.4),
    // The operator's voice, if the headset has its mic on and we are listening.
    mic: p && voice.isOn(p.id) ? voice.levelOf(p.id) : null,
    name: p ? p.name : '헤드셋 대기',
    mode: p ? (p.mode === 'vr' ? 'VR' : 'DESKTOP') : '',
    task: entry
      ? entry.spec.title
      : p
        ? '임무 대기 · 베이로 이동 중'
        : spectator.tourStation
          ? `베이 순회 · ${String(spectator.tourStation.spec.index).padStart(2, '0')} ${spectator.tourStation.spec.title}` +
            (party.code ? ` · 코드 ${party.code}` : '')
          : party.code
            ? `헤드셋에서 코드 ${party.code} 입력`
            : `방 ${party.room}`,
    step: i >= 0 ? `${i + 1}/${rt.steps.length}` : '',
    label: i >= 0 ? rt.steps[i].label : '',
    time: rt ? rt.time + (net._now - (rt.at ?? net._now)) : null,
  });
}

/** Keys that still mean something while the picture belongs to someone else. */
function spectateKey(code) {
  switch (code) {
    case 'KeyV': {
      const v = spectator.toggleView();
      hud.toast(v === 'pov' ? '1인칭 · 헤드셋 시점' : '3인칭 · 어깨 너머', 'info', 'SPECTATOR · V');
      break;
    }
    case 'KeyP': {
      const p = spectator.cycle();
      if (!p) hud.toast('관전할 동료가 없습니다', 'warn', 'SPECTATOR · ALONE');
      break;
    }
    case 'KeyT':
      toggleVoice();
      break;
    case 'KeyE':
      hud.hideResult();
      break;
    case 'KeyR':
      toggleScreenRecording();
      break;
    case 'Slash':
      hud.toggleHelp();
      break;
    case 'KeyI':
      spectator.insetEnabled = !spectator.insetEnabled;
      hud.toast(spectator.insetEnabled ? '헤드셋 시점 인셋 켜짐' : '헤드셋 시점 인셋 꺼짐', 'info', 'INSET · I');
      break;
    case 'KeyF':
      if (document.fullscreenElement) document.exitFullscreen?.();
      else document.documentElement.requestFullscreen?.().catch?.(() => {});
      break;
    case 'KeyM':
      audio.muted = !audio.muted;
      hud.toast(audio.muted ? '음소거' : '음향 ON', 'info');
      break;
    case 'Tab': {
      const open = hud.toggleList();
      if (open) hud.buildList(TASKS, tasks.records, () => hud.toggleList(false));
      break;
    }
    default: {
      // 1-8: with a headset on screen the picture is theirs; otherwise go
      // and look at that bay (the tour, if it was running, has just been
      // touched off and resumes after the idle wait).
      const d = /^Digit([1-8])$/.exec(code);
      if (d) jumpToBay(Number(d[1]) - 1);
      break;
    }
  }
}

/** Put the monitor's own camera at a bay, when nobody is being watched. */
function jumpToBay(i) {
  const st = factory.stations[i];
  if (!st) return;
  if (spectator.target) {
    hud.toast('헤드셋 시점을 따라가는 중', 'info', '대상 전환은 P');
    return;
  }
  goToStation(st);
  hud.toast(`${st.spec.title} 베이`, 'info', `BAY ${String(st.spec.index).padStart(2, '0')} · 1–8`);
}
// With somebody to watch the desktop controls are off, and so is their key
// handler; these few keys keep working regardless.
addEventListener('keydown', (e) => {
  if (!spectator.enabled || desktop.enabled || e.repeat) return;
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'Tab') e.preventDefault();
  spectateKey(e.code);
});

btnDesktop.onclick = () => {
  desktop.enabled = true;
  enterHall();
  desktop.lock();
  hud.toast('작전 개시', 'info', '8개 임무 구역 · 자유 이동');
};

btnSpectate?.addEventListener('click', enterSpectate);

/**
 * Open the visor. From the button the hall comes up first and a refused
 * session falls back to the desktop rig, as before. From the code join on a
 * headset (`fallbackToDesktop: false`) the session is asked for first and
 * nothing else moves if it is refused -- the visitor is still on the boot
 * card with the VR button lit, not stranded in a desktop hall with no mouse.
 * @param {{fallbackToDesktop?: boolean}} [o]
 * @returns {Promise<boolean>} whether the session opened
 */
async function startVR({ fallbackToDesktop = true } = {}) {
  // Already in the hall (a return after the session ended): nothing to open.
  const inHall = boot.classList.contains('hidden');
  if (fallbackToDesktop && !inHall) enterHall();
  try {
    await engine.enterVR();
  } catch (e) {
    if (!fallbackToDesktop) return false;
    hud.toast('VR 세션 시작 실패', 'bad', String(e.message || e).slice(0, 40));
    desktop.enabled = true;
    desktop.lock();
    return false;
  }
  if (!fallbackToDesktop && !inHall) enterHall();
  hud.setXR(true);
  return true;
}
btnVR.onclick = () => startVR();
// A standalone headset back in 2D: the session ended (visor off for a while,
// Exit on the controller). The boot card is gone, so the way back is one big
// button over the picture; the session and the room are untouched.
const xrReturn = document.getElementById('xr-return');
xrReturn?.addEventListener('click', async () => {
  const ok = await startVR({ fallbackToDesktop: false });
  if (!ok) hud.toast('VR 세션을 다시 열지 못했습니다', 'bad', '바이저를 쓴 채로 다시 눌러 보세요');
});

let xrOnboarded = false;
engine.on('modechange', (m) => {
  hud.setXR(m === 'xr');
  desktop.enabled = m !== 'xr';
  xrReturn?.classList.toggle('hidden', m === 'xr' || !HEADSET || spectator.enabled);
  if (m === 'xr') {
    // The rig is already standing at the spawn the site nominated (or wherever
    // the desktop walk left it). This used to reset it to (0, 0, 5) -- the
    // procedural hangar's "five metres back from the hub" -- which in the
    // office is a point inside a partition, outside the walk mask, facing a
    // wall. Only the hangar wants that spot.
    if (!site) engine.rig.position.set(0, 0, 5);
    // The desktop controls write the rig's yaw every frame and nothing else
    // does, so before the first desktop frame ever runs the rig faces +Z no
    // matter what `spawnYaw` says. Hand the yaw over explicitly, so the headset
    // comes up looking down the aisle the way the desktop preview does.
    engine.rig.rotation.y = desktop.yaw;
    snapArmed = true;
    // The rig only knows where the operator is standing once the session has
    // produced a pose, so the windows are re-laid out a beat later.
    setTimeout(() => spatial.recenter(), 500);
    // The room comes up through a fade, not a cut.
    comfort.blink(0.5);
    // The two things a first-time visitor cannot guess, once, a beat apart.
    if (!xrOnboarded) {
      xrOnboarded = true;
      setTimeout(() => hud.toast('왼쪽 스틱 이동 · 오른쪽 스틱 회전 · 앞으로 밀면 텔레포트', 'info', 'MOVE · TURN · TELEPORT'), 1500);
      setTimeout(() => hud.toast('왼손목을 얼굴 쪽으로 돌리면 메뉴', 'info', '임무 시작 · 중단 · 다음 베이 · 콘솔'), 4800);
    }
  } else {
    // ...and back again: snap turns moved the rig's yaw, and the desktop
    // controls would otherwise overwrite it with the stale value on the next
    // frame, wrenching the view round the moment the headset comes off.
    desktop.yaw = engine.rig.rotation.y;
  }
});

// Expose a handle for the exhibition operator / debugging.
window.AAF = {
  engine, world, tasks, logger, factory, hands, hud, panel, capture, dataWall, props,
  atmosphere, site, siteId, terrain, groundAt, operator, thirdPerson, setThirdPerson,
  spatial, annotations, multicam, synthetic, contact, actors, proximity, energy, localization, casualty, casualtyAction, patrolCharge, safety, safetyStop, perception: () => perception, detectionMemory: () => detectionMemory, interventions: () => interventions, prof, demo, twin, openPanel, scenarioDirector, campaign, incidentReviews,
  // The lobby humanoid arrives from its own async load; read it late.
  get replay() { return replay; },
  replayEpisode,
  // Headset tuning and locomotion, reachable from the console: the exhibition
  // machine is a browser with no dev tools open until something is wrong, and
  // forcing a profile or checking where the walk mask says you may stand is
  // exactly what you want to do then.
  questProfile, comfort, teleport, toast3d, net, party, voice, goToPeer, spectator, enterSpectate, desktop,
  // The pairing flow, for the smoke test and the console: no reloads in it.
  joinByCode, joinRoom, startVR,
  abortTask, goToNextBay, goToStation, stepCard, tryStartNearby, toggleScreenRecording, screenRecording,
  audio, setUiScale, setHighContrast, setVignette,
  view, setEyeOffset, setTurnMode, setHandedness,
  walk: {
    test: (x, z) => (walkTest ? walkTest(x, z) : true),
    // Swap the mask from the console (or a test) without reloading the site.
    setTest(fn) { walkTest = fn; },
    get bounds() { return walkBounds; },
  },
  panels: { capturePanel, annotatePanel, datasetPanel, coveragePanel, incidentPanel, aarPanel, interventionPanel, cameraPanel, settingsPanel, conditionsPanel, cardPanel, questPanel, keyboard, wristMenu },
  // The packaging layer: cards, the bounty board, the session's identity.
  quests, session, cards: { session: () => buildSessionCard(cardContext()), episode: (ep) => buildEpisodeCard(ep, cardContext()) },
};

// `?smoke=xr` runs the headset smoke test on boot and leaves its verdict in
// the document, which is what `npm run test:xr` reads out of a headless
// browser: there is no headset on the build machine, and the checks are the
// things that were wrong on a real one. Dev server only -- the file is not in
// the bundle, so the import is a no-op in a production build.
if (new URLSearchParams(location.search).get('smoke') === 'xr') {
  // Built from a variable so the bundler cannot resolve it: a literal path
  // here got the test compiled into the production bundle, and QuestProfile
  // split out into a chunk of its own to be shared with it.
  const smokePath = '/dev/xr-smoke.js';
  import(/* @vite-ignore */ smokePath)
    .then((t) => t.run())
    .then((r) => {
      const el = document.createElement('pre');
      el.id = 'smoke-result';
      el.textContent = JSON.stringify(r);
      document.body.appendChild(el);
      document.title = `SMOKE ${r.failed ? 'FAIL' : 'OK'} ${r.passed}/${r.passed + r.failed}`;
    })
    .catch((e) => {
      const el = document.createElement('pre');
      el.id = 'smoke-result';
      el.textContent = JSON.stringify({ error: String(e && e.stack || e) });
      document.body.appendChild(el);
      document.title = 'SMOKE ERROR';
    });
}

import * as THREE from 'three';
import { Engine } from './core/Engine.js';
import { DesktopControls } from './core/DesktopControls.js';
import { HandSystem } from './core/Hands.js';
import { InteractionWorld, Knob } from './core/Interactables.js';
import { Operator } from './core/Operator.js';
import { ThirdPerson } from './core/ThirdPerson.js';
import { ActionLogger } from './data/ActionLogger.js';
import { Factory } from './world/Factory.js';
import { preloadModels } from './world/assets.js';
import { Atmosphere } from './world/Atmosphere.js';
import { Site, PANGYO } from './world/Site.js';
import { Comfort } from './core/Comfort.js';
import { QuestProfile } from './core/QuestProfile.js';
import { Clearance } from './world/Clearance.js';
import { Wayfinding } from './world/Wayfinding.js';
import { collectProtected, collectExposed, mergeStatics } from './world/mergeStatics.js';
import { loadEnvironment, chamferEdges, dressMaterials, tuneShadows, ContactShadows } from './world/Realism.js';
import { TaskEngine } from './tasks/TaskEngine.js';
import { TASKS } from './tasks/index.js';
import { CaptureViz } from './viz/CaptureViz.js';
import { SkeletonScope } from './viz/SkeletonScope.js';
import { DataWall } from './viz/DataWall.js';
import { Hud } from './ui/Hud.js';
import { WorldPanel } from './ui/WorldPanel.js';
import { Audio } from './ui/Audio.js';
import { SpatialUI } from './ui/xr/SpatialUI.js';
import { Keyboard3D } from './ui/xr/Keyboard3D.js';
import { WristMenu } from './ui/xr/WristMenu.js';
import { CapturePanel } from './ui/xr/panels/CapturePanel.js';
import { AnnotatePanel } from './ui/xr/panels/AnnotatePanel.js';
import { DatasetPanel } from './ui/xr/panels/DatasetPanel.js';
import { CameraPanel } from './ui/xr/panels/CameraPanel.js';
import { MultiCam } from './viz/MultiCam.js';
import { AnnotationStore } from './data/Annotations.js';
import { TUNING, LAYOUT } from './config.js';

/* ================================================================== */
/* bootstrap                                                           */
/* ================================================================== */

const engine = new Engine(document.getElementById('app'));
const desktop = new DesktopControls(engine);
const hands = new HandSystem(engine, desktop);
const thirdPerson = new ThirdPerson(engine);
// Stick locomotion narrows the view; see core/Comfort.js for why.
const comfort = new Comfort(engine);
// The headset gets a cut-down profile: two eyes inside 13.9 ms is a different
// budget from one eye on a monitor. `detailRange` is read by the frame loop.
let detailRange = 5.6;
const questProfile = new QuestProfile(engine, (p) => {
  detailRange = p.detail;
  engine.renderer.shadowMap.needsUpdate = true;
});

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
const audio = new Audio();
const panel = new WorldPanel(engine.scene);

// Authored GLBs replace any procedural prop they are listed for; with no
// manifest present this resolves instantly and the hall builds itself.
await preloadModels();

// The environment is a captured location by default; ?site=none falls back to
// the procedural hangar, which is still useful for a headset-free kiosk.
const useSite = new URLSearchParams(location.search).get('site') !== 'none';
let site = null;
if (useSite) {
  try {
    site = await Site.load(engine, PANGYO);
    site.clearZone();
  } catch (e) {
    console.warn('[site] failed to load, falling back to the procedural hall', e);
    site = null;
  }
}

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
  const clearance = (() => {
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
  engine.rig.position.set(site.spec.spawn[0], 0, site.spec.spawn[1]);
  desktop.yaw = site.spec.spawnYaw ?? 0;
  engine.scene.fog = null;
  // The sky dome is added below, once the atmosphere exists.
  engine.camera.far = 120;
  engine.camera.updateProjectionMatrix();
}

// Wayfinding. Only on a real site: the procedural hall is one room and you can
// see every bay from the door.
const wayfinding = site
  ? new Wayfinding(engine.scene, {
      legs: site.spec.legs,
      stations: site.spec.stations,
      tasks: TASKS,
      floorY: site.spec.floorY,
    })
  : null;

const atmosphere = new Atmosphere(engine);
// Office ceilings are 2.6 m; keep the motes under them so they read as dust in
// the room rather than as weather.
atmosphere.addDust(420, site ? 2.9 : 0);
// The office is open to the sky by design, so there has to be a sky.
if (site) atmosphere.addSky();
// A real interior already has bounced light; the probe only needs to supply
// specular, and too much of it flattens the office's own shading.
//
// Which probe matters more than how much of it. A procedurally generated room
// surrounds every material with the same flat white, and that single fact is
// most of what makes a WebGL scene read as computer graphics -- so the default
// is a captured warehouse, with the procedural room kept as the fallback for
// when the HDRI has not been fetched (`npm run assets:hdri`).
const REAL = new URLSearchParams(location.search).get('real') !== '0';
if (REAL) {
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

const tasks = new TaskEngine({ world, logger, factory, hud, audio });

// Station props are built into rotated groups, so their world matrices have to
// be current before any grabbable is re-parented into world space.
engine.scene.updateMatrixWorld(true);
TASKS.forEach((spec, i) => tasks.register(spec, factory.stations[i]));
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
  const stationBits = factory.stations.flatMap((s) => [s.lamp, s.halo, s.startBtn]);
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
}

// Every bay gets a physical START button on its pedestal.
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
logger.annotate = (id) => annotations.metaFor(id);

const spatial = new SpatialUI(engine, hands, {
  audio,
  haptic: (hand, s, ms) => {
    if (engine.mode === 'xr') hands.pulse(hand, s, ms);
  },
});

// The camera rig must not film the console, or the feeds recurse.
const multicam = new MultiCam(engine, hands, { hide: [spatial.root] });

// Where each window parks the first time it is opened.
const SLOT = {
  capture: { angle: -0.74, dist: 1.22, dy: -0.04 },
  annotate: { angle: 0, dist: 1.42, dy: -0.06 },
  dataset: { angle: 0.74, dist: 1.24, dy: -0.04 },
  cameras: { angle: 0, dist: 1.62, dy: 0.54 },
};

function exportDataset() {
  if (logger.download()) {
    hud.toast('데이터셋 저장됨', 'info', `${logger.archive.length} EPISODES · JSONL`);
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
  onOpenDataset: () => openPanel('dataset', true),
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const datasetPanel = new DatasetPanel({
  store: annotations,
  logger,
  onOpenEpisode: (id) => {
    const a = annotations.get(id);
    if (!a) return;
    annotatePanel.setEpisode(a, { play: false });
    openPanel('annotate', true);
  },
  onExport: exportDataset,
  onToast: (m, k, s) => hud.toast(m, k, s),
});
const cameraPanel = new CameraPanel({ multicam, logger, store: annotations });
const wristMenu = new WristMenu({
  logger,
  store: annotations,
  onPick: (id) => (id === 'recenter' ? spatial.recenter() : openPanel(id)),
});

for (const p of [capturePanel, annotatePanel, datasetPanel, cameraPanel, keyboard, wristMenu]) {
  spatial.add(p);
}

// A field taking focus summons the keyboard under the window it belongs to,
// tilted back like something lying on a desk.
spatial.onKeyTargetChange = (target) => {
  keyboard.bind(target);
  if (!target) return;
  spatial.place(keyboard, { dist: 0.78, dy: -0.46 });
  keyboard.group.rotateX(0.5);
  keyboard.pinned = true;
};

/** Toggle one of the console windows, parking it if it has never been moved. */
function openPanel(id, forceOpen = false) {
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
  if (!p.pinned) spatial.place(p, SLOT[id] || { dist: 1.3 });
  return true;
}

/* ================================================================== */
/* audio + logging feedback                                            */
/* ================================================================== */

const buzz = (strength, ms) => {
  if (engine.mode !== 'xr') return;
  for (const h of hands.active) if (h.active) hands.pulse(h, strength, ms);
};
world.on('grasp', () => {
  audio.play('grab');
  buzz(0.35, 30);
});
world.on('snap', () => {
  audio.play('snap');
  buzz(0.8, 70);
});
world.on('press', () => {
  audio.play('press');
  buzz(0.5, 25);
});
world.on('latch', () => {
  audio.play('press');
  buzz(0.6, 45);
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
  openPanel('annotate', true);
  hud.toast('라벨링 대기', 'info', `${ann.segments.length} SEGMENTS PROPOSED`);
};

/* ================================================================== */
/* navigation                                                          */
/* ================================================================== */

function goToStation(st) {
  if (!st) return;
  if (engine.mode === 'xr') {
    engine.rig.position.set(st.standPoint.x, 0, st.standPoint.z);
    return;
  }
  desktop.teleport(st.standPoint.x, st.standPoint.z, st.position.x, st.position.z);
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
      if (tasks.active) {
        tasks.abort();
        hud.toast('임무 중단', 'warn');
      }
      break;
    case 'KeyM':
      audio.muted = !audio.muted;
      hud.toast(audio.muted ? '음소거' : '음향 ON', 'info');
      break;
    case 'KeyV':
      setThirdPerson(!thirdPerson.enabled);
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
    case 'KeyL':
      openPanel('annotate');
      break;
    case 'KeyB':
      openPanel('dataset');
      break;
    case 'KeyN':
      openPanel('cameras');
      break;
    case 'KeyH':
      spatial.recenter();
      hud.toast('창 모아보기', 'info', 'RECENTER WINDOWS');
      break;
    case 'KeyU':
      spatial.openPanels.forEach((p) => p.close());
      break;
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

let snapTurnCool = 0;
function xrLocomotion(dt) {
  const session = engine.renderer.xr.getSession();
  if (!session) return;

  // While a window is in hand the right stick pushes it away and pulls it
  // back, and you stand still: you are arranging the room, not walking it.
  if (spatial.drag) {
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp || gp.axes.length < 4 || src.handedness !== 'right') continue;
      if (Math.abs(gp.axes[3]) > 0.2) spatial.pushPull(-gp.axes[3] * dt * 1.8);
    }
    return;
  }

  let move = null;
  let turn = 0;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || gp.axes.length < 4) continue;
    const [, , ax, ay] = gp.axes;
    if (src.handedness === 'left') {
      if (Math.hypot(ax, ay) > 0.15) move = [ax, ay];
    } else if (Math.abs(ax) > 0.7) turn = Math.sign(ax);
  }

  snapTurnCool = Math.max(0, snapTurnCool - dt);
  if (turn && snapTurnCool === 0) {
    engine.rig.rotation.y -= turn * (Math.PI / 6);
    snapTurnCool = 0.3;
  }

  if (move) {
    const q = engine.camera.getWorldQuaternion(new THREE.Quaternion());
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q).setY(0).normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q).setY(0).normalize();
    const v = new THREE.Vector3()
      .addScaledVector(fwd, -move[1])
      .addScaledVector(right, move[0]);
    if (v.lengthSq() > 0) {
      v.normalize();
      const step = TUNING.walkSpeed * 0.8 * dt;
      const p = engine.rig.position;
      const px = p.x;
      const pz = p.z;

      // Same rule the desktop walk uses: try each axis on its own so a diagonal
      // into a wall slides along it instead of stopping dead.
      //
      // This used to clamp to `LAYOUT.hallW/hallD` -- the *procedural hangar's*
      // 34 x 26 m box, centred on the origin -- and consult no walk mask at
      // all. In the office that is wrong twice over: you walked through every
      // partition, and the box does not even cover the building (40.4 x 20.8 m,
      // nowhere near origin-centred), so the western bays sat outside it.
      // Test where the *head* would end up, not the rig origin.
      //
      // In a headset those are different points: the operator can physically
      // walk a metre across their guardian without the rig moving at all, so a
      // mask sampled at the rig would clear a doorway the person is nowhere
      // near -- or stop them dead in open floor. Offset by the roomscale
      // displacement and test the body.
      const ok = walkTest;
      const head = engine.headPosition(_walkHead);
      const offX = head.x - p.x;
      const offZ = head.z - p.z;
      const nx = px + v.x * step;
      const nz = pz + v.z * step;
      p.x = !ok || ok(nx + offX, pz + offZ) ? nx : px;
      p.z = !ok || ok(p.x + offX, nz + offZ) ? nz : pz;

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
const _rigPos = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _subject = new THREE.Vector3();
const _rotQ = new THREE.Quaternion();
const _rotE = new THREE.Euler(0, 0, 0, 'YXZ');
let armedStation = null;

engine.add((dt, t) => {
  if (engine.mode === 'xr') xrLocomotion(dt);
  else desktop.update(dt);

  hands.update(dt);
  // The console gets first refusal on every pointer: a click that lands on a
  // window must not also reach through it into the world behind.
  spatial.update(dt, t);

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
    operator?.update(
      dt,
      desktop.pitch,
      engine.rig.getWorldPosition(_rigPos),
      reach,
      hands.desktopModel.curl,
      desktop.crouch,
    );
    thirdPerson.update(dt, reach, operator ? operator.headWorld(_subject) : null);

    // A boom that has been squeezed against a wall is inside the robot; drop
    // the body rather than render the inside of its own shoulder.
    operator?.setOccluding(thirdPerson.enabled && thirdPerson.tooClose);
  }

  world.update(dt);
  tasks.update(dt);
  logger.update(dt);
  factory.update(dt, t);
  factory.followShadow(engine.headPosition(_head));
  atmosphere.update(dt);
  contactShadows?.update(site ? site.spec.floorY ?? 0 : 0);
  capture.update(dt);
  scope.update(dt);
  comfort.update(dt);
  multicam.update(dt);
  capturePanel.status.task = tasks.active?.spec.title || '';
  dataWall.update(dt, {
    ...logger.totals,
    recording: logger.recording,
    mode: engine.mode === 'xr'
      ? hands.xrHands.some((h) => h.kind === 'hand') ? 'VR · HAND TRACKING' : 'VR · CONTROLLERS'
      : thirdPerson.enabled ? 'DESKTOP · THIRD PERSON' : 'DESKTOP · MOUSE',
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

  if (!tasks.active) {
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
        `<kbd>WASD</kbd> 이동 &nbsp; <kbd>Tab</kbd> 임무 목록 &nbsp; <kbd>C</kbd> 수집 &nbsp; <kbd>L</kbd> 라벨링 &nbsp; <kbd>B</kbd> 데이터셋 &nbsp; <kbd>N</kbd> 카메라 &nbsp; <kbd>H</kbd> 창 정리`,
      );
    }
  }

  hud.setStats({ ...logger.stats, recording: logger.recording });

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

engine.supportsVR().then((ok) => {
  if (ok) {
    btnVR.disabled = false;
    vrStatus.textContent = 'Quest Browser 감지됨 · 컨트롤러/핸드트래킹';
  } else {
    vrStatus.textContent = 'WebXR 헤드셋 없음 — 데스크톱으로 체험하세요';
  }
});

function enterHall() {
  boot.classList.add('hidden');
  hud.show();
  audio.resume();
  engine.start();
  // The console comes up with the room: the first thing a visitor sees is the
  // rig looking at itself through its own cameras.
  openPanel('capture', true);
  openPanel('cameras', true);
  spatial.recenter();
}

btnDesktop.onclick = () => {
  desktop.enabled = true;
  enterHall();
  desktop.lock();
  hud.toast('작전 개시', 'info', '8개 임무 구역 · 자유 이동');
};

btnVR.onclick = async () => {
  enterHall();
  try {
    await engine.enterVR();
    hud.setXR(true);
  } catch (e) {
    hud.toast('VR 세션 시작 실패', 'bad', String(e.message || e).slice(0, 40));
    desktop.enabled = true;
    desktop.lock();
  }
};

engine.on('modechange', (m) => {
  hud.setXR(m === 'xr');
  desktop.enabled = m !== 'xr';
  if (m === 'xr') {
    engine.rig.position.set(0, 0, 5);
    // The rig only knows where the operator is standing once the session has
    // produced a pose, so the windows are re-laid out a beat later.
    setTimeout(() => spatial.recenter(), 500);
  }
});

// Expose a handle for the exhibition operator / debugging.
window.AAF = {
  engine, world, tasks, logger, factory, hands, hud, panel, capture, dataWall,
  atmosphere, site, operator, thirdPerson, setThirdPerson,
  spatial, annotations, multicam, openPanel,
  // Headset tuning and locomotion, reachable from the console: the exhibition
  // machine is a browser with no dev tools open until something is wrong, and
  // forcing a profile or checking where the walk mask says you may stand is
  // exactly what you want to do then.
  questProfile, comfort,
  walk: {
    test: (x, z) => (walkTest ? walkTest(x, z) : true),
    get bounds() { return walkBounds; },
  },
  panels: { capturePanel, annotatePanel, datasetPanel, cameraPanel, keyboard, wristMenu },
};

/**
 * Smoke test for the party, end to end, in one page.
 *
 * The page joins its room through the real relay on the dev server; this then
 * opens a second, raw WebSocket into the same room as a fake peer and drives
 * the wire protocol by hand from both ends -- what a second operator's machine
 * would send, and what ours must send back. Asserted:
 *
 *   - the relay pairs the two, and the page answers a state request
 *   - a peer's pose puts a glove and a visor in the room and a remote hand in
 *     the hand list
 *   - a peer's grab holds the object here, the object follows their hand, a
 *     release lets go, a snap seats it, a grab out of the socket extracts it
 *   - our own grab and release are broadcast with the object's registry index
 *   - a peer's task is mirrored on the signage and closed out with a result
 *   - our own task start and abort are broadcast with the seed
 *   - a spectator draws the frame from the peer's head, sends no poses, and
 *     hands the picture back when the peer leaves
 *   - a peer leaving takes its hands with it
 *   - a session code joins by code, carries the room back, and a wrong one
 *     is refused for good
 *
 * Run from the page console (with `?room=<something unused>`):
 *   const t = await import('/dev/mp-smoke.js'); await t.run();
 * or headless: `npm run test:mp`.
 */
import * as THREE from 'three';
import { Party } from '../src/net/Party.js';

const TAG = '[smoke]';

export async function run() {
  const A = window.AAF;
  if (!A) throw new Error('window.AAF is not up yet');
  const { engine: E, world: W, hands: HS, tasks: T, factory: F, panel, net, party, voice, logger } = A;

  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    const line = `${TAG} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`;
    if (ok) console.log(line);
    else console.error(line);
  };
  const near = (a, b, eps) => Math.abs(a - b) <= eps;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 3000) => {
    const t0 = performance.now();
    while (!f()) {
      if (performance.now() - t0 > ms) return false;
      await sleep(15);
    }
    return true;
  };

  document.getElementById('boot')?.classList.add('hidden');
  document.getElementById('hud')?.classList.remove('hidden');

  // Run the frame loop without rendering: the world and the party step from
  // here, and none of what is asserted needs a picture.
  const tick = (n = 1, dt = 1 / 60) => {
    for (let i = 0; i < n; i++) for (const u of E._updaters) u(dt, i * dt, null);
  };
  let ticker = setInterval(() => tick(1), 16);

  let ws = null;
  try {
    /* ---- 1. the page is in its room ------------------------------------ */
    check('page joined the room', await until(() => party.connected, 8000), `room=${party.room}`);

    /* ---- 2. a second operator arrives ---------------------------------- */
    const got = [];
    ws = new WebSocket(party.url);
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    await new Promise((r) => (ws.onopen = r));
    const send = (o) => ws.send(JSON.stringify(o));
    const msg = async (pred, ms = 3000) => {
      await until(() => got.some(pred), ms);
      return got.find(pred) || null;
    };
    send({ t: 'hello', name: 'ghost', mode: 'vr' });
    const welcome = await msg((m) => m.t === 'welcome');
    check('peer sees the page in the room', !!welcome && welcome.peers.some((p) => p.name === 'page'));
    check('page sees the peer', await until(() => net.count === 1) && net.describe() === 'ghost');
    const peerId = welcome?.id;
    const pageId = welcome?.peers[0]?.id;

    /* ---- 3. snapshot on request ----------------------------------------- */
    send({ t: 'need_state', to: pageId });
    const state = await msg((m) => m.t === 'state');
    check(
      'page answers a state request with every object',
      !!state && state.objects.length === W.grabbables.length && state.knobs.length === W.knobs.length,
    );

    /* ---- 4. pose: glove, visor, hand list -------------------------------- */
    const g = W.grabbables.find((x) => x.enabled && !x.frozen && !x.held);
    g.object.visible = true;
    const gp = g.object.getWorldPosition(new THREE.Vector3());
    const hp = gp.clone();
    hp.y += 0.08;
    const pose = (p, held = []) =>
      send({
        t: 'pose',
        h: [p.x, p.y + 0.5, p.z],
        hq: [0, 0, 0, 1],
        m: 'vr',
        hands: [{ id: 'right', k: 'controller', p: [p.x, p.y, p.z], q: [0, 0, 0, 1], g: held.length ? 1 : 0, mp: [p.x, p.y, p.z], mq: [0, 0, 0, 1], c: 0.3 }],
        held,
      });
    pose(hp);
    check('remote hand appears', await until(() => HS.remoteHands.some((h) => h.active)));
    tick(5);
    const rh = HS.remoteHands.find((h) => h.active);
    check('...in the hand list, as remote', !!rh && HS.active.includes(rh) && rh.kind === 'remote');
    check('remote glove is drawn', !!rh?.model.root.visible);
    check('avatar visor is drawn', !!net.peers.get(peerId)?.avatar.group.visible);

    /* ---- 4b. interpolation: drawn from history, not snapped ----------- */
    // Simulation time is what the history is stamped with, so drive it by
    // hand here: the sleeps only let the relay deliver, the ticks move time.
    clearInterval(ticker);
    // Wait for each sample to actually land rather than sleeping a guess:
    // the relay's delivery time is the machine's load, not a constant.
    const peerRec = net.peers.get(peerId);
    const newest = () => peerRec.samples[peerRec.samples.length - 1];
    const landed = async () => {
      const was = newest();
      return until(() => newest() !== was, 3000);
    };
    const ix = hp.clone();
    pose(ix);
    await landed(); // sample A lands at T0
    tick(6); // T0 + 0.10
    ix.x += 0.4;
    pose(ix);
    await landed(); // sample B lands at T0 + 0.10
    // Drawn a fixed delay behind the newest sample, the hand must pass
    // through the middle on its way -- whatever that delay is set to.
    let mid = null;
    const seen = [];
    for (let i = 0; i < 24 && mid === null; i++) {
      tick(1);
      const v = rh.position.x - hp.x;
      seen.push(v.toFixed(2));
      if (v > 0.05 && v < 0.35) mid = v;
    }
    check('remote hand is interpolated between samples', mid !== null, mid === null ? `snapped: ${seen.join(' ')}` : `x=+${mid.toFixed(2)} of 0.40`);
    check('the draw delay is measured off the link', peerRec.delay >= 0.1 && peerRec.delay <= 0.3, `${(peerRec.delay * 1000).toFixed(0)} ms`);
    tick(14); // well past B
    const end = rh.position.x - hp.x;
    check('...and arrives at the newest sample', near(end, 0.4, 0.02), `x=+${end.toFixed(2)}`);
    pose(hp);
    await sleep(60);
    tick(20);
    ticker = setInterval(() => tick(1), 16);

    /* ---- 4c. finding each other ---------------------------------------- */
    A.goToPeer();
    tick(2);
    const ph = net.peers.get(peerId).avatar.group.position;
    const dxz = Math.hypot(E.rig.position.x - ph.x, E.rig.position.z - ph.z);
    check('go-to-peer stands a step from them', dxz > 0.8 && dxz < 2.8, `${dxz.toFixed(2)} m`);

    /* ---- 4d. latency readout -------------------------------------------- */
    check('round trip to the relay is measured', await until(() => party.rtt !== null, 7000), party.rtt === null ? '' : `${Math.round(party.rtt * 1000)} ms`);

    /* ---- 5. grab / follow / release ------------------------------------- */
    const gi = W.grabbables.indexOf(g);
    send({ t: 'grab', g: gi, hand: 'right', op: [0, -0.08, 0], oq: [0, 0, 0, 1] });
    check('peer grab holds the object here', await until(() => g.held === rh) && rh.held === g);
    const hp2 = hp.clone();
    hp2.x += 0.5;
    for (let i = 0; i < 6; i++) {
      pose(hp2, [{ g: gi, hand: 'right', p: [hp2.x, hp2.y - 0.08, hp2.z], q: [0, 0, 0, 1] }]);
      await sleep(60);
    }
    const ox = g.object.getWorldPosition(new THREE.Vector3()).x;
    check('object follows the peer hand', near(ox, hp2.x, 0.06), `dx=${(ox - hp2.x).toFixed(3)}`);
    // a local hand cannot take it while they have it
    const local = HS.desktopHand;
    local.ray = { origin: hp2.clone().add(new THREE.Vector3(0, 0.3, 1)), dir: new THREE.Vector3(0, -0.3, -1).normalize() };
    local.held = null;
    W._tryGrab(local);
    check('local hand cannot steal it', local.held !== g && g.held === rh);
    send({ t: 'release', g: gi, hand: 'right', p: [hp2.x, hp2.y - 0.08, hp2.z], q: [0, 0, 0, 1], vy: 0 });
    check('release lets go', await until(() => !g.held) && !rh.held);

    /* ---- 6. snap into a socket, then out again ------------------------- */
    const z = W.zones.find((x) => x.accepting(g.tag));
    if (z) {
      const zi = W.zones.indexOf(z);
      send({ t: 'grab', g: gi, hand: 'right', op: [0, 0, 0], oq: [0, 0, 0, 1] });
      await until(() => g.held === rh);
      send({ t: 'snap', g: gi, z: zi, slot: 0 });
      check('peer snap seats the object', await until(() => g.lockedIn === z) && z.contents.includes(g) && !g.held);
      tick(30); // the seat tween
      send({ t: 'grab', g: gi, hand: 'right', op: [0, 0, 0], oq: [0, 0, 0, 1] });
      check('peer grab out of the socket extracts it', await until(() => g.held === rh && !g.lockedIn) && !z.contents.includes(g));
      send({ t: 'release', g: gi, hand: 'right', p: [hp.x, hp.y, hp.z], q: [0, 0, 0, 1], vy: 0 });
      await until(() => !g.held);
    } else {
      check('a zone accepts the test object', false, g.tag);
    }
    g.reset();

    /* ---- 7. our grab and release go out ------------------------------- */
    got.length = 0;
    const g2 = W.grabbables.find((x) => x.enabled && !x.frozen && !x.held && x !== g);
    g2.object.visible = true;
    const g2p = new THREE.Box3().setFromObject(g2.object).getCenter(new THREE.Vector3());
    local.ray = { origin: g2p.clone().add(new THREE.Vector3(0, 0.3, 1.2)), dir: g2p.clone().sub(g2p.clone().add(new THREE.Vector3(0, 0.3, 1.2))).normalize() };
    local.held = null;
    W._tryGrab(local);
    const outGrab = await msg((m) => m.t === 'grab');
    check('our grab is broadcast by registry index', !!outGrab && outGrab.g === W.grabbables.indexOf(g2) && outGrab.hand === 'desktop');
    if (local.held) W._release(local);
    const outRel = await msg((m) => m.t === 'release');
    check('our release is broadcast with a pose', !!outRel && outRel.p?.length === 3);
    g2.reset();

    /* ---- 8. a peer's task, mirrored ------------------------------------ */
    const st = F.stations[0];
    const id = st.spec.id;
    send({ t: 'task_start', id, seed: 12345, tier: 0 });
    check('peer task is mirrored', await until(() => T.mirrored?.spec.id === id) && !T.active && net.remoteTask?.id === id);
    check('signage moves to their bay', panel.frame.visible);
    send({
      t: 'task_state',
      id,
      seed: 12345,
      tier: 0,
      steps: [{ label: '첫 단계', state: 'done' }, { label: '둘째 단계', state: 'active' }],
      hint: '동료가 진행 중',
      time: 4.2,
    });
    await sleep(80);
    tick(2);
    check('signage shows their steps', String(panel._sig).startsWith(id) && panel._sig.includes('동료가 진행 중'));
    send({ t: 'task_end', id, outcome: 'success', result: { rank: 'A', time: 20.5, errors: 0, frames: 600, best: true } });
    check('their result closes the mirror', await until(() => !T.mirrored) && panel._sig === 'result' && st.cleared);
    st.setState('idle');
    panel.attachTo(null);

    /* ---- 9. our task goes out ------------------------------------------ */
    got.length = 0;
    T.start(F.stations[1]);
    const ts = await msg((m) => m.t === 'task_start');
    check('our task start is broadcast with its seed', !!ts && ts.id === F.stations[1].spec.id && ts.seed === T.active?.ctx.run.seed);
    const tst = await msg((m) => m.t === 'task_state');
    check('...followed by its state', !!tst && Array.isArray(tst.steps) && tst.steps.length > 0);
    T.abort({ surface: false });
    const te = await msg((m) => m.t === 'task_end');
    check('our abort is broadcast', !!te && te.outcome === 'aborted');
    F.stations[1].setState('idle');

    /* ---- 9b. what the episode says about the room ---------------------- */
    got.length = 0;
    T.start(F.stations[1]);
    const helperBtn = W.buttons.find((b) => !b.label.startsWith('start_'));
    if (helperBtn) {
      helperBtn.reset();
      send({ t: 'press', b: helperBtn.label });
      await until(() => net.helperEvents > 0);
    }
    T.abort({ surface: false });
    const ep = logger.archive[logger.archive.length - 1];
    check('episode header names the room and the peer', ep?.party?.room === party.room && ep.party.peers?.[0]?.name === 'ghost');
    check('episode terminator counts the helper\'s events', !helperBtn || ep?.helperEvents >= 1, `helperEvents=${ep?.helperEvents}`);
    F.stations[1].setState('idle');

    /* ---- 9c. voice handshake --------------------------------------------- */
    got.length = 0;
    const mic = await voice.enable();
    check('microphone opens (fake device)', mic === true);
    if (mic) {
      const on = await msg((m) => m.t === 'voice' && m.on);
      check('going on the air is announced', !!on);
      send({ t: 'voice', on: true });
      // page joined first, so its id sorts first and it places the call
      const offer = await msg((m) => m.t === 'rtc' && m.kind === 'offer', 5000);
      check('the lower id places the call', !!offer && typeof offer.sdp === 'string' && offer.sdp.includes('m=audio'));
      voice.toggleMute();
      const muted = await msg((m) => m.t === 'voice' && m.muted === true);
      check('mute is announced', !!muted);
      voice.disable();
      const off = await msg((m) => m.t === 'voice' && m.on === false);
      check('going off the air is announced', !!off);
    }

    /* ---- 9c2. listening without a microphone ---------------------------- */
    got.length = 0;
    check('listen-only goes on the air', voice.listen() === true && voice.enabled && voice.listenOnly);
    const lst = await msg((m) => m.t === 'voice' && m.on && m.listen);
    check('...announced as muted and listening', !!lst && lst.muted === true);
    send({ t: 'voice', on: true });
    check('a peer on the air gets a call', await until(() => !!voice.peers.get(peerId)?.pc, 4000));
    const trx = voice.peers.get(peerId)?.pc?.getTransceivers?.() || [];
    check('...that only receives', trx.length > 0 && trx.every((t) => t.direction === 'recvonly'), trx.map((t) => t.direction).join(','));
    voice.disable();
    send({ t: 'voice', on: false });
    await sleep(60);

    /* ---- 9d. spectating: the monitor next to the headset ---------------- */
    const spec = A.spectator;
    got.length = 0;
    pose(hp);
    await sleep(60);
    spec.setEnabled(true);
    party.setMode('spectator');
    const modeMsg = await msg((m) => m.t === 'mode' && m.mode === 'spectator');
    check('spectator announces itself to the room', !!modeMsg);
    tick(10);
    const watched = net.peers.get(peerId);
    check('spectator picks up the headset peer', spec.target === watched && E.viewCamera === spec.camera);
    check('...and drives no hand of its own', !HS.desktopHand.active && !A.desktop.enabled);
    const headPos = watched.avatar.group.position;
    check(
      'pov camera sits in the peer\'s head',
      spec.view === 'pov' && spec.camera.position.distanceTo(headPos) < 0.01,
      `d=${spec.camera.position.distanceTo(headPos).toFixed(3)}`,
    );
    check('...with their visor hidden and their glove kept', !watched.avatar.group.visible && !!rh.model.root.visible);
    // The head moves; the hidden visor must move with it, or the picture
    // freezes on the first pose -- which is exactly what it did once.
    const before = spec.camera.position.clone();
    const moved = hp.clone();
    moved.x += 1.0;
    pose(moved);
    await sleep(60);
    tick(30);
    const dx = spec.camera.position.x - before.x;
    check('pov camera follows the head while the visor is hidden', dx > 0.8, `dx=+${dx.toFixed(2)} of 1.00`);
    pose(hp);
    await sleep(60);
    tick(30);
    got.length = 0;
    tick(40);
    await sleep(150);
    check('spectator sends no poses', !got.some((m) => m.t === 'pose'));
    // The monitor's own HUD carries the runner's task: steps, clock, counters.
    const st9 = F.stations[2];
    const taskEl = document.getElementById('task-panel');
    const played = [];
    const realPlay = T.audio?.play;
    if (T.audio) T.audio.play = (n) => played.push(n);
    send({ t: 'task_start', id: st9.spec.id, seed: 777, tier: 0 });
    await until(() => net.remoteTask?.id === st9.spec.id);
    send({
      t: 'task_state', id: st9.spec.id, seed: 777, tier: 0,
      steps: [{ label: '관전 첫 단계', state: 'done' }, { label: '관전 둘째 단계', state: 'active' }],
      hint: '헤드셋이 하는 중', time: 3.5, stats: { frames: 123, events: 4, tracked: 9 },
    });
    await until(() => net.remoteTask?.stats?.frames === 123);
    tick(2);
    check('spectator HUD shows the runner\'s steps', !taskEl.classList.contains('hidden') && taskEl.textContent.includes('관전 둘째 단계'));
    check('...and the runner\'s frame count', document.querySelector('#hud').textContent.includes('123'));
    check('...and the run in the command strip', document.getElementById('prompt').textContent.includes('관전 둘째 단계'));
    const lt = document.getElementById('lower-third');
    pose(hp); // a fresh pose, or the caption rightly reports the signal as quiet
    await sleep(60);
    tick(8);
    check('the audience caption names the runner and the step', !lt.classList.contains('hidden') && lt.textContent.includes('ghost') && lt.textContent.includes('관전 둘째 단계') && lt.dataset.signal === 'live');
    const seen0 = net.peers.get(peerId).seen;
    net.peers.get(peerId).seen = net._now - 3;
    tick(8);
    check('...and says when the signal goes quiet', lt.dataset.signal === 'stale' && lt.textContent.includes('지연'));
    net.peers.get(peerId).seen = net._now;
    tick(8);
    check('...and recovers', lt.dataset.signal === 'live');
    send({ t: 'task_end', id: st9.spec.id, outcome: 'success', result: { rank: 'B', time: 12.5, errors: 1, frames: 300, best: false, q: { grade: 'A', score: 91 } } });
    await until(() => !net.remoteTask);
    tick(2);
    check('their result lands on the monitor', A.hud.resultOpen && taskEl.classList.contains('hidden'));
    check('...with the data quality grade', document.querySelector('#result .rs-stats')?.textContent.includes('A 91'));
    check('the run is audible on the monitor', played.includes('step') && played.includes('complete'), played.join(','));
    if (T.audio) T.audio.play = realPlay;
    A.hud.hideResult();
    st9.setState('idle');
    panel.attachTo(null);
    spec.toggleView();
    tick(10);
    const back = spec.camera.position.distanceTo(headPos);
    check('follow camera hangs behind the head', spec.view === 'follow' && back > 0.9 && back < 2.2, `d=${back.toFixed(2)}`);
    // The inset: drawn from the head, scissored, and the viewport put back.
    check('third person draws the headset inset', spec.insetOn && !document.getElementById('pov-inset').classList.contains('hidden'));
    spec.insetEnabled = false;
    tick(1);
    check('...and can be switched off', !spec.insetOn && document.getElementById('pov-inset').classList.contains('hidden'));
    spec.insetEnabled = true;
    tick(1);
    // R records the picture and hands back a file when stopped.
    if (typeof MediaRecorder === 'function') {
      check('the monitor can record its picture', A.toggleScreenRecording() === true && A.screenRecording());
      check('...and says so', document.getElementById('hud').classList.contains('recording'));
      A.toggleScreenRecording();
      await until(() => !A.screenRecording(), 4000);
      check('...and stops on the second press', !A.screenRecording() && !document.getElementById('hud').classList.contains('recording'));
    }
    spec.renderInset(E.renderer, E.scene);
    const vp = E.renderer.getViewport(new THREE.Vector4());
    const sz = E.renderer.getSize(new THREE.Vector2());
    check('...and hands the full viewport back', vp.z === sz.x && vp.w === sz.y && !E.renderer.getScissorTest(), `${vp.z}x${vp.w}`);
    check('...from inside the head', spec.povCamera.position.distanceTo(headPos) < 0.01 && watched.avatar.group.visible);
    check('...with the visor drawn again', watched.avatar.group.visible);
    spec.setView('pov');

    /* ---- 9e. session codes, from the client's side ---------------------- */
    // A socket of its own: the page's own party reloads into the coded room
    // when it is handed a code, which is the real flow and not this test.
    const asker = new Party({ room: 'smoke-asker-' + party.room, name: 'asker' }).connect();
    await until(() => asker.connected, 5000);
    asker.requestCode();
    check('a client can ask for a session code', await until(() => /^\d{5}$/.test(asker.code || '')), asker.code);
    const byCode = new Party({ code: asker.code, name: 'byCode', mode: 'spectator' }).connect();
    check('joining by code lands in the coded room', await until(() => byCode.connected, 5000) && byCode.room === `code:${asker.code}` && byCode.code === asker.code);
    check('...which the named room does not see', net.describe() === 'ghost');
    byCode.close();
    asker.close();
    const wrongCode = new Party({ code: '00000', name: 'wrong' }).connect();
    check('a wrong code is refused', await until(() => wrongCode.denied, 5000) && !wrongCode.connected);
    await sleep(1300); // past the first reconnect backoff
    check('...and not retried', wrongCode.ws === null && !wrongCode.connected);

    /* ---- 10. leaving ----------------------------------------------------- */
    ws.close();
    ws = null;
    check('peer leaving is noticed', await until(() => net.count === 0));
    check('...and takes its hands with it', HS.remoteHands.length === 0 && !HS.active.some((h) => h.kind === 'remote'));
    tick(3);
    check('spectator hands the picture back when the peer leaves', spec.target === null && E.viewCamera === E.camera && A.desktop.enabled);
    // Left alone long enough, the monitor tours the bays; a touch ends it.
    spec._lastInput = -1000;
    tick(3);
    check('an idle monitor tours the bays', spec.touring && E.viewCamera === spec.camera);
    tick(8); // the caption refreshes at 10 Hz
    check('...and the caption names the bay shown', !!spec.tourStation && document.getElementById('lower-third').textContent.includes(spec.tourStation.spec.title));
    const onStand = F.stations.some((st) => spec.camera.position.distanceTo(new THREE.Vector3(st.standPoint.x, 1.62, st.standPoint.z)) < 1.2);
    check('...from where an operator would stand', onStand);
    spec.touch();
    tick(2);
    check('...and hands back on a touch', !spec.touring && E.viewCamera === E.camera && A.desktop.enabled);
    // Bay keys move the monitor's own camera while nobody is watched.
    dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3' }));
    dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit3' }));
    tick(1);
    const bay3 = F.stations[2].standPoint;
    check('a bay key takes the free camera to that bay', Math.hypot(E.rig.position.x - bay3.x, E.rig.position.z - bay3.z) < 0.05);
    check('? shows the key list', A.hud.toggleHelp() === true && !document.getElementById('help-overlay').classList.contains('hidden'));
    A.hud.toggleHelp(false);
    /* ---- 11. pairing on this page, without a reload --------------------- */
    // The real flow: the page itself moves between rooms on its own socket.
    // This used to be a location.href reload, which on a headset was the
    // whole asset download again; a test that survives it proves it is gone.
    const home = party.room;
    const issuer = new Party({ room: 'smoke-issuer-' + home, name: 'issuer' }).connect();
    await until(() => issuer.connected, 5000);
    issuer.requestCode();
    await until(() => /^d{5}$/.test(issuer.code || ''));
    A.joinByCode(issuer.code);
    check(
      'typing a code moves the page into the coded room in place',
      (await until(() => party.connected && party.room === `code:${issuer.code}`, 5000)) && party.code === issuer.code,
      `room=${party.room}`,
    );
    check('...with the code on the address, not a reload', new URLSearchParams(location.search).get('code') === issuer.code);
    // The issuer stays in its own named room; the coded room is the page's alone.
    check('...alone in a fresh room', await until(() => net.count === 0, 5000));
    A.joinByCode('00000');
    check('a wrong code typed on the page is refused, page still up', (await until(() => party.denied, 5000)) && !party.connected);
    A.joinRoom(home);
    check('...and the page walks back to its own room', (await until(() => party.connected && party.room === home, 5000)) && !party.denied, `room=${party.room}`);
    issuer.close();
    spec.setEnabled(false);
    party.setMode('desktop');
    A.desktop.enabled = false;
  } finally {
    clearInterval(ticker);
    ws?.close();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`${TAG} done: ${results.length - failed}/${results.length} passed`);
  return { passed: results.length - failed, failed };
}

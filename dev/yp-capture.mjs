#!/usr/bin/env node
/**
 * Stills and a fly-through video of the 양평 field site, from real Chrome on
 * the GPU (not the SwiftShader the smokes use), driven over CDP.
 *
 *   node dev/yp-capture.mjs [--out dev/capture/yp] [--weather clear] [--video 1] [--fps 30]
 *
 * Starts its own Vite, boots `?site=yangpyeong`, enters the desktop view,
 * then poses the rig by hand (desktop controls off) for each shot. The video
 * is rendered frame by frame -- pose, two animation frames, screenshot -- so
 * it is smooth regardless of how fast the machine draws, then ffmpeg joins it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const OUT = arg('--out', 'dev/capture/yp');
const WEATHER = arg('--weather', 'clear');
const VIDEO = arg('--video', '1') !== '0';
const FPS = Number(arg('--fps', '30'));
const W = 1920, H = 1080;
const PORT = 5211, DBG = 9335;

const killTree = (p) => {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
  else p.kill();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean).find((p) => existsSync(p));

mkdirSync(OUT, { recursive: true });

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--clearScreen', 'false'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res, rej) => {
  vite.stdout.on('data', (d) => { if (/localhost:\d+/.test(String(d).replace(/\x1b\[[0-9;]*m/g, ''))) res(); });
  vite.on('exit', (c) => rej(new Error('vite exited ' + c)));
});

const profile = mkdtempSync(join(tmpdir(), 'yp-capture-'));
const url = `http://localhost:${PORT}/?site=yangpyeong&real=1&party=0&weather=${WEATHER}`;
const browser = spawn(chrome, [
  '--headless=new', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
  '--autoplay-policy=no-user-gesture-required', '--mute-audio',
  `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, `--window-size=${W},${H}`, 'about:blank',
], { stdio: 'ignore' });

let ws, seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (file, quality = 92) => {
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality });
  writeFileSync(file, Buffer.from(r.data, 'base64'));
};

try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((t) => t.type === 'page'); } catch {}
    if (!target) await sleep(200);
  }
  ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.once('open', r));
  ws.on('message', (m) => {
    const msg = JSON.parse(String(m));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      console.error('[page]', msg.params.exceptionDetails?.exception?.description?.split('\n')[0]);
    }
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });

  // Boot: the app handle, the terrain, the desktop view.
  const t0 = Date.now();
  while (!(await evaluate('!!(window.AAF && window.AAF.terrain && window.AAF.factory?.stations?.length)').catch(() => false))) {
    if (Date.now() - t0 > 180000) throw new Error('site did not boot');
    await sleep(500);
  }
  console.log(`booted in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const gl = await evaluate(`(() => { const g = AAF.engine.renderer.getContext(); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'; })()`);
  console.log('renderer:', gl);
  await evaluate(`document.getElementById('btn-desktop')?.click()`);
  await sleep(1500);
  // The "click to take control" prompt and the crosshair are for a person at
  // the keyboard, not for a film.
  await evaluate(`(() => { const s = document.createElement('style'); s.textContent = '#crosshair{display:none!important}'; document.head.appendChild(s); AAF.hud.setPrompt = () => {}; AAF.hud.el.prompt?.classList.add('hidden'); })()`);

  // Posing helpers in the page. `eye(x, z, lx, lz, h, pitch)` stands at
  // ground + h looking at (lx, lz); desktop off so nothing re-seats the rig.
  await evaluate(`(() => {
    const A = AAF, T = A.terrain;
    window.__cap = {
      info() {
        return {
          spawn: T.spec.spawn,
          stations: A.factory.stations.map((s, i) => ({ i, x: s.position.x, z: s.position.z, sx: s.standPoint.x, sz: s.standPoint.z, name: s.task?.title || s.name || s.id || '' })),
          legs: T.spec.legs,
          weather: T.weather?.en,
        };
      },
      pose(x, y, z, yaw, pitch) {
        A.desktop.enabled = false;
        A.engine.rig.position.set(x, y, z);
        A.engine.rig.rotation.y = yaw;
        A.engine.camera.position.set(0, 0, 0);
        A.engine.camera.rotation.set(pitch, 0, 0);
      },
      look(x, h, z, lx, ly, lz) {
        const y = T.groundY(x, z) + h;
        const dx = lx - x, dz = lz - z;
        const yaw = Math.atan2(-dx, -dz);
        const pitch = Math.atan2(ly - y, Math.hypot(dx, dz));
        this.pose(x, y, z, yaw, pitch);
      },
      g(x, z) { return T.groundY(x, z); },
      frame: () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    };
  })()`);
  const info = await evaluate('__cap.info()');
  console.log('weather:', info.weather, '| stations:', info.stations.map((s) => s.name).join(', '));
  writeFileSync(join(OUT, 'info.json'), JSON.stringify(info, null, 2));

  // Let textures, the vegetation and the shadow map land.
  await sleep(6000);

  /* ---- stills ---------------------------------------------------------- */
  const st = info.stations;
  const cx = st.reduce((a, s) => a + s.x, 0) / st.length;
  const cz = st.reduce((a, s) => a + s.z, 0) / st.length;
  const stills = [
    ['00-aerial-overview', `__cap.look(${cx + 45}, 110, ${cz + 55}, ${cx}, __cap.g(${cx},${cz}), ${cz})`],
    ['01-aerial-west', `__cap.look(${cx - 60}, 70, ${cz - 10}, ${cx + 10}, __cap.g(${cx},${cz}), ${cz})`],
  ];
  const leg = (info.legs || []).find((l) => l && l.length >= 3);
  if (leg) {
    const [a, b] = [leg[1], leg[2]];
    stills.push(['02-trail-eye', `__cap.look(${a[0]}, 1.62, ${a[1]}, ${b[0]}, __cap.g(${b[0]},${b[1]}) + 1.4, ${b[1]})`]);
  }
  st.forEach((s, i) => {
    // Stand behind the stand point, a touch high, looking at the pad.
    const dx = s.sx - s.x, dz = s.sz - s.z, l = Math.hypot(dx, dz) || 1;
    const bx = s.sx + (dx / l) * 3.5, bz = s.sz + (dz / l) * 3.5;
    stills.push([`1${i + 1}-station-${String(i + 1).padStart(2, '0')}`, `__cap.look(${bx}, 2.4, ${bz}, ${s.x}, __cap.g(${s.x},${s.z}) + 0.6, ${s.z})`]);
    stills.push([`2${i + 1}-station-${String(i + 1).padStart(2, '0')}-high`, `__cap.look(${s.x + dx / l * 14 + dz / l * 6}, 9, ${s.z + dz / l * 14 - dx / l * 6}, ${s.x}, __cap.g(${s.x},${s.z}), ${s.z})`]);
  });
  for (const [name, pose] of stills) {
    await evaluate(pose);
    await sleep(1800);
    await evaluate('__cap.frame()');
    await shot(join(OUT, `${name}.jpg`));
    console.log('still', name);
  }

  /* ---- video ----------------------------------------------------------- */
  if (VIDEO) {
    const frames = join(OUT, 'frames');
    rmSync(frames, { recursive: true, force: true });
    mkdirSync(frames, { recursive: true });
    let n = 0;
    const put = async (pose) => {
      await evaluate(pose);
      await evaluate('__cap.frame()');
      await shot(join(frames, `f${String(n++).padStart(5, '0')}.jpg`), 90);
      if (n % 60 === 0) process.stdout.write(`frame ${n}\r`);
    };
    const ease = (t) => t * t * (3 - 2 * t);
    const lerp = (a, b, t) => a + (b - a) * t;

    // 1. Aerial orbit descending over the site (8 s).
    const R0 = 95, R1 = 60;
    for (let f = 0, N = 8 * FPS; f < N; f++) {
      const t = f / (N - 1), a = lerp(0.6, 2.2, ease(t));
      const r = lerp(R0, R1, ease(t)), h = lerp(120, 60, ease(t));
      await put(`__cap.look(${cx} + ${r} * Math.cos(${a}), ${h}, ${cz} + ${r} * Math.sin(${a}), ${cx}, __cap.g(${cx},${cz}), ${cz})`);
    }
    // 2. Per station: glide in from high to eye level, then a slow half-orbit (4.5 s each).
    for (const s of st) {
      const gy = `__cap.g(${s.x},${s.z})`;
      const dx = s.sx - s.x, dz = s.sz - s.z;
      const a0 = Math.atan2(dz, dx);
      for (let f = 0, N = Math.round(4.5 * FPS); f < N; f++) {
        const t = f / (N - 1), e = ease(t);
        const a = a0 - 0.35 + 0.9 * t;
        const r = lerp(16, 6.5, e), h = lerp(10, 2.2, e);
        await put(`__cap.look(${s.x} + ${r} * Math.cos(${a}), ${h}, ${s.z} + ${r} * Math.sin(${a}), ${s.x}, ${gy} + 0.7, ${s.z})`);
      }
    }
    // 3. Pull out to the whole site (5 s).
    const last = st[st.length - 1];
    for (let f = 0, N = 5 * FPS; f < N; f++) {
      const t = ease(f / (N - 1));
      const x = lerp(last.x + 6, cx + 45, t), z = lerp(last.z + 6, cz + 55, t), h = lerp(2.5, 110, t);
      await put(`__cap.look(${x}, ${h}, ${z}, ${lerp(last.x, cx, t)}, __cap.g(${cx},${cz}), ${lerp(last.z, cz, t)})`);
    }
    console.log(`\n${n} frames`);
    const mp4 = join(OUT, `yangpyeong-flythrough-${WEATHER}.mp4`);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, 'f%05d.jpg'),
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
    console.log(r.status === 0 ? `saved ${mp4}` : 'ffmpeg failed');
  }
} finally {
  try { ws?.close(); } catch {}
  killTree(browser);
  killTree(vite);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(0);

#!/usr/bin/env node
/**
 * Films the 양평 stations being worked -- walk up, run the task, the logger
 * filling, the result card -- and joins it into an MP4.
 *
 *   node dev/yp-film.mjs [--stations 0,4,6] [--weather clear] [--out dev/capture/yp-film]
 *
 * GPU Chrome over CDP, like `yp-capture.mjs`; the page side is
 * `dev/film-field.js`, which owns the frame loop and hands over one frame per
 * `advance()`. Each frame is a full-page screenshot, so the HUD is in it.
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
const OUT = arg('--out', 'dev/capture/yp-film');
const WEATHER = arg('--weather', 'clear');
const STATIONS = arg('--stations', null);
// Run the stations unfilmed and film only what follows (for trying the ending).
const REHEARSE = process.argv.includes('--rehearse');
const W = 1920, H = 1080, FPS = 30;
const PORT = 5212, DBG = 9336;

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

const frames = join(OUT, 'frames');
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--clearScreen', 'false'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res, rej) => {
  vite.stdout.on('data', (d) => { if (/localhost:\d+/.test(String(d).replace(/\x1b\[[0-9;]*m/g, ''))) res(); });
  vite.on('exit', (c) => rej(new Error('vite exited ' + c)));
});

const profile = mkdtempSync(join(tmpdir(), 'yp-film-'));
const url = `http://localhost:${PORT}/?site=yangpyeong&real=1&party=0&weather=${WEATHER}`;
const browser = spawn(chrome, [
  '--headless=new', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
  '--autoplay-policy=no-user-gesture-required', '--mute-audio',
  `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, `--window-size=${W},${H}`, 'about:blank',
], { stdio: 'ignore' });

let ws, seq = 0, code = 1;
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
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      const s = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (s.includes('[film]')) console.log(s);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      console.error('[page]', msg.params.exceptionDetails?.exception?.description?.split('\n')[0]);
    }
  });
  await send('Runtime.enable');
  await send('Page.enable');
  // The export button downloads the JSONL; keep it with the film.
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(process.cwd(), OUT) }).catch(() => {});
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });

  const t0 = Date.now();
  while (!(await evaluate('!!(window.AAF && window.AAF.terrain && window.AAF.factory?.stations?.length)').catch(() => false))) {
    if (Date.now() - t0 > 180000) throw new Error('site did not boot');
    await sleep(500);
  }
  await evaluate(`document.getElementById('btn-desktop')?.click()`);
  await sleep(7000); // textures, vegetation, shadow map

  const list = STATIONS ? `[${STATIONS}]` : 'null';
  await evaluate(`import('/dev/film-field.js').then((m) => { window.__film = m; return m.start({ stations: ${list}, rehearse: ${REHEARSE} }); })`);

  let n = 0, last = '';
  const tStart = Date.now();
  for (;;) {
    const s = await evaluate('__film.advance()');
    if (String(s).startsWith('done')) { last = s; break; }
    const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
    writeFileSync(join(frames, `f${String(n++).padStart(5, '0')}.jpg`), Buffer.from(r.data, 'base64'));
    if (n % 150 === 0) console.log(`frame ${n} (${(n / FPS).toFixed(0)}s film, ${((Date.now() - tStart) / 1000).toFixed(0)}s wall) ${s}`);
  }
  console.log(`${n} frames · ${last}`);
  if (!last.includes('error')) code = 0;

  const mp4 = join(OUT, `yangpyeong-collection-${WEATHER}.mp4`);
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, 'f%05d.jpg'),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
  console.log(r.status === 0 ? `saved ${mp4}` : 'ffmpeg failed');
} finally {
  try { ws?.close(); } catch {}
  killTree(browser);
  killTree(vite);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(code);

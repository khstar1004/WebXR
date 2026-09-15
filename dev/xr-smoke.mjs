/**
 * Headless runner for `dev/xr-smoke.js`.
 *
 *   npm run test:xr
 *
 * Starts a dev server on a spare port, opens the page in headless Chrome with
 * `?smoke=xr&site=none` (the procedural hall: the 12 MB office would only
 * slow this down and nothing under test needs it), and reads the verdict the
 * page leaves in `<pre id="smoke-result">`. WebGL comes from SwiftShader, so
 * this runs on a build box with no GPU and no headset.
 *
 * Chrome is found on PATH or in the usual install locations; set CHROME to
 * point at another Chromium.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function findChrome() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    join(pf, 'Google/Chrome/Application/chrome.exe'),
    join(pf86, 'Google/Chrome/Application/chrome.exe'),
    join(local, 'Google/Chrome/Application/chrome.exe'),
    join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
    join(pf, 'Microsoft/Edge/Application/msedge.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

function waitForPort(port, ms = 30000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const s = createConnection({ port, host: '127.0.0.1' });
      s.once('connect', () => { s.end(); resolve(); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() - t0 > ms) reject(new Error(`port ${port} never opened`));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}

const chrome = findChrome();
if (!chrome) {
  console.error('[xr-smoke] no Chrome found; set CHROME=<path to chrome.exe>');
  process.exit(2);
}

const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
// A free port, not a fixed one: two smoke runners on the same box (this and
// the page smoke, say) must not fight over 5199.
const PORT = await new Promise((res) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});
const URL = `http://localhost:${PORT}/?smoke=xr&site=none&party=0&real=0`;
const server = spawn(process.execPath, [viteBin, '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => process.stderr.write(d));

/**
 * Drive the page over the DevTools protocol rather than `--dump-dom`: the DOM
 * dump fires on a virtual-time budget that does not wait for the GLB fetches,
 * so it kept handing back a boot card still "receiving props". Polling the
 * title until the test has spoken is the only reliable signal.
 */
async function runInChrome(url, { timeoutMs = 150000 } = {}) {
  const { default: WebSocket } = await import('ws');
  const args = [
    '--headless=new',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=1280,800',
    '--remote-debugging-port=0',
    '--user-data-dir=' + join(ROOT, 'node_modules', '.cache', 'xr-smoke-profile'),
    'about:blank',
  ];
  const proc = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const devtools = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('chrome never announced DevTools')), 30000);
      proc.stderr.on('data', (d) => {
        buf += d.toString();
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      proc.on('exit', (c) => { clearTimeout(timer); reject(new Error(`chrome exited ${c} before DevTools came up`)); });
    });
    const httpBase = devtools.replace(/^ws:\/\/([^/]+).*$/, 'http://$1');
    const targets = await (await fetch(`${httpBase}/json`)).json();
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('no page target');

    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    let id = 0;
    const pending = new Map();
    ws.on('message', (m) => {
      const msg = JSON.parse(m.toString());
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
    const send = (method, params = {}) => new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true });
      return r.result?.result?.value;
    };

    await send('Page.enable');
    await send('Page.navigate', { url });
    const t0 = Date.now();
    let title = '';
    while (Date.now() - t0 < timeoutMs) {
      await new Promise((r) => setTimeout(r, 500));
      title = (await evaluate('document.title')) || '';
      if (/^SMOKE/.test(title)) break;
    }
    if (!/^SMOKE/.test(title)) {
      const status = await evaluate(`(document.getElementById('vr-status')||{}).textContent || ''`);
      throw new Error(`no verdict after ${((Date.now() - t0) / 1000).toFixed(0)}s; boot card said: ${status}`);
    }
    const text = await evaluate(`document.getElementById('smoke-result').textContent`);
    ws.close();
    return { result: JSON.parse(text), secs: ((Date.now() - t0) / 1000).toFixed(1) };
  } finally {
    proc.kill();
  }
}

let code = 1;
try {
  await waitForPort(PORT);
  const { result: r, secs } = await runInChrome(URL);
  if (r.error) {
    console.error(`[xr-smoke] the test threw:\n${r.error}`);
  } else {
    for (const x of r.results) console.log(`[xr-smoke] ${x.ok ? 'ok  ' : 'FAIL'} ${x.name}${x.detail ? '  ' + x.detail : ''}`);
    console.log(`[xr-smoke] ${r.passed}/${r.passed + r.failed} passed in ${secs}s`);
    code = r.failed ? 1 : 0;
  }
} catch (e) {
  console.error(`[xr-smoke] ${e.message}`);
} finally {
  server.kill();
}
process.exit(code);

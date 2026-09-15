/**
 * Runs an in-page smoke module in headless Chrome and reports.
 *
 *   node dev/page-smoke.mjs /dev/xr-smoke.js
 *   node dev/page-smoke.mjs /dev/mp-smoke.js
 *
 * Starts its own Vite dev server on a spare port (which also carries the
 * party relay), serves a copy of index.html with the module spliced in, and
 * reads the results back off Chrome's console log -- no browser-automation
 * dependency to install. The module must export `run()` and print lines
 * tagged `[smoke]`, ending with `done: N/M passed`. Chrome or Edge is found in
 * the usual places; point `CHROME` at a binary to override.
 */
import { spawn, spawnSync } from 'node:child_process';

// On Windows a plain kill() leaves the dev server's process tree alive and the
// next run finds its port taken; take the whole tree down.
const killTree = (p) => {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
  else p.kill();
};
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Accept 'dev/x.js' or '/dev/x.js'; a POSIX shell on Windows rewrites a
// leading slash into a drive path, so strip anything before 'dev/'.
const MODULE = '/' + (process.argv[2] || 'dev/xr-smoke.js').replace(/\\/g, '/').replace(/^.*?(dev\/)/, '$1');
const PORT = Number(process.env.SMOKE_PORT) || 5199;
// Unique per run: two runners at once (two sessions, or a screenshot beside
// a test) would otherwise serve each other's module.
const PAGE = `dev/.page-smoke-${process.pid}.html`;
const BUDGET_MS = Number(process.env.SMOKE_BUDGET_MS) || 90_000;

const candidates = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const chrome = candidates.find((p) => existsSync(p));
if (!chrome) {
  console.error('no Chrome/Edge found; set CHROME=<path>');
  process.exit(2);
}

// The shipped page, plus a module that waits for the app handle and runs.
const html = readFileSync('index.html', 'utf8').replace(
  '</body>',
  `<script type="module">
    const until = (f) => new Promise((r) => { const i = setInterval(() => { if (f()) { clearInterval(i); r(); } }, 100); });
    await until(() => window.AAF);
    try {
      const t = await import(${JSON.stringify(MODULE)});
      await t.run();
    } catch (e) {
      // one line: the console log is read back line by line
      console.error('[smoke] FAIL threw ' + String(e && e.stack || e).split('\\n').slice(0, 3).join(' | '));
      console.log('[smoke] done: 0/1 passed');
    }
  </script></body>`,
);
writeFileSync(PAGE, html);

const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--clearScreen', 'false'],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
const ready = new Promise((resolve, reject) => {
  vite.stdout.on('data', (d) => {
    // Vite colours its banner even into a pipe, which puts escape codes
    // between "localhost:" and the port -- strip them before matching.
    const plain = String(d).replace(/\x1b\[[0-9;]*m/g, '');
    if (/localhost:\d+/.test(plain)) resolve();
  });
  vite.on('exit', (c) => reject(new Error('vite exited ' + c)));
});

const profile = mkdtempSync(join(tmpdir(), 'page-smoke-'));
let code = 1;
try {
  await ready;
  const room = 'smoke-' + Math.random().toString(36).slice(2, 8);
  // `SMOKE_QUERY` overrides the scene selection, e.g. `site=pangyo` to boot
  // the captured site the way a visitor does (slow under software GL).
  const scene = process.env.SMOKE_QUERY ?? 'site=none&real=0';
  const url = `http://localhost:${PORT}/${PAGE}?${scene}&room=${room}&name=page`;
  const lines = [];
  const browser = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--enable-logging=stderr',
      '--v=0',
      // a microphone that needs no permission prompt, for the voice handshake
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      `--user-data-dir=${profile}`,
      '--window-size=1280,800',
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), BUDGET_MS);
    // A console line can straddle two data events (a long screenshot chunk
    // does), so keep the unterminated tail for the next one.
    let tail = '';
    browser.stderr.on('data', (d) => {
      const parts = (tail + String(d)).split(/\r?\n/);
      tail = parts.pop();
      for (const raw of parts) {
        // `INFO:CONSOLE:39] "..."` on current Chrome, `CONSOLE(39)]` on older
        const m = raw.match(/CONSOLE[:(]\d+\)?\] "(.*)", source:/);
        if (!m) continue;
        const msg = m[1];
        if (!msg.includes('[smoke]')) continue;
        lines.push(msg);
        console.log(msg.replace(/\\"/g, '"'));
        if (msg.includes('done:')) {
          clearTimeout(timer);
          resolve('done');
        }
      }
    });
    browser.on('exit', () => {
      clearTimeout(timer);
      resolve('exited');
    });
  });
  const how = await done;
  killTree(browser);
  const summary = lines.find((l) => l.includes('done:'));
  if (!summary) {
    console.error(`no result from the page (${how}); is WebGL available to headless Chrome here?`);
  } else {
    const [, passed, total] = summary.match(/(\d+)\/(\d+) passed/) || [];
    code = passed === total ? 0 : 1;
    console.log(code ? '\npage smoke: FAILURES' : '\nall page smoke tests passed');
  }
} finally {
  killTree(vite);
  try { unlinkSync(PAGE); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(code);

#!/usr/bin/env node
/**
 * Render one bay headlessly and save the frame.
 *
 *   node dev/screenshot.mjs [--bay N] [--site] [--out path.jpg] [--pitch -0.3] [--query k=v&...]
 *
 * Wraps `page-smoke.mjs` around `shot-smoke.js` and reassembles the image the
 * page streams back. Software GL, so it is slow and the lighting is a rough
 * guide -- but it is the only way to see a material change on a build machine
 * with no display, and it fails loudly on a shader that does not compile.
 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const bay = arg('--bay', '1');
// `--site` is the captured office; `--map yangpyeong` the field. Either
// way the frame is taken from the bay's stand point.
const map = arg('--map', process.argv.includes('--site') ? 'pangyo' : 'none');
const site = map !== 'none';
const out = arg('--out', `dev/shots/bay${bay}${site ? `-${map === 'pangyo' ? 'site' : map}` : ''}.jpg`);
const extra = arg('--query', '');
const gallery = process.argv.includes('--gallery');

const query = [
  `site=${map}`,
  'real=1',
  'party=0',
  `bay=${bay}`,
  `pitch=${arg('--pitch', '-0.3')}`,
  extra,
].filter(Boolean).join('&');

const child = spawn(process.execPath, ['dev/page-smoke.mjs', gallery ? 'dev/gallery-smoke.js' : 'dev/shot-smoke.js'], {
  env: { ...process.env, SMOKE_QUERY: query, SMOKE_BUDGET_MS: process.env.SMOKE_BUDGET_MS || '300000', SMOKE_PORT: process.env.SMOKE_PORT || '5198' },
  stdio: ['ignore', 'pipe', 'inherit'],
});

const chunks = new Map();
let total = 0;
let buf = '';
child.stdout.on('data', (d) => {
  buf += String(d);
  const lines = buf.split(/\r?\n/);
  buf = lines.pop();
  for (const line of lines) {
    const m = line.match(/\[smoke\] img (\d+)\/(\d+) (\S+)/);
    if (m) {
      chunks.set(Number(m[1]), m[3]);
      total = Number(m[2]);
    } else if (line.includes('[smoke]') || line.includes('smoke')) {
      console.log(line);
    }
  }
});
child.on('exit', (code) => {
  if (total && chunks.size === total) {
    const b64 = Array.from({ length: total }, (_, i) => chunks.get(i)).join('');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(b64, 'base64'));
    console.log(`saved ${out} (${(b64.length * 0.75 / 1024).toFixed(0)} KB)`);
  } else {
    console.error(`no image (${chunks.size}/${total} chunks)`);
    process.exit(1);
  }
  process.exit(code);
});

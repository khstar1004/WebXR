/**
 * Smoke test for the training-side export, in Node: the stereo depth-noise
 * model behaves like the error law it claims, and `tools/to-lerobot.mjs`
 * turns a field session plus its synthetic set into a LeRobot-shaped dataset
 * whose field columns, `.npy` arrays and sample-to-frame join are right.
 *
 *   node dev/lerobot-smoke.mjs
 */
import { writeFile, readFile, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noisyDepth, DEPTH_SENSOR } from '../src/viz/SyntheticCapture.js';
import { surfaceTemperature, thermalImage } from '../src/viz/Thermal.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

/* ---- the depth sensor ------------------------------------------------- */
{
  const W = 200;
  const H = 120;
  const fx = 300;
  // A flat wall at 2 m on the left half, 14 m on the right (past range).
  const d = new Uint16Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[y * W + x] = x < W / 2 ? 200 : 1400;
  const a = noisyDepth(d, W, H, fx, 7);
  const b = noisyDepth(d, W, H, fx, 7);
  check('the noise is reproducible from its seed', a.every((v, i) => v === b[i]));
  let n = 0;
  let sum = 0;
  let sq = 0;
  let far = 0;
  let edge = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 0; x < W; x++) {
      const v = a[y * W + x];
      if (x >= W / 2 && v) far++;
      if (x === W / 2 - 1 && v) edge++;
      if (x < W / 2 - 2 && v) {
        n++;
        sum += v / 100;
        sq += (v / 100) ** 2;
      }
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(sq / n - mean * mean);
  const want = (2 * 2 * DEPTH_SENSOR.subpixel) / (fx * DEPTH_SENSOR.baselineM);
  // 1 cm quantisation adds ~0.29 cm of its own; compare in quadrature.
  const expect = Math.hypot(want, 0.01 / Math.sqrt(12));
  check('the depth error follows z^2 * subpixel / (f * baseline)', Math.abs(mean - 2) < 0.005 && Math.abs(std - expect) / expect < 0.2, `std ${(std * 100).toFixed(2)} cm vs ${(expect * 100).toFixed(2)} cm`);
  check('nothing comes back past the sensor range', far === 0);
  check('the occluding edge drops out', edge === 0);
  const kept = n / ((H - 2) * (W / 2 - 2));
  check('speckle dropout is about the stated rate', Math.abs(1 - kept - DEPTH_SENSOR.speckle) < 0.004, `${((1 - kept) * 100).toFixed(1)}% dropped`);
}

/* ---- the thermal channel -------------------------------------------------- */
{
  const noon = { airC: 20, sunAltDeg: 55, cloud: 0.1, snowCover: 0, wet: 0, visibilityM: 400 };
  const night = { ...noon, sunAltDeg: -20 };
  check('sunlit soil runs well above the air at noon', surfaceTemperature(1, noon) > noon.airC + 8, `${surfaceTemperature(1, noon).toFixed(1)} C at air 20`);
  check('...and below it under a clear night sky', surfaceTemperature(1, night) < night.airC);
  check('rock gives back the day: warmer than soil at night', surfaceTemperature(5, night) > surfaceTemperature(1, night));
  check('vegetation stays near the air', Math.abs(surfaceTemperature(3, noon) - noon.airC) < 2);
  check('snow never reads above 0 C', surfaceTemperature(14, { ...noon, airC: 6 }) <= 0);
  check('the clear sky is cold in LWIR', surfaceTemperature(0, noon) < noon.airC - 15);
  check('a robot and a hand stand out from the night ground', surfaceTemperature(9, night) > surfaceTemperature(1, night) + 10 && surfaceTemperature(10, night) > 30);
  check('a slope facing the sun is warmer than one facing away', surfaceTemperature(1, noon, 1) > surfaceTemperature(1, noon, 0.2) + 5);
  const W = 4;
  const H = 1;
  const img = thermalImage(
    { cls: new Uint8Array([1, 1, 1, 0]), inst: new Uint16Array(4), depth: Uint16Array.from([200, 20000, 60000, 0]), width: W, height: H, fx: 2, fy: 2, cx: 2, cy: 0.5, position: [0, 2, 0], quaternion: [0, 0, 0, 1] },
    { ...noon, visibilityM: 60 },
    { seed: 3 },
  );
  const c = [...img.cK].map((v) => v / 100 - 273.15);
  check('distance pulls the reading toward the air', c[0] > c[1] && c[1] > c[2] && Math.abs(c[2] - noon.airC) < Math.abs(c[0] - noon.airC), c.slice(0, 3).map((v) => v.toFixed(1)).join(' > '));
}

/* ---- the converter, end to end --------------------------------------- */
{
  const dir = await mkdtemp(path.join(tmpdir(), 'lerobot-smoke-'));
  const joints = (side) => Array.from({ length: 7 }, (_, i) => ({ name: `${side}_j${i}`, limit: [-1, 1] }));
  const meta = { t: 'meta', id: 'f01_patrol-test', task: 'f01_patrol', title: '순찰로 기동', hz: 30, action_space: { model: 'unitree_g1', left: joints('l'), right: joints('r') }, quality: { grade: 'A' } };
  const lines = [JSON.stringify(meta)];
  for (let i = 0; i < 30; i++) {
    lines.push(
      JSON.stringify({
        t: 'f',
        ts: i / 30,
        head: [430, 10, 40, 0, 0, 0, 1],
        hands: [],
        r: { qL: Array(7).fill(0.1), gL: 0, qR: Array(7).fill(-0.1), gR: 1, eL: [0, 1, 0], eR: [0, 1, 0] },
        g: [8.85, 2.5, 1],
        m: [0, 0, 1, 1, 84, 2, 23, 6, 68, 2, 57, 91, 88, 0, 79],
        en: [1250 + i * 3, 992, 1036],
        tk: i < 25 ? [[0, 1, 78, 120, 4]] : [[0, 2, 40, 115, 4], [2, 0, 30, 300, -20]],
        ps: [0, 30, 21, 0],
        lz: [i < 20 ? 211 : 1153, i < 20 ? 0 : 1, 2, i < 20 ? 0 : i - 19, 0],
        lc: i < 20 ? [0, 1, 1] : [2, 1, 0],
        px: i < 25 ? [0, 1, 1500, -1] : [3, 1, 180, 9],
        env: { visibility_m: 420, rain: 0, sun_alt_deg: 42.3, lux: 81000, leaf_on: 1, temperature_c: 21.5 },
      }),
    );
  }
  const session = path.join(dir, 'session.jsonl');
  await writeFile(session, lines.join('\n') + '\n');

  const W = 8;
  const H = 5;
  const b64 = (t) => Buffer.from(t.buffer).toString('base64');
  const depth = Uint16Array.from({ length: W * H }, (_, i) => 100 + i);
  const cls = Uint8Array.from({ length: W * H }, (_, i) => (i < 20 ? 1 : 3));
  const inst = Uint16Array.from({ length: W * H }, (_, i) => (i < 20 ? 0 : 412));
  const sample = (id, ts) => ({
    t: 'synthetic',
    meta: { id, episode: meta.id, ts, rig: 'quadruped', width: W, height: H, camera: { fx: 7, fy: 7, cx: 4, cy: 2.5 }, semantic: { histogram: { terrain: 20, tree: 20 } } },
    // a 1x1 PNG stands in for the picture
    rgb_png: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
    depth_cm_u16_b64: b64(depth),
    depth_noisy_cm_u16_b64: b64(depth),
    thermal_ck_u16_b64: b64(Uint16Array.from({ length: W * H }, () => 29315)),
    class_u8_b64: b64(cls),
    instance_u16_b64: b64(inst),
  });
  const synth = path.join(dir, 'synth.jsonl');
  await writeFile(
    synth,
    [
      JSON.stringify({ t: 'synthetic_set', classes: [{ id: 1, name: 'terrain' }, { id: 3, name: 'tree' }] }),
      JSON.stringify(sample('s-a', 0.41)),
      JSON.stringify(sample('s-b', 0.79)),
      JSON.stringify({ ...sample('s-x', 0.2), meta: { ...sample('s-x', 0.2).meta, episode: 'not-in-this-set' } }),
    ].join('\n') + '\n',
  );
  const out = path.join(dir, 'out');
  const r = spawnSync(process.execPath, ['tools/to-lerobot.mjs', session, out, '--synthetic', synth], { encoding: 'utf8' });
  check('the converter runs on a field session with a synthetic set', r.status === 0, r.status ? r.stderr.slice(0, 200) : /synthetic: (.*)/.exec(r.stdout)?.[1]);

  const info = JSON.parse(await readFile(path.join(out, 'meta', 'info.json'), 'utf8'));
  const tev = (await readFile(path.join(out, 'meta', 'twin_events.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const codes = new Set(tev.map((r) => r.code));
  check("field episodes are cut into the console's event taxonomy", tev.length > 0 && tev.every((r) => r.taxonomy_version === '1.0.0' && r.episode_index >= 0) && codes.has('COM_LINK_DEGRADED') && codes.has('COM_LINK_LOST') && codes.has('MOB_COLLISION_RISK'), [...codes].join(' '));
  check('the field context is declared as features', !!info.features['observation.terrain'] && info.features['observation.field']?.shape[0] === 32 && !!info.features['observation.env'] && info.synthetic?.samples === 2);
  const csv = (await readFile(path.join(out, 'data', 'chunk-000', 'episode_000000.csv'), 'utf8')).split('\n');
  const head = csv[0].split(',');
  const row = csv[1].split(',');
  const col = (k) => row[head.indexOf(k)];
  check('field columns carry the frame values', col('observation.terrain.slope_deg') === '2.5' && col('observation.field.trav_humanoid') === '0.91' && col('observation.field.trav_ugv') === '0' && col('observation.field.energy_wh') === '12.5' && col('observation.field.soc_pct') === '99.2' && col('observation.field.power_w') === '1036' && col('observation.field.loc_sigma_m') === '2.11' && col('observation.field.tracks_tracked') === '1' && col('observation.field.rgb_fps') === '30' && csv[27].split(',')[head.indexOf('observation.field.tracks_coasting')] === '1' && col('observation.field.loc_source') === '0' && csv[25].split(',')[head.indexOf('observation.field.loc_source')] === '1' && col('observation.field.mobility_ugv') === '1' && col('observation.field.relay_link') === '84' && col('observation.field.gnss_hdop') === '2.3' && col('observation.env.lux') === '81000' && col('observation.field.ew_noise_rise_db') === '6.8' && col('observation.field.link_cause') === '2' && col('observation.field.link_effective') === '57' && col('observation.field.commands_delivered') === '1' && csv[25].split(',')[head.indexOf('observation.field.commands_delivered')] === '0' && col('observation.field.proximity_ttc_s') === '' && csv[27].split(',')[head.indexOf('observation.field.proximity_level')] === '3' && csv[27].split(',')[head.indexOf('observation.field.proximity_ttc_s')] === '0.9');

  const index = (await readFile(path.join(out, 'meta', 'synthetic.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  check('samples join to the nearest frame on the episode clock', index.length === 2 && index[0].frame_index === 12 && index[1].frame_index === 24, index.map((x) => `${x.timestamp}s -> frame ${x.frame_index}`).join(', '));
  // Read an .npy back the way numpy would.
  const readNpy = async (rel) => {
    const buf = await readFile(path.join(out, rel));
    const hl = buf.readUInt16LE(8);
    const hdr = buf.subarray(10, 10 + hl).toString('latin1');
    const body = buf.subarray(10 + hl);
    return { magic: buf.subarray(0, 6).toString('latin1'), aligned: (10 + hl) % 64 === 0, hdr, body };
  };
  const dn = await readNpy(index[0].files.depth_cm);
  const dv = new Uint16Array(dn.body.buffer.slice(dn.body.byteOffset, dn.body.byteOffset + dn.body.byteLength));
  check('depth is a valid numpy array with the right shape and values', dn.magic === '\x93NUMPY' && dn.aligned && /'<u2'/.test(dn.hdr) && /\(5, 8\)/.test(dn.hdr) && dv[0] === 100 && dv[39] === 139);
  const cn = await readNpy(index[0].files.class);
  const iv = await readNpy(index[0].files.instance);
  const ivv = new Uint16Array(iv.body.buffer.slice(iv.body.byteOffset, iv.body.byteOffset + iv.body.byteLength));
  check('class and instance arrays carry the labels', /'\|u1'/.test(cn.hdr) && cn.body[0] === 1 && cn.body[39] === 3 && ivv[39] === 412);
  const png = await readFile(path.join(out, index[0].files.rgb));
  check('the RGB is written as the PNG it came as', png.subarray(1, 4).toString('latin1') === 'PNG');
  const th = await readNpy(index[0].files.thermal_ck);
  const thv = new Uint16Array(th.body.buffer.slice(th.body.byteOffset, th.body.byteOffset + th.body.byteLength));
  check('the thermal channel is written in centikelvin', /'<u2'/.test(th.hdr) && thv[0] === 29315);
  await rm(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `\nlerobot smoke: ${failed} FAILURES` : '\nall lerobot smoke tests passed');
process.exit(failed ? 1 : 0);

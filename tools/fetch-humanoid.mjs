#!/usr/bin/env node
/**
 * Fetch Unitree's G1 humanoid description into assets-src/humanoid/.
 *
 * The operator you watch in third person should be the machine the dataset is
 * being collected *for*, not a soldier -- so the figure is the real robot, from
 * Unitree's own published description rather than something modelled to look
 * like it. `unitree_ros` is BSD-3-Clause, which permits redistribution in a
 * built app as long as the copyright notice travels with it; that is why the
 * LICENSE is fetched alongside the meshes and copied into public/.
 *
 * This downloads the URDF and every mesh it references. Nothing here is served
 * to the browser -- `npm run bake:humanoid` turns it into one .glb.
 *
 *   npm run fetch:humanoid
 */

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const REPO = 'https://raw.githubusercontent.com/unitreerobotics/unitree_ros/master';
const DESC = 'robots/g1_description';
// The Dex3-1 variant. 29 DoF gives a full three-axis wrist, so the live hand
// target can be reached with the robot's own arm rather than a fudge, and the
// three-finger hand gives seven more joints per side -- enough that the grip
// the operator makes is a grip the robot visibly makes too. Without it the
// hand is a rigid mitten and every grasp in the dataset looks identical.
const URDF = 'g1_29dof_with_hand_rev_1_0.urdf';
const OUT = 'assets-src/humanoid';

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} -- ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

async function cached(rel, url) {
  const dest = path.join(OUT, rel);
  if (existsSync(dest)) return dest;
  await mkdir(path.dirname(dest), { recursive: true });
  const buf = await get(url);
  await writeFile(dest, buf);
  console.info(`  ${rel}  ${(buf.length / 1024).toFixed(0)} KB`);
  return dest;
}

await mkdir(OUT, { recursive: true });

console.info('[humanoid] unitree_ros / g1_description');
await cached('LICENSE', `${REPO}/LICENSE`);
await cached(URDF, `${REPO}/${DESC}/${URDF}`);

const urdf = await readFile(path.join(OUT, URDF), 'utf8');
const meshes = [...new Set([...urdf.matchAll(/filename="([^"]+\.STL)"/gi)].map((m) => m[1]))];
console.info(`[humanoid] ${meshes.length} meshes`);

let bytes = 0;
for (const rel of meshes) {
  const dest = await cached(rel, `${REPO}/${DESC}/${rel}`);
  bytes += (await readFile(dest)).length;
}
console.info(`[humanoid] ${(bytes / 1e6).toFixed(1)} MB of STL on disk -- run: npm run bake:humanoid`);

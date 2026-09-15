/**
 * Smoke test for the party relay, in Node.
 *
 *   node dev/party-smoke.mjs
 *
 * Stands the relay up on a spare port, connects three sockets, and checks the
 * bookkeeping the clients depend on: who is told about whom, in what order,
 * that a message reaches everyone but its sender, that `to` reaches one peer
 * only, that rooms do not leak into each other, and that leaving is announced.
 * Then the session codes: issued on request, five digits, a door into a room
 * of their own, refused when wrong, and gone once the room empties -- but
 * not gone when the relay itself is restarted, which is what the codes file
 * is for.
 */
import { createServer } from 'node:http';
import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { attachParty } from '../server/party.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

const server = createServer((_, res) => res.end('ok'));
attachParty(server, { codesFile: false });
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

/** A client that records everything it hears. `room` may be `{ code }`. */
function client(room, name, onPort = port) {
  const q = typeof room === 'object' ? `code=${room.code}` : `room=${room}`;
  const ws = new WebSocket(`ws://127.0.0.1:${onPort}/party?${q}`);
  const c = { ws, name, id: null, got: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.t === 'welcome') c.id = m.id;
    c.got.push(m);
  });
  c.ready = new Promise((resolve) => ws.on('open', () => {
    ws.send(JSON.stringify({ t: 'hello', name, mode: 'desktop' }));
    resolve();
  }));
  c.until = (pred, ms = 2000) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const m = c.got.find(pred);
        if (m) return resolve(m);
        if (Date.now() - t0 > ms) return reject(new Error(`${name}: timed out waiting`));
        setTimeout(tick, 10);
      };
      tick();
    });
  c.send = (o) => ws.send(JSON.stringify(o));
  return c;
}

try {
  const a = client('r1', 'alpha');
  await a.ready;
  const wa = await a.until((m) => m.t === 'welcome');
  check('first member is welcomed alone', wa.peers.length === 0 && wa.room === 'r1');

  const b = client('r1', 'bravo');
  await b.ready;
  const wb = await b.until((m) => m.t === 'welcome');
  check('second member is told who was first', wb.peers.length === 1 && wb.peers[0].name === 'alpha');
  const ja = await a.until((m) => m.t === 'join');
  check('first member hears the join', ja.name === 'bravo' && ja.id === b.id);

  const other = client('r2', 'charlie');
  await other.ready;
  await other.until((m) => m.t === 'welcome');

  a.send({ t: 'pose', x: 1 });
  const pb = await b.until((m) => m.t === 'pose');
  check('a message reaches the other member, stamped', pb.from === a.id && pb.x === 1);
  await new Promise((r) => setTimeout(r, 100));
  check('...but not its sender', !a.got.some((m) => m.t === 'pose'));
  check('...and not another room', !other.got.some((m) => m.t === 'pose'));

  const c = client('r1', 'delta');
  await c.ready;
  const wc = await c.until((m) => m.t === 'welcome');
  check('third member sees both, oldest first', wc.peers.map((p) => p.name).join(',') === 'alpha,bravo');
  c.send({ t: 'need_state', to: wc.peers[0].id });
  const ns = await a.until((m) => m.t === 'need_state');
  check('a targeted message reaches only its target', ns.from === c.id);
  await new Promise((r) => setTimeout(r, 100));
  check('...and nobody else', !b.got.some((m) => m.t === 'need_state'));

  a.send({ t: 'ping', n: 7 });
  const pong = await a.until((m) => m.t === 'pong');
  check('ping is answered, not relayed', pong.n === 7 && !b.got.some((m) => m.t === 'ping'));

  b.ws.close();
  const la = await a.until((m) => m.t === 'leave');
  check('leaving is announced', la.id === b.id);

  const rogue = new WebSocket(`ws://127.0.0.1:${port}/party?room=r1`);
  await new Promise((r) => rogue.on('open', r));
  rogue.send(JSON.stringify({ t: 'pose', x: 2 }));
  rogue.send('not json');
  await new Promise((r) => setTimeout(r, 100));
  check('a socket that never said hello is not relayed', !a.got.some((m) => m.t === 'pose' && m.x === 2));
  rogue.close();

  /* ---- session codes ------------------------------------------------- */
  a.send({ t: 'new_code' });
  const issued = await a.until((m) => m.t === 'code');
  check('a code is issued on request', /^\d{5}$/.test(issued.code || ''), issued.code);
  const code = issued.code;

  const h = client({ code }, 'host');
  await h.ready;
  const wh = await h.until((m) => m.t === 'welcome');
  check('the code opens a room of its own', wh.room === `code:${code}` && wh.code === code && wh.peers.length === 0);
  check('the welcome lists reachable addresses', Array.isArray(wh.hosts) && wh.hosts.every((h) => /^\d+\.\d+\.\d+\.\d+$/.test(h)), wh.hosts.join(','));
  check('...and the public address, if there is one', wh.publicUrl === null || /^https:\/\/.+\.ts\.net$/.test(wh.publicUrl), String(wh.publicUrl));
  h.send({ t: 'new_code' });
  const again = await h.until((m) => m.t === 'code');
  check('a coded room hands back its own code', again.code === code);

  const v = client({ code }, 'monitor');
  await v.ready;
  const wv = await v.until((m) => m.t === 'welcome');
  check('the same code lands in the same room', wv.room === wh.room && wv.peers[0]?.name === 'host');
  const jh = await h.until((m) => m.t === 'join');
  check('...and the host hears it', jh.name === 'monitor');
  await new Promise((r) => setTimeout(r, 100));
  check('a coded room does not leak into the named one', !a.got.some((m) => m.t === 'join' && m.name === 'host'));

  const wrong = client({ code: '00000' }, 'guess');
  const denied = await wrong.until((m) => m.t === 'denied');
  check('a wrong code is refused', denied.reason === 'code');
  const junk = client({ code: 'abc' }, 'junk');
  check('...and so is a malformed one', (await junk.until((m) => m.t === 'denied')).reason === 'code');

  h.ws.close();
  v.ws.close();
  await new Promise((r) => setTimeout(r, 150));
  const late = client({ code }, 'late');
  check('an emptied room takes its code with it', (await late.until((m) => m.t === 'denied')).reason === 'code');

  /* ---- codes outlive a relay restart --------------------------------- */
  const codesFile = join(tmpdir(), `aaf-party-codes-smoke-${process.pid}.json`);
  const relay = async () => {
    const s = createServer((_, res) => res.end('ok'));
    attachParty(s, { codesFile });
    await new Promise((r) => s.listen(0, r));
    return s;
  };
  let s2 = await relay();
  const pc = client('r9', 'pc', s2.address().port);
  await pc.ready;
  await pc.until((m) => m.t === 'welcome');
  pc.send({ t: 'new_code' });
  const kept = (await pc.until((m) => m.t === 'code')).code;
  pc.ws.close();
  await new Promise((r) => setTimeout(r, 150)); // let the save land
  await new Promise((r) => s2.close(r));
  s2 = await relay();
  const back = client({ code: kept }, 'pc-again', s2.address().port);
  await back.ready;
  const wback = await back.until((m) => m.t === 'welcome' || m.t === 'denied');
  check('a code issued before a restart still opens its room after', wback.t === 'welcome' && wback.code === kept, kept);
  back.ws.close();
  await new Promise((r) => setTimeout(r, 150));
  await new Promise((r) => s2.close(r));
  try {
    unlinkSync(codesFile);
  } catch {
    /* already gone */
  }

  for (const x of [a, c, other]) x.ws.close();
} catch (e) {
  check('threw', false, String(e));
} finally {
  server.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `\nparty smoke: ${failed} FAILURES` : '\nall party smoke tests passed');
process.exit(failed ? 1 : 0);

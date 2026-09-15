/**
 * The smallest test there is: does the boot card work?
 *
 * The whole module has to finish evaluating before either entry button has a
 * handler, so a throw anywhere on the way up -- a `const` read before its
 * declaration, a renamed export -- leaves a card that looks fine and does
 * nothing when clicked. That is exactly what happened once, and only with
 * the real site loaded, which the other smokes skip for speed. So this one
 * runs with whatever `?site=` the runner was given, presses the desktop
 * button, and checks the hall actually comes up.
 *
 *   npm run test:boot                  # the captured site, as shipped
 *   SMOKE_QUERY=site=none npm run test:boot
 */
const TAG = '[smoke]';

export async function run() {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    const line = `${TAG} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`;
    if (ok) console.log(line);
    else console.error(line);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const A = window.AAF;
  check('main.js evaluated to the end', !!A);
  if (!A) {
    console.log(`${TAG} done: 0/${results.length} passed`);
    return;
  }
  const status = document.getElementById('vr-status')?.textContent || '';
  check('no error was trapped on the boot card', !/오류|실패/.test(status), status);
  check('the site loaded when asked for', new URLSearchParams(location.search).get('site') === 'none' || !!A.site, A.site ? 'site ok' : 'no site');

  const btn = document.getElementById('btn-desktop');
  check('desktop button is present', !!btn && !btn.disabled);
  btn?.click();
  await sleep(200);
  check('clicking it hides the boot card', document.getElementById('boot')?.classList.contains('hidden') === true);
  check('...and starts the frame loop', A.engine.running === true);
  check('...and shows the HUD', document.getElementById('hud')?.classList.contains('hidden') === false);
  check('...with desktop controls enabled', A.hands.desktop.enabled === true);

  const failed = results.filter((r) => !r.ok).length;
  console.log(`${TAG} done: ${results.length - failed}/${results.length} passed`);
}

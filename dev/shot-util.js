/**
 * Shared by the screenshot smokes: watch for shader failures, and stream a
 * frame back through the console in chunks `screenshot.mjs` reassembles.
 */
const TAG = '[smoke]';

export function watchShaders() {
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => {
    const s = a.map(String).join(' ');
    if (/Shader Error|THREE\.WebGLProgram|WebGL:/.test(s)) errors.push(s.slice(0, 200));
    origErr.apply(console, a);
  };
  return errors;
}

export function capture(engine) {
  engine.frame = null;
  engine.renderFrame();
  const url = engine.renderer.domElement.toDataURL('image/jpeg', 0.85);
  const b64 = url.slice(url.indexOf(',') + 1);
  const CH = 6000;
  const n = Math.ceil(b64.length / CH);
  for (let i = 0; i < n; i++) console.log(`${TAG} img ${i}/${n} ${b64.slice(i * CH, (i + 1) * CH)}`);
}

export function finish(errors) {
  const ok = errors.length === 0;
  console.log(`${TAG} ${ok ? 'ok  ' : 'FAIL'} no shader errors${ok ? '' : '  ' + errors[0]}`);
  console.log(`${TAG} done: ${ok ? 1 : 0}/1 passed`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A frame port over a fake Cesium scene, for tests of code that steers the
 * render loop through `renderGovernor.js`. It writes the scene the way the
 * Cesium port does (`src/render/cesium/ports.js`): holds, counted per
 * reason, keep `requestRenderMode` false; releasing the last asks for one
 * frame; a request is the scene's `requestRender`; the first hold and the
 * last release are told to `onHeldChange`, every hold and release to
 * `onHoldsChange`; a rate set is kept as the
 * scene's `targetFps`; `on('preUpdate', cb)` hears the ticks a test runs
 * with `tick({now, dt})`. Only the members the governor uses. One port per
 * scene, so a test can uninstall what it installed.
 * @param {{requestRenderMode?: boolean, requestRender?: () => void}} scene
 */
export function framePortFor(scene) {
  let port = ports.get(scene);
  if (!port) ports.set(scene, (port = makePort(scene)));
  return port;
}

const ports = new WeakMap();

function makePort(scene) {
  const holds = new Map();
  const heldListeners = new Set();
  const holdsListeners = new Set();
  const tickListeners = new Set();
  let frames = 0;
  let wasHeld = false;
  const apply = () => {
    const held = holds.size > 0;
    scene.requestRenderMode = !held;
    for (const cb of [...holdsListeners]) cb();
    if (held === wasHeld) return;
    wasHeld = held;
    for (const cb of [...heldListeners]) cb(held);
  };
  apply();
  return {
    on(phase, cb) {
      if (phase !== 'preUpdate') return () => {};
      const entry = { cb };
      tickListeners.add(entry);
      return () => tickListeners.delete(entry);
    },
    /** Run one tick of the loop: its `preUpdate` listeners, in order. */
    tick({ now, dt = 1 / 60 }) {
      frames += 1;
      const t = { frame: frames, now, dt, time: now, rendering: true };
      for (const entry of [...tickListeners]) entry.cb(t);
    },
    onHeldChange(cb) {
      heldListeners.add(cb);
      return () => heldListeners.delete(cb);
    },
    onHoldsChange(cb) {
      holdsListeners.add(cb);
      return () => holdsListeners.delete(cb);
    },
    diagnostics: () => ({ holds: [...holds.keys()] }),
    setTargetFps(fps) {
      scene.targetFps = fps;
    },
    requestRender() {
      scene.requestRender?.();
    },
    holdContinuous(reason) {
      holds.set(reason, (holds.get(reason) ?? 0) + 1);
      apply();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = holds.get(reason) - 1;
        if (left > 0) holds.set(reason, left);
        else holds.delete(reason);
        apply();
        if (holds.size === 0) scene.requestRender?.();
      };
    },
  };
}

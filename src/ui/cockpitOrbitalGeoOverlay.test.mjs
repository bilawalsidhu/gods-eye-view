// src/ui/cockpitOrbitalGeoOverlay.test.mjs — the orbital map overlay on
// screen, over happy-dom and a fake renderer: it paints after each rendered
// frame, places its callouts, looks ahead on the HUD's cadence, stays out of
// a station view, and leaves nothing behind when the view ends.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../geo/ellipsoid.js';
import { bindRenderer } from '../render/rendererOf.js';
import { readSensorOptics, warpScenePixel } from '../styles/sensorWarp.js';
import { registerStyleStages } from '../styles/styleStages.js';
import { buildGeoPack } from './cockpitOrbitalGeo.js';
import {
  GEO_CANVAS_ID,
  GEO_LABELS_ID,
  LANDFALL_REFRESH_MS,
  orbitalLandfall,
  startOrbitalGeo,
  stopOrbitalGeo,
  tickOrbitalGeo,
} from './cockpitOrbitalGeoOverlay.js';

const WIDTH = 1280;
const HEIGHT = 720;

/** A square island country east of the satellite, and a sea around it. */
function ring(west, south, east, north) {
  const points = [];
  for (let x = west; x < east; x += 0.25) points.push([x, south]);
  for (let y = south; y < north; y += 0.25) points.push([east, y]);
  for (let x = east; x > west; x -= 0.25) points.push([x, north]);
  for (let y = north; y > south; y -= 0.25) points.push([west, y]);
  return points;
}
const PACK = buildGeoPack({
  land: [
    {
      name: 'Testland',
      countryCode: 'TL',
      parts: [[ring(51, 9, 53, 11)]],
    },
  ],
  water: [{ name: 'Test Sea', kind: 'sea', parts: [[ring(46, 6, 56, 14)]] }],
  places: [['Port Test', 10, 52, 0, 10]],
});

/** A fake renderer: a nadir camera over 10°N 50°E, its projection and frame. */
function fakeRenderer() {
  const eye = fromDegrees(50, 10, 600_000);
  const m = Math.hypot(eye.x, eye.y, eye.z);
  const direction = { x: -eye.x / m, y: -eye.y / m, z: -eye.z / m };
  const listeners = new Set();
  const calls = { projectMany: 0, requestRender: 0 };
  // Not a true projection; enough to place every point on screen.
  const project = (point) => ({
    x: WIDTH / 2 + ((point.y - eye.y) / 2_000_000) * WIDTH,
    y: HEIGHT / 2 - ((point.z - eye.z) / 2_000_000) * HEIGHT,
  });
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientWidth', {
    value: WIDTH,
    configurable: true,
  });
  Object.defineProperty(canvas, 'clientHeight', {
    value: HEIGHT,
    configurable: true,
  });
  return {
    calls,
    listeners,
    renderer: {
      canvas,
      camera: {
        pose: () => ({
          position: eye,
          direction,
          up: { x: 0, y: 0, z: 1 },
          fovy: 1,
          aspectRatio: WIDTH / HEIGHT,
        }),
      },
      query: {
        project,
        projectMany(source, out) {
          calls.projectMany += 1;
          for (let i = 0; i < source.length / 3; i += 1) {
            const s = project({
              x: source[i * 3],
              y: source[i * 3 + 1],
              z: source[i * 3 + 2],
            });
            out[i * 2] = s.x;
            out[i * 2 + 1] = s.y;
          }
        },
      },
      frame: {
        on(phase, cb) {
          assert.equal(phase, 'postRender');
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        requestRender() {
          calls.requestRender += 1;
        },
      },
    },
    render() {
      for (const cb of [...listeners]) cb();
    },
  };
}

/** The orbital section's overlay elements, as CockpitOrbital.vue renders them. */
function mountOverlay() {
  document.body.replaceChildren();
  const canvas = document.createElement('canvas');
  canvas.id = GEO_CANVAS_ID;
  Object.defineProperty(canvas, 'clientWidth', {
    value: WIDTH,
    configurable: true,
  });
  Object.defineProperty(canvas, 'clientHeight', {
    value: HEIGHT,
    configurable: true,
  });
  const strokes = [];
  let circle = null;
  let clipped = null;
  let first = null;
  const context = {
    setTransform() {},
    clearRect() {
      assert.equal(clipped, null, 'the whole canvas clears on each frame');
    },
    beginPath() {
      circle = null;
      first = null;
    },
    save() {
      assert.equal(clipped, null);
    },
    arc(...args) {
      circle = args;
    },
    clip() {
      assert.ok(circle);
      clipped = circle;
    },
    restore() {
      clipped = null;
    },
    moveTo(x, y) {
      first ??= { x, y };
    },
    lineTo() {},
    stroke() {
      strokes.push({ style: this.strokeStyle, clipped, first });
    },
  };
  canvas.getContext = () => context;
  const labels = document.createElement('div');
  labels.id = GEO_LABELS_ID;
  document.body.append(canvas, labels);
  return { canvas, labels, strokes };
}

async function start(t, { mount = null } = {}) {
  const fake = fakeRenderer();
  const viewer = {};
  const unbind = bindRenderer(viewer, fake.renderer);
  const dom = mountOverlay();
  const controller = {
    viewer,
    services: { orbitalGeoPack: async () => PACK },
    orbital: { mount },
  };
  startOrbitalGeo.call(controller);
  // The pack lands on a later turn.
  await new Promise((resolve) => setTimeout(resolve, 0));
  t.after(() => {
    stopOrbitalGeo.call(controller);
    unbind();
    document.body.replaceChildren();
  });
  return { ...fake, ...dom, controller };
}

test('the overlay paints after each rendered frame and places its callouts', async (t) => {
  const { controller, render, calls, labels, strokes, listeners } =
    await start(t);
  assert.equal(listeners.size, 1, 'listens for rendered frames');
  assert.ok(calls.requestRender >= 1, 'asks for a frame once the pack lands');
  render();
  assert.ok(calls.projectMany > 0, 'outlines projected in one batch a path');
  assert.deepEqual(
    strokes.map((s) => s.style),
    ['rgba(0, 220, 255, 0.035)', 'rgba(150, 230, 255, 0.21)'],
  );
  const names = [...labels.children].map((node) => [
    node.dataset.kind,
    node.textContent,
  ]);
  assert.ok(
    names.some(([kind]) => kind === 'country'),
    JSON.stringify(names),
  );
  for (const node of labels.children)
    assert.match(
      node.style.transform,
      /^translate3d\(-?\d+(\.\d)?px, -?\d+(\.\d)?px, 0\)$/,
    );
  assert.ok(controller.orbital.geo.pack, 'the pack is held');
});

test('each frame follows the active lens, clip and scene offset on canvas and DOM', async (t) => {
  const { controller, renderer, labels, strokes, render } = await start(t);
  const sensor = controller.orbital.geo.sensor;
  const stages = Object.fromEntries(
    ['surveillance', 'thermal', 'retro'].map((style) => [
      style,
      { enabled: false, uniforms: { intensity: 1, distortion: 1 } },
    ]),
  );
  t.after(registerStyleStages(controller.viewer, stages));
  const offsetX = 17,
    offsetY = -8;
  renderer.canvas.getBoundingClientRect = () => ({
    left: offsetX,
    top: offsetY,
  });
  let raw = { x: 860, y: 310 };
  renderer.query.project = () => raw;
  let opticalStart;
  for (const style of [null, 'surveillance', 'thermal', 'retro', null]) {
    for (const [name, stage] of Object.entries(stages))
      stage.enabled = name === style;
    render();
    const optics = readSensorOptics(stages);
    assert.equal(
      sensor,
      controller.orbital.geo.sensor,
      'the frame reuses its optics',
    );
    const screen = warpScenePixel(
      { ...raw },
      WIDTH,
      HEIGHT,
      optics.k1,
      optics.k2,
    );
    const node = labels.querySelector('[data-kind="country"]');
    assert.ok(node);
    assert.equal(node.style.visibility, '');
    assert.equal(
      node.style.transform,
      `translate3d(${(screen.x + offsetX).toFixed(1)}px, ${(screen.y + offsetY).toFixed(1)}px, 0)`,
    );
    const clip = optics.tube
      ? [WIDTH / 2 + offsetX, HEIGHT / 2 + offsetY, 471.6, 0, 2 * Math.PI]
      : null;
    for (const stroke of strokes.slice(-2))
      assert.deepEqual(stroke.clipped, clip);
    assert.equal(
      labels.style.clipPath,
      optics.tube ? 'circle(471.6px at 657px 352px)' : '',
    );
    const { first } = strokes.at(-1);
    opticalStart ??= { x: first.x - offsetX, y: first.y - offsetY };
    const warped = warpScenePixel(
      { ...opticalStart },
      WIDTH,
      HEIGHT,
      optics.k1,
      optics.k2,
    );
    assert.ok(Math.abs(first.x - warped.x - offsetX) < 1e-6);
    assert.ok(Math.abs(first.y - warped.y - offsetY) < 1e-6);

    if (optics.tube) {
      const previous = raw;
      // Keep the same selected name as the moving image takes it to the rim.
      raw = { x: 1190, y: HEIGHT / 2 };
      controller.orbital.geo.selectedAtMs = performance.now();
      render();
      assert.equal(
        node.style.visibility,
        'hidden',
        'the box is checked between selections',
      );
      raw = previous;
      render();
      assert.equal(node.style.visibility, '');
    }
  }
});

test('the land ahead is looked for once a second, or at once after a jump', async (t) => {
  const { controller } = await start(t);
  const info = {
    latitude: 10,
    longitude: 49,
    groundTrackDeg: 90,
    altitudeM: 600_000,
    velocityMps: 7_560,
  };
  tickOrbitalGeo.call(controller, info, 1_000);
  const ahead = orbitalLandfall.call(controller);
  assert.equal(ahead.name, 'Testland');
  assert.equal(ahead.countryCode, 'TL');
  assert.ok(
    ahead.distanceKm > 200 && ahead.distanceKm < 240,
    `${ahead.distanceKm}`,
  );
  assert.ok(ahead.etaS > 25 && ahead.etaS < 40, `${ahead.etaS}`);
  assert.match(ahead.eta, /^T−0:[23]\d$/);
  // Moving on, within the second: not looked for again.
  tickOrbitalGeo.call(controller, { ...info, longitude: 49.5 }, 1_500);
  assert.equal(orbitalLandfall.call(controller).distanceKm, ahead.distanceKm);
  // A second later it is.
  tickOrbitalGeo.call(
    controller,
    { ...info, longitude: 49.5 },
    1_000 + LANDFALL_REFRESH_MS,
  );
  assert.ok(orbitalLandfall.call(controller).distanceKm < ahead.distanceKm);
  // A scrub across the land: looked for at once, and over land there is none.
  tickOrbitalGeo.call(
    controller,
    { ...info, longitude: 52 },
    1_000 + LANDFALL_REFRESH_MS + 10,
  );
  assert.equal(orbitalLandfall.call(controller), null);
});

test('a station view shows no overlay', async (t) => {
  const { render, labels, calls } = await start(t, {
    mount: 'From the Cupola',
  });
  render();
  assert.equal(calls.projectMany, 0);
  assert.equal(labels.children.length, 0);
});

test('the end of the view takes the listener and every callout', async (t) => {
  const { controller, render, labels, listeners } = await start(t);
  render();
  assert.ok(labels.children.length > 0);
  stopOrbitalGeo.call(controller);
  assert.equal(listeners.size, 0);
  assert.equal(labels.children.length, 0);
  assert.equal(controller.orbital.geo, null);
  assert.equal(orbitalLandfall.call(controller), null);
});

test('services.orbitalGeoPack false turns the overlay off', () => {
  const controller = {
    viewer: {},
    services: { orbitalGeoPack: false },
    orbital: { mount: null },
  };
  startOrbitalGeo.call(controller);
  assert.equal(controller.orbital.geo, null);
  stopOrbitalGeo.call(controller);
});

test('postRender caches HUD keep-out querySelectorAll and batches reads before clipPath writes', async (t) => {
  const { controller, renderer, canvas, labels, render } = await start(t);
  const stages = {
    surveillance: { enabled: true, uniforms: { intensity: 1, distortion: 1 } },
  };
  t.after(registerStyleStages(controller.viewer, stages));

  const hud = document.createElement('div');
  hud.className = 'cockpit-orbital-card';
  hud.getBoundingClientRect = () => ({
    left: 20,
    top: 20,
    right: 220,
    bottom: 80,
    width: 200,
    height: 60,
  });
  document.body.append(hud);

  // Track read vs write ordering on canvas.clientWidth and labels.style.clipPath.
  const events = [];
  Object.defineProperty(canvas, 'clientWidth', {
    configurable: true,
    get() {
      events.push('read:canvas.clientWidth');
      return WIDTH;
    },
  });
  const realStyle = labels.style;
  const styleProxy = new Proxy(realStyle, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
    set(target, prop, value) {
      if (prop === 'clipPath') events.push('write:labels.clipPath');
      target[prop] = value;
      return true;
    },
  });
  Object.defineProperty(labels, 'style', {
    configurable: true,
    get: () => styleProxy,
  });

  let queryCount = 0;
  const origQueryAll = document.querySelectorAll.bind(document);
  document.querySelectorAll = (selector) => {
    if (selector.includes('cockpit-orbital-card')) queryCount += 1;
    return origQueryAll(selector);
  };
  t.after(() => {
    document.querySelectorAll = origQueryAll;
  });

  // First frame reads geometry BEFORE writing clipPath, and queries keep-outs once.
  render();
  const firstWrite = events.indexOf('write:labels.clipPath');
  assert.ok(firstWrite >= 0, 'clipPath was written on first lens frame');
  const readsAfterWrite = events
    .slice(firstWrite + 1)
    .filter((e) => e === 'read:canvas.clientWidth');
  assert.deepEqual(
    readsAfterWrite,
    [],
    'no canvas.clientWidth read after clipPath write',
  );
  assert.equal(
    queryCount,
    1,
    'keep-out selector queried once on initial frame',
  );

  // Repeated frames with forced reselect reuse cached keep-out elements and skip identical clipPath writes.
  events.length = 0;
  for (let i = 0; i < 4; i += 1) {
    controller.orbital.geo.selectedAtMs = -Infinity;
    render();
  }
  assert.equal(
    queryCount,
    1,
    'keep-out querySelectorAll is cached across postRender frames',
  );
  assert.equal(
    events.includes('write:labels.clipPath'),
    false,
    'unchanged clipPath is not rewritten on subsequent frames',
  );

  // Adding a new HUD keep-out element invalidates the cache via MutationObserver.
  const badge = document.createElement('div');
  badge.className = 'cockpit-orbital-optics';
  badge.getBoundingClientRect = () => ({
    left: 0,
    top: 660,
    right: 400,
    bottom: 720,
    width: 400,
    height: 60,
  });
  document.body.append(badge);
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.orbital.geo.selectedAtMs = -Infinity;
  render();
  assert.equal(
    queryCount,
    2,
    'DOM mutation invalidates cached keep-out element list',
  );
  assert.ok(renderer.canvas);
});

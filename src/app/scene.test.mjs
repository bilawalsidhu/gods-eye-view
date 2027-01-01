import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationScene, raceAbort } from './scene.js';
import { createApplicationRequestServices } from '../services/requests.js';
import { createStubRendererPlugin } from '../render/stub/index.js';
import { rendererOf } from '../render/rendererOf.js';

/** Start the scene on a stub renderer with `capabilities`. */
async function startOnStub(t, { capabilities = [], ...rest } = {}) {
  document.body.innerHTML = '<div id="cesiumContainer"></div>';
  const made = [];
  const deferred = [];
  t.after(async () => {
    for (const fn of deferred.reverse()) await fn();
  });
  const scene = await createApplicationScene({
    renderer: createStubRendererPlugin({ capabilities }, (renderer) =>
      made.push(renderer),
    ),
    requestServices: createApplicationRequestServices(),
    loaderStatus: { textContent: '' },
    signal: new AbortController().signal,
    defer: (fn) => deferred.push(fn),
    ...rest,
  });
  return { scene, renderer: made[0], deferred };
}

test('the scene runs on a renderer with only the required members', async (t) => {
  const { scene, renderer, deferred } = await startOnStub(t);
  assert.equal(scene.renderer, renderer);
  assert.equal(rendererOf(scene.viewer), renderer, 'the scene object is bound');
  assert.equal(
    scene.viewer.container,
    document.getElementById('cesiumContainer'),
  );
  assert.equal(scene.viewer.isDestroyed(), false);
  assert.ok(
    scene.viewer.container.contains(renderer.canvas),
    'the renderer fills the container',
  );
  // Nothing of the engine on the scene object.
  assert.deepEqual(Object.keys(scene.viewer).sort(), [
    'container',
    'isDestroyed',
  ]);
  // No hooks: each is left out, not faked.
  for (const name of ['trimStaleCommands', 'viewerDrawsEntity', 'qaHandles'])
    assert.equal(scene[name], undefined, name);
  // What the renderer does through its ports.
  assert.equal(typeof scene.keepPanelRendering, 'function');
  assert.equal(
    renderer.camera.controls.keepEarthFramed,
    undefined,
    'no framing on a renderer without it',
  );
  // Keyless, the map stack shows Esri on the globe through the globe port.
  assert.equal(scene.tileset, null);
  assert.equal(scene.mapStackController.getActiveId(), 'esri-imagery');
  const layers = renderer.globe.imagery.list();
  assert.equal(layers.length, 1, 'one base imagery layer');
  assert.ok(
    renderer.testing.calls.some(
      (call) =>
        call.port === 'globe' &&
        call.member === 'imagery.add' &&
        call.args[0]?.url?.includes('World_Imagery'),
    ),
    'Esri imagery through the port',
  );
  assert.equal(scene.mapStackController.getDrapeSurface(), 'globe');
  // The credits show in the application's own line: Esri is pinned inline while
  // Esri World Imagery is active, and the split drawer lists both active and
  // catalog data credits.
  const line = document.getElementById('gev-credits');
  assert.ok(line, 'a credits line');
  assert.match(line.textContent, /Powered by Esri/);
  assert.match(
    document.getElementById('gev-credits-panel').textContent,
    /Esri/,
  );
  assert.ok(
    document.querySelectorAll('#gev-credits-panel li').length > 10,
    'the data credits',
  );

  // Switching stacks goes through the port too, and Esri leaves the inline bar.
  await scene.mapStackController.setStack('osm');
  assert.equal(scene.mapStackController.getActiveId(), 'osm');
  assert.equal(renderer.globe.imagery.list().length, 1, 'Esri gave way');
  assert.doesNotMatch(line.textContent, /Esri/);

  for (const fn of deferred.splice(0).reverse()) await fn();
  assert.equal(scene.viewer.isDestroyed(), true);
  assert.equal(rendererOf(scene.viewer), null, 'and lets go of the renderer');
  assert.equal(renderer.globe.imagery.list().length, 0, 'imagery released');
  assert.equal(document.getElementById('gev-credits'), null, 'credits gone');
});

test('the scene keeps the Earth framed where the renderer can', async (t) => {
  const { renderer, deferred } = await startOnStub(t, {
    capabilities: ['keepEarthFramed'],
  });
  assert.equal(renderer.camera.controls.keepEarthFramed, true);
  const controls = renderer.camera.controls;
  for (const fn of deferred.splice(0).reverse()) await fn();
  assert.equal(controls.keepEarthFramed, false, 'and lets go on teardown');
});

test("the scene takes a plugin's application hooks", async (t) => {
  const stub = createStubRendererPlugin({ capabilities: [] });
  const given = [];
  const handles = Object.freeze({ probe: 'qa' });
  const { scene } = await startOnStub(t, {
    renderer: {
      id: 'stub-with-hooks',
      create: (options) => stub.create(options),
      applicationHooks(made) {
        given.push(made);
        return { qaHandles: handles, ownCreditDisplay: true };
      },
    },
  });
  assert.deepEqual(given, [scene.renderer], 'asked once, for the renderer');
  assert.equal(scene.qaHandles, handles, 'QA scripts read its handles');
  assert.equal(
    document.getElementById('gev-credits'),
    null,
    'its own display shows the credits',
  );
});

test("the renderer's terrain floor is read through the application's own terrain service", async (t) => {
  const plain = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'sign in' }, { status: 401 }),
  );
  const asked = [];
  const stub = createStubRendererPlugin({ capabilities: [] });
  let floor = null;
  await startOnStub(t, {
    renderer: {
      id: 'stub-with-terrain-floor',
      create: (options) => stub.create(options),
      applicationHooks: () => ({
        terrainFloor(given) {
          floor = given;
          return () => (floor = null);
        },
      }),
    },
    requestServices: {
      ...createApplicationRequestServices(),
      terrain: {
        async getHeights(points) {
          asked.push(...points);
          return points.map(({ lat, lon }) => ({
            lat,
            lon,
            elevation: 30,
            geoid: 45,
            ellipsoid: 75,
          }));
        },
      },
    },
  });
  const before = plain.mock.callCount();
  await floor.warm(48.861, 2.338);
  assert.equal(asked.length, 49, 'the block around the point');
  assert.equal(floor.topM(48.861, 2.338), 75);
  assert.equal(plain.mock.callCount(), before, "not by the page's plain fetch");
});

test('with credentials, the photoreal base loads through the globe port', async (t) => {
  const { scene, renderer } = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: 'stub-key',
  });
  assert.ok(scene.tileset, 'a photoreal base');
  assert.equal(scene.mapStackController.getActiveId(), 'photoreal');
  assert.equal(renderer.globe.isGlobeVisible(), false, 'the globe is hidden');
  const photoreal = renderer.testing.calls.filter(
    (call) => call.port === 'globe' && call.member === 'setPhotoreal',
  );
  assert.equal(photoreal[0]?.args[0]?.key, 'stub-key');

  // A globe stack hides photoreal through the port, and shows the globe.
  await scene.mapStackController.setStack('esri-imagery');
  assert.equal(renderer.globe.isGlobeVisible(), true);
  assert.equal(
    renderer.testing.calls
      .filter((call) => call.port === 'globe' && call.member === 'setPhotoreal')
      .at(-1).args[0],
    null,
  );
  await scene.mapStackController.setStack('photoreal');
  assert.equal(renderer.globe.isGlobeVisible(), false);
});

/** A promise and the functions that settle it. */
function settleable() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('raceAbort: a stop while waiting rejects at once and hands the late result over', async () => {
  const work = settleable();
  const controller = new AbortController();
  const late = [];
  const raced = raceAbort(work.promise, controller.signal, (value) =>
    late.push(value),
  );
  controller.abort(new Error('stopped'));
  await assert.rejects(raced, /stopped/);
  assert.deepEqual(late, []);
  work.resolve('tiles');
  await work.promise;
  await Promise.resolve();
  assert.deepEqual(late, ['tiles']);
});

test('raceAbort: a result before any stop is returned and never handed over', async () => {
  const controller = new AbortController();
  const late = [];
  const value = await raceAbort(
    Promise.resolve('tiles'),
    controller.signal,
    (v) => late.push(v),
  );
  controller.abort();
  await Promise.resolve();
  assert.equal(value, 'tiles');
  assert.deepEqual(late, []);
});

test('raceAbort: an already stopped signal rejects; a failure after it is not unhandled', async () => {
  const work = settleable();
  const controller = new AbortController();
  controller.abort(new Error('stopped'));
  const late = [];
  await assert.rejects(
    raceAbort(work.promise, controller.signal, (v) => late.push(v)),
    /stopped/,
  );
  work.reject(new Error('request failed'));
  await work.promise.catch(() => {});
  assert.deepEqual(late, []);
});

test('raceAbort: a failure before any stop rejects with that failure', async () => {
  await assert.rejects(
    raceAbort(
      Promise.reject(new Error('request failed')),
      new AbortController().signal,
      () => {},
    ),
    /request failed/,
  );
});

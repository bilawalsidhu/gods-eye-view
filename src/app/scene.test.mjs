import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationScene } from './scene.js';
import { createApplicationRequestServices } from '../services/requests.js';
import { createStubRendererPlugin } from '../render/stub/index.js';
import { rendererOf } from '../render/rendererOf.js';
import { globeMapEngine } from '../maps/globeEngine.js';
import { photorealUnavailableReason } from '../maps/availability.js';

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

/** The loader texts the scene shows, in order. */
function loaderTexts() {
  const texts = [];
  return {
    texts,
    status: {
      get textContent() {
        return texts.at(-1) ?? '';
      },
      set textContent(text) {
        texts.push(text);
      },
    },
  };
}
const photorealCalls = (renderer) =>
  renderer.testing.calls.filter(
    (call) => call.port === 'globe' && call.member === 'setPhotoreal',
  );
/** The globe port's map engine, counting its photoreal loads. */
function countingEngine() {
  let loads = 0;
  return {
    loads: () => loads,
    engine: {
      ...globeMapEngine,
      loadPhotoreal(...args) {
        loads += 1;
        return globeMapEngine.loadPhotoreal(...args);
      },
    },
  };
}
/** Open the page at `search`, with `stored` as the kept choice, until `t` ends. */
function openAt(t, search, stored = null) {
  history.replaceState(null, '', `/${search}`);
  if (stored) localStorage.setItem('gev:globe-saver:v1', stored);
  t.after(() => {
    history.replaceState(null, '', '/');
    localStorage.removeItem('gev:globe-saver:v1');
  });
}

test('saver mode starts on the keyless globe and loads Google 3D when it is first chosen', async (t) => {
  openAt(t, '?globe=lite');
  const counted = countingEngine();
  const loader = loaderTexts();
  const { scene, renderer } = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: 'stub-key',
    loaderStatus: loader.status,
    mapOptions: { engine: counted.engine },
  });
  assert.equal(counted.loads(), 0, 'the start asks nothing of Google 3D');
  assert.equal(photorealCalls(renderer).length, 0);
  assert.ok(loader.texts.includes('Loading the keyless globe...'));
  assert.ok(!loader.texts.includes('Loading Google 3D Tiles...'));
  assert.equal(scene.tileset, null);
  assert.deepEqual(scene.globeSaver, { deferred: true, available: true });
  assert.equal(scene.mapStackController.getActiveId(), 'esri-imagery');
  assert.equal(renderer.globe.isGlobeVisible(), true);
  assert.equal(scene.mapStackController.isStackAvailable('photoreal'), true);

  await scene.mapStackController.setStack('photoreal');
  assert.equal(counted.loads(), 1);
  assert.equal(scene.mapStackController.getActiveId(), 'photoreal');
  assert.equal(renderer.globe.isGlobeVisible(), false);
  assert.equal(photorealCalls(renderer).at(-1).args[0]?.key, 'stub-key');
  assert.ok(scene.mapStackController.getImageryHostTileset());
  await scene.mapStackController.setStack('esri-imagery');
  await scene.mapStackController.setStack('photoreal');
  assert.equal(counted.loads(), 1, 'loaded once');
});

test('a stored saver choice holds, and ?globe=3d in the address loads Google 3D at the start without storing anything', async (t) => {
  openAt(t, '', 'on');
  const stored = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: 'stub-key',
  });
  assert.equal(stored.scene.globeSaver.deferred, true);
  assert.equal(photorealCalls(stored.renderer).length, 0);
  for (const fn of stored.deferred.splice(0).reverse()) await fn();

  history.replaceState(null, '', '/?globe=3d');
  const forced = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: 'stub-key',
  });
  assert.equal(forced.scene.globeSaver.deferred, false);
  assert.ok(forced.scene.tileset, 'Google 3D loads at the start');
  assert.equal(forced.scene.mapStackController.getActiveId(), 'photoreal');
  assert.equal(photorealCalls(forced.renderer)[0]?.args[0]?.key, 'stub-key');
  assert.equal(localStorage.getItem('gev:globe-saver:v1'), 'on', 'kept');
});

test('without credentials saver mode changes nothing', async (t) => {
  openAt(t, '?globe=lite');
  const loader = loaderTexts();
  const { scene } = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    loaderStatus: loader.status,
  });
  assert.deepEqual(scene.globeSaver, { deferred: false, available: false });
  assert.equal(scene.mapStackController.isStackAvailable('photoreal'), false);
  assert.ok(loader.texts.includes('Loading the keyless globe...'));
});

test('with only a token source, saver mode asks the app server once and offers Google 3D only with a token', async (t) => {
  openAt(t, '?globe=lite');
  const start = async (token) => {
    let asked = 0;
    const counted = countingEngine();
    const started = await startOnStub(t, {
      capabilities: ['photoreal', 'globeVisibility'],
      googleTokens: {
        async token() {
          asked += 1;
          return token;
        },
      },
      mapOptions: { engine: counted.engine },
    });
    return { ...started, counted, asked: () => asked };
  };

  // No token: nothing to save, and no Google 3D to load, then or later.
  const refused = await start(null);
  assert.equal(refused.asked(), 1);
  assert.equal(refused.counted.loads(), 0);
  assert.deepEqual(refused.scene.globeSaver, {
    deferred: false,
    available: false,
  });
  const google3d = refused.scene.mapStackController
    .getStacks()
    .find((stack) => stack.id === 'photoreal');
  assert.equal(google3d.available, false);
  assert.equal(google3d.unavailableReason, photorealUnavailableReason(false));
  for (const fn of refused.deferred.splice(0).reverse()) await fn();

  // A token: Google 3D waits for the map stack, which loads it when chosen.
  const given = await start('stub-token');
  assert.equal(given.asked(), 1, 'asked once');
  assert.equal(given.counted.loads(), 0, 'no Google 3D at the start');
  assert.deepEqual(given.scene.globeSaver, { deferred: true, available: true });
  assert.equal(
    given.scene.mapStackController.isStackAvailable('photoreal'),
    true,
  );
  await given.scene.mapStackController.setStack('photoreal');
  assert.equal(given.counted.loads(), 1);
  assert.equal(given.scene.mapStackController.getActiveId(), 'photoreal');
});

test('the row is offered only where Google 3D can load: a key of spaces is no key', async (t) => {
  openAt(t, '?globe=lite');
  const blank = countingEngine();
  const saver = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: '   ',
    mapOptions: { engine: blank.engine },
  });
  assert.equal(blank.loads(), 0);
  assert.deepEqual(saver.scene.globeSaver, {
    deferred: false,
    available: false,
  });
  assert.equal(
    saver.scene.mapStackController.isStackAvailable('photoreal'),
    false,
  );
  for (const fn of saver.deferred.splice(0).reverse()) await fn();

  // Without saver mode the start is as before; a start that loaded Google 3D
  // offers the row, one that could not does not.
  history.replaceState(null, '', '/');
  const tokens = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleTokens: { token: async () => 'stub-token' },
  });
  assert.ok(tokens.scene.tileset);
  assert.deepEqual(tokens.scene.globeSaver, {
    deferred: false,
    available: true,
  });
  for (const fn of tokens.deferred.splice(0).reverse()) await fn();
  const spaces = countingEngine();
  const plain = await startOnStub(t, {
    capabilities: ['photoreal', 'globeVisibility'],
    googleApiKey: '   ',
    mapOptions: { engine: spaces.engine },
  });
  assert.equal(spaces.loads(), 1, 'the start tries as before');
  assert.equal(plain.scene.tileset, null);
  assert.deepEqual(plain.scene.globeSaver, {
    deferred: false,
    available: false,
  });
});

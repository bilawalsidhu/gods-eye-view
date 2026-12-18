import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  cesiumPhotorealOf,
  createCesiumGlobe,
  markBaseTileset,
  PARKED_TRIM_MS,
  TRIMMED_SHOW_WAIT_MS,
} from './globe.js';
import { hookProvider, TILE_RETRY_DELAY_MS, xyzTileUrl } from './imagery.js';
import { lookAheadRequest } from './tileRequests.js';

const ALL = new Set([
  'imageHooks',
  'imageryOnTiles',
  'splitSwipe',
  'terrain',
  'globeVisibility',
]);
const url = (name) => `https://${name}.invalid/{z}/{x}/{y}.png`;
/** A request as Cesium's ImageryLayer makes one for a tile on screen. */
const visible = () =>
  new Cesium.Request({
    throttle: false,
    throttleByServer: true,
    type: Cesium.RequestType.IMAGERY,
  });

/** Runs a test on an empty request scheduler and empties it after. */
function freshScheduler(t) {
  Cesium.RequestScheduler.clearForSpecs();
  t.after(() => Cesium.RequestScheduler.clearForSpecs());
}

function fakeScene() {
  const primitives = [];
  return {
    imageryLayers: new Cesium.ImageryLayerCollection(),
    globe: {
      show: true,
      tilesLoaded: true,
      showGroundAtmosphere: true,
      enableLighting: false,
    },
    primitives: {
      get length() {
        return primitives.length;
      },
      get: (i) => primitives[i],
      add: (p) => (primitives.push(p), p),
      remove(p) {
        const i = primitives.indexOf(p);
        if (i < 0) return false;
        primitives.splice(i, 1);
        p.destroy();
        return true;
      },
    },
    preUpdate: new Cesium.Event(),
    preRender: new Cesium.Event(),
    postRender: new Cesium.Event(),
    fog: { enabled: true },
    sun: { show: true },
    moon: { show: false },
    skyAtmosphere: {
      show: true,
      brightnessShift: -0.08,
      saturationShift: -0.12,
    },
    skyBox: { show: true, milkyWayVisibility: 1 },
    splitPosition: 0,
    verticalExaggeration: 1,
  };
}

/** A 3D tileset as the port sees one: shown, with its imagery collection. */
function fakeTileset() {
  const tileset = Object.create(Cesium.Cesium3DTileset.prototype);
  let destroyed = false;
  Object.defineProperties(tileset, {
    show: { value: true, writable: true },
    tilesLoaded: { value: true, writable: true },
    imageryLayers: { value: new Cesium.ImageryLayerCollection() },
  });
  tileset.isDestroyed = () => destroyed;
  tileset.destroy = () => {
    destroyed = true;
    tileset.imageryLayers.destroy();
  };
  return tileset;
}

function setup(capabilities = ALL) {
  const scene = fakeScene();
  const renders = [];
  const { port, dispose } = createCesiumGlobe(
    { scene },
    { capabilities, requestRender: (reason) => renders.push(reason) },
  );
  const tick = () => scene.preUpdate.raiseEvent(scene);
  return { scene, port, dispose, renders, tick };
}

const providerUrl = (layer) => layer.imageryProvider.url;

test('port layers keep their order above layers others added', () => {
  const { scene, port } = setup();
  const base = scene.imageryLayers.addImageryProvider(
    new Cesium.UrlTemplateImageryProvider({ url: url('base') }),
  );
  const a = port.imagery.add({ kind: 'xyz', url: url('a') });
  const b = port.imagery.add({ kind: 'xyz', url: url('b') });
  const order = () =>
    Array.from({ length: scene.imageryLayers.length }, (_, i) =>
      providerUrl(scene.imageryLayers.get(i)).split('.')[0].slice(8),
    );
  assert.deepEqual(order(), ['base', 'a', 'b']);
  a.raise();
  assert.deepEqual(order(), ['base', 'b', 'a']);
  assert.deepEqual(port.imagery.list(), [b, a]);
  a.lower();
  assert.deepEqual(order(), ['base', 'a', 'b']);
  const under = port.imagery.add({ kind: 'xyz', url: url('c') }, 0);
  assert.deepEqual(order(), ['base', 'c', 'a', 'b']);
  under.remove();
  a.remove();
  assert.deepEqual(order(), ['base', 'b']);
  assert.ok(!base.isDestroyed(), 'the other layer is left alone');
});

test('zOrder places a layer above lower and equal ones', () => {
  const { port } = setup();
  const top = port.imagery.add({ kind: 'xyz', url: url('a'), zOrder: 5 });
  const low = port.imagery.add({ kind: 'xyz', url: url('b'), zOrder: 1 });
  const mid = port.imagery.add({ kind: 'xyz', url: url('c'), zOrder: 1 });
  assert.deepEqual(port.imagery.list(), [low, mid, top]);
});

test('the look writes through to the Cesium layer', () => {
  const { scene, port } = setup();
  const layer = port.imagery.add({ kind: 'xyz', url: url('a') });
  const cesium = scene.imageryLayers.get(0);
  layer.alpha = 0.25;
  layer.show = false;
  layer.split = 'left';
  assert.equal(cesium.alpha, 0.25);
  assert.equal(cesium.show, false);
  assert.equal(cesium.splitDirection, Cesium.SplitDirection.LEFT);
  assert.throws(() => (layer.split = 'up'), TypeError);
  assert.throws(() => (layer.drapeOn = 'sky'), TypeError);
  assert.equal(layer.lit, true);
  layer.lit = false;
  assert.equal(layer.lit, false);
});

test('a layer hidden below its minimum level shows from the globe level as fine as it', () => {
  const { scene, port } = setup();
  port.imagery.add({
    kind: 'xyz',
    url: url('dense'),
    minLevel: 14,
    hiddenBelowMinLevel: true,
  });
  port.imagery.add({ kind: 'xyz', url: url('plain'), minLevel: 14 });
  // Web Mercator z14 is as fine as the geographic globe's level 13.
  assert.equal(scene.imageryLayers.get(0)._minimumTerrainLevel, 13);
  assert.equal(scene.imageryLayers.get(1)._minimumTerrainLevel, undefined);
});

test('imagery drapes on the drawn base tileset while the globe is hidden', () => {
  const { scene, port, tick } = setup();
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  const all = port.imagery.add({ kind: 'xyz', url: url('all') });
  const surface = port.imagery.add({ kind: 'xyz', url: url('surface') });
  surface.drapeOn = 'surface';
  const objects = port.imagery.add({ kind: 'xyz', url: url('objects') });
  objects.drapeOn = 'objects';
  assert.equal(scene.imageryLayers.length, 2, 'all and surface on the globe');
  assert.equal(tileset.imageryLayers.length, 1, 'objects on the tiles');

  // The map stack hides the globe itself; the next tick follows it.
  scene.globe.show = false;
  tick();
  assert.equal(scene.imageryLayers.length, 1, 'surface stays');
  assert.equal(tileset.imageryLayers.length, 2);
  assert.ok(
    tileset.imageryLayers.indexOf(tileset.imageryLayers.get(0)) === 0 &&
      providerUrl(tileset.imageryLayers.get(0)).includes('all'),
    'port order holds on the tiles',
  );

  tileset.show = false;
  tick();
  assert.equal(tileset.imageryLayers.length, 0, 'nothing on hidden tiles');

  // A tileset destroyed with a layer on it: the layer is built again.
  tileset.show = true;
  tick();
  scene.primitives.remove(tileset);
  scene.globe.show = true;
  tick();
  assert.equal(scene.imageryLayers.length, 2);
  all.remove();
  surface.remove();
  objects.remove();
  assert.equal(scene.imageryLayers.length, 0);
});

test('an unmarked tileset is not a base, and without imageryOnTiles nothing drapes on tiles', () => {
  const { scene, port, tick } = setup();
  const tileset = fakeTileset();
  scene.primitives.add(tileset);
  scene.globe.show = false;
  port.imagery.add({ kind: 'xyz', url: url('a') });
  tick();
  assert.equal(tileset.imageryLayers.length, 0);

  const other = setup(new Set(['imageHooks']));
  const marked = fakeTileset();
  markBaseTileset(marked);
  other.scene.primitives.add(marked);
  other.scene.globe.show = false;
  const layer = other.port.imagery.add({ kind: 'xyz', url: url('a') });
  layer.drapeOn = 'objects';
  assert.equal(marked.imageryLayers.length, 0);
  assert.equal(other.scene.imageryLayers.length, 0);
});

/** Single-image providers as promises the test settles, one per load. */
function heldProviders(t) {
  const held = [];
  t.mock.method(Cesium.SingleTileImageryProvider, 'fromUrl', () => {
    const next = Promise.withResolvers();
    held.push(next);
    return next.promise;
  });
  return held;
}
const loaded = () => new Promise((resolve) => setImmediate(resolve));
const readyProvider = (name) =>
  new Cesium.UrlTemplateImageryProvider({ url: url(name) });
const imageUrl = (name) => `https://image.invalid/${name}.png`;

const FRAMES = new Set([...ALL, 'imageryFrames']);
/** One scene update followed by a draw. */
function renderFrame(scene) {
  scene.preUpdate.raiseEvent(scene);
  scene.preRender.raiseEvent(scene);
  scene.postRender.raiseEvent(scene);
}
/** The collection's layers by the host name of their URL. */
const order = (collection) =>
  Array.from({ length: collection.length }, (_, i) =>
    providerUrl(collection.get(i)).split('.')[0].slice(8),
  );

/**
 * Cesium draping a tileset's imagery on a model whose imagery mapping is
 * ready: it reads the provider of every layer on the tileset. The stub shapes
 * match Cesium 1.138's ImageryPipelineStage; recheck them after an upgrade.
 */
function drape(tileset) {
  Cesium.ImageryPipelineStage.process(
    { model: { imageryLayers: tileset.imageryLayers } },
    {
      modelPrimitiveImagery: {
        ready: true,
        mappedPositionsForImageryLayer: () => ({}),
        coveragesForImageryLayer: () => [],
      },
    },
    {},
  );
}

function hideGlobeOverTileset(scene) {
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  scene.globe.show = false;
  return tileset;
}

/** A base tileset drawn under a hidden globe, a ready layer draped on it. */
function onTiles(ports) {
  const tileset = hideGlobeOverTileset(ports.scene);
  ports.port.imagery.add({ kind: 'xyz', url: url('ready') });
  assert.equal(tileset.imageryLayers.length, 1);
  return tileset;
}

test('a layer still loading waits off the base tileset; the globe takes it at once', async (t) => {
  const held = heldProviders(t);
  const ports = setup();
  const { scene, port, tick } = ports;
  const tileset = onTiles(ports);
  port.imagery.add({ kind: 'single-image', url: imageUrl('heat') });
  assert.equal(tileset.imageryLayers.length, 1, 'not on the tiles yet');
  assert.doesNotThrow(() => drape(tileset));

  scene.globe.show = true;
  tick();
  assert.equal(scene.imageryLayers.length, 2, 'on the globe while it loads');
  scene.globe.show = false;
  tick();
  assert.equal(scene.imageryLayers.length, 0);
  assert.equal(tileset.imageryLayers.length, 1);

  held[0].resolve(readyProvider('heat'));
  await loaded();
  tick();
  assert.equal(tileset.imageryLayers.length, 2, 'on the tiles once loaded');
  assert.ok(providerUrl(tileset.imageryLayers.get(1)).includes('heat'));
  assert.doesNotThrow(() => drape(tileset));
});

test('a layer that loads after the globe is hidden is told shown only while the globe holds it', async (t) => {
  const held = heldProviders(t);
  const { scene, port, tick } = setup();
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  tick();
  const handle = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('ov'),
  });
  const globe = scene.imageryLayers;
  assert.equal(globe.length, 1);
  const layer = globe.get(0);
  const stale = [];
  globe.layerShownOrHidden.addEventListener((changed, _index, show) => {
    if (changed === layer && show && !globe.contains(layer)) stale.push(layer);
  });
  scene.globe.show = false;
  held[0].resolve(readyProvider('ov'));
  await loaded();
  tick();
  assert.deepEqual(stale, [], 'globe told a departed layer is shown');
  assert.ok(tileset.imageryLayers.contains(layer));
  handle.remove();
});

test('a layer whose provider failed never drapes on a base tileset', async (t) => {
  const held = heldProviders(t);
  // Cesium logs the layer's failure itself.
  t.mock.method(console, 'error', () => {});
  const ports = setup();
  const { scene, port, tick } = ports;
  const tileset = onTiles(ports);
  const failed = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('gone'),
  });
  const errors = [];
  failed.on('tileError', (error) => errors.push(error));
  held[0].reject(Object.assign(new Error('gone'), { statusCode: 404 }));
  await loaded();
  tick();
  assert.equal(tileset.imageryLayers.length, 1);
  assert.deepEqual(errors, [{ tile: { x: 0, y: 0, level: 0 }, status: 404 }]);
  assert.doesNotThrow(() => drape(tileset));

  // Nor on the next base tileset drawn.
  scene.primitives.remove(tileset);
  const next = fakeTileset();
  markBaseTileset(next);
  scene.primitives.add(next);
  tick();
  assert.equal(next.imageryLayers.length, 1);
  assert.doesNotThrow(() => drape(next));
});

test('a loading layer removed or replaced before it loads stays off the tiles', async (t) => {
  const held = heldProviders(t);
  const ports = setup();
  const { scene, port, tick } = ports;
  const tileset = onTiles(ports);
  const old = port.imagery.add({ kind: 'single-image', url: imageUrl('old') });
  old.remove();
  const replacement = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('new'),
  });
  assert.equal(tileset.imageryLayers.length, 1);
  held[0].resolve(readyProvider('old'));
  await loaded();
  tick();
  assert.equal(tileset.imageryLayers.length, 1, 'the removed layer stays gone');

  // The base tileset changes while it loads: it drapes on the one drawn now.
  scene.primitives.remove(tileset);
  const next = fakeTileset();
  markBaseTileset(next);
  scene.primitives.add(next);
  tick();
  assert.equal(next.imageryLayers.length, 1);
  held[1].resolve(readyProvider('new'));
  await loaded();
  tick();
  assert.equal(next.imageryLayers.length, 2);
  assert.ok(providerUrl(next.imageryLayers.get(1)).includes('new'));
  assert.doesNotThrow(() => drape(next));
  replacement.remove();
  assert.equal(next.imageryLayers.length, 1);
});

function setSingleFrame(layer) {
  layer.setFrames(
    { kind: 'frames', frames: [{ time: 0, url: imageUrl('frame') }] },
    { clock: 'own', prefetch: 0 },
  );
  layer.setFrameTime(0);
}

test('a timed frame still loading waits off the base tileset', async (t) => {
  const held = heldProviders(t);
  const { scene, port, renders, tick } = setup(FRAMES);
  const tileset = hideGlobeOverTileset(scene);
  const layer = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('own'),
  });
  held[0].resolve(readyProvider('own'));
  await loaded();
  tick();
  assert.equal(tileset.imageryLayers.length, 1);

  setSingleFrame(layer);
  renderFrame(scene);
  assert.equal(held.length, 2, 'the frame is loading');
  assert.equal(tileset.imageryLayers.length, 1, 'not on the tiles yet');
  assert.doesNotThrow(() => drape(tileset));

  renders.length = 0;
  held[1].resolve(readyProvider('frame'));
  await loaded();
  assert.deepEqual(renders, ['imagery'], 'the loaded frame asks for a frame');
  renderFrame(scene);
  assert.equal(tileset.imageryLayers.length, 2);
  assert.ok(providerUrl(tileset.imageryLayers.get(1)).includes('frame'));
  assert.doesNotThrow(() => drape(tileset));
});

function pendingFrameBetweenNeighbours(t) {
  const held = heldProviders(t);
  const { scene, port } = setup(FRAMES);
  const tileset = hideGlobeOverTileset(scene);
  port.imagery.add({ kind: 'xyz', url: url('below') });
  const layer = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('own'),
  });
  port.imagery.add({ kind: 'xyz', url: url('above') });
  const ready = [];
  layer.on('frameReady', (time) => ready.push(time));
  setSingleFrame(layer);
  renderFrame(scene);
  assert.equal(held.length, 2);
  return { scene, tileset, ready, held };
}

test('a ready timed frame drapes while its parent loads, and after the parent fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { scene, tileset, ready, held } = pendingFrameBetweenNeighbours(t);
  held[1].resolve(readyProvider('frame'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(
    order(tileset.imageryLayers),
    ['below', 'frame', 'above'],
    'between its neighbours while the parent loads',
  );
  assert.doesNotThrow(() => drape(tileset));
  held[0].reject(Object.assign(new Error('gone'), { statusCode: 404 }));
  await loaded();
  renderFrame(scene);
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), ['below', 'frame', 'above']);
  assert.doesNotThrow(() => drape(tileset));
  assert.deepEqual(ready, [0]);
});

test('a frame placed before its parent loads moves just above it once it does', async (t) => {
  const { scene, tileset, held } = pendingFrameBetweenNeighbours(t);
  held[1].resolve(readyProvider('frame'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), ['below', 'frame', 'above']);
  held[0].resolve(readyProvider('own'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), [
    'below',
    'own',
    'frame',
    'above',
  ]);
});

function setTwoFrames(layer) {
  layer.setFrames(
    {
      kind: 'frames',
      frames: [
        { time: 0, url: imageUrl('f0') },
        { time: 1, url: imageUrl('f1') },
      ],
    },
    { clock: 'own', prefetch: 1 },
  );
  layer.setFrameTime(0);
}

test('ready frames keep their places while their parent loads', async (t) => {
  const held = heldProviders(t);
  const { scene, port } = setup(FRAMES);
  const collection = hideGlobeOverTileset(scene).imageryLayers;
  port.imagery.add({ kind: 'xyz', url: url('below') });
  const layer = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('own'),
  });
  port.imagery.add({ kind: 'xyz', url: url('above') });
  setTwoFrames(layer);
  renderFrame(scene);
  held[1].resolve(readyProvider('f0'));
  held[2].resolve(readyProvider('f1'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(collection), ['below', 'f0', 'f1', 'above']);

  const changed = t.mock.fn();
  collection.layerAdded.addEventListener(changed);
  collection.layerRemoved.addEventListener(changed);
  for (let i = 0; i < 5; i++) renderFrame(scene);
  assert.equal(
    changed.mock.callCount(),
    0,
    'idle draws keep both frames in place',
  );

  held[0].resolve(readyProvider('own'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(collection), ['below', 'own', 'f0', 'f1', 'above']);
});

for (const [name, lowerReady, base] of [
  ['the lower parent ready', true, []],
  ['both parents loading over a base', false, ['base']],
]) {
  test(`two timed layers keep their frames in port order, ${name}`, async (t) => {
    const held = heldProviders(t);
    const { scene, port } = setup(FRAMES);
    const collection = hideGlobeOverTileset(scene).imageryLayers;
    if (base.length) port.imagery.add({ kind: 'xyz', url: url('base') });
    const lower = port.imagery.add({
      kind: 'single-image',
      url: imageUrl('l'),
    });
    const upper = port.imagery.add({
      kind: 'single-image',
      url: imageUrl('u'),
    });
    if (lowerReady) held[0].resolve(readyProvider('l'));
    await loaded();
    setSingleFrame(lower);
    setSingleFrame(upper);
    renderFrame(scene);
    assert.equal(held.length, 4);
    held[2].resolve(readyProvider('lf'));
    held[3].resolve(readyProvider('uf'));
    await loaded();
    renderFrame(scene);
    const parents = lowerReady ? ['l'] : [];
    assert.deepEqual(order(collection), [...base, ...parents, 'lf', 'uf']);

    const changed = t.mock.fn();
    collection.layerAdded.addEventListener(changed);
    collection.layerRemoved.addEventListener(changed);
    for (let i = 0; i < 5; i++) renderFrame(scene);
    assert.equal(changed.mock.callCount(), 0, 'idle draws keep the frames');

    if (!lowerReady) held[0].resolve(readyProvider('l'));
    held[1].resolve(readyProvider('u'));
    await loaded();
    renderFrame(scene);
    assert.deepEqual(order(collection), [...base, 'l', 'lf', 'u', 'uf']);
  });
}

test('frames loading out of order sit above their layer in time order', async (t) => {
  const held = heldProviders(t);
  const { scene, port } = setup(FRAMES);
  const tileset = hideGlobeOverTileset(scene);
  const layer = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('own'),
  });
  port.imagery.add({ kind: 'xyz', url: url('above') });
  held[0].resolve(readyProvider('own'));
  await loaded();
  setTwoFrames(layer);
  renderFrame(scene);
  assert.equal(held.length, 3);
  held[2].resolve(readyProvider('f1'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), ['own', 'f1', 'above']);
  held[1].resolve(readyProvider('f0'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), ['own', 'f0', 'f1', 'above']);
});

test('without imageHooks a spec with main-thread hooks throws', () => {
  const { port } = setup(new Set());
  assert.throws(
    () => port.imagery.add({ kind: 'canvas', drawTile() {} }),
    /imageHooks/,
  );
  assert.throws(
    () =>
      port.imagery.add({ kind: 'xyz', url: url('a'), admit: (t, i) => i() }),
    /imageHooks/,
  );
  assert.ok(!('getSplit' in port.imagery), 'no split without splitSwipe');
});

test('the split position is a clamped fraction of the canvas', () => {
  const { scene, port } = setup();
  port.imagery.setSplit(0.3);
  assert.equal(scene.splitPosition, 0.3);
  assert.equal(port.imagery.getSplit(), 0.3);
  port.imagery.setSplit(2);
  assert.equal(port.imagery.getSplit(), 1);
});

test('tile errors are told with the tile and status', () => {
  const { scene, port } = setup();
  const layer = port.imagery.add({ kind: 'xyz', url: url('a') });
  const errors = [];
  layer.on('tileError', (error) => errors.push(error));
  const provider = scene.imageryLayers.get(0).imageryProvider;
  provider.errorEvent.raiseEvent({
    x: 1,
    y: 2,
    level: 3,
    error: { statusCode: 404 },
  });
  assert.deepEqual(errors, [{ tile: { x: 1, y: 2, level: 3 }, status: 404 }]);
  layer.remove();
  provider.errorEvent.raiseEvent({ x: 0, y: 0, level: 0 });
  assert.equal(errors.length, 1, 'a removed layer says nothing');
});

test('admit decides first; at most maxConcurrentRequests are in flight', async () => {
  const resolvers = [];
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    requestImage: () => new Promise((resolve) => resolvers.push(resolve)),
  };
  const counts = { started: 0, settled: 0, retries: 0 };
  const ctx = {
    started: () => (counts.started += 1),
    settled: () => (counts.settled += 1),
    retrySoon: () => (counts.retries += 1),
    laterFrame: () => Promise.resolve(),
    signals: new Set(),
    busy: () => counts.started > counts.settled,
  };
  const admitted = [];
  const hooked = hookProvider(
    provider,
    {
      kind: 'xyz',
      url: url('a'),
      maxConcurrentRequests: 1,
      admit(tile, issue) {
        admitted.push(tile);
        return tile.x === 9 ? undefined : issue();
      },
    },
    ctx,
  );
  const first = hooked.requestImage(0, 0, 1);
  assert.ok(first, 'the first is issued');
  assert.equal(hooked.requestImage(1, 0, 1), undefined, 'the second waits');
  assert.equal(counts.retries, 0, 'a full budget asks for no frame itself');
  assert.equal(hooked.requestImage(9, 0, 1), undefined, 'admit deferred');
  assert.equal(
    counts.retries,
    0,
    'with a request in flight, its settling is the later frame',
  );
  assert.deepEqual(admitted[0], { x: 0, y: 0, level: 1 });
  resolvers[0]('image');
  assert.equal(await first, 'image');
  assert.deepEqual(counts, { started: 1, settled: 1, retries: 0 });
  assert.equal(hooked.requestImage(9, 0, 1), undefined, 'admit deferred');
  assert.equal(counts.retries, 1, 'with none in flight it asks for a frame');
  assert.ok(hooked.requestImage(1, 0, 1), 'the budget is free again');
});

test('removing a layer cancels the Cesium requests it has in flight', async () => {
  const { scene, port } = setup();
  const layer = port.imagery.add({
    kind: 'xyz',
    url: url('a'),
    admit: (tile, issue) => issue(),
  });
  const provider = scene.imageryLayers.get(0).imageryProvider;
  const settledRequest = new Cesium.Request({ throttle: false });
  const request = new Cesium.Request({ throttle: false });
  const answers = [];
  Object.getPrototypeOf(provider).requestImage = () =>
    new Promise((resolve) => answers.push(resolve));
  const done = provider.requestImage(0, 0, 1, settledRequest);
  assert.ok(provider.requestImage(1, 0, 1, request), 'issued');
  answers[0]('image');
  await done;
  layer.remove();
  assert.equal(request.cancelled, true, 'the one in flight is cancelled');
  assert.equal(settledRequest.cancelled, false, 'a settled one is not');
});

test('a layer deferring while another has a request in flight asks for a frame', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { scene, port, renders } = setup();
  port.imagery.add({ kind: 'xyz', url: url('a'), admit: (_t, i) => i() });
  port.imagery.add({ kind: 'xyz', url: url('b'), admit: () => undefined });
  const [busy, waiting] = [0, 1].map(
    (i) => scene.imageryLayers.get(i).imageryProvider,
  );
  Object.getPrototypeOf(busy).requestImage = () => new Promise(() => {});
  assert.ok(busy.requestImage(0, 0, 1), 'in flight');
  renders.length = 0;
  assert.equal(waiting.requestImage(0, 0, 1), undefined);
  t.mock.timers.tick(TILE_RETRY_DELAY_MS);
  assert.deepEqual(renders, ['imagery']);
});

test('layers sharing an admit wait for each other’s tiles, asking for no frame', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { scene, port, renders } = setup();
  // A budget of one shared by two layers, as Recent Imagery's swipe slots.
  let inFlight = 0;
  const admit = (_tile, issue) => {
    if (inFlight >= 1) return undefined;
    inFlight += 1;
    return issue();
  };
  port.imagery.add({ kind: 'xyz', url: url('a'), admit });
  port.imagery.add({ kind: 'xyz', url: url('b'), admit });
  const [holder, waiting] = [0, 1].map(
    (i) => scene.imageryLayers.get(i).imageryProvider,
  );
  Object.getPrototypeOf(holder).requestImage = () => new Promise(() => {});
  assert.ok(holder.requestImage(0, 0, 1), 'in flight');
  renders.length = 0;
  assert.equal(waiting.requestImage(0, 0, 1), undefined);
  t.mock.timers.tick(TILE_RETRY_DELAY_MS * 4);
  assert.deepEqual(renders, [], 'the holder’s settling is the later frame');
});

test('a single-image layer can take its canvas itself', async () => {
  const { port, scene } = setup();
  const { imagery } = port;
  const image = { width: 4, height: 2 };
  imagery.add({ kind: 'single-image', image });
  const provider = scene.imageryLayers.get(0).imageryProvider;
  assert.equal(await provider.requestImage(0, 0, 0), image);
  assert.equal(provider.tileWidth, 4);
  assert.equal(provider.tileHeight, 2);
  assert.throws(() => imagery.add({ kind: 'xyz', image }), /single-image/);
  assert.throws(
    () => imagery.add({ kind: 'single-image', url: 'tile.png', image }),
    /not both/,
  );
});

test('fetchTile fetches in place of the provider, with the URL it would fetch', async (t) => {
  freshScheduler(t);
  const asked = [];
  const answers = [{ defer: true }, { missing: true }];
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    requestImage: () => assert.fail('the provider fetches nothing'),
  };
  const ctx = {
    started() {},
    settled() {},
    retrySoon() {},
    laterFrame: () => Promise.resolve(),
    signals: new Set(),
  };
  const hooked = hookProvider(
    provider,
    {
      kind: 'xyz',
      url: 'https://{s}.tiles.invalid/{z}/{x}/{reverseY}.png',
      subdomains: ['p', 'q'],
      async fetchTile(request) {
        asked.push(request.url);
        return answers.shift();
      },
    },
    ctx,
  );
  const request = visible();
  await assert.rejects(hooked.requestImage(1, 0, 1, request), {
    name: 'MissingTile',
  });
  assert.equal(request.url, 'https://p.tiles.invalid/1/1/1.png');
  assert.equal(
    request.state,
    Cesium.RequestState.FAILED,
    'it ran in the request scheduler',
  );
  assert.deepEqual(asked, [
    'https://p.tiles.invalid/1/1/1.png',
    'https://p.tiles.invalid/1/1/1.png',
  ]);
  assert.equal(ctx.signals.size, 0);
  const { port } = setup();
  assert.throws(
    () =>
      port.imagery.add({
        kind: 'single-image',
        url: 'https://image.invalid/one.png',
        fetchTile: async () => ({ missing: true }),
      }),
    /xyz/,
    'refused at once, before any provider is built',
  );
  t.diagnostic(
    xyzTileUrl({ url: '{z}/{x}/{y}' }, provider.tilingScheme, {
      x: 1,
      y: 2,
      level: 3,
    }),
  );
});

test('the sky reads the scene and writes through, keeping the rest', () => {
  const { scene, port } = setup();
  const before = port.sky.get();
  assert.deepEqual(
    { ...before },
    {
      atmosphere: true,
      stars: true,
      milkyWay: 1,
      sun: true,
      moon: false,
      fog: true,
      lighting: false,
    },
  );
  port.sky.set({ fog: false, milkyWay: 0.25 });
  assert.equal(scene.fog.enabled, false);
  assert.equal(scene.skyBox.milkyWayVisibility, 0.25);
  // Written outside the port, as the IR mode still does: read as drawn.
  scene.fog.enabled = true;
  assert.equal(port.sky.get().fog, true);
  assert.equal(port.sky.get().stars, true);
});

test('a sky part the scene lacks keeps what was set', () => {
  const scene = fakeScene();
  delete scene.skyBox;
  const { port } = createCesiumGlobe(
    { scene },
    { capabilities: ALL, requestRender() {} },
  );
  assert.equal(port.sky.get().stars, false);
  port.sky.set({ stars: true, milkyWay: 0.5 });
  assert.equal(port.sky.get().stars, true);
  assert.equal(port.sky.get().milkyWay, 0.5);
});

test('terrain: the ellipsoid with exaggeration; the last call wins', async () => {
  const { scene, port } = setup();
  await port.setTerrain({ kind: 'ellipsoid', exaggeration: 2 });
  assert.ok(scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider);
  assert.equal(scene.verticalExaggeration, 2);
  await port.setTerrain(null);
  assert.equal(scene.verticalExaggeration, 1);
  const flat = setup(new Set());
  await assert.rejects(flat.port.setTerrain({ kind: 'world' }), /no terrain/);
});

test('terrain: quantized mesh at its url, asked again when its host is busy', async (t) => {
  const { scene, port } = setup();
  const made = new Cesium.EllipsoidTerrainProvider();
  const asked = [];
  t.mock.method(Cesium.CesiumTerrainProvider, 'fromUrl', async (...args) => {
    asked.push(args);
    return made;
  });
  await port.setTerrain({
    kind: 'quantizedMesh',
    url: 'https://terrain.example/mesh',
    exaggeration: 1.5,
  });
  assert.equal(scene.terrainProvider, made);
  assert.equal(scene.verticalExaggeration, 1.5);
  const [[resource, options]] = asked;
  assert.equal(resource.url, 'https://terrain.example/mesh');
  assert.ok(resource.retryAttempts > 0);
  assert.equal(typeof resource.retryCallback, 'function');
  assert.deepEqual(options, {
    requestVertexNormals: false,
    requestWaterMask: false,
  });
  await assert.rejects(
    port.setTerrain({ kind: 'quantizedMesh' }),
    /needs its url/,
  );
});

test('terrain: quantized mesh tiles through fetchTile', async (t) => {
  const { scene, port } = setup();
  const made = new Cesium.EllipsoidTerrainProvider();
  const own = made.requestTileGeometry;
  const asked = [];
  t.mock.method(Cesium.CesiumTerrainProvider, 'fromUrl', async (...args) => {
    asked.push(args);
    return made;
  });
  const fetchTile = async () => ({ missing: true });
  await port.setTerrain({
    kind: 'quantizedMesh',
    url: 'https://terrain.example/mesh',
    fetchTile,
  });
  assert.equal(scene.terrainProvider, made);
  const [[resource]] = asked;
  assert.equal(resource.url, 'https://terrain.example/mesh');
  assert.ok(resource.retryAttempts > 0, 'layer.json keeps its retry policy');
  assert.ok(resource instanceof Cesium.Resource);
  assert.notEqual(resource.constructor, Cesium.Resource);
  assert.notEqual(made.requestTileGeometry, own, 'tile requests are tracked');
  await assert.rejects(
    port.setTerrain({
      kind: 'quantizedMesh',
      url: 'https://terrain.example/mesh',
      fetchTile: 'nope',
    }),
    /fetchTile is a function/,
  );
});

test('setBase replaces the imagery and says what it drew', async () => {
  const { scene, port } = setup();
  const overlay = port.imagery.add({ kind: 'xyz', url: url('overlay') });
  const status = await port.setBase({
    photoreal: null,
    terrain: { kind: 'ellipsoid' },
    imagery: [
      { kind: 'xyz', url: url('one') },
      { kind: 'xyz', url: url('two') },
    ],
  });
  assert.deepEqual(status.photoreal, { route: 'none' });
  assert.equal(status.imagery.length, 2);
  assert.deepEqual(port.imagery.list(), status.imagery);
  assert.ok(!port.imagery.list().includes(overlay));
  assert.equal(scene.imageryLayers.length, 2);
  assert.equal(status.settled, true);
  await assert.rejects(port.setBase({ vector: { styleUrl: 'x' } }), /vector/);
});

test('globe visibility, settling and progress', () => {
  const { scene, port, tick } = setup();
  port.setGlobeVisible(false);
  assert.equal(scene.globe.show, false);
  assert.equal(port.isGlobeVisible(), false);
  assert.equal(port.isSettled('terrain'), true, 'a hidden globe loads nothing');
  port.setGlobeVisible(true);
  assert.equal(port.isGlobeVisible(), true);
  // It reads the scene, whoever changed it.
  scene.globe.show = false;
  assert.equal(port.isGlobeVisible(), false);
  scene.globe.show = true;
  scene.globe.tilesLoaded = false;
  assert.equal(port.isSettled('terrain'), false);
  assert.equal(port.isSettled('base'), false);
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  tileset.tilesLoaded = false;
  const seen = [];
  port.on('progress', (p) => seen.push(p));
  tick();
  assert.deepEqual(seen, [
    { tilesPending: 1, imageryPending: 0, terrainPending: 0 },
  ]);
  tick();
  assert.equal(seen.length, 1, 'only changes are told');
  assert.equal(port.isSettled('tiles'), false);
});

test('a disposed port stops following the scene', () => {
  const { scene, port, dispose, tick } = setup();
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  port.imagery.add({ kind: 'xyz', url: url('a') });
  dispose();
  scene.globe.show = false;
  tick();
  assert.equal(tileset.imageryLayers.length, 0);
  assert.throws(() => port.imagery.add({ kind: 'xyz', url: url('b') }));
});

test('layers loading when the port is disposed place nothing once loaded', async (t) => {
  const held = heldProviders(t);
  const { scene, port, dispose, renders } = setup(FRAMES);
  const tileset = hideGlobeOverTileset(scene);
  port.imagery.add({ kind: 'single-image', url: imageUrl('late') });
  const layer = port.imagery.add({
    kind: 'single-image',
    url: imageUrl('own'),
  });
  held[1].resolve(readyProvider('own'));
  await loaded();
  setSingleFrame(layer);
  renderFrame(scene);
  assert.equal(held.length, 3);
  const before = order(tileset.imageryLayers);
  assert.deepEqual(before, ['own']);
  dispose();
  renders.length = 0;
  held[0].resolve(readyProvider('late'));
  held[2].resolve(readyProvider('frame'));
  await loaded();
  renderFrame(scene);
  assert.deepEqual(order(tileset.imageryLayers), before);
  assert.deepEqual(renders, []);
});

test('a layer with no zOrder counts as 0', () => {
  const { port } = setup();
  const top = port.imagery.add({ kind: 'xyz', url: url('a'), zOrder: 5 });
  const plain = port.imagery.add({ kind: 'xyz', url: url('b') });
  assert.deepEqual(port.imagery.list(), [plain, top]);
});

test('a deferred fetch frees its budget slot while it waits', async (t) => {
  freshScheduler(t);
  let release;
  const waiting = new Promise((resolve) => (release = resolve));
  const asked = [];
  const ctx = {
    started() {},
    settled() {},
    retrySoon() {},
    laterFrame: () => waiting,
    signals: new Set(),
  };
  const hooked = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: url('a'),
      maxConcurrentRequests: 1,
      async fetchTile({ tile, signal }) {
        asked.push(tile.x);
        signal.throwIfAborted();
        return tile.x === 0 && asked.length === 1
          ? { defer: true }
          : { missing: true };
      },
    },
    ctx,
  );
  const firstRequest = visible();
  const first = hooked.requestImage(0, 0, 1, firstRequest);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    firstRequest.state,
    Cesium.RequestState.ACTIVE,
    'the deferred tile keeps its server slot',
  );
  const second = hooked.requestImage(1, 0, 1, visible());
  assert.ok(second, 'issued while the first waits');
  await assert.rejects(second, { name: 'MissingTile' });
  for (const controller of ctx.signals) controller.abort();
  release();
  await assert.rejects(first, { name: 'AbortError' });
});

test('a look-ahead fetchTile request fills the cache without decoding', async (t) => {
  freshScheduler(t);
  const saved = globalThis.createImageBitmap;
  let decodes = 0;
  globalThis.createImageBitmap = async () => {
    decodes += 1;
    return { close() {} };
  };
  t.after(() => {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  });
  let transforms = 0;
  const ctx = {
    started() {},
    settled() {},
    retrySoon() {},
    laterFrame: () => Promise.resolve(),
    signals: new Set(),
  };
  const cacheOnly = [];
  const hooked = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: url('c'),
      fetchTile: async (request) => {
        cacheOnly.push(request.cacheOnly);
        return { bytes: new Uint8Array([1]), contentType: 'image/png' };
      },
      tileTransform: (tile, image) => {
        transforms += 1;
        return image;
      },
    },
    ctx,
  );
  const lookAhead = hooked.requestImage(0, 0, 1, lookAheadRequest());
  assert.ok(lookAhead, 'queued in the scheduler');
  Cesium.RequestScheduler.update();
  assert.equal(await lookAhead, undefined);
  assert.equal(decodes, 0);
  assert.equal(transforms, 0);
  await hooked.requestImage(1, 0, 1, visible());
  assert.ok(decodes >= 1, 'a visible tile is decoded');
  assert.equal(transforms, 1);
  // fetchTile hears which request only fills the cache.
  assert.deepEqual(cacheOnly, [true, false]);
});

test('cancelling a fetchTile request aborts its fetch and frees its server slot', async (t) => {
  freshScheduler(t);
  let seen;
  let settled = 0;
  const ctx = {
    started() {},
    settled: () => (settled += 1),
    retrySoon() {},
    laterFrame: () => Promise.resolve(),
    signals: new Set(),
  };
  const hooked = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: url('a'),
      fetchTile: ({ signal }) => {
        seen = signal;
        return new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      },
    },
    ctx,
  );
  const request = visible();
  const tile = hooked.requestImage(0, 0, 1, request);
  assert.ok(tile);
  const key = Cesium.RequestScheduler.getServerKey(url('a'));
  const max = Cesium.RequestScheduler.maximumRequestsPerServer;
  assert.equal(
    Cesium.RequestScheduler.serverHasOpenSlots(key, max),
    false,
    'one slot taken',
  );
  request.cancel();
  Cesium.RequestScheduler.update();
  assert.equal(seen.aborted, true);
  assert.equal(Cesium.RequestScheduler.serverHasOpenSlots(key, max), true);
  await assert.rejects(tile);
  assert.equal(settled, 1);
  assert.equal(ctx.signals.size, 0);
});

test('tiles that defer keep their server’s slots; a tile declined for one is asked again later', async (t) => {
  freshScheduler(t);
  let fetched = 0;
  let started = 0;
  let retrySoon = 0;
  const ctx = {
    started: () => (started += 1),
    settled() {},
    retrySoon: () => (retrySoon += 1),
    laterFrame: () => new Promise(() => {}),
    signals: new Set(),
  };
  const hooked = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: url('a'),
      fetchTile: async () => {
        fetched += 1;
        return { defer: true };
      },
    },
    ctx,
  );
  const max = Cesium.RequestScheduler.maximumRequestsPerServer;
  for (let x = 0; x < max; x += 1)
    hooked.requestImage(x, 0, 1, visible()).catch(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetched, max);
  assert.equal(started, max);
  assert.equal(
    Cesium.RequestScheduler.serverHasOpenSlots(
      Cesium.RequestScheduler.getServerKey(url('a')),
    ),
    false,
  );
  assert.equal(hooked.requestImage(max, 0, 1, visible()), undefined);
  assert.equal(retrySoon, 1);
  assert.equal(fetched, max);
  assert.equal(started, max);
});

test('a fetchTile layer starts at most maximumRequestsPerServer fetches per server', async (t) => {
  freshScheduler(t);
  let fetched = 0;
  let retrySoon = 0;
  const ctx = {
    started() {},
    settled() {},
    retrySoon: () => (retrySoon += 1),
    laterFrame: () => new Promise(() => {}),
    signals: new Set(),
  };
  const hooked = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: url('a'),
      fetchTile: () => {
        fetched += 1;
        return new Promise(() => {});
      },
    },
    ctx,
  );
  const max = Cesium.RequestScheduler.maximumRequestsPerServer;
  const tiles = [];
  for (let x = 0; x < max + 2; x += 1) {
    const tile = hooked.requestImage(x, 0, 1, visible());
    tile?.catch(() => {});
    tiles.push(tile);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetched, max);
  assert.deepEqual(
    tiles.map((tile) => tile === undefined),
    [...Array(max).fill(false), true, true],
  );
  assert.equal(retrySoon, 2);
  assert.equal(
    Cesium.RequestScheduler.serverHasOpenSlots(
      Cesium.RequestScheduler.getServerKey(url('a')),
    ),
    false,
  );
});

test('a hook that throws fails its tile, never the frame', async (t) => {
  freshScheduler(t);
  const ctx = {
    started() {},
    settled() {},
    retrySoon() {},
    laterFrame: () => Promise.resolve(),
    signals: new Set(),
  };
  const hooked = hookProvider(
    {
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      requestImage() {
        throw new Error('provider');
      },
    },
    {
      kind: 'xyz',
      url: url('a'),
      admit(tile, issue) {
        if (tile.x === 1) throw new Error('admit');
        return issue();
      },
    },
    ctx,
  );
  await assert.rejects(hooked.requestImage(1, 0, 1), /admit/);
  await assert.rejects(hooked.requestImage(0, 0, 1), /provider/);
  const badUrl = hookProvider(
    { tilingScheme: new Cesium.WebMercatorTilingScheme() },
    {
      kind: 'xyz',
      url: 'https://[bad/{z}/{x}/{y}.png',
      fetchTile: async () => ({ missing: true }),
    },
    ctx,
  );
  await assert.rejects(badUrl.requestImage(0, 0, 1, visible()), TypeError);
});

test('a scene with no globe drapes on its base tileset', () => {
  const scene = fakeScene();
  delete scene.globe;
  const { port } = createCesiumGlobe(
    { scene },
    { capabilities: ALL, requestRender() {} },
  );
  const tileset = fakeTileset();
  markBaseTileset(tileset);
  scene.primitives.add(tileset);
  port.imagery.add({ kind: 'xyz', url: url('a') });
  assert.equal(tileset.imageryLayers.length, 1);
});

test('surfaceVersion follows what heights answer against; surface settles on it', () => {
  const { scene, port } = setup(new Set([...ALL, 'surfaceIdentity']));
  const first = port.surfaceVersion();
  assert.equal(port.surfaceVersion(), first, 'steady while nothing changes');
  assert.equal(port.isSettled('surface'), true, 'the globe has loaded');
  scene.globe.tilesLoaded = false;
  assert.equal(port.isSettled('surface'), false, 'the globe still loading');
  assert.equal(port.surfaceVersion(), first, 'tile loads are not a change');
  scene.globe.show = false;
  const hidden = port.surfaceVersion();
  assert.notEqual(hidden, first, 'the globe hidden');
  assert.equal(port.isSettled('surface'), false, 'no globe and no tiles');
  const tileset = fakeTileset();
  scene.primitives.add(tileset);
  const tiled = port.surfaceVersion();
  assert.notEqual(tiled, hidden, 'tiles shown');
  assert.equal(port.isSettled('surface'), true, 'the tiles have loaded');
  scene.globe.show = true;
  scene.globe.terrainProvider = {};
  assert.notEqual(port.surfaceVersion(), tiled, 'new terrain under the globe');
  // Without the capability there is no version and surface answers as base.
  const plain = setup();
  assert.equal(plain.port.surfaceVersion, undefined);
  plain.scene.globe.show = false;
  assert.equal(plain.port.isSettled('surface'), plain.port.isSettled('base'));
});

test('hillshade shading owns a free globe material, follows the terrain, gives it back', () => {
  const { scene, port, tick, dispose, renders } = setup(
    new Set([...ALL, 'surfaceShading']),
  );
  assert.throws(
    () =>
      port.setSurfaceShading(
        /** @type {any} */ ({ kind: 'contour', strength: 1 }),
      ),
    /no contour shading/,
  );
  port.setSurfaceShading({ kind: 'hillshade', strength: 0.28 });
  const curvature = scene.globe.material;
  assert.ok(curvature instanceof Cesium.Material);
  assert.equal(curvature.type, 'GEVHillshadeCurvature');
  assert.equal(curvature.uniforms.strength, 0.28);
  port.setSurfaceShading({ kind: 'hillshade', strength: 0.5 });
  assert.equal(scene.globe.material, curvature, 'restrengthened in place');
  assert.equal(curvature.uniforms.strength, 0.5);
  // Terrain with normals: the next tick shades its relief instead.
  scene.globe.terrainProvider = { hasVertexNormals: true };
  tick();
  assert.equal(scene.globe.material.type, 'GEVHillshadeTerrain');
  assert.ok(curvature.isDestroyed());
  port.setSurfaceShading(null);
  assert.equal(scene.globe.material, undefined, 'given back');
  // A material someone else holds stays theirs.
  const theirs = { isDestroyed: () => false };
  scene.globe.material = theirs;
  port.setSurfaceShading({ kind: 'hillshade', strength: 0.28 });
  assert.equal(scene.globe.material, theirs);
  renders.length = 0;
  tick();
  tick();
  assert.deepEqual(renders, [], 'idle ticks ask for no frame');
  // Once theirs is let go, the next tick takes the free material.
  scene.globe.material = undefined;
  tick();
  const ours = scene.globe.material;
  assert.equal(ours.type, 'GEVHillshadeTerrain', 'taken once free');
  // Replaced while ours: let go of, and destroyed, on the next tick.
  scene.globe.material = theirs;
  tick();
  assert.equal(scene.globe.material, theirs);
  assert.ok(ours.isDestroyed());
  renders.length = 0;
  tick();
  assert.deepEqual(renders, [], 'and idle again');
  port.setSurfaceShading(null);
  assert.equal(scene.globe.material, theirs);
  dispose();
});

test('photoreal turned off is kept hidden, and the same spec shows it without loading it again', async () => {
  const scene = fakeScene();
  const loads = [];
  const { port } = createCesiumGlobe(
    { scene },
    {
      capabilities: new Set(['photoreal']),
      requestRender: () => {},
      credentials: { worldDataToken: 'ion' },
      loadPhotoreal: async (_sdk, credentials) => {
        loads.push(credentials);
        return { tileset: fakeTileset(), route: 'direct', errors: [] };
      },
    },
  );
  const spec = { provider: 'google', key: 'key', fallback: true };
  assert.deepEqual(await port.setPhotoreal(spec), { route: 'google' });
  assert.equal(loads.length, 1);
  assert.equal(loads[0].googleApiKey, 'key');
  assert.equal(loads[0].cesiumToken, 'ion');
  const first = cesiumPhotorealOf(scene);
  assert.equal(first.show, true);

  assert.deepEqual(await port.setPhotoreal(null), { route: 'none' });
  assert.equal(first.isDestroyed(), false, 'kept');
  assert.equal(first.show, false, 'hidden');
  assert.equal(cesiumPhotorealOf(scene), first, 'QA scripts still read it');

  assert.deepEqual(await port.setPhotoreal(spec), { route: 'google' });
  assert.equal(loads.length, 1, 'not loaded again');
  assert.equal(cesiumPhotorealOf(scene), first);
  assert.equal(first.show, true);

  await port.setPhotoreal(null);
  await port.setPhotoreal({ provider: 'google', key: 'other' });
  assert.equal(loads.length, 2, 'another spec loads its own');
  assert.equal(first.isDestroyed(), true, 'the kept one goes');
  assert.notEqual(cesiumPhotorealOf(scene), first);
});

test('photoreal kept hidden for two minutes gives up its loaded tiles; shown again first, it keeps them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scene = fakeScene();
  const tilesets = [];
  const { port, dispose } = createCesiumGlobe(
    { scene },
    {
      capabilities: new Set(['photoreal']),
      requestRender: () => {},
      credentials: {},
      loadPhotoreal: async () => {
        const tileset = fakeTileset();
        tileset.trims = 0;
        tileset.trimLoadedTiles = () => tileset.trims++;
        tileset.allTilesLoaded = new Cesium.Event();
        tilesets.push(tileset);
        return { tileset, route: 'direct', errors: [] };
      },
    },
  );
  const spec = { provider: 'google', key: 'key' };
  await port.setPhotoreal(spec);
  const [tileset] = tilesets;

  // Shown again before two minutes: nothing is trimmed, then or later.
  await port.setPhotoreal(null);
  t.mock.timers.tick(PARKED_TRIM_MS - 1);
  await port.setPhotoreal(spec);
  assert.equal(tileset.show, true);
  t.mock.timers.tick(PARKED_TRIM_MS);
  assert.equal(tileset.trims, 0);

  // Hidden for two minutes: trimmed once, and kept to show again.
  await port.setPhotoreal(null);
  t.mock.timers.tick(PARKED_TRIM_MS - 1);
  assert.equal(tileset.trims, 0);
  t.mock.timers.tick(1);
  assert.equal(tileset.trims, 1);
  t.mock.timers.tick(PARKED_TRIM_MS * 2);
  assert.equal(tileset.trims, 1);
  assert.equal(tileset.isDestroyed(), false);

  // Shown again, trimmed: drawn at once, but its switch (which the globe
  // under it waits on) settles only once its tiles have loaded.
  let settled = false;
  const shown = port.setPhotoreal(spec).then((status) => {
    settled = true;
    return status;
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(tileset.show, true);
  assert.equal(settled, false, 'waits for its tiles');
  tileset.allTilesLoaded.raiseEvent();
  assert.deepEqual(await shown, { route: 'google' });
  assert.equal(tilesets.length, 1, 'shown again without loading it anew');

  // Trimmed again, and its tiles never report loaded: the wait gives out.
  await port.setPhotoreal(null);
  t.mock.timers.tick(PARKED_TRIM_MS);
  assert.equal(tileset.trims, 2);
  settled = false;
  const late = port.setPhotoreal(spec).then(() => (settled = true));
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(TRIMMED_SHOW_WAIT_MS - 1);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await late;
  // Shown again before a trim: settles at once, as it always did.
  await port.setPhotoreal(null);
  assert.deepEqual(await port.setPhotoreal(spec), { route: 'google' });

  // Parked, then the port disposed: no trim is left behind.
  await port.setPhotoreal(null);
  dispose();
  t.mock.timers.tick(PARKED_TRIM_MS);
  assert.equal(tileset.trims, 2);
});

/** A port over a scene drawn by photoreal: the globe hidden, as the application boots with a Google key. */
async function photorealScene() {
  const scene = fakeScene();
  scene.globe.show = false;
  scene.globe.translucency = {
    enabled: false,
    frontFaceAlpha: 1,
    backFaceAlpha: 1,
    frontFaceAlphaByDistance: undefined,
    backFaceAlphaByDistance: undefined,
  };
  const renders = [];
  const { port, dispose } = createCesiumGlobe(
    { scene },
    {
      capabilities: new Set(['photoreal', 'globeVisibility', 'imageryOnTiles']),
      requestRender: (reason) => renders.push(reason),
      loadPhotoreal: async () => ({
        tileset: fakeTileset(),
        route: 'direct',
        errors: [],
      }),
    },
  );
  const spec = { provider: 'google', key: 'key' };
  await port.setPhotoreal(spec);
  const tileset = cesiumPhotorealOf(scene);
  const transparent = () =>
    scene.globe.translucency.enabled === true &&
    scene.globe.translucency.frontFaceAlpha === 0;
  /**
   * What a frame drawn now shows of the Earth: the photoreal tiles, the
   * globe's loaded surface, or neither (the blank globe).
   */
  const picture = () =>
    tileset.show
      ? 'photoreal'
      : scene.globe.show && !transparent() && scene.globe.tilesLoaded
        ? 'globe'
        : 'blank';
  /** Draw one frame, the globe's surface loading or loaded, and say what it showed. */
  const frame = async (loaded = scene.globe.tilesLoaded) => {
    scene.globe.tilesLoaded = loaded;
    const drawn = picture();
    scene.postRender.raiseEvent(scene);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return drawn;
  };
  return { scene, port, dispose, spec, tileset, transparent, picture, frame };
}

test('Orbital View from photoreal: entering, changing satellite and leaving draw the Earth on every frame', async () => {
  const { scene, port, spec, tileset, transparent, frame } =
    await photorealScene();
  const pictures = [];
  const draw = async (loaded) => pictures.push(await frame(loaded));
  await draw();

  // Entry: the map stack adds flat imagery, turns photoreal off and shows
  // the globe in one turn (src/maps/controller.js). The globe has loaded
  // nothing, whatever its empty queues say.
  const esri = port.imagery.add({ kind: 'xyz', url: url('esri') });
  void port.setPhotoreal(null);
  port.setGlobeVisible(true);
  assert.equal(port.isGlobeVisible(), true);
  assert.equal(tileset.show, true, 'photoreal stays drawn under the globe');
  assert.equal(transparent(), true, 'the globe loads without being drawn');
  assert.equal(
    tileset.imageryLayers.length,
    0,
    'the flat imagery drapes on the globe, not on the tiles it replaces',
  );
  await draw(true);
  // Terrain, then imagery level by level: loading, with a loaded frame
  // between two refinements.
  for (const loaded of [false, false, true, false, false]) await draw(loaded);
  assert.equal(tileset.show, true, 'still loading: photoreal still drawn');
  await draw(true);
  await draw(true);
  assert.equal(tileset.show, false, 'the loaded globe takes over');
  assert.equal(transparent(), false);
  assert.equal(cesiumPhotorealOf(scene), tileset, 'kept for the way back');

  // Next and Previous: the camera hops, the globe refines under it. The
  // base is not touched.
  for (const loaded of [true, true, true]) await draw(loaded);
  assert.equal(tileset.show, false);
  assert.equal(transparent(), false);
  assert.equal(scene.imageryLayers.length, 1, 'the same imagery layer');

  // Exit: the map stack shows photoreal again, then hides the globe.
  await port.setPhotoreal(spec);
  await draw();
  esri.remove();
  port.setGlobeVisible(false);
  await draw();
  assert.equal(tileset.show, true);
  assert.equal(cesiumPhotorealOf(scene), tileset, 'not loaded again');

  assert.deepEqual(
    pictures.filter((drawn) => drawn === 'blank'),
    [],
    `no blank frame: ${pictures.join(' ')}`,
  );
  assert.equal(pictures[0], 'photoreal');
  assert.ok(pictures.includes('globe'), 'the globe was drawn in orbit');
  assert.equal(pictures.at(-1), 'photoreal');
});

test('leaving while the globe still loads puts photoreal back and the globe as it was', async () => {
  const { scene, port, spec, tileset, transparent, frame } =
    await photorealScene();
  void port.setPhotoreal(null);
  port.setGlobeVisible(true);
  assert.equal(await frame(false), 'photoreal');
  await port.setPhotoreal(spec);
  port.setGlobeVisible(false);
  assert.equal(tileset.show, true);
  assert.equal(transparent(), false, 'its own translucency again');
  assert.equal(scene.globe.show, false);
  assert.equal(scene.postRender.numberOfListeners, 0, 'nothing left waiting');
  // The next entry starts over.
  void port.setPhotoreal(null);
  port.setGlobeVisible(true);
  assert.equal(tileset.show, true);
  assert.equal(transparent(), true);
});

test('the globe shown first and photoreal turned off after hands over the same way', async () => {
  const { port, tileset, transparent, frame } = await photorealScene();
  port.setGlobeVisible(true);
  assert.equal(transparent(), true);
  await port.setPhotoreal(null);
  assert.equal(tileset.show, true, 'drawn until the globe has loaded');
  assert.equal(await frame(false), 'photoreal');
  assert.equal(await frame(true), 'photoreal');
  assert.equal(await frame(true), 'photoreal');
  assert.equal(await frame(true), 'globe');
  assert.equal(tileset.show, false);
});

test('photoreal turned off in an earlier turn, or a disposed port, keeps nothing drawn', async () => {
  const { scene, port, dispose, tileset, transparent } = await photorealScene();
  await port.setPhotoreal(null);
  assert.equal(tileset.show, false);
  port.setGlobeVisible(true);
  assert.equal(
    tileset.show,
    false,
    'nothing was drawn for the globe to replace',
  );
  assert.equal(transparent(), false);

  const other = await photorealScene();
  void other.port.setPhotoreal(null);
  other.port.setGlobeVisible(true);
  assert.equal(other.tileset.show, true);
  other.dispose();
  assert.equal(other.transparent(), false);
  assert.equal(other.scene.postRender.numberOfListeners, 0);
  dispose();
  assert.equal(scene.globe.show, true);
});

test('decoded timed layer retains last drawn slot across scrubs until incoming slot draws', () => {
  const { scene, port, renders } = setup(
    new Set(['imageryFrames', 'imageryDecoded']),
  );
  const readyStates = new WeakMap();
  // One globe tile whose imagery entries reflect each added Cesium frame layer.
  const tile = {
    rectangle: Cesium.Rectangle.MAX_VALUE,
    data: { imagery: [] },
  };
  scene.globe._surface = { _tilesToRender: [tile] };
  const syncTileImagery = () => {
    tile.data.imagery = [];
    for (let i = 0; i < scene.imageryLayers.length; i += 1) {
      const layer = scene.imageryLayers.get(i);
      const state = readyStates.get(layer) ?? Cesium.ImageryState.TRANSITIONING;
      const entry = { imageryLayer: layer, state };
      tile.data.imagery.push({
        loadingImagery: entry,
        readyImagery: state === Cesium.ImageryState.READY ? entry : undefined,
      });
    }
  };
  const layerForIndex = (i) => scene.imageryLayers.get(i);
  const frameLayers = () => {
    const out = [];
    for (let i = 1; i < scene.imageryLayers.length; i += 1)
      out.push(layerForIndex(i));
    return out;
  };
  const readyEvents = [];
  const source = {
    kind: 'decoded',
    slotAt: (ms) => (ms >= 0 ? Math.floor(ms / 600_000) * 600_000 : null),
    prefetch: () => [],
    tile: async () => ({ image: { width: 256, height: 256 } }),
  };
  const layer = port.imagery.add({
    kind: 'xyz',
    url: '',
    tiling: 'webMercator',
    maxLevel: 7,
  });
  layer.on('frameReady', (slot) => readyEvents.push(slot));
  layer.setFrames(source, { clock: 'own', prefetch: 0 });

  // Cold start at slot 0: slot 0 renders at alpha 1 and announces once ready.
  layer.setFrameTime(0);
  scene.preRender.raiseEvent(scene);
  const [slot0] = frameLayers();
  assert.equal(slot0.alpha, 1);
  readyStates.set(slot0, Cesium.ImageryState.READY);
  syncTileImagery();
  scene.postRender.raiseEvent(scene);
  assert.deepEqual(readyEvents, [0]);

  // Scrub forward to slot 600_000: slot 0 stays visible at alpha 1 while slot 1 stages at alpha 0.
  layer.setFrameTime(600_000);
  scene.preRender.raiseEvent(scene);
  assert.equal(frameLayers().length, 2);
  const slot1 = frameLayers().find((l) => l !== slot0);
  assert.equal(slot0.alpha, 1, 'previous slot stays visible while staging');
  assert.equal(slot1.alpha, 0, 'incoming slot stages invisibly');
  syncTileImagery();
  scene.postRender.raiseEvent(scene);
  assert.deepEqual(
    readyEvents,
    [0],
    'does not announce before staging finishes',
  );

  // Rapid scrub to slot 1_200_000 before slot 1 finishes: slot 1 drops, slot 0 stays visible.
  layer.setFrameTime(1_200_000);
  scene.preRender.raiseEvent(scene);
  assert.equal(slot1.isDestroyed(), true, 'superseded candidate dropped');
  const slot2 = frameLayers().find((l) => l !== slot0);
  assert.equal(slot0.alpha, 1, 'retained slot still visible');
  assert.equal(slot2.alpha, 0, 'newest candidate stages at alpha 0');

  // Once slot 2 finishes loading: postRender requests a swap frame; next preRender promotes slot 2 and drops slot 0.
  readyStates.set(slot2, Cesium.ImageryState.READY);
  syncTileImagery();
  renders.length = 0;
  scene.postRender.raiseEvent(scene);
  assert.ok(renders.includes('imagery'), 'swap render requested');
  assert.deepEqual(readyEvents, [0], 'announces after the visible swap frame');

  scene.preRender.raiseEvent(scene);
  assert.equal(slot0.isDestroyed(), true, 'old slot retired on swap');
  assert.equal(slot2.alpha, 1, 'promoted slot visible at alpha 1');
  syncTileImagery();
  scene.postRender.raiseEvent(scene);
  assert.deepEqual(readyEvents, [0, 1_200_000]);

  // Scrubbing into an archive gap clears the retained slot.
  layer.setFrameTime(-1);
  scene.preRender.raiseEvent(scene);
  assert.equal(slot2.isDestroyed(), true, 'gap clears retained slot');
  assert.equal(frameLayers().length, 0);
});

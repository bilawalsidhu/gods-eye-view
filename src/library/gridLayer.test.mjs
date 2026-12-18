import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LayerLifecycle } from '../data/lifecycle.js';
import { LIBRARY_GRID_Z, createLibraryGridLayer } from './layers.js';
import { parseLibraryBody } from './formats.js';
import { validateLibraryManifest } from './manifest.js';
import { isBaseTileset } from '../render/baseTilesets.js';
import { NO_IMAGERY_HOST } from '../maps/imageryHost.js';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';

const START = 1_000_000;
const OVATION = readFileSync(
  new URL('../data/fixtures/swpc-ovation-excerpt.json', import.meta.url),
  'utf8',
);

/** A grid entry over the OVATION excerpt, refreshed every 10 minutes. */
function gridEntry(display = {}) {
  const { errors, entry } = validateLibraryManifest({
    id: 'fixture-grid',
    kind: 'dataset',
    family: 'weather',
    title: 'Fixture grid',
    provider: 'Fixture',
    description: 'A grid fixture.',
    maintainer: 'test',
    coverage: { global: true },
    source: {
      format: 'grid',
      url: 'https://data.example.org/grid.json',
      fetch: 'browser-direct',
      records: 'coordinates',
      cellDegrees: 1,
      cacheSeconds: 600,
    },
    display: {
      threshold: 3,
      ramp: [
        { value: 3, color: '#2bd94f', opacity: 0.15, label: 'Low' },
        { value: 50, color: '#f2e94e', opacity: 0.6 },
        { value: 90, color: '#e8453c', opacity: 0.8, label: 'High' },
      ],
      opacity: 0.9,
      ...display,
    },
    licence: { name: 'Public domain', url: 'https://example.org/licence' },
    attribution: { text: 'Fixture' },
    status: 'community',
  });
  assert.deepEqual(errors, []);
  return entry;
}

/** The page's ImageData, which the layer puts a grid's pixels in. */
function pageImageData(t) {
  const had = Object.hasOwn(globalThis, 'ImageData');
  const previous = globalThis.ImageData;
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) {
      Object.assign(this, { data, width, height });
    }
  };
  t.after(() => {
    if (had) globalThis.ImageData = previous;
    else delete globalThis.ImageData;
  });
}

/** Let a load started without being awaited (a map switch's) finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A viewer whose renderer has a globe port (shown) and a draw port, on a
 * page with ImageData.
 */
function globeViewer(t) {
  pageImageData(t);
  const viewer = {};
  const globe = fakeGlobePort();
  const { unbind } = bindFakeDraw(viewer, { globe });
  t.after(unbind);
  return { viewer, globe };
}

/** Canvases as the layer paints them: each records its putImageData calls. */
function canvases() {
  const made = [];
  const createCanvas = (width, height) => {
    const canvas = {
      width,
      height,
      painted: [],
      getContext: () => ({
        putImageData: (image) => canvas.painted.push(image),
      }),
    };
    made.push(canvas);
    return canvas;
  };
  return { made, createCanvas };
}

/** A source whose loads answer from `answers`, in turn; the last repeats. */
function gridSource(entry, answers = [() => OVATION]) {
  const signals = [];
  return {
    signals,
    get loads() {
      return signals.length;
    },
    async loadDataset(asked, { signal }) {
      assert.equal(asked, entry);
      signals.push(signal);
      const answer = answers[Math.min(signals.length, answers.length) - 1];
      const text = await answer(signal);
      return parseLibraryBody('grid', text, entry.source, entry.display);
    },
  };
}

test('a grid drapes as one image on a fresh canvas, among the weather fields', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  const heat = globe.imagery.add({ kind: 'single-image', zOrder: 0.5 });
  const wind = globe.imagery.add({ kind: 'single-image', zOrder: 1 });
  const entry = gridEntry();
  const source = gridSource(entry);
  const { made, createCanvas } = canvases();
  const renders = [];
  const layer = createLibraryGridLayer(entry, {
    source,
    createCanvas,
    requestRender: (reason) => renders.push(reason),
  });
  await layer.init(viewer);
  await layer.enable(viewer);
  assert.equal(source.loads, 1);
  assert.equal(made.length, 1);
  assert.equal(made[0].painted.length, 1);
  assert.equal(
    made[0].painted[0].data.length,
    made[0].width * made[0].height * 4,
  );
  assert.equal(globe.layers.length, 3);
  const [, drape] = globe.layers;
  assert.deepEqual(globe.layers, [heat, drape, wind]);
  assert.equal(drape.spec.kind, 'single-image');
  assert.equal(drape.spec.image, made[0]);
  assert.equal(drape.spec.zOrder, LIBRARY_GRID_Z);
  assert.deepEqual(drape.spec.rectangle, {
    west: -10.5,
    south: 54.5,
    east: 9.5,
    north: 75.5,
  });
  // 20 × 21 cells of 1°, eight pixels a cell side.
  assert.deepEqual([made[0].width, made[0].height], [160, 168]);
  assert.deepEqual(layer.getStats(), {
    count: 270,
    countLabel: '270 cells',
    lastUpdate: START,
  });
  assert.deepEqual(layer.getDiagnostics(), {
    draped: true,
    cells: 420,
    above: 270,
  });
  assert.deepEqual(layer.getRowControls().legend, [
    { label: 'Low', color: '#2bd94f' },
    { label: 'High', color: '#e8453c' },
  ]);
  assert.ok(renders.includes('library-grid:fixture-grid'));
  assert.equal(layer.updateInterval, 600_000);
  await layer.destroy();
  assert.equal(drape.removed, true);
});

test('a due refresh drapes a new canvas; a failed one keeps the image', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  const entry = gridEntry();
  let failing = false;
  const source = gridSource(entry, [
    () => {
      if (failing) throw new Error('HTTP 503');
      return OVATION;
    },
  ]);
  const { made, createCanvas } = canvases();
  const layer = createLibraryGridLayer(entry, { source, createCanvas });
  await layer.init(viewer);
  await layer.enable(viewer);
  const first = globe.layers[0];
  // Not yet due: nothing is asked.
  t.mock.timers.tick(60_000);
  await layer.update(viewer);
  assert.equal(source.loads, 1);

  t.mock.timers.setTime(START + 600_000);
  await layer.update(viewer);
  assert.equal(source.loads, 2);
  assert.equal(first.removed, true);
  assert.equal(globe.layers.length, 1);
  const second = globe.layers[0];
  assert.equal(second.spec.image, made[1]);
  // The drawn canvas is never painted again.
  assert.equal(made[0].painted.length, 1);
  assert.equal(layer.getStats().lastUpdate, START + 600_000);

  failing = true;
  t.mock.timers.setTime(START + 1_200_000);
  await assert.rejects(layer.update(viewer), /HTTP 503/);
  assert.equal(globe.layers[0], second);
  assert.equal(second.removed, false);
  assert.equal(layer.getStats().count, 270);
  await layer.destroy();
});

test('off, a grid drops its drape and its request; on again it redraws', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  const entry = gridEntry();
  let hang = false;
  const source = gridSource(entry, [
    (signal) =>
      hang
        ? new Promise((resolve, reject) =>
            signal.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            ),
          )
        : OVATION,
  ]);
  const { made, createCanvas } = canvases();
  const layer = createLibraryGridLayer(entry, { source, createCanvas });
  await layer.init(viewer);
  await layer.enable(viewer);
  const drape = globe.layers[0];
  await layer.disable();
  assert.equal(drape.removed, true);
  assert.equal(globe.layers.length, 0);
  assert.deepEqual(layer.getStats(), { count: 0, lastUpdate: START });

  // Within cacheSeconds: drawn again from the grid it has, on a new canvas.
  t.mock.timers.tick(60_000);
  await layer.enable(viewer);
  assert.equal(source.loads, 1);
  assert.equal(made.length, 2);
  assert.equal(globe.layers[0].spec.image, made[1]);
  await layer.disable();

  // Past it: loaded again, and switching off aborts that load.
  hang = true;
  t.mock.timers.setTime(START + 600_000);
  const enabling = layer.enable(viewer);
  assert.equal(source.loads, 2);
  await layer.disable();
  assert.equal(source.signals[1].aborted, true);
  await enabling;
  assert.equal(globe.layers.length, 0);
  assert.deepEqual(layer.getStats(), { count: 0, lastUpdate: START });
  await layer.destroy();
});

test('the grid drape follows the map source to the 3D tiles and back', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  const entry = gridEntry();
  const listeners = new Set();
  const mapStackController = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const notify = () => [...listeners].forEach((listener) => listener());
  let tileset = null;
  const { made, createCanvas } = canvases();
  const layer = createLibraryGridLayer(entry, {
    source: gridSource(entry),
    createCanvas,
    mapStackController,
    getTileset: () => tileset,
  });
  await layer.init(viewer);
  await layer.enable(viewer);
  const onGlobe = globe.layers[0];
  // The same surface: the drape stays as it is.
  notify();
  assert.equal(globe.added.length, 1);

  // Photoreal 3D tiles hide the globe: the port drapes on the marked base.
  tileset = { isDestroyed: () => false };
  globe.setGlobeVisible(false);
  notify();
  assert.equal(onGlobe.removed, true);
  assert.equal(globe.layers.length, 1);
  assert.equal(globe.layers[0].spec.image, made[0]);
  assert.equal(isBaseTileset(tileset), true);

  // Nowhere to drape: the row says so.
  tileset = null;
  notify();
  assert.equal(globe.layers.length, 0);
  assert.deepEqual(layer.getStats(), {
    count: 0,
    lastUpdate: START,
    status: 'idle',
    statusMessage: NO_IMAGERY_HOST,
  });
  globe.setGlobeVisible(true);
  notify();
  assert.equal(globe.layers.length, 1);
  assert.equal(made.length, 1);

  await layer.disable();
  assert.equal(listeners.size, 0);
  await layer.destroy();
});

test('a grid row says why nothing draws', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  t.mock.method(console, 'warn', () => {});

  // A failed first load: the error, and no retry on the tick that follows.
  const entry = gridEntry();
  const down = gridSource(entry, [
    () => {
      throw new Error('HTTP 503');
    },
  ]);
  const failed = createLibraryGridLayer(entry, {
    source: down,
    ...canvases(),
  });
  await failed.init(viewer);
  await failed.enable(viewer);
  await failed.update(viewer);
  assert.equal(down.loads, 1);
  assert.deepEqual(failed.getStats(), {
    count: 0,
    lastUpdate: null,
    error: 'dataset unavailable (HTTP 503)',
  });
  await failed.destroy();

  // Nothing at or above the threshold: no image, and the row says so.
  const high = gridEntry({
    threshold: 20,
    ramp: [
      { value: 20, color: '#2bd94f' },
      { value: 90, color: '#e8453c' },
    ],
  });
  const quiet = canvases();
  const empty = createLibraryGridLayer(high, {
    source: gridSource(high),
    createCanvas: quiet.createCanvas,
  });
  await empty.init(viewer);
  await empty.enable(viewer);
  assert.equal(quiet.made.length, 0);
  assert.equal(globe.layers.length, 0);
  assert.deepEqual(empty.getStats(), {
    count: 0,
    lastUpdate: START,
    status: 'empty',
    statusMessage: 'No values high enough to show',
  });
  await empty.destroy();

  // A renderer that will not take the image.
  const refused = createLibraryGridLayer(entry, {
    source: gridSource(entry),
    createCanvas: () => {
      throw new Error('no canvas');
    },
  });
  await refused.init(viewer);
  await refused.enable(viewer);
  assert.equal(refused.getStats().error, 'Globe imagery unavailable');
  await refused.destroy();
});

test('with nowhere to drape, a grid downloads nothing until a surface is back', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  globe.setGlobeVisible(false);
  const entry = gridEntry();
  const listeners = new Set();
  const notify = () => [...listeners].forEach((listener) => listener());
  const source = gridSource(entry);
  const { made, createCanvas } = canvases();
  const layer = createLibraryGridLayer(entry, {
    source,
    createCanvas,
    mapStackController: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  await layer.init(viewer);
  await layer.enable(viewer);
  await layer.update(viewer);
  assert.equal(source.loads, 0);
  assert.equal(made.length, 0);
  assert.deepEqual(layer.getStats(), {
    count: 0,
    lastUpdate: null,
    status: 'idle',
    statusMessage: NO_IMAGERY_HOST,
  });
  // The globe is back: the grid loads then, and drapes.
  globe.setGlobeVisible(true);
  notify();
  await settle();
  assert.equal(source.loads, 1);
  assert.equal(made.length, 1);
  assert.deepEqual(layer.getStats(), {
    count: 270,
    countLabel: '270 cells',
    lastUpdate: START,
  });

  // Hidden when a refresh falls due: the tick downloads nothing.
  globe.setGlobeVisible(false);
  notify();
  t.mock.timers.setTime(START + 600_000);
  await layer.update(viewer);
  assert.equal(source.loads, 1);
  assert.equal(layer.getStats().status, 'idle');
  // Back: the grid it has drapes at once, and the load due runs then.
  globe.setGlobeVisible(true);
  notify();
  assert.equal(globe.layers[0].spec.image, made[0]);
  await settle();
  assert.equal(source.loads, 2);
  assert.equal(globe.layers.length, 1);
  assert.equal(globe.layers[0].spec.image, made[1]);
  assert.equal(layer.getStats().lastUpdate, START + 600_000);
  await layer.destroy();
  assert.equal(listeners.size, 0);
});

for (const [when, after] of [
  ['past cacheSeconds', 700_000],
  // 597 s of 600: the update that follows a switch-on finds the grid due,
  // its tick allowing 5 s of slack.
  ['within the tick slack before cacheSeconds', 597_000],
])
  test(`switched on ${when} with its upstream down, a grid stays on and says why`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: START });
    t.mock.method(console, 'warn', () => {});
    const { viewer, globe } = globeViewer(t);
    const manager = new LayerLifecycle(viewer);
    manager.finalizeRegistrations([]);
    // An enabled layer arms a refresh timer; release it with the test.
    t.after(() => manager.destroyAll());
    const entry = gridEntry();
    let down = false;
    const source = gridSource(entry, [
      () => {
        if (down) throw new Error('HTTP 503');
        return OVATION;
      },
    ]);
    const layer = createLibraryGridLayer(entry, { source, ...canvases() });
    manager.registerLibraryLayer(layer);
    assert.equal(
      await manager.setEnabled(layer.id, true, { origin: 'user' }),
      true,
    );
    assert.equal(source.loads, 1);
    await manager.setEnabled(layer.id, false, { origin: 'user' });

    // As a first switch-on that fails: one request, not a second from the
    // update that follows, no stale image, and the layer stays on with the
    // reason in its row.
    down = true;
    t.mock.timers.setTime(START + after);
    assert.equal(
      await manager.setEnabled(layer.id, true, { origin: 'user' }),
      true,
    );
    assert.equal(manager.isEnabled(layer.id), true);
    assert.equal(source.loads, 2);
    assert.equal(globe.layers.length, 0);
    assert.deepEqual(layer.getStats(), {
      count: 0,
      lastUpdate: START,
      error: 'dataset unavailable (HTTP 503)',
    });
  });

test('a grid the tick loads owes the next map switch no second load', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { viewer, globe } = globeViewer(t);
  const entry = gridEntry();
  const listeners = new Set();
  const notify = () => [...listeners].forEach((listener) => listener());
  const source = gridSource(entry);
  const { made, createCanvas } = canvases();
  const layer = createLibraryGridLayer(entry, {
    source,
    createCanvas,
    mapStackController: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  await layer.init(viewer);
  await layer.enable(viewer);
  assert.equal(source.loads, 1);
  // Hidden when the refresh falls due: the load waits for a surface.
  globe.setGlobeVisible(false);
  t.mock.timers.setTime(START + 600_000);
  await layer.update(viewer);
  assert.equal(source.loads, 1);
  // The surface back with no word from the map stack: the next tick loads.
  globe.setGlobeVisible(true);
  await layer.update(viewer);
  assert.equal(source.loads, 2);
  assert.equal(globe.layers[0].spec.image, made[1]);
  // The next map switch has nothing left to load.
  notify();
  await settle();
  assert.equal(source.loads, 2);
  assert.equal(globe.layers[0].spec.image, made[1]);
  await layer.destroy();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../../i18n/index.js';
import { createSeaStateLayer } from './index.js';
import { HEAT_IMAGERY_Z } from '../firms/heatImagery.js';
import { WEATHER_IMAGERY_Z } from '../weather/imageryOrder.js';
import { WEATHER_SHELL_HEIGHTS } from '../weather/shellPlacement.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeGlobePort } from '../../testSupport/fakeGlobePort.mjs';
import { layerColorScale } from '../../ui/viewGroups.js';

const WORLD = { west: -180, south: -90, east: 180, north: 90 };

const fakeCanvas = () => ({
  getContext: () => ({
    createImageData: (width, height) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData() {},
  }),
});

function snapshot(overrides = {}) {
  return {
    grid: { nx: 4, ny: 3, lo1: 0, la1: 90, dx: 90, dy: 90 },
    values: Float32Array.from([1, 1, 1, 1, 3, NaN, 3, 3, 1, 1, 1, 1]),
    runIso: '2026-10-23T18:00:00.000Z',
    validIso: '2026-10-24T06:00:00.000Z',
    maxValue: 3,
    stale: false,
    ...overrides,
  };
}

/**
 * A layer over a viewer whose renderer has a globe port that records its
 * imagery, and a draw port whose `field` records the raised shells.
 */
function setup(getSnapshot, { panel = null } = {}) {
  const viewer = {};
  const globe = fakeGlobePort();
  const { draw } = bindFakeDraw(viewer, { globe });
  const shells = [];
  draw.field = (spec) => {
    const shell = {
      spec,
      show: true,
      updates: [],
      disposed: false,
      update: (patch) => shell.updates.push(patch),
      on: () => () => {},
      dispose() {
        shell.disposed = true;
      },
    };
    shells.push(shell);
    return shell;
  };
  const layer = createSeaStateLayer({
    source: { getSnapshot },
    createCanvas: fakeCanvas,
  });
  layer.init(viewer, { panel });
  return { globe, shells, layer };
}

test('a loaded field becomes one globe texture, reported with its maximum and valid time', async () => {
  const { globe, layer } = setup(async () => snapshot());
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(globe.layers.length, 1);
  const [imagery] = globe.layers;
  assert.equal(imagery.spec.kind, 'single-image');
  assert.deepEqual(imagery.spec.rectangle, WORLD);
  assert.equal(imagery.spec.zOrder, WEATHER_IMAGERY_Z['sea-state']);
  assert.equal(imagery.drapeOn, 'surface');
  const stats = layer.getStats();
  assert.equal(stats.countLabel, 'Max 3 m');
  assert.equal(stats.validTime, '2026-10-24 06:00 UTC');
  assert.equal(stats.lastUpdate, Date.parse('2026-10-23T18:00:00.000Z'));
  assert.equal(stats.error, null);
  assert.equal(layer.sampleAt(0, 0), 3);
  assert.equal(layer.sampleAt(90, 0), null, 'land');
  const controls = layer.getRowControls();
  assert.equal(controls.legend.length, 8, 'every drawn band, not calm');
  assert.equal(controls.legend[0].label, 'Phenomenal');
  assert.match(controls.info, /^Forecast valid 2026-10-24 06:00 UTC$/);
});

test('a failed refresh keeps the field on the globe and reports the error', async () => {
  let fail = false;
  const { globe, layer } = setup(async () => {
    if (fail) throw new Error('Sea state HTTP 502');
    return snapshot();
  });
  layer.enable();
  await layer.update();
  fail = true;
  assert.equal(await layer.update(), true);
  assert.equal(globe.layers.length, 1);
  assert.equal(layer.getStats().error, 'Sea state HTTP 502');
  assert.equal(layer.getStats().countLabel, 'Max 3 m');
});

test('disable removes the texture and forgets the field; a late answer after disable draws nothing', async () => {
  let release;
  const { globe, layer } = setup(
    () => new Promise((resolve) => (release = () => resolve(snapshot()))),
  );
  layer.enable();
  const pending = layer.update();
  layer.disable();
  release();
  assert.equal(await pending, false);
  assert.equal(globe.layers.length, 0);
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getRowControls(), null);
});

test('a map source without imagery reports why the field is hidden, and a globe brings it back', async () => {
  const { globe, layer } = setup(async () => snapshot());
  let kind = 'none';
  layer.attachShellServices({
    imageryHost: () => ({
      collection: kind === 'globe' ? globe.imagery : null,
      kind,
    }),
  });
  layer.enable();
  await layer.update();
  assert.equal(globe.layers.length, 0);
  assert.match(layer.getStats().error, /Hidden by this map source/);
  kind = 'globe';
  layer.rehome();
  assert.equal(globe.layers.length, 1);
  assert.equal(layer.getStats().error, null);
});

test('a newer update supersedes an older one still in flight', async () => {
  const answers = [];
  const { globe, layer } = setup(
    () => new Promise((resolve) => answers.push(resolve)),
  );
  layer.enable();
  const first = layer.update();
  const second = layer.update();
  answers[1](snapshot({ maxValue: 5 }));
  answers[0](snapshot({ maxValue: 1 }));
  assert.equal(await second, true);
  assert.equal(await first, false);
  assert.equal(layer.getStats().countLabel, 'Max 5 m');
  assert.equal(globe.layers.length, 1);
});

test('the legend names bands as marine terms, not the air-quality words of the same English', async () => {
  const { layer } = setup(async () => snapshot());
  layer.enable();
  await layer.update();
  try {
    setLocale('es');
    const labels = layer.getRowControls().legend.map(({ label }) => label);
    assert.equal(labels[0], 'Enorme');
    assert.equal(labels.at(-1), 'Marejadilla');
    assert.ok(labels.includes('Arbolada'), 'High is a sea, not Alta');
    assert.ok(labels.includes('Fuerte marejada'), 'Moderate is not Moderada');
  } finally {
    setLocale('en');
  }
});

test('over 3D tiles the field is a raised shell under the other weather shells, lifted with the camera, and goes with the host', async () => {
  const { globe, shells, layer } = setup(async () => snapshot());
  let kind = 'tileset';
  layer.attachShellServices({
    imageryHost: () => ({
      collection: kind === 'globe' ? globe.imagery : {},
      kind,
    }),
  });
  layer.enable();
  await layer.update();
  assert.equal(globe.layers.length, 0, 'nothing drapes on the globe');
  assert.equal(shells.length, 1);
  const [shell] = shells;
  assert.equal(shell.spec.kind, 'rasterShell');
  assert.deepEqual(shell.spec.rectangle, WORLD);
  assert.equal(shell.spec.heightM, WEATHER_SHELL_HEIGHTS['sea-state']);
  assert.ok(
    shell.spec.heightM < WEATHER_SHELL_HEIGHTS['air-quality'] &&
      shell.spec.heightM < WEATHER_SHELL_HEIGHTS.wind,
    'under every other weather shell',
  );
  assert.ok(
    shell.updates.some((patch) => 'liftM' in patch),
    'it follows the camera lift',
  );
  assert.equal(layer.getStats().error, null);
  kind = 'globe';
  layer.rehome();
  assert.equal(shell.disposed, true, 'the shell goes when the globe returns');
  assert.equal(globe.layers.length, 1);
  layer.disable();
  assert.equal(globe.layers.length, 0);
});

test('a renderer that cannot draw fields says so instead of drawing nothing quietly', async () => {
  const viewer = {};
  bindFakeDraw(viewer, { globe: fakeGlobePort() });
  const layer = createSeaStateLayer({
    source: { getSnapshot: async () => snapshot() },
    createCanvas: fakeCanvas,
  });
  layer.init(viewer);
  layer.attachShellServices({
    imageryHost: () => ({ collection: {}, kind: 'tileset' }),
  });
  layer.enable();
  await layer.update();
  assert.equal(layer.getStats().error, 'Globe imagery unavailable');
});

test('the field draws over Active Fires heat and under air quality and wind, and Inspect draws no gradient for its named bands', async () => {
  assert.ok(HEAT_IMAGERY_Z < WEATHER_IMAGERY_Z['sea-state']);
  assert.ok(WEATHER_IMAGERY_Z['sea-state'] < WEATHER_IMAGERY_Z['air-quality']);
  const { layer } = setup(async () => snapshot());
  layer.enable();
  await layer.update();
  assert.equal(layerColorScale('sea-state', layer), null);
});

test('the panels are told when the row changes: loading, loaded, failed', async () => {
  const told = [];
  let fail = false;
  const { layer } = setup(
    async () => {
      if (fail) throw new Error('Sea state HTTP 502');
      return snapshot();
    },
    { panel: { invalidate: () => told.push(layer.getStats().loading) } },
  );
  layer.enable();
  await layer.update();
  assert.deepEqual(told, [true, false]);
  fail = true;
  await layer.update();
  assert.deepEqual(told, [true, false, true, false]);
});

test('an update the caller aborts installs nothing, even when the source ignores the signal and answers late', async () => {
  let release;
  const { globe, layer } = setup(
    () => new Promise((resolve) => (release = () => resolve(snapshot()))),
  );
  layer.enable();
  const caller = new AbortController();
  const pending = layer.update(null, { signal: caller.signal });
  caller.abort();
  release();
  assert.equal(await pending, false);
  assert.equal(globe.layers.length, 0, 'the cancelled field is not drawn');
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getStats().loading, false);
  // The layer still works: the next update installs its own answer.
  const next = layer.update();
  release();
  assert.equal(await next, true);
  assert.equal(globe.layers.length, 1);
});

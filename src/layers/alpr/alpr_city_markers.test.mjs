import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeScenePorts } from '../../testSupport/fakeCesiumScene.mjs';
import { createApplicationAlpr } from '../../app/layers/alprCameras.js';
import { defaultSurface } from '../../data/surfaceServices.js';
import { normalizeAlprNode } from './records.js';
import { getSelectedEntityContext } from '../../data/contextStore.js';
import { findPickOwner } from '../../data/pickRegistry.js';
import { loadCities } from '../../data/wikidataCities.js';
import { cameraOf } from '../../render/rendererOf.js';

const node = (id, lat, lon = -97.7431) => ({
  type: 'node',
  id,
  lat,
  lon,
  tags: {
    man_made: 'surveillance',
    'surveillance:type': 'ALPR',
    manufacturer: 'Flock Safety',
  },
});
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function harness(layer) {
  const originals = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    now: Date.now,
  };
  const events = new EventTarget();
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  globalThis.window = events;
  let now = originals.now();
  Date.now = () => now;
  globalThis.fetch = (url) =>
    String(url).includes('/api/terrain/heights')
      ? Promise.resolve(Response.json({ results: [] }))
      : Promise.reject(new Error('unexpected fetch ' + url));
  let box = { south: 30.26, west: -97.75, north: 30.28, east: -97.73 };
  const viewer = {
    creditDisplay: { addStaticCredit() {}, removeStaticCredit() {} },
    camera: {
      moveEnd: new Cesium.Event(),
      computeViewRectangle: () =>
        box
          ? Cesium.Rectangle.fromDegrees(
              box.west,
              box.south,
              box.east,
              box.north,
            )
          : null,
    },
    scene: {
      canvas: { addEventListener() {}, removeEventListener() {} },
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
      postRender: new Cesium.Event(),
      pick: () => undefined,
    },
    trackedEntityChanged: new Cesium.Event(),
    entities: {},
  };
  const ports = fakeScenePorts(viewer);
  bindFakeCesiumCamera(viewer, ports);
  layer.init(viewer);
  layer.enable();
  const sets = () =>
    [...ports.draw.sets.values()].filter(
      (s) => s.kind === 'icons' && !s.disposed,
    );
  const cameraSet = () =>
    sets().find((s) => !String(s.spec.id).includes('cities'));
  const citySet = () =>
    sets().find((s) => String(s.spec.id).includes('cities'));
  return {
    viewer,
    setBox(v) {
      box = v;
    },
    advance(ms) {
      now += ms;
    },
    icon: (id) => cameraSet()?.items.get(id),
    citySet,
    restore() {
      layer.destroy(viewer);
      Date.now = originals.now;
      for (const name of ['window', 'document', 'fetch']) {
        if (originals[name] === undefined) delete globalThis[name];
        else globalThis[name] = originals[name];
      }
    },
  };
}

const records = [node(42, 30.2672), node(43, 30.285)].map(normalizeAlprNode);
async function setup(
  coverage = async () => ({ cells: [[-97.75, 30.3, 42]], partial: false }),
  fetch = null,
) {
  await loadCities(async () =>
    Response.json({
      meta: {},
      rows: [['Austin', 30.27, -97.74, 960_000, 'US', 'Q16559']],
    }),
  );
  const control = { release: null };
  const source = {
    label: 'Test',
    fetch:
      fetch ??
      (() =>
        control.hold
          ? new Promise(
              (resolve) =>
                (control.release = () =>
                  resolve({ records, stale: false, saturated: false })),
            )
          : Promise.resolve({ records, stale: false, saturated: false })),
    coverage,
    detailZoom: () => null,
    destroy() {},
  };
  const layer = createApplicationAlpr({ surface: defaultSurface, source });
  const h = harness(layer);
  return { layer, h, control };
}

test('partial camera coverage retries on a still view after the provider hold', async (t) => {
  let reads = 0;
  const { layer, h } = await setup(undefined, async () => {
    const partial = ++reads === 1;
    return {
      records: partial ? records.slice(0, 1) : records,
      stale: false,
      saturated: partial,
      ...(partial && { retryAfterSec: 60 }),
    };
  });
  t.after(() => h.restore());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await layer.update();
  assert.equal(layer.getAnalystRecords().length, 1);
  h.advance(59_999);
  t.mock.timers.tick(59_999);
  assert.equal(reads, 1);
  h.advance(1);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(reads, 2);
  assert.equal(layer.getAnalystRecords().length, 2);
});

test('a held camera load reports partial, not a confirmed empty view', async (t) => {
  const { layer, h } = await setup(undefined, async () => ({
    records: [],
    stale: false,
    saturated: true,
    partial: true,
    retryAfterSec: 60,
  }));
  t.after(() => h.restore());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await layer.update();
  const { count, partial } = layer.getStats();
  assert.deepEqual({ count, partial }, { count: 0, partial: true });
});

test('a refusal inside a known hold retries when the hold ends', async (t) => {
  let reads = 0;
  const { layer, h } = await setup(undefined, async () => {
    reads++;
    // The provider's hold, then the local remainder of it.
    throw Object.assign(new Error('held'), {
      retryAfterSec: reads === 1 ? 60 : 1,
    });
  });
  t.after(() => h.restore());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await layer.update();
  h.advance(59_000);
  await layer.update();
  assert.equal(reads, 2);
  assert.equal(layer.getStats().retryInSec, 1);
  h.advance(1000);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(reads, 3);
});
async function zoomOutToCities(layer, h) {
  h.setBox(null);
  await layer.update();
  await tick();
}

test('a Context pick of a loaded, undrawn camera is selected once its marker draws', async () => {
  const { layer, h } = await setup();
  try {
    await layer.update();
    assert.equal(h.icon('alpr:43'), undefined);
    assert.ok(layer.getAnalystRecords().some((r) => r.id === 'alpr:43'));
    layer.selectById('alpr:43'); // Context pick (entityCard.select) before the flight
    h.setBox({ south: 30.276, west: -97.75, north: 30.294, east: -97.73 }); // arrival
    await layer.update();
    assert.ok(h.icon('alpr:43'));
    assert.equal(getSelectedEntityContext()?.id, 'alpr:43');
    assert.equal(
      h.icon('alpr:43').size[0],
      60,
      'selected icon size, as a direct marker click gives',
    );
  } finally {
    h.restore();
  }
});

test('partial city coverage stays visible while the other extract asks to wait', async (t) => {
  let reads = 0;
  const { layer, h } = await setup(async () => {
    reads++;
    return { cells: [[-97.75, 30.3, 2]], partial: true, retryAfterSec: 600 };
  });
  t.after(() => h.restore());
  await zoomOutToCities(layer, h);
  assert.equal(layer.getStats().count, 1);
  async function moveAfter(ms) {
    h.advance(ms);
    h.viewer.camera.moveEnd.raiseEvent();
    await tick(350);
  }
  await moveAfter(120_001);
  assert.equal(reads, 1);
  await moveAfter(480_000);
  assert.equal(reads, 2);
});

test('a forbidden extract cannot permanently stop recovery of the other country', async (t) => {
  let reads = 0;
  const { layer, h } = await setup(async () => {
    if (++reads === 1)
      throw Object.assign(new Error('extract forbidden'), { status: 403 });
    return { cells: [[-97.75, 30.3, 2]], partial: true };
  });
  t.after(() => h.restore());
  await zoomOutToCities(layer, h);
  assert.equal(reads, 1);
  h.advance(120_001);
  h.viewer.camera.moveEnd.raiseEvent();
  await tick(350);
  assert.equal(reads, 2);
  assert.equal(layer.getStats().count, 1);
});

test('the city count does not borrow the detail load timestamp', async () => {
  const { layer, h } = await setup();
  try {
    await layer.update();
    const t0 = layer.getStats().lastUpdate;
    h.advance(2 * 60 * 60 * 1000);
    await zoomOutToCities(layer, h);
    const stats = layer.getStats();
    assert.equal(stats.countNoun, 'Cities');
    assert.notEqual(
      stats.lastUpdate,
      t0,
      'a just-loaded city count must not read two hours old',
    );
  } finally {
    h.restore();
  }
});

test('ALPR owns its city icon ids in the pick registry', async () => {
  const { layer, h } = await setup();
  try {
    await zoomOutToCities(layer, h);
    const keys = [...h.citySet().items.keys()];
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^alpr:city:/);
    assert.equal(findPickOwner(keys[0]), 'alpr-cameras');
  } finally {
    h.restore();
  }
});

test('an ALPR city flight goes through the shell navigation authority', async () => {
  const { layer, h } = await setup();
  try {
    await zoomOutToCities(layer, h);
    const camera = cameraOf(h.viewer);
    const flights = [];
    camera.flyTo = (to) => (
      flights.push(to),
      { done: Promise.resolve(), cancel() {} }
    );
    const routed = [];
    const hook = (navigate) => (routed.push('nav'), navigate());
    layer.attachShellServices?.({ runNavigation: hook });
    const [cityId] = h.citySet().items.keys();
    layer.flyToCity(cityId);
    assert.ok(
      routed.length > 0,
      'the city flight bypassed the navigation hook',
    );
  } finally {
    h.restore();
  }
});

test('the city count reports loading while the first local camera request is pending', async () => {
  const { layer, h, control } = await setup();
  try {
    await zoomOutToCities(layer, h);
    control.hold = true;
    h.setBox({ south: 30.26, west: -97.75, north: 30.28, east: -97.73 });
    const pending = layer.update();
    await tick(5);
    const during = layer.getStats();
    assert.equal(during.status, 'loading');
    assert.equal(during.loading, true);
    assert.doesNotMatch(during.loadingLabel ?? '', /click/);
    control.release();
    await pending;
  } finally {
    h.restore();
  }
});

test('a pending city-to-camera transition does not list cached cameras', async () => {
  const { layer, h, control } = await setup();
  try {
    await layer.update();
    assert.ok(layer.getAnalystRecords().length);
    await zoomOutToCities(layer, h);
    h.advance(2 * 60 * 60 * 1000);
    h.setBox({ south: 30.26, west: -97.75, north: 30.28, east: -97.73 });
    control.hold = true;
    const pending = layer.update();
    const during = layer.getAnalystRecords();
    assert.ok(layer.getCities()?.length);
    control.release();
    await pending;
    assert.deepEqual(during, []);
    assert.ok(layer.getAnalystRecords().length);
  } finally {
    h.restore();
  }
});

test('a Context camera pick expires if its marker arrives after the flight wait', async () => {
  const { layer, h } = await setup();
  try {
    await layer.update();
    assert.equal(layer.selectById('alpr:43'), false);
    h.advance(16_000);
    h.setBox({ south: 30.276, west: -97.75, north: 30.294, east: -97.73 });
    await layer.update();
    assert.ok(h.icon('alpr:43'));
    assert.notEqual(getSelectedEntityContext()?.id, 'alpr:43');
  } finally {
    h.restore();
  }
});

test('a Context camera pick whose card left is not selected when its marker draws', async () => {
  const { layer, h } = await setup();
  try {
    await layer.update();
    assert.equal(layer.selectById('alpr:43'), false);
    layer.cancelPendingSelect('alpr:43');
    h.setBox({ south: 30.276, west: -97.75, north: 30.294, east: -97.73 });
    await layer.update();
    assert.ok(h.icon('alpr:43'));
    assert.notEqual(getSelectedEntityContext()?.id, 'alpr:43');
  } finally {
    h.restore();
  }
});

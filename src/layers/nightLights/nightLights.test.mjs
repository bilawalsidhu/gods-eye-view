import assert from 'node:assert/strict';
import test from 'node:test';
import { createNightLightsLayer } from './index.js';
import { nightLightsDay, nightLightsTemplate } from './model.js';

const NOW = Date.UTC(2026, 9, 11, 12);

test('the composite has a fixed day; the nightly product lags two days', () => {
  assert.equal(nightLightsDay('composite', NOW), '2016-01-01');
  assert.equal(nightLightsDay('nightly', NOW), '2026-10-09');
  assert.equal(nightLightsDay('nope', NOW), null);
  assert.equal(
    nightLightsTemplate('composite', NOW),
    'https://gibs-{s}.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png',
  );
  assert.match(
    nightLightsTemplate('nightly', NOW),
    /VIIRS_NOAA20_DayNightBand_At_Sensor_Radiance\/default\/2026-10-09\//,
  );
  assert.equal(nightLightsTemplate('nope', NOW), null);
});

function collection(name) {
  return {
    name,
    layers: [],
    addImageryProvider(provider) {
      const layer = { provider, alpha: 1 };
      this.layers.push(layer);
      return layer;
    },
    remove(layer) {
      this.layers.splice(this.layers.indexOf(layer), 1);
    },
  };
}
function harness() {
  const globe = collection('globe');
  const tiles = collection('tileset');
  let target = { collection: globe, kind: 'globe' };
  let clock = NOW;
  const renders = [];
  const cesium = {
    UrlTemplateImageryProvider: class {
      constructor(options) {
        Object.assign(this, options);
      }
    },
    WebMercatorTilingScheme: class {},
    Rectangle: { fromDegrees: (...args) => args },
  };
  const layer = createNightLightsLayer({
    cesium,
    host: () => target,
    now: () => clock,
    requestRender: (reason) => renders.push(reason),
  });
  layer.init({});
  return {
    layer,
    globe,
    tiles,
    renders,
    setHost: (value) => (target = value),
    advance: (ms) => (clock += ms),
  };
}

test('enabling mounts one tile layer and disabling removes it', async () => {
  const h = harness();
  h.layer.enable();
  assert.equal(h.globe.layers.length, 1);
  const [mounted] = h.globe.layers;
  assert.match(mounted.provider.url, /VIIRS_Black_Marble/);
  assert.equal(mounted.provider.maximumLevel, 8);
  assert.equal(mounted.alpha, 0.9);
  assert.equal(await h.layer.update(), true);
  assert.equal(h.globe.layers.length, 1, 'an update does not mount twice');
  assert.deepEqual(
    [
      h.layer.getStats().count,
      h.layer.getStats().host,
      h.layer.getStats().error,
    ],
    [1, 'globe', null],
  );
  h.layer.disable();
  assert.equal(h.globe.layers.length, 0);
  assert.equal(await h.layer.update(), false);
  assert.ok(h.renders.length >= 2);
});

test('the image follows the map surface and reports when there is none', async () => {
  const h = harness();
  h.layer.enable();
  h.setHost({ collection: h.tiles, kind: 'tileset' });
  await h.layer.update();
  assert.equal(h.globe.layers.length, 0);
  assert.equal(h.tiles.layers.length, 1);
  h.setHost({ collection: null, kind: 'none' });
  assert.equal(await h.layer.update(), false);
  assert.equal(h.tiles.layers.length, 0);
  assert.match(h.layer.getStats().error, /Hidden by this map source/);
  assert.match(h.layer.getRowControls().info, /Hidden by this map source/);
  h.setHost({ collection: h.globe, kind: 'globe' });
  h.layer.attachTileset({});
  assert.equal(h.globe.layers.length, 1);
  h.layer.destroy();
  assert.equal(h.globe.layers.length, 0);
});

test('switching product or crossing midnight replaces the tiles', async () => {
  const h = harness();
  h.layer.enable();
  assert.deepEqual(
    h.layer.getRowControls().chips.map((chip) => [chip.id, chip.active]),
    [
      ['composite', true],
      ['nightly', false],
    ],
  );
  let repaints = 0;
  h.layer.setRowControlsListener(() => (repaints += 1));
  assert.equal(h.layer.setParams({ mode: 'nightly' }), true);
  assert.equal(repaints, 1);
  assert.equal(h.globe.layers.length, 1);
  assert.match(h.globe.layers[0].provider.url, /default\/2026-10-09\//);
  assert.equal(h.layer.setParams({ mode: 'nightly' }), false);
  assert.equal(h.layer.setParams({ mode: 'infrared' }), false);
  assert.deepEqual(h.layer.getParams(), { mode: 'nightly' });
  h.advance(24 * 3_600_000);
  await h.layer.update();
  assert.equal(h.globe.layers.length, 1);
  assert.match(h.globe.layers[0].provider.url, /default\/2026-10-10\//);
  // The composite never changes day.
  h.layer.setParams({ mode: 'composite' });
  const before = h.globe.layers[0];
  h.advance(24 * 3_600_000);
  await h.layer.update();
  assert.equal(h.globe.layers[0], before);
});

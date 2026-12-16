import test from 'node:test';
import assert from 'node:assert/strict';
import { PbfWriter } from 'pbf';
import { createAlprTileSource, alprDetailZoom } from './source.js';
import { decodeAlprCoverageTile } from './tileRecords.js';
import { ALPR_CITY_FLY_HEIGHT_M, ALPR_CITY_PREFIX } from './policy.js';
import { indexCities } from '../../data/wikidataCities.js';
import { citiesFromCellsInSlices } from '../streetLevel/cityMarkers.js';
import { cityMarkerScene } from '../../testSupport/cityMarkerScene.mjs';
import { until } from '../../testSupport/until.mjs';

/** The z0 heat tile has one untagged point feature per camera. */
function heatTile(positions) {
  const tile = new PbfWriter();
  tile.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, 'cameras');
    layer.writeVarintField(5, 4096);
    for (const [lon, lat] of positions) {
      const rad = (lat * Math.PI) / 180;
      const x = Math.round(((lon + 180) / 360) * 4096);
      const y = Math.round(
        ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
          4096,
      );
      layer.writeMessage(2, (_, feature) => {
        feature.writeVarintField(3, 1);
        feature.writePackedVarint(4, [9, x * 2, y * 2]);
      });
    }
  });
  return tile.finish();
}
/** A detail tile: one `cameras` point at the tile's centre with string tags. */
function cameraTile(properties) {
  const tile = new PbfWriter();
  tile.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, 'cameras');
    layer.writeVarintField(5, 4096);
    const keys = Object.keys(properties);
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(
        2,
        keys.flatMap((_, i) => [i, i]),
      );
      feature.writeVarintField(3, 1); // Point
      feature.writePackedVarint(4, [9, 4096, 4096]); // MoveTo(2048, 2048)
    });
    for (const key of keys) layer.writeStringField(3, key);
    for (const key of keys)
      layer.writeMessage(4, (_, value) =>
        value.writeStringField(1, String(properties[key])),
      );
  });
  return tile.finish();
}
const HEAT = heatTile([
  ...Array(3).fill([-97.74, 30.27]),
  ...Array(2).fill([-87.63, 41.88]),
]);

test('a z0 heat tile becomes camera counts per cell, every camera counted', async () => {
  const cells = decodeAlprCoverageTile(HEAT, 0, 0, 0);
  const rows = [
    ['Austin', 30.27, -97.74, 960_000, 'US', 'Q16559'],
    ['Chicago', 41.88, -87.63, 2_700_000, 'US', 'Q1297'],
  ];
  assert.deepEqual(
    cells.map((cell) => cell[2]),
    [3, 2],
  );
  for (const [i, [lon, lat]] of cells.entries()) {
    assert.ok(Math.abs(lat - rows[i][1]) < 0.1);
    assert.ok(Math.abs(lon - rows[i][2]) < 0.1);
  }
  assert.deepEqual(
    (await citiesFromCellsInSlices(cells, indexCities(rows))).map((city) => [
      city.name,
      city.count,
    ]),
    [
      ['Austin', 3],
      ['Chicago', 2],
    ],
  );
});

test('coverage reads one z0 tile per country, cached', async () => {
  const urls = [];
  const source = createAlprTileSource({
    tileFetchImpl: async (url) => {
      urls.push(url);
      return url.endsWith('.json')
        ? Response.json({
            tiles: [
              `https://tiles.dontgetflocked.com/cameras-${url.includes('-ca-') ? 'ca' : 'us'}-hourly/{z}/{x}/{y}.mvt`,
            ],
            bounds: [-160, 17, -64, 59],
          })
        : new Response(HEAT);
    },
  });
  const { cells, partial } = await source.coverage();
  assert.equal(partial, false);
  const tiles = urls.filter((url) => url.endsWith('.mvt'));
  assert.deepEqual(
    tiles.map((url) => url.replace(/.*hourly/, '')),
    ['/0/0/0.mvt', '/0/0/0.mvt'],
  );
  assert.equal(
    cells.reduce((sum, [, , count]) => sum + count, 0),
    2 * 5,
  );
  const before = urls.length;
  await source.coverage();
  assert.equal(urls.length, before);
  source.destroy();
});

test('partial and failed overviews carry the longest bounded extract retry time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  let bothBusy = false;
  const source = createAlprTileSource({
    tileFetchImpl: async (url) => {
      if (url.includes('-ca-'))
        return new Response(null, {
          status: 503,
          headers: {
            'Retry-After': new Date(Date.now() + 600_000).toUTCString(),
          },
        });
      if (url.endsWith('.json'))
        return Response.json({
          tiles: ['https://tiles.dontgetflocked.com/test/{z}/{x}/{y}'],
        });
      return bothBusy
        ? new Response(null, {
            status: 429,
            headers: { 'Retry-After': '9999999' },
          })
        : new Response(heatTile([[0, 0]]));
    },
  });
  t.after(() => source.destroy());
  const partial = await source.coverage();
  assert.equal(partial.cells.length, 1);
  assert.equal(partial.partial, true);
  assert.equal(partial.retryAfterSec, 600);
  bothBusy = true;
  t.mock.timers.tick(3_600_001);
  await assert.rejects(source.coverage(), { status: 429, retryAfterSec: 900 });
});

for (const refused of ['metadata', 'tile']) {
  test(`a ${refused} refusal holds only that country's uncached overview and detail requests`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
    const austin = { west: -97.75, east: -97.74, south: 30.265, north: 30.275 };
    const dallas = {
      west: -96.805,
      east: -96.795,
      south: 32.775,
      north: 32.785,
    };
    const asked = [];
    let busy = false;
    const source = createAlprTileSource({
      tileFetchImpl: async (url) => {
        asked.push(url);
        const country = url.includes('-us-') ? 'us' : 'ca';
        const metadata = url.endsWith('.json');
        if (busy && country === 'us' && (!metadata || refused === 'metadata'))
          return new Response(null, {
            status: 429,
            headers: { 'Retry-After': '600' },
          });
        return metadata
          ? Response.json({
              bounds: [-160, 17, -64, 59],
              tiles: [
                `https://tiles.dontgetflocked.com/cameras-${country}-hourly/{z}/{x}/{y}.mvt`,
              ],
            })
          : url.includes('/0/0/0.mvt')
            ? new Response(HEAT)
            : new Response(cameraTile({ osmType: 'node', osmId: '42' }));
      },
    });
    t.after(() => source.destroy());
    const ids = async () =>
      (await source.fetch(austin)).records.map((record) => record.id);
    const before = refused === 'tile' ? await ids() : [];
    if (refused === 'tile') assert.ok(before.length > 0, 'a camera loaded');
    busy = true;
    const partial = await source.coverage();
    assert.equal(partial.partial, true);
    assert.equal(partial.cells.length, 2, 'the healthy country still loads');
    assert.equal(partial.retryAfterSec, 600);
    const calls = asked.length;
    t.mock.timers.tick(6000);
    if (refused === 'tile') assert.deepEqual(await ids(), before);
    await assert.rejects(source.fetch(dallas), {
      status: 429,
      retryAfterSec: 594,
    });
    assert.equal((await source.coverage()).retryAfterSec, 594);
    assert.equal(
      asked.length,
      calls,
      'warm tiles are reused and cold ones wait locally',
    );
    busy = false;
    t.mock.timers.tick(594000);
    assert.equal((await source.coverage()).partial, false);
    assert.ok(asked.length > calls);
  });
}

test('the fly height gives a view the camera tiles load for', () => {
  // viewportBox: radius twice the range, straight down.
  for (const lat of [25, 40, 60]) {
    const latSpan = (2 * ALPR_CITY_FLY_HEIGHT_M) / 111000;
    const lonSpan = latSpan / Math.cos((lat * Math.PI) / 180);
    assert.ok(2 * Math.max(latSpan, lonSpan) <= 3);
    const box = {
      south: lat - latSpan,
      north: lat + latSpan,
      west: -100 - lonSpan,
      east: -100 + lonSpan,
    };
    assert.notEqual(alprDetailZoom(box), null);
  }
});

test('city icons show while zoomed out; a pick flies straight down', async (t) => {
  const rows = [['Austin', 30.27, -97.74, 960_000, 'US', 'Q16559']];
  let zoomedOut = true;
  const scene = cityMarkerScene(t, {
    rows,
    height: 2_000_000,
    own: {
      prefix: ALPR_CITY_PREFIX,
      setPrefix: 'alpr-cameras:',
      icon: 'camera.png',
      iconSize: 28,
      flyHeight: ALPR_CITY_FLY_HEIGHT_M,
      countField: 'cameras',
      shown: () => zoomedOut,
      load: async (cityPack) => ({
        cities: await citiesFromCellsInSlices(
          [[-97.75, 30.3, 42]],
          cityPack.cells,
        ),
        partial: false,
      }),
    },
  });
  const { markers } = scene;
  // The coverage read ends with state.notify.
  let reads = 0;
  scene.state.notify = () => {
    reads += 1;
  };
  await until(() => reads === 1);
  const icons = scene.points();
  assert.equal(icons.show, true);
  assert.deepEqual(
    icons.items.map((item) => [item.id, item.image]),
    [[`${ALPR_CITY_PREFIX}Q16559`, 'camera.png']],
  );
  assert.deepEqual(markers.cities(), [
    {
      id: `${ALPR_CITY_PREFIX}Q16559`,
      name: 'Austin',
      lat: 30.27,
      lon: -97.74,
      cameras: 42,
    },
  ]);
  assert.equal(markers.handlePick('alpr:123'), false);
  assert.equal(markers.handlePick(`${ALPR_CITY_PREFIX}Q16559`), true);
  assert.equal(scene.flights.at(-1).height, ALPR_CITY_FLY_HEIGHT_M);
  assert.equal(scene.flightOptions.at(-1).orientation.pitch, -Math.PI / 2);
  // Once the cameras load the dots go.
  zoomedOut = false;
  markers.update();
  assert.equal(icons.show, false);
  assert.equal(markers.shownCount(), null);
});

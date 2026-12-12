import test from 'node:test';
import assert from 'node:assert/strict';

import { tileToBBox } from '../../data/tomtomTiles.js';
import { crc32 } from 'node:zlib';

import {
  clearNoData,
  exportGeometry,
  footerLayout,
  overviewFor,
  pngWithText,
  previewPlacements,
  presenceByHalf,
  renderBox,
  renderTile,
  ringsOf,
} from './cogTiles.js';
import { boxFromPin, boxSideKm } from './model.js';
import { lonLatToUtm, utmFromEpsg } from './utm.js';
import { tileAt, utmScene, utmToLonLat } from './testDoubles.mjs';
import { parseStacItem } from './stac.js';

const SIZE = 256;
const DEG = Math.PI / 180;

/**
 * Synthetic scene: one level of plain band arrays covering `width` x `height`
 * pixels from a UTM top-left `origin`; `colour(lon, lat, col, row)` gives the
 * [r, g, b] of each pixel. The footprint is the raster outline unless given
 * (give split rings for a scene across 180°, as Earth Search does).
 */
function makeScene({
  epsg,
  origin,
  pixelSize,
  width,
  height,
  colour,
  footprints,
}) {
  const utm = utmFromEpsg(epsg);
  const bands = [0, 1, 2].map(() => new Uint8Array(width * height));
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const [lon, lat] = utmToLonLat(
        origin[0] + (col + 0.5) * pixelSize,
        origin[1] - (row + 0.5) * pixelSize,
        utm,
      );
      const rgb = colour(lon, lat, col, row);
      for (let b = 0; b < 3; b++) bands[b][row * width + col] = rgb[b];
    }
  const corners = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ].map(([col, row]) =>
    utmToLonLat(origin[0] + col * pixelSize, origin[1] - row * pixelSize, utm),
  );
  return {
    epsg,
    footprints: footprints ?? [corners],
    levels: [{ pixelSize, width, height, origin }],
    image: { bands },
  };
}

/** A scene centred on a lon/lat, `half` metres to each side. */
function sceneAround(lon, lat, epsg, { half, pixelSize, colour, footprints }) {
  const { origin } = utmScene({ lon, lat, epsg, sizeM: half * 2 });
  const width = Math.round((2 * half) / pixelSize);
  return makeScene({
    epsg,
    origin,
    pixelSize,
    width,
    height: width,
    colour,
    footprints,
  });
}

/** Fake reader: slices the window out of the scene's plain arrays. */
function fakeReader() {
  const calls = [];
  const readWindow = async (scene, { overview, window, width, height }) => {
    calls.push({ scene, overview, window, width, height });
    const level = scene.levels[overview];
    const [x0, y0, x1, y1] = window;
    assert.equal(width, x1 - x0);
    assert.equal(height, y1 - y0);
    assert.ok(x0 >= 0 && y0 >= 0 && x1 <= level.width && y1 <= level.height);
    const bands = scene.image.bands.map((band) => {
      const out = new Uint8Array(width * height);
      for (let row = 0; row < height; row++)
        out.set(
          band.subarray(
            (y0 + row) * level.width + x0,
            (y0 + row) * level.width + x1,
          ),
          row * width,
        );
      return out;
    });
    return { bands, width, height };
  };
  return { calls, readWindow };
}

const pixel = (rgba, col, row) => {
  const o = (row * SIZE + col) * 4;
  return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];
};

test('tileBounds gives Web Mercator XYZ bounds with y=0 at the north', () => {
  const world = tileToBBox(0, 0, 0);
  assert.equal(world.west, -180);
  assert.equal(world.east, 180);
  assert.ok(Math.abs(world.north - 85.0511287798) < 1e-9);
  assert.ok(Math.abs(world.south + 85.0511287798) < 1e-9);
  const se = tileToBBox(2, 3, 2);
  assert.equal(se.west, 90);
  assert.equal(se.east, 180);
  assert.equal(se.north, 0);
  assert.ok(se.south < -66 && se.south > -67);
});

// Qatar, UTM zone 39 N.
const LON = 51.5;
const LAT = 25.3;

test('a tile inside one scene samples it', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  assert.equal(scene.levels[0].width, 100);
  const { calls, readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    openScene: (s) => s,
    tile: tileAt(LON, LAT, 14),
    scenes: [scene],
    readWindow,
  });
  assert.equal(drawn, true);
  assert.equal(rgba.length, SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++)
    assert.deepEqual(
      [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]],
      [10, 20, 30, 255],
    );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].overview, 0);
});

test('a read that brings its own painter is painted with it', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    openScene: (s) => s,
    tile: tileAt(LON, LAT, 14),
    scenes: [scene],
    readWindow: async (s, options) => ({
      ...(await readWindow(s, options)),
      paint(bands, k, out, o) {
        out.set([bands[0][k] * 2, bands[1][k] * 2, bands[2][k] * 2, 255], o);
        return true;
      },
    }),
  });
  assert.equal(drawn, true);
  assert.deepEqual(pixel(rgba, 128, 128), [20, 40, 60, 255]);
});

test('nodata of the newer scene shows the older one', async () => {
  const tile = tileAt(LON, LAT, 14);
  const b = tileToBBox(tile.z, tile.x, tile.y);
  const centreLon = (b.west + b.east) / 2;
  const centreLat = (b.north + b.south) / 2;
  const newer = sceneAround(centreLon, centreLat, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: (lon, lat, col) => (col < 50 ? [10, 20, 30] : [0, 0, 0]),
  });
  const older = sceneAround(centreLon, centreLat, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [200, 0, 0],
  });
  const { calls, readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    openScene: (s) => s,
    tile,
    scenes: [newer, older],
    readWindow,
  });
  assert.equal(drawn, true);
  let fromNewer = 0;
  let fromOlder = 0;
  for (let row = 0; row < SIZE; row++)
    for (let col = 0; col < SIZE; col++) {
      const p = pixel(rgba, col, row);
      if (p.join() === '10,20,30,255') fromNewer++;
      else if (p.join() === '200,0,0,255') fromOlder++;
      else assert.fail(`pixel ${col},${row} is ${p}`);
    }
  assert.equal(fromNewer + fromOlder, SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    assert.deepEqual(pixel(rgba, 0, row), [10, 20, 30, 255]);
    assert.deepEqual(pixel(rgba, SIZE - 1, row), [200, 0, 0, 255]);
  }
  // The older scene is read only for what the newer one left empty.
  assert.equal(calls.length, 2);
  assert.ok(calls[1].width < 60, `older window ${calls[1].width} px wide`);
});

// Fiji: tile x=255 at z 8 ends at 180°.
const FIJI_TILE = tileAt(179, -17.6, 8);

test('an antimeridian scene is picked on both sides of 180°', async () => {
  const tile = { x: 0, y: FIJI_TILE.y, z: 8 };
  const b = tileToBBox(tile.z, tile.x, tile.y);
  assert.equal(b.west, -180);
  const centreLat = (b.north + b.south) / 2;
  const ringLat = [b.south - 1, b.north + 1];
  const westRing = [
    [178, ringLat[0]],
    [180, ringLat[0]],
    [180, ringLat[1]],
    [178, ringLat[1]],
  ];
  const eastRing = [
    [-180, ringLat[0]],
    [-179, ringLat[0]],
    [-179, ringLat[1]],
    [-180, ringLat[1]],
  ];
  const scene = (footprints) =>
    sceneAround(179.5, centreLat, 32760, {
      half: 110000,
      pixelSize: 500,
      colour: () => [50, 60, 70],
      footprints,
    });
  const { readWindow } = fakeReader();
  const both = await renderTile({
    openScene: (s) => s,
    tile,
    scenes: [scene([westRing, eastRing])],
    readWindow,
  });
  assert.equal(both.drawn, true);
  assert.deepEqual(pixel(both.rgba, 5, 128), [50, 60, 70, 255]);
  // East of the scene nothing is drawn.
  assert.equal(pixel(both.rgba, 250, 128)[3], 0);

  const westOnly = await renderTile({
    openScene: (s) => s,
    tile,
    scenes: [scene([westRing])],
    readWindow,
  });
  assert.equal(westOnly.drawn, false);
});

test('a tile outside every footprint is not drawn', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { calls, readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    openScene: (s) => s,
    tile: tileAt(LON + 0.5, LAT, 14),
    scenes: [scene],
    readWindow,
  });
  assert.equal(drawn, false);
  assert.equal(calls.length, 0);
  assert.ok(rgba.every((v) => v === 0));
});

test('a scene outside UTM is skipped', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { calls, readWindow } = fakeReader();
  const { drawn } = await renderTile({
    openScene: (s) => s,
    tile: tileAt(LON, LAT, 14),
    scenes: [{ ...scene, epsg: 3857 }],
    readWindow,
  });
  assert.equal(drawn, false);
  assert.equal(calls.length, 0);
});

test('an export canvas, footer included, stays within 16,777,216 pixels', () => {
  for (const km of [100, 200]) {
    const g = exportGeometry(boxFromPin(LON, LAT, km));
    assert.ok(g.canvasWidth * g.canvasHeight <= 16777216);
    assert.ok(g.width <= 4096);
    assert.ok(g.metresPerPixel > (km * 1000) / 4096);
  }
});
test('a narrow export gets a canvas wide enough for its credit', () => {
  for (const width of [5, 10, 100]) {
    const g = exportGeometry({
      west: 0,
      east: (width * 10) / 111320,
      south: 0,
      north: 0.001,
    });
    assert.equal(g.width, width);
    assert.ok(g.canvasWidth >= 480 && g.footer.maxWidth >= 440);
    assert.equal(g.left, Math.floor((g.canvasWidth - width) / 2));
  }
});

test('the overview matches the zoom', async () => {
  // Equator, UTM zone 31 N (central meridian 3°), 20 km square.
  const [cx, cy] = lonLatToUtm(3.01, 0.02, { zone: 31, south: false });
  const origin = [cx - 10000, cy + 10000];
  const levels = [10, 20, 40, 80].map((pixelSize) => ({
    pixelSize,
    width: 20000 / pixelSize,
    height: 20000 / pixelSize,
    origin,
  }));
  const ring = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([c, r]) =>
    utmToLonLat(origin[0] + c * 20000, origin[1] - r * 20000, {
      zone: 31,
      south: false,
    }),
  );
  const scene = { epsg: 32631, footprints: [ring], levels, image: null };
  const calls = [];
  const readWindow = async (s, { overview, width, height }) => {
    calls.push({ overview, width, height });
    const band = new Uint8Array(width * height).fill(90);
    return { bands: [band, band, band], width, height };
  };
  // z 12 at the equator is 38.2 m a pixel: the 40 m level is nearest.
  const cases = [
    { z: 12, overview: 2 },
    { z: 16, overview: 0 },
    { z: 8, overview: 3 },
  ];
  for (const { z, overview } of cases) {
    calls.length = 0;
    const { drawn } = await renderTile({
      openScene: (s) => s,
      tile: tileAt(3.01, 0.02, z),
      scenes: [scene],
      readWindow,
    });
    assert.equal(drawn, true, `z ${z}`);
    assert.equal(calls.length, 1, `z ${z}`);
    assert.equal(calls[0].overview, overview, `z ${z}`);
  }
  // The z 16 tile (~611 m) reads only its own corner of the 10 m level.
  calls.length = 0;
  await renderTile({
    openScene: (s) => s,
    tile: tileAt(3.01, 0.02, 16),
    scenes: [scene],
    readWindow,
  });
  assert.ok(calls[0].width <= 64 && calls[0].height <= 64, calls[0].width);
});

test('a tile reads the overview nearest its ground pixel, at most √2 coarser', () => {
  // Sentinel-2 TCI levels: 10980, 5490, 2745 and 1373 px over 109.8 km.
  const levels = [10, 20, 40, 79.97].map((pixelSize) => ({ pixelSize }));
  for (const [groundPixel, level] of [
    [4.8, 0],
    [14.1, 0],
    [14.2, 1],
    [17.3, 1], // a z 13 tile at 25° N
    [28.2, 1],
    [28.3, 2],
    [56.5, 2],
    [56.6, 3],
    [611, 3],
  ])
    assert.equal(overviewFor(levels, groundPixel), level, `${groundPixel} m`);
  // With no slack, the coarsest level no larger than the ground pixel.
  assert.equal(overviewFor(levels, 17.3, 1), 0);
  assert.equal(overviewFor(levels, 39.9, 1), 1);
  assert.equal(overviewFor(levels, 3), 0, 'never finer than the finest');
});

test('the scenes a tile needs are opened and read at once, newest painted on top', async () => {
  const tile = tileAt(LON, LAT, 14);
  const b = tileToBBox(tile.z, tile.x, tile.y);
  const widthM =
    (b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * DEG);
  // The newer scene covers the west 60% of the tile, the older the east 60%.
  const centreLat = (b.north + b.south) / 2;
  const newer = sceneAround(b.west, centreLat, 32639, {
    half: 0.6 * widthM,
    pixelSize: 25,
    colour: () => [10, 20, 30],
  });
  const older = sceneAround(b.east, centreLat, 32639, {
    half: 0.6 * widthM,
    pixelSize: 25,
    colour: () => [200, 0, 0],
  });
  const events = [];
  let reading = 0;
  let peakReads = 0;
  const { readWindow: read } = fakeReader();
  const readWindow = async (scene, options) => {
    const name = scene === newer ? 'newer' : 'older';
    events.push(`read ${name}`);
    peakReads = Math.max(peakReads, ++reading);
    // The older scene answers first.
    await new Promise((r) => setTimeout(r, scene === newer ? 20 : 1));
    reading--;
    events.push(`done ${name}`);
    return read(scene, options);
  };
  const { rgba, drawn } = await renderTile({
    openScene: async (s) => {
      events.push(`open ${s === newer ? 'newer' : 'older'}`);
      return s;
    },
    tile,
    scenes: [newer, older],
    readWindow,
  });
  assert.equal(drawn, true);
  assert.deepEqual(events.slice(0, 4), [
    'open newer',
    'open older',
    'read newer',
    'read older',
  ]);
  assert.equal(peakReads, 2);
  assert.deepEqual(pixel(rgba, 5, 128), [10, 20, 30, 255]);
  assert.deepEqual(pixel(rgba, 128, 128), [10, 20, 30, 255], 'overlap');
  assert.deepEqual(pixel(rgba, 250, 128), [200, 0, 0, 255]);
});

test('a scene under a newer footprint is not opened while the newer one paints', async () => {
  const newer = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const older = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [200, 0, 0],
  });
  const opened = [];
  const { calls, readWindow } = fakeReader();
  const { rgba } = await renderTile({
    openScene: (s) => {
      opened.push(s === newer ? 'newer' : 'older');
      return s;
    },
    tile: tileAt(LON, LAT, 14),
    scenes: [newer, older],
    readWindow,
  });
  assert.deepEqual(opened, ['newer']);
  assert.equal(calls.length, 1);
  assert.deepEqual(pixel(rgba, 100, 100), [10, 20, 30, 255]);
});

test('an aborted signal stops the render', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const controller = new AbortController();
  controller.abort();
  const { calls, readWindow } = fakeReader();
  await assert.rejects(
    renderTile({
      openScene: (s) => s,
      tile: tileAt(LON, LAT, 14),
      scenes: [scene],
      readWindow,
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  assert.equal(calls.length, 0);
});

test('a read of the wrong size skips that scene', async () => {
  const newer = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const older = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [200, 0, 0],
  });
  const { calls, readWindow: read } = fakeReader();
  // The newer scene's read comes back one pixel narrow.
  const readWindow = async (scene, options) => {
    const result = await read(scene, options);
    return scene === newer ? { ...result, width: result.width - 1 } : result;
  };
  const { rgba, drawn } = await renderTile({
    openScene: (s) => s,
    tile: tileAt(LON, LAT, 14),
    scenes: [newer, older],
    readWindow,
  });
  assert.equal(drawn, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(pixel(rgba, 100, 100), [200, 0, 0, 255]);
});

for (const [name, epsg, box, lon, lat] of [
  [
    'a preview pixel lands where its ground point is in the box',
    32633,
    { west: 12.2, south: 52.6, east: 12.6, north: 52.85 },
    12.4,
    52.7,
  ],
  [
    'a preview across the dateline is placed in the unwrapped box',
    32701,
    { west: 179.8, south: -18, east: -179.6, north: -17.7 },
    180.1,
    -17.85,
  ],
])
  test(name, () => {
    const grid = {
      transform: [10, 0, 300000, 0, -10, 5900040],
      shape: [10980, 10980],
    };
    const [placement] = previewPlacements(
      box,
      [{ grid, epsg, assets: { thumbnail: 'preview.jpg' } }],
      256,
    );
    const [x, y] = lonLatToUtm(lon, lat, utmFromEpsg(epsg));
    const u = (x - 300000) / 109800,
      v = (5900040 - y) / 109800;
    const east = box.east + (box.east < box.west ? 360 : 0);
    const ex = (256 * (lon - box.west)) / (east - box.west);
    const ey = (256 * (box.north - lat)) / (box.north - box.south);
    const {
      transform: [a, b, c, d, e, f],
    } = placement.pieces.find(
      ({ rect: [x0, y0, x1, y1] }) =>
        ex >= x0 && ex <= x1 && ey >= y0 && ey <= y1,
    );
    assert.ok(Math.abs(a * u + c * v + e - ex) <= 1);
    assert.ok(Math.abs(b * u + d * v + f - ey) <= 1);
  });

test('presence follows the footprints on each half of the box', () => {
  const ring = [
    [10, 20],
    [11, 20],
    [11, 22],
    [10, 22],
    [10, 20],
  ];
  const west = { west: 10, south: 20, east: 11.5, north: 22 };
  const east = { west: 11.5, south: 20, east: 12, north: 22 };
  assert.deepEqual(presenceByHalf([{ footprints: [ring] }], [west, east]), {
    presentBoxes: [west],
    emptyBoxes: [east],
  });
  assert.deepEqual(presenceByHalf([{ footprints: [ring] }], [east]), {
    presentBoxes: [],
    emptyBoxes: [east],
  });
});

test('near-black preview pixels become transparent, others are kept', () => {
  const rgba = new Uint8ClampedArray([
    0, 0, 0, 255, 4, 4, 4, 255, 5, 4, 4, 255, 200, 10, 0, 255,
  ]);
  clearNoData(rgba);
  assert.deepEqual(
    [...rgba],
    [0, 0, 0, 0, 4, 4, 4, 0, 5, 4, 4, 255, 200, 10, 0, 255],
  );
});

test('an export keeps native 10 m up to 4096 px a side', () => {
  const box = boxFromPin(LON, LAT, 20);
  const { width, height } = boxSideKm(box);
  const g = exportGeometry(box);
  assert.equal(g.width, Math.round(width * 100));
  assert.equal(g.height, Math.round(height * 100));
  assert.equal(
    g.metresPerPixel,
    Math.max((width * 1000) / g.width, (height * 1000) / g.height),
  );
});

test('a larger rectangular box fits 4096 px on its longer side', () => {
  const g = exportGeometry({ west: 51, south: 25, east: 52.5, north: 25.8 });
  assert.equal(g.width, 4096);
  assert.ok(g.canvasWidth * g.canvasHeight <= 16777216);
});

test('an export of a box with no area or bad edges has no geometry', () => {
  assert.equal(exportGeometry(null), null);
  assert.equal(exportGeometry({ west: 1, south: 2, east: 1, north: 3 }), null);
  assert.equal(
    exportGeometry({ west: 'x', south: 2, east: 1, north: 3 }),
    null,
  );
});

test('the footer holds two lines below the image, inside the image width', () => {
  for (const width of [200, 2000, 4096]) {
    const layout = footerLayout(width, 900);
    assert.equal(layout.top, 900);
    assert.ok(layout.height > 0);
    assert.ok(layout.fontPx >= 12 && layout.fontPx <= 40, `${layout.fontPx}`);
    assert.equal(layout.lines.length, 2);
    assert.equal(layout.maxWidth, width - 2 * layout.lines[0].x);
    const [first, second] = layout.lines;
    assert.ok(first.y >= layout.top, 'the first line starts in the footer');
    assert.ok(second.y >= first.y + layout.fontPx, 'the lines do not overlap');
    assert.ok(
      second.y + layout.fontPx <= layout.top + layout.height,
      'the second line ends in the footer',
    );
  }
  // The text grows with the image but stays readable at both ends.
  assert.equal(footerLayout(200, 0).fontPx, 12);
  assert.equal(footerLayout(4096, 0).fontPx, 40);
});

/** One PNG chunk: length, type, data and CRC. */
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const TINY_PNG = Buffer.concat([
  PNG_SIGNATURE,
  chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
  chunk('IDAT', Buffer.from([1, 2, 3])),
  chunk('IEND', Buffer.alloc(0)),
]);

/** The chunks of a PNG as `{ type, data, crcOk }`. */
function chunksOf(bytes) {
  const buffer = Buffer.from(bytes);
  assert.deepEqual(buffer.subarray(0, 8), PNG_SIGNATURE);
  const out = [];
  for (let at = 8; at < buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    const crc = buffer.readUInt32BE(at + 8 + length);
    out.push({
      type,
      data,
      crcOk: crc === crc32(buffer.subarray(at + 4, at + 8 + length)),
    });
    at += length + 12;
  }
  return out;
}

test('the PNG gets a Copyright tEXt chunk right after its header', () => {
  const credit =
    'Contains modified Copernicus Sentinel data 2026 · Earth Search';
  const out = pngWithText(TINY_PNG, 'Copyright', credit);
  assert.ok(out instanceof Uint8Array);
  const chunks = chunksOf(out);
  assert.deepEqual(
    chunks.map((c) => c.type),
    ['IHDR', 'tEXt', 'IDAT', 'IEND'],
  );
  assert.ok(chunks.every((c) => c.crcOk));
  assert.deepEqual(
    chunks[1].data,
    Buffer.concat([
      Buffer.from('Copyright\0', 'latin1'),
      Buffer.from(credit, 'latin1'),
    ]),
  );
  // The other chunks are untouched.
  assert.deepEqual(chunks[2].data, Buffer.from([1, 2, 3]));
});

/** A plate carrée box around a lon/lat, `halfKm` to each side. */
function boxAround(lon, lat, halfKm) {
  const dLat = halfKm / 111.32;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return {
    west: lon - dLon,
    south: lat - dLat,
    east: lon + dLon,
    north: lat + dLat,
  };
}

test('renderBox draws a plate carrée box in row bands', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { readWindow } = fakeReader();
  const bands = [];
  const { drawn } = await renderBox({
    openScene: (s) => s,
    box: boxAround(LON, LAT, 2),
    width: 80,
    height: 80,
    metresPerPixel: 50,
    scenes: [scene],
    readWindow,
    bandRows: 16,
    onBand: (rgba, top, rows) => bands.push({ rgba: rgba.slice(), top, rows }),
  });
  assert.equal(drawn, true);
  assert.deepEqual(
    bands.map(({ top, rows }) => [top, rows]),
    [
      [0, 16],
      [16, 16],
      [32, 16],
      [48, 16],
      [64, 16],
    ],
  );
  for (const { rgba, rows } of bands) {
    assert.equal(rgba.length, 80 * rows * 4);
    for (let i = 0; i < rgba.length; i += 4)
      assert.deepEqual([...rgba.subarray(i, i + 4)], [10, 20, 30, 255]);
  }
});

test('renderBox leaves no-data transparent and ends with a short band', async () => {
  // The scene covers the box's western part only.
  const scene = sceneAround(LON - 0.025, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { readWindow } = fakeReader();
  const bands = [];
  await renderBox({
    openScene: (s) => s,
    box: boxAround(LON, LAT, 2),
    width: 80,
    height: 70,
    metresPerPixel: 50,
    scenes: [scene],
    readWindow,
    bandRows: 32,
    onBand: (rgba, top, rows) => bands.push({ rgba: rgba.slice(), top, rows }),
  });
  assert.deepEqual(
    bands.map(({ top, rows }) => [top, rows]),
    [
      [0, 32],
      [32, 32],
      [64, 6],
    ],
  );
  const at = (band, col, row) => {
    const o = (row * 80 + col) * 4;
    return [...band.rgba.subarray(o, o + 4)];
  };
  assert.deepEqual(at(bands[0], 0, 10), [10, 20, 30, 255]);
  assert.deepEqual(at(bands[0], 79, 10), [0, 0, 0, 0]);
});

test('renderBox reads the overview that matches its metres per pixel', async () => {
  const [cx, cy] = lonLatToUtm(3.01, 0.02, { zone: 31, south: false });
  const origin = [cx - 10000, cy + 10000];
  const levels = [10, 20, 40, 80].map((pixelSize) => ({
    pixelSize,
    width: 20000 / pixelSize,
    height: 20000 / pixelSize,
    origin,
  }));
  const ring = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([c, r]) =>
    utmToLonLat(origin[0] + c * 20000, origin[1] - r * 20000, {
      zone: 31,
      south: false,
    }),
  );
  const scene = { epsg: 32631, footprints: [ring], levels, image: null };
  const overviews = [];
  const readWindow = async (s, { overview, width, height }) => {
    overviews.push(overview);
    const band = new Uint8Array(width * height).fill(90);
    return { bands: [band, band, band], width, height };
  };
  // An export keeps full detail: 30 m reads the 20 m level, not the 40 m
  // one a map tile would.
  for (const [metresPerPixel, overview] of [
    [10, 0],
    [30, 1],
    [48.8, 2],
  ]) {
    overviews.length = 0;
    const { drawn } = await renderBox({
      openScene: (s) => s,
      box: boxAround(3.01, 0.02, 2),
      width: 40,
      height: 40,
      metresPerPixel,
      scenes: [scene],
      readWindow,
      onBand: () => {},
    });
    assert.equal(drawn, true);
    assert.deepEqual([...new Set(overviews)], [overview]);
  }
});

test("renderBox hands every band's windows to prefetch before its first read", async () => {
  const newer = sceneAround(LON - 0.01, LAT, 32639, {
    half: 2000,
    pixelSize: 10,
    colour: () => [10, 20, 30],
  });
  const older = sceneAround(LON + 0.01, LAT, 32639, {
    half: 2000,
    pixelSize: 10,
    colour: () => [200, 0, 0],
  });
  // A third scene, wholly under the newer one, is never needed.
  const hidden = sceneAround(LON - 0.01, LAT, 32639, {
    half: 1500,
    pixelSize: 10,
    colour: () => [0, 200, 0],
  });
  const { calls, readWindow: read } = fakeReader();
  const events = [];
  const readWindow = (scene, options) => {
    events.push('read');
    return read(scene, options);
  };
  const prefetches = [];
  const opened = new Set();
  const box = boxAround(LON, LAT, 2);
  await renderBox({
    openScene: (s) => {
      opened.add(s);
      return s;
    },
    box,
    width: 400,
    height: 400,
    metresPerPixel: 10,
    scenes: [newer, older, hidden],
    readWindow,
    bandRows: 100,
    prefetch: (requests) => {
      events.push('prefetch');
      prefetches.push(requests);
    },
    onBand: () => {},
  });
  assert.equal(events[0], 'prefetch');
  assert.equal(prefetches.length, 4, 'once ahead of each band');
  const [all] = prefetches;
  assert.ok(all.every(({ scene }) => scene !== hidden));
  assert.ok(!opened.has(hidden));
  // Later calls hand over what is still ahead, fewer each time.
  for (let k = 1; k < prefetches.length; k++) {
    assert.ok(prefetches[k].length < prefetches[k - 1].length);
    assert.deepEqual(prefetches[k], all.slice(-prefetches[k].length));
  }
  // Every window a band reads lies inside a window prefetched for it.
  for (const {
    scene,
    overview,
    window: [x0, y0, x1, y1],
  } of calls)
    assert.ok(
      all.some(
        (r) =>
          r.scene === scene &&
          r.overview === overview &&
          r.window[0] <= x0 &&
          r.window[1] <= y0 &&
          r.window[2] >= x1 &&
          r.window[3] >= y1,
      ),
      `read ${[x0, y0, x1, y1]} not prefetched`,
    );
  // And no prefetched window is far larger than the reads: at most the
  // stride's padding on each side.
  for (const r of all) {
    const reads = calls.filter((c) => c.scene === r.scene);
    const right = Math.max(...reads.map((c) => c.window[2]));
    const left = Math.min(...reads.map((c) => c.window[0]));
    assert.ok(left - r.window[0] <= 9 && r.window[2] - right <= 9);
  }
});

test('renderBox with nothing in the box draws nothing', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { calls, readWindow } = fakeReader();
  const { drawn } = await renderBox({
    openScene: (s) => s,
    box: boxAround(10, 50, 2),
    width: 40,
    height: 40,
    metresPerPixel: 100,
    scenes: [scene],
    readWindow,
    onBand: () => {},
  });
  assert.equal(drawn, false);
  assert.equal(calls.length, 0);
});

test('a ring across 180° is split into one ring on each side', () => {
  const ring = [
    [179, -17],
    [-179, -17],
    [-179, -18],
    [179, -18],
    [179, -17],
  ];
  const parts = ringsOf({ footprints: [ring] });
  assert.equal(parts.length, 2);
  const [west, east] = parts[0][0][0] > 0 ? parts : [parts[1], parts[0]];
  for (const [lon] of west) assert.ok(lon >= 179 && lon <= 180, `${lon}`);
  for (const [lon] of east) assert.ok(lon >= -180 && lon <= -179, `${lon}`);
  // Both halves keep the full latitude range and stay closed.
  for (const part of parts) {
    const lats = part.map(([, lat]) => lat);
    assert.equal(Math.min(...lats), -18);
    assert.equal(Math.max(...lats), -17);
    assert.deepEqual(part[0], part.at(-1));
  }
  assert.ok(west.some(([lon]) => lon === 180));
  assert.ok(east.some(([lon]) => lon === -180));
});

test('a ring that does not cross 180° is kept as it is', () => {
  const ring = [
    [1, 2],
    [3, 4],
    [5, 6],
  ];
  assert.deepEqual(ringsOf({ footprints: [ring] }), [ring]);
  // A long ring that does not jump is not split either.
  const wide = [
    [-170, 0],
    [0, 0],
    [170, 0],
    [170, 1],
    [0, 1],
    [-170, 1],
  ];
  assert.deepEqual(ringsOf({ footprints: [wide] }), [wide]);
});

test('a granule with a ring across 180° gets split footprints', async () => {
  const granule = {
    footprints: [
      [
        [179.5, -17],
        [-179.5, -17],
        [-179.5, -18],
        [179.5, -18],
      ],
    ],
  };
  assert.equal(ringsOf(granule).length, 2);
});

const item = (id, bbox, datetime) => ({
  id,
  bbox,
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[1]],
        [bbox[2], bbox[3]],
        [bbox[0], bbox[3]],
        [bbox[0], bbox[1]],
      ],
    ],
  },
  properties: { datetime, 'proj:epsg': 32633, 'eo:cloud_cover': 0 },
  assets: {
    visual: {
      href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/${id}/TCI.tif`,
      'proj:transform': [10, 0, 300000, 0, -10, 5900040],
      'proj:shape': [10980, 10980],
    },
    thumbnail: {
      href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/${id}/preview.jpg`,
    },
  },
});

test('a partial scene and a full scene of one tile place their previews alike', () => {
  const full = parseStacItem(
    item(
      'S2B_33UUU_20261201_0_L2A',
      [12.004777, 52.22622, 13.678529, 53.241954],
      '2026-12-01T10:17:00Z',
    ),
    'S2',
  );
  // 33 % no data: Earth Search's bbox is the data footprint's.
  const partial = parseStacItem(
    item(
      'S2B_33UUU_20261128_0_L2A',
      [12.364019, 52.233118, 13.678529, 53.241954],
      '2026-11-28T10:27:00Z',
    ),
    'S2',
  );
  const box = { west: 12.2, south: 52.6, east: 12.6, north: 52.85 };
  const [a] = previewPlacements(box, [full], 256);
  const [b] = previewPlacements(box, [partial], 256);
  assert.deepEqual(
    a.pieces.map((p) => p.rect),
    b.pieces.map((p) => p.rect),
  );
  for (const [i, piece] of a.pieces.entries())
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const point = ([a, b, c, d, e, f]) => [
        a * u + c * v + e,
        b * u + d * v + f,
      ];
      const [x, y] = point(piece.transform),
        [x2, y2] = point(b.pieces[i].transform);
      assert.ok(Math.hypot(x - x2, y - y2) <= 1);
    }
});

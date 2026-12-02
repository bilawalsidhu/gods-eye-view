import test from 'node:test';
import assert from 'node:assert/strict';

import { crc32 } from 'node:zlib';

import {
  EXPORT_MAX_SIDE,
  clearNoData,
  exportGeometry,
  footerLayout,
  pngWithText,
  previewPlacements,
  presenceByHalf,
  renderBox,
  renderTile,
  tileBounds,
} from './cogTiles.js';
import { boxFromPin, boxSideKm } from './model.js';
import { lonLatToUtm, utmFromEpsg, utmToLonLat } from './utm.js';

const SIZE = 256;

/** XYZ tile holding a lon/lat at zoom z. */
function tileAt(lon, lat, z) {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
    ),
    z,
  };
}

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
  const [cx, cy] = lonLatToUtm(lon, lat, utmFromEpsg(epsg));
  const width = Math.round((2 * half) / pixelSize);
  return makeScene({
    epsg,
    origin: [cx - half, cy + half],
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
  const world = tileBounds({ x: 0, y: 0, z: 0 });
  assert.equal(world.west, -180);
  assert.equal(world.east, 180);
  assert.ok(Math.abs(world.north - 85.0511287798) < 1e-9);
  assert.ok(Math.abs(world.south + 85.0511287798) < 1e-9);
  const se = tileBounds({ x: 3, y: 2, z: 2 });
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
    tile: tileAt(LON, LAT, 14),
    scenes: [scene],
    readWindow,
    render: 'tci',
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

test('nodata of the newer scene shows the older one', async () => {
  const tile = tileAt(LON, LAT, 14);
  const b = tileBounds(tile);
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
    tile,
    scenes: [newer, older],
    readWindow,
    render: 'tci',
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

test('dateline mosaic across zones 60 and 1', async () => {
  const b = tileBounds(FIJI_TILE);
  assert.equal(FIJI_TILE.x, 255);
  assert.equal(b.east, 180);
  const centreLat = (b.north + b.south) / 2;
  const ringLat = [b.south - 1, b.north + 1];
  const ring = (west, east) => [
    [west, ringLat[0]],
    [east, ringLat[0]],
    [east, ringLat[1]],
    [west, ringLat[1]],
  ];
  // Zone 60 scene, empty east of 179.3°; its footprint split at 180°.
  const west = sceneAround(179.2, centreLat, 32760, {
    half: 110000,
    pixelSize: 500,
    colour: (lon) => (lon < 179.3 && lon > 0 ? [0, 0, 255] : [0, 0, 0]),
    footprints: [ring(178.1, 180), ring(-180, -179.7)],
  });
  // Zone 1 scene reaching west across 180°.
  const east = sceneAround(179.2, centreLat, 32701, {
    half: 110000,
    pixelSize: 500,
    colour: () => [0, 255, 0],
    footprints: [ring(179.25, 180), ring(-180, -176)],
  });
  const { calls, readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    tile: FIJI_TILE,
    scenes: [west, east],
    readWindow,
    render: 'tci',
  });
  assert.equal(drawn, true);
  assert.equal(calls.length, 2);
  let blue = 0;
  let green = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const p = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]];
    if (p.join() === '0,0,255,255') blue++;
    else if (p.join() === '0,255,0,255') green++;
    else assert.fail(`pixel ${i % SIZE},${Math.floor(i / SIZE)} is ${p}`);
  }
  assert.ok(blue > SIZE * 100 && green > SIZE * 50, `${blue} / ${green}`);
  assert.deepEqual(pixel(rgba, 10, 128), [0, 0, 255, 255]);
  assert.deepEqual(pixel(rgba, 245, 128), [0, 255, 0, 255]);
});

test('an antimeridian scene is picked on both sides of 180°', async () => {
  const tile = { x: 0, y: FIJI_TILE.y, z: 8 };
  const b = tileBounds(tile);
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
    tile,
    scenes: [scene([westRing, eastRing])],
    readWindow,
    render: 'tci',
  });
  assert.equal(both.drawn, true);
  assert.deepEqual(pixel(both.rgba, 5, 128), [50, 60, 70, 255]);
  // East of the scene nothing is drawn.
  assert.equal(pixel(both.rgba, 250, 128)[3], 0);

  const westOnly = await renderTile({
    tile,
    scenes: [scene([westRing])],
    readWindow,
    render: 'tci',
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
    tile: tileAt(LON + 0.5, LAT, 14),
    scenes: [scene],
    readWindow,
    render: 'tci',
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
    tile: tileAt(LON, LAT, 14),
    scenes: [{ ...scene, epsg: 3857 }],
    readWindow,
    render: 'tci',
  });
  assert.equal(drawn, false);
  assert.equal(calls.length, 0);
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
  const cases = [
    { z: 12, overview: 1 },
    { z: 16, overview: 0 },
    { z: 8, overview: 3 },
  ];
  for (const { z, overview } of cases) {
    calls.length = 0;
    const { drawn } = await renderTile({
      tile: tileAt(3.01, 0.02, z),
      scenes: [scene],
      readWindow,
      render: 'tci',
    });
    assert.equal(drawn, true, `z ${z}`);
    assert.equal(calls.length, 1, `z ${z}`);
    assert.equal(calls[0].overview, overview, `z ${z}`);
  }
  // The z 16 tile (~611 m) reads only its own corner of the 10 m level.
  calls.length = 0;
  await renderTile({
    tile: tileAt(3.01, 0.02, 16),
    scenes: [scene],
    readWindow,
  });
  assert.ok(calls[0].width <= 64 && calls[0].height <= 64, calls[0].width);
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
      tile: tileAt(LON, LAT, 14),
      scenes: [scene],
      readWindow,
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  assert.equal(calls.length, 0);
});

test('a custom render function decides what is drawn', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { readWindow } = fakeReader();
  const { rgba, drawn } = await renderTile({
    tile: tileAt(LON, LAT, 14),
    scenes: [scene],
    readWindow,
    render: (bands, k, out, o) => {
      out[o] = bands[2][k];
      out[o + 3] = 128;
      return true;
    },
  });
  assert.equal(drawn, true);
  assert.deepEqual(pixel(rgba, 100, 100), [30, 0, 0, 128]);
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
    tile: tileAt(LON, LAT, 14),
    scenes: [newer, older],
    readWindow,
  });
  assert.equal(drawn, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(pixel(rgba, 100, 100), [200, 0, 0, 255]);
});

test('openScene opens a scene only when the tile still needs it', async () => {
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
  const far = sceneAround(10, 50, 32632, {
    half: 2500,
    pixelSize: 50,
    colour: () => [0, 200, 0],
  });
  const { readWindow } = fakeReader();
  // Listed scenes carry footprints only; openScene gives them their levels.
  const listed = [far, newer, older].map(({ epsg, footprints }) => ({
    epsg,
    footprints,
  }));
  const full = new Map(
    listed.map((entry, i) => [entry, [far, newer, older][i]]),
  );
  const opened = [];
  const { rgba, drawn } = await renderTile({
    tile: tileAt(LON, LAT, 14),
    scenes: listed,
    readWindow,
    openScene: async (entry) => {
      opened.push(full.get(entry));
      return full.get(entry);
    },
  });
  assert.equal(drawn, true);
  assert.deepEqual(pixel(rgba, 100, 100), [10, 20, 30, 255]);
  assert.deepEqual(opened, [newer], 'not the far scene, not the older one');
});

test('a scene openScene cannot open is skipped', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { calls, readWindow } = fakeReader();
  const { drawn } = await renderTile({
    tile: tileAt(LON, LAT, 14),
    scenes: [scene, scene],
    readWindow,
    openScene: async () => null,
  });
  assert.equal(drawn, false);
  assert.equal(calls.length, 0);
});

const PREVIEW_BOX = { west: 10, south: 20, east: 12, north: 22 };
const preview = (id, timeStart, bbox, extra = {}) => ({
  id,
  timeStart,
  bbox,
  assets: { thumbnail: `https://example.test/${id}.jpg` },
  ...extra,
});

test('a preview is placed by its bbox in the box, newest on top', () => {
  const placed = previewPlacements(
    PREVIEW_BOX,
    [
      preview('new', '2026-12-01T10:00:00Z', [11, 20, 13, 21]),
      preview('old', '2026-12-01T09:00:00Z', [9, 21, 11, 23]),
      preview('none', '2026-12-01T08:00:00Z', null),
      {
        id: 'bare',
        timeStart: '2026-12-01T07:00:00Z',
        bbox: [10, 20, 12, 22],
        assets: {},
      },
    ],
    200,
  );
  assert.deepEqual(
    placed.map((p) => p.url),
    ['https://example.test/old.jpg', 'https://example.test/new.jpg'],
    'oldest first, so the newest is drawn last',
  );
  assert.deepEqual(
    placed.map(({ x, y, width, height }) => ({ x, y, width, height })),
    [
      { x: -100, y: -100, width: 200, height: 200 },
      { x: 100, y: 100, width: 200, height: 100 },
    ],
  );
});

test('a preview across the dateline is placed in the unwrapped box', () => {
  const [placed] = previewPlacements(
    { west: 179, south: -18, east: -177, north: -17 },
    [preview('a', '2026-12-01T10:00:00Z', [-179, -18, -178, -17])],
    100,
  );
  assert.deepEqual(
    [placed.x, placed.y, placed.width, placed.height],
    [50, 0, 25, 100],
  );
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
  assert.deepEqual(presenceByHalf([{ footprint: ring }], [east]), {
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

// ---- export ------------------------------------------------------------

test('an export keeps native 10 m up to 4096 px a side', () => {
  assert.equal(EXPORT_MAX_SIDE, 4096);
  const box = boxFromPin(LON, LAT, 20);
  const { width, height } = boxSideKm(box);
  assert.deepEqual(exportGeometry(box), {
    width: Math.round(width * 100),
    height: Math.round(height * 100),
    metresPerPixel: 10,
  });
  // Just under 40.96 km is still 10 m: about 4090 px.
  const edge = exportGeometry(boxFromPin(LON, LAT, 40.9));
  assert.equal(edge.metresPerPixel, 10);
  assert.ok(Math.max(edge.width, edge.height) > 4080);
  assert.ok(Math.max(edge.width, edge.height) <= 4096);
});

test('a larger box is downsampled to 4096 px on its longer side', () => {
  const box = { west: 51, south: 25, east: 52.5, north: 25.8 };
  const { width, height } = boxSideKm(box);
  const geometry = exportGeometry(box);
  assert.equal(geometry.width, 4096);
  assert.equal(geometry.metresPerPixel, (width * 1000) / 4096);
  assert.equal(
    geometry.height,
    Math.round((height * 1000) / geometry.metresPerPixel),
  );
  const small = exportGeometry(box, { maxSide: 1000 });
  assert.equal(small.width, 1000);
  assert.equal(small.metresPerPixel, (width * 1000) / 1000);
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

test('text outside Latin-1 goes in an iTXt chunk as UTF-8', () => {
  const copy = new Uint8Array(TINY_PNG).buffer;
  const chunks = chunksOf(pngWithText(copy, 'Copyright', 'データ'));
  assert.equal(chunks[1].type, 'iTXt');
  assert.ok(chunks[1].crcOk);
  assert.deepEqual(
    chunks[1].data,
    Buffer.concat([
      Buffer.from('Copyright\0\0\0\0\0', 'latin1'),
      Buffer.from('データ', 'utf8'),
    ]),
  );
});

test('bytes that are not a PNG are refused', () => {
  assert.throws(
    () => pngWithText(new Uint8Array([1, 2, 3]), 'Copyright', 'x'),
    /not a PNG/,
  );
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
  for (const [metresPerPixel, overview] of [
    [10, 0],
    [48.8, 2],
  ]) {
    overviews.length = 0;
    const { drawn } = await renderBox({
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

test('renderBox with nothing in the box draws nothing', async () => {
  const scene = sceneAround(LON, LAT, 32639, {
    half: 2500,
    pixelSize: 50,
    colour: () => [10, 20, 30],
  });
  const { calls, readWindow } = fakeReader();
  const { drawn } = await renderBox({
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

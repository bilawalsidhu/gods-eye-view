// The head of one run: its line under the name (where, how big, its head
// settings) and LIVE for its first LIVE_MINUTES.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_MINUTES,
  coordsText,
  headSettingsText,
  liveFresh,
  liveLeftMs,
  runHeadLine,
  scopeCentre,
  scopeSizeText,
} from './runHead.js';

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const ago = (minutes) => NOW - minutes * 60_000;

test('a live run reads LIVE for its first 15 minutes while it holds the map, then only its time', () => {
  assert.equal(LIVE_MINUTES, 15);
  assert.equal(liveFresh({ liveOn: true, startedAt: ago(14) }, NOW), true);
  assert.equal(liveFresh({ liveOn: true, startedAt: ago(15) }, NOW), false);
  assert.equal(
    liveFresh({ liveOn: false, startedAt: ago(1) }, NOW),
    false,
    'let go of the map',
  );
  assert.equal(
    liveFresh({ liveOn: true, startedAt: null, createdAt: ago(2) }, NOW),
    true,
    'not started yet: when it was made',
  );
  assert.equal(liveFresh({ liveOn: true }, NOW), false, 'no time at all');
  assert.equal(
    liveLeftMs({ liveOn: true, startedAt: ago(10) }, NOW),
    5 * 60_000,
  );
  assert.equal(liveLeftMs({ liveOn: true, startedAt: ago(20) }, NOW), null);
});

test('a scope’s middle: a box (also across the date line), drawn points, or a point', () => {
  assert.deepEqual(
    scopeCentre({ bounds: { west: 4, south: 51, east: 5, north: 52 } }),
    { lat: 51.5, lon: 4.5 },
  );
  assert.deepEqual(
    scopeCentre({ bounds: { west: 170, south: -1, east: -170, north: 1 } }),
    { lat: 0, lon: 180 },
  );
  assert.deepEqual(
    scopeCentre({
      positions: [
        { lat: 10, lon: 20 },
        { lat: 12, lon: 22 },
      ],
    }),
    { lat: 11, lon: 21 },
  );
  assert.deepEqual(scopeCentre({ lat: 1, lon: 2 }), { lat: 1, lon: 2 });
  assert.equal(scopeCentre({ positions: [] }), null);
  assert.equal(scopeCentre(null), null);
});

test('how big: a drawn area’s surface less its holes, a line’s length, a box’s width × height', () => {
  // A 0.01° square at the equator is about 1.11 km on a side: 1.24 km².
  const square = [
    [0, 0],
    [0.01, 0],
    [0.01, 0.01],
    [0, 0.01],
    [0, 0],
  ];
  const hole = [
    [0.004, 0.004],
    [0.006, 0.004],
    [0.006, 0.006],
    [0.004, 0.006],
    [0.004, 0.004],
  ];
  const whole = scopeSizeText({
    outline: { type: 'Polygon', coordinates: [square] },
  });
  assert.equal(whole, '1.24 km²');
  const holed = scopeSizeText({
    outline: { type: 'Polygon', coordinates: [square, hole] },
  });
  assert.ok(parseFloat(holed) < parseFloat(whole), `${holed} < ${whole}`);
  assert.match(
    scopeSizeText({
      outline: { type: 'MultiPolygon', coordinates: [[square], [square]] },
    }),
    /^2\.4\d km²$/,
  );
  assert.match(
    scopeSizeText({
      outline: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0.1, 0],
        ],
      },
    }),
    /^11 km$/,
  );
  assert.equal(
    scopeSizeText({ bounds: { west: 0, south: 0, east: 1, north: 1 } }),
    '111 × 111 km',
  );
  assert.equal(
    scopeSizeText({ kind: 'aoi', geometry: 'point', lat: 1, lon: 2 }),
    '',
  );
  assert.equal(scopeSizeText(undefined), '');
});

test('the settings a workflow marks head, in words; the others stay in the Steps row', () => {
  const def = {
    controls: [
      {
        param: 'maxCloud',
        label: 'Max cloud',
        head: true,
        options: [{ value: 20, label: '20%' }],
      },
      { param: 'days', label: 'Days', head: true },
      { param: 'source', label: 'Source' },
    ],
  };
  assert.equal(
    headSettingsText(def, { maxCloud: 20, days: 7, source: 's2' }),
    'Max cloud 20% · Days 7',
  );
  assert.equal(headSettingsText(def, {}), '');
  assert.equal(headSettingsText(undefined, { maxCloud: 20 }), '');
});

test('the line under the name: the town, else the coordinates; a view also its coordinates; then size and settings', () => {
  const drawn = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 51.9, lon: 4.4 },
      { lat: 51.94, lon: 4.56 },
    ],
    outline: {
      type: 'LineString',
      coordinates: [
        [4.4, 51.9],
        [4.56, 51.94],
      ],
    },
  };
  const def = {
    controls: [
      {
        param: 'maxCloud',
        label: 'Max cloud',
        head: true,
        options: [{ value: 20, label: '20%' }],
      },
    ],
  };
  const line = runHeadLine({
    scope: drawn,
    def,
    params: { maxCloud: 20 },
    city: 'Rotterdam',
  });
  assert.match(line, /^Rotterdam · \d+ km · Max cloud 20%$/);
  assert.match(
    runHeadLine({ scope: drawn, def, params: {} }),
    /^51\.92, 4\.48 · /,
    'no town near: its coordinates',
  );
  const view = {
    kind: 'scene',
    bounds: { west: 4, south: 51, east: 5, north: 52 },
    name: 'This view',
  };
  assert.match(
    runHeadLine({ scope: view, city: 'Breda' }),
    /^Breda · 51\.50, 4\.50 · \d+ × 111 km$/,
  );
  assert.equal(runHeadLine({ scope: null }), '');
  assert.equal(coordsText({ lat: -33.8688, lon: 151.2093 }), '-33.87, 151.21');
});

// The head of one run: its line under the name (where, how big, its head
// settings) and LIVE for its first LIVE_MINUTES.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { ringAreaM2 } from '../annotations/drawMode.js';
import { indexCities } from '../data/wikidataCities.js';
import { nearestCityIn } from '../data/cityIndex.js';
import {
  RUN_TOWN_REACH,
  LIVE_MINUTES,
  coordsText,
  headSettingsText,
  liveFresh,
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
  assert.equal(
    liveFresh({ liveOn: true, liveBadge: false, startedAt: ago(1) }, NOW),
    false,
    'a workflow without the badge never reads LIVE',
  );
  assert.equal(liveFresh({ liveOn: true }, NOW), false, 'no time at all');
});

// Scopes as the app builds them: a drawn shape (drawnScopeOf), a selected
// item, a place found by name (placeScope: positions, no outline), the view.
const ring = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const drawnArea = (coords) => ({
  kind: 'aoi',
  geometry: 'polygon',
  name: 'Area 1',
  drawn: true,
  markId: 'm1',
  positions: coords[0].slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
  outline: { type: 'Polygon', coordinates: coords },
});
const item = {
  kind: 'entity',
  layer: 'cctv',
  id: 'austin-1',
  name: 'Congress at 6th',
  position: { lat: 30.27, lon: -97.74 },
};
const foundPlace = (corners) => ({
  kind: 'aoi',
  geometry: 'polygon',
  name: 'Fiji',
  positions: corners.map(([lon, lat]) => ({ lat, lon })),
});
const view = (west, south, east, north) => ({
  kind: 'scene',
  name: 'This view',
  bounds: { west, south, east, north },
});

test('a scope’s middle: an item’s point, else the middle of its box, also across the date line', () => {
  assert.deepEqual(scopeCentre(view(4, 51, 5, 52)), { lat: 51.5, lon: 4.5 });
  assert.deepEqual(scopeCentre(view(170, -1, -170, 1)), { lat: 0, lon: 180 });
  assert.deepEqual(
    scopeCentre(item),
    { lat: 30.27, lon: -97.74 },
    'a selected item: its position',
  );
  // Densely drawn corners do not pull the middle: the box's middle.
  const dense = drawnArea([
    [
      [0, 0],
      [0.1, 0],
      [0.2, 0],
      [0.3, 0],
      [2, 0],
      [2, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  assert.deepEqual(scopeCentre(dense), { lat: 0.5, lon: 1 });
  // A place found by name across ±180° (Fiji, 177°E to 178.2°W).
  const fiji = scopeCentre(
    foundPlace([
      [177, -19],
      [-178.2, -19],
      [-178.2, -16],
      [177, -16],
    ]),
  );
  assert.ok(
    Math.abs(fiji.lon) > 178,
    `centred on Fiji, not the Atlantic: ${fiji.lon}`,
  );
  assert.equal(fiji.lat, -17.5);
  assert.equal(
    scopeCentre({ kind: 'aoi', geometry: 'polygon', positions: [] }),
    null,
  );
  assert.equal(scopeCentre(null), null);
});

test('how big: measured as Areas measures the drawn shape, a line’s length, the view’s width × height, in the page language', async (t) => {
  t.after(() => setLocale('en'));
  // A 0.01° square at the equator is about 1.11 km on a side: 1.24 km².
  const square = ring(0, 0, 0.01, 0.01);
  const hole = ring(0.004, 0.004, 0.006, 0.006);
  const whole = scopeSizeText(drawnArea([square]));
  assert.equal(whole, '1.24 km²');
  assert.ok(
    parseFloat(scopeSizeText(drawnArea([square, hole]))) < parseFloat(whole),
    'less its hole',
  );
  // The same number Areas and Setup show for the shape (drawMode's measure).
  const north = ring(4.3, 51.9, 4.6, 52.3);
  const areasM2 = ringAreaM2(
    north.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
  );
  assert.equal(
    scopeSizeText(drawnArea([north])),
    `${(Math.round(areasM2 / 1e4) / 100).toFixed(2)} km²`,
  );
  assert.match(
    scopeSizeText({
      ...drawnArea([square]),
      outline: { type: 'MultiPolygon', coordinates: [[square], [square]] },
    }),
    /^2\.4\d km²$/,
  );
  assert.equal(
    scopeSizeText({
      kind: 'aoi',
      geometry: 'line',
      positions: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 0.1 },
      ],
    }),
    '11 km',
  );
  assert.match(
    scopeSizeText(
      foundPlace([
        [4.3, 51.9],
        [4.6, 51.9],
        [4.6, 52.3],
        [4.3, 52.3],
      ]),
    ),
    /^\d+\.\d\d km²$/,
    'a place found by name has a size too',
  );
  assert.equal(scopeSizeText(view(0, 0, 1, 1)), '111 × 111 km');
  // Eastward width: a 340° view is wider than a 20° one; the whole world is not 0.
  const wide = parseFloat(scopeSizeText(view(-170, 0, 170, 1)));
  const narrow = parseFloat(scopeSizeText(view(170, 0, -170, 1)));
  assert.ok(wide > 30_000 && narrow < 3000, `${wide} vs ${narrow}`);
  assert.match(scopeSizeText(view(-180, -60, 180, 60)), /^40075 × 13358 km$/);
  assert.equal(scopeSizeText(item), '', 'an item: no size');
  assert.equal(
    scopeSizeText({
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 1, lon: 2 }],
    }),
    '',
  );
  assert.equal(scopeSizeText(undefined), '');
  await setLocale('fr');
  assert.equal(scopeSizeText(drawnArea([square])), '1,24 km²');
  assert.equal(scopeSizeText(view(0, 0, 0.01, 0.01)), '1,1 × 1,1 km');
  await setLocale('ru');
  assert.equal(scopeSizeText(drawnArea([square])), '1,24 км²');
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

test('the line under the name: the town, else the coordinates; a view, an item or a pin also its coordinates; then size and settings', async (t) => {
  t.after(() => setLocale('en'));
  const drawn = drawnArea([ring(4.4, 51.9, 4.56, 51.94)]);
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
  assert.match(
    runHeadLine({
      scope: drawn,
      def,
      params: { maxCloud: 20 },
      city: 'Rotterdam',
    }),
    /^Rotterdam · \d+\.\d\d km² · Max cloud 20%$/,
  );
  const found = { ...drawn, name: 'London', resolvedAreaId: 'osm:relation/1' };
  for (const city of ['Lambeth', null])
    assert.match(
      runHeadLine({ scope: found, def, params: {}, city }),
      /^London · \d+\.\d\d\skm²$/,
      'a place found by name keeps it, not the town nearest its middle',
    );
  assert.match(
    runHeadLine({ scope: drawn, def, params: {} }),
    /^51\.92, 4\.48 · /,
    'no town near: its coordinates',
  );
  assert.match(
    runHeadLine({ scope: view(4, 51, 5, 52), city: 'Breda' }),
    /^Breda · 51\.50, 4\.50 · \d+ × 111 km$/,
  );
  assert.equal(
    runHeadLine({ scope: item, city: 'Austin' }),
    'Austin · 30.27, -97.74',
    'a selected item: town and its point',
  );
  assert.equal(
    runHeadLine({ scope: item }),
    '30.27, -97.74',
    'no town: still its point',
  );
  assert.equal(runHeadLine({ scope: null }), '');
  assert.equal(coordsText({ lat: -33.8688, lon: 151.2093 }), '-33.87, 151.21');
  await setLocale('ar');
  assert.equal(
    coordsText({ lat: 51.5, lon: 4.5 }),
    '⁨51.50, 4.50⁩',
    'kept in order in right-to-left text',
  );
});

test('the town under the name: the small town a run is on, not the big city next door', () => {
  const cells = indexCities([
    ['Rotterdam', 51.9225, 4.4792, 651446, 'NL', 'Q34370'],
    ['Delft', 52.0116, 4.3571, 103581, 'NL', 'Q690'],
    ['Schiedam', 51.9192, 4.3889, 79279, 'NL', 'Q208989'],
    ['Kralingen', 51.93, 4.5, 2000, 'NL', 'Q1'],
  ]);
  const town = (lat, lon) =>
    nearestCityIn(cells, lat, lon, RUN_TOWN_REACH)?.name ?? null;
  assert.equal(town(52.0116, 4.3571), 'Delft', 'Rotterdam is 13 km off');
  assert.equal(town(51.925, 4.48), 'Rotterdam', 'in Rotterdam itself');
  assert.equal(
    town(51.93, 4.495),
    'Rotterdam',
    'a village within the city: the city',
  );
  assert.equal(town(51.9192, 4.3889), 'Schiedam');
  assert.equal(
    town(52.3, 4.2),
    null,
    'nothing within 25 km: coordinates instead',
  );
});

test('head labels follow the locale while literal run values stay as entered', async (t) => {
  t.after(() => setLocale('en'));
  const def = {
    controls: [
      {
        head: true,
        param: 'cloud',
        label: 'Max cloud',
        options: [{ value: -1, label: 'Any' }],
      },
      { head: true, param: 'name', label: 'Custom field' },
    ],
  };
  const params = { cloud: -1, name: 'Any' };
  await setLocale('de');
  assert.equal(
    headSettingsText(def, params),
    'Max. Bewölkung Beliebig · Custom field Any',
  );
  await setLocale('ar');
  assert.equal(
    headSettingsText(def, params),
    'أقصى نسبة غيوم أي · Custom field Any',
  );
});

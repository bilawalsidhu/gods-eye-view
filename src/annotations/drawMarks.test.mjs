import test from 'node:test';
import assert from 'node:assert/strict';
import {
  drawMarkSummary,
  DRAW_COLORS,
  DRAW_COLOR_CSS,
  drawMarkActions,
  drawMarkActionsFor,
  drawMarkAt,
  drawMarkFallbackName,
  drawMarkGeometry,
  nextDrawMarkName,
  presentDrawMarks,
} from './drawMarks.js';
import { inLocale } from '../testSupport/inLocale.mjs';

test('an unnamed shape is called by its kind; its size is on its own line', () => {
  assert.equal(drawMarkFallbackName({ type: 'area' }), 'Area');
  assert.equal(drawMarkFallbackName({ type: 'pin' }), 'Point');
  assert.equal(
    drawMarkFallbackName({ type: 'route', label: '300 m', distanceM: 300 }),
    'Line',
  );
});

test('a row measures its shape: a line its length, a drawn area its size and perimeter', () => {
  const [line, area, voiceArea, pin] = presentDrawMarks([
    { id: 'l', type: 'route', manual: true, label: '950 m', distanceM: 948 },
    {
      id: 'a',
      type: 'area',
      manual: true,
      origin: 'drawn',
      name: 'Depot',
      label: 'Depot — 26.8 ha',
      areaM2: 268_000,
      perimeterM: 2081,
    },
    { id: 'v', type: 'area', manual: true, origin: 'area', label: 'Region' },
    { id: 'p', type: 'pin', manual: true },
  ]);
  assert.equal(line.measure, '950\u00a0m');
  assert.equal(area.measure, '26.8\u00a0ha · perimeter 2.1\u00a0km');
  assert.equal(voiceArea.measure, '');
  assert.equal(pin.measure, '');
});

test('a short line or perimeter reads in whole metres, never 0 m', () => {
  const [line, area] = presentDrawMarks([
    { id: 'l', type: 'route', manual: true, distanceM: 3.2 },
    {
      id: 'a',
      type: 'area',
      manual: true,
      origin: 'drawn',
      areaM2: 1.2,
      perimeterM: 4.4,
    },
  ]);
  assert.equal(line.measure, '3\u00a0m');
  assert.equal(area.measure, '1\u00a0m² · perimeter 4\u00a0m');
});

test('a row reads its numbers and units in the page language', () => {
  const mark = {
    id: 'a',
    type: 'area',
    manual: true,
    origin: 'drawn',
    areaM2: 268_000,
    perimeterM: 2081,
  };
  const de = inLocale('de', () => presentDrawMarks([mark])[0].measure);
  assert.equal(de, '26,8\u00a0ha · Umfang 2,1\u00a0km');
  const ru = inLocale('ru', () => presentDrawMarks([mark])[0].measure);
  assert.match(ru, /^26,8\u00a0га .* 2,1\u00a0км$/u);
});

test('rows list only hand-drawn marks, in board order, with their words', () => {
  const rows = presentDrawMarks([
    {
      id: 'a1',
      type: 'route',
      manual: true,
      name: null,
      label: '950 m',
      distanceM: 948,
      color: 'amber',
    },
    { id: 'a2', type: 'area', manual: false, label: 'Texas', color: 'primary' },
    {
      id: 'a3',
      type: 'pin',
      manual: true,
      name: 'Camp',
      color: 'teal',
      hidden: true,
    },
  ]);
  assert.deepEqual(
    rows.map(({ id, name, placeholder, color, hidden }) => ({
      id,
      name,
      placeholder,
      color,
      hidden,
    })),
    [
      {
        id: 'a1',
        name: '',
        placeholder: 'Line',
        color: 'amber',
        hidden: false,
      },
      {
        id: 'a3',
        name: 'Camp',
        placeholder: 'Point',
        color: 'primary',
        hidden: true,
      },
    ],
  );
  assert.equal(rows[0].labels.toggle, 'Hide Line');
  assert.equal(rows[1].labels.toggle, 'Show Camp');
  assert.equal(rows[1].labels.fly, 'Fly to Camp');
  assert.equal(rows[1].labels.colors, 'Colour of Camp');
  assert.equal(rows[0].title, 'Line');
  assert.equal(rows[1].title, 'Camp');
  assert.equal(rows[0].labels.details, 'Details of Line');
  assert.equal(rows[1].summary, null, 'a pin with no spot has no figures');
});

test("a drawn shape's summary: kind, points, its box with centre, width and height, and its size", () => {
  const area = drawMarkSummary({
    id: 'a1',
    type: 'area',
    manual: true,
    ring: [
      [30, 50],
      [30.02, 50],
      [30.02, 50.01],
      [30, 50.01],
    ],
    areaM2: 1_590_000,
    perimeterM: 5_100,
  });
  assert.equal(area.kind, 'area');
  assert.equal(area.points, 4, 'the ring’s closing point is not counted');
  assert.deepEqual(area.extent, {
    west: 30,
    south: 50,
    east: 30.02,
    north: 50.01,
  });
  assert.ok(
    Math.abs(area.centre.lat - 50.005) < 1e-9 &&
      Math.abs(area.centre.lon - 30.01) < 1e-9,
  );
  assert.ok(Math.abs(area.widthM - 1430) < 10, `width ${area.widthM}`);
  assert.ok(Math.abs(area.heightM - 1112) < 5, `height ${area.heightM}`);
  assert.equal(area.areaM2, 1_590_000);
  assert.equal(area.perimeterM, 5_100);
  assert.equal(area.lengthM, null);
  const line = drawMarkSummary({
    id: 'l1',
    type: 'route',
    manual: true,
    path: [
      [10, 0],
      [10, 1],
      [11, 1],
    ],
    distanceM: 222_000,
  });
  assert.equal(line.kind, 'line');
  assert.equal(line.points, 3);
  assert.equal(line.lengthM, 222_000);
  assert.equal(line.areaM2, null);
  assert.equal(drawMarkSummary({ id: 'p', type: 'pin', manual: true }), null);
  assert.deepEqual(
    drawMarkSummary({
      id: 'p',
      type: 'pin',
      manual: true,
      anchor: { lon: 362, lat: 5, height: 10 },
    }),
    {
      kind: 'point',
      points: 1,
      centre: { lat: 5, lon: 2 },
      extent: { west: 2, south: 5, east: 2, north: 5 },
      widthM: 0,
      heightM: 0,
      areaM2: null,
      perimeterM: null,
      lengthM: null,
    },
    'a pin is one point, its longitude wrapped',
  );
  assert.equal(
    drawMarkSummary({
      id: 'x',
      type: 'area',
      manual: true,
      ring: [
        [179, 0],
        [-179, 0],
        [-179, 1],
      ],
    }),
    null,
    'a shape across the antimeridian has no summary',
  );
});

test('the drawn shape at a spot: a near pin or line first, else the smallest area holding it', () => {
  // A degree of latitude is about 111 km; 0.001° about 111 m.
  const field = {
    id: 'field',
    type: 'area',
    manual: true,
    ring: [
      [0, 0],
      [0.1, 0],
      [0.1, 0.1],
      [0, 0.1],
    ],
    areaM2: 123e6,
  };
  const barn = {
    id: 'barn',
    type: 'area',
    manual: true,
    ring: [
      [0.04, 0.04],
      [0.06, 0.04],
      [0.06, 0.06],
      [0.04, 0.06],
    ],
    areaM2: 4.9e6,
  };
  const well = {
    id: 'well',
    type: 'pin',
    manual: true,
    anchor: { lon: 0.02, lat: 0.02 },
  };
  const track = {
    id: 'track',
    type: 'route',
    manual: true,
    path: [
      [0.08, 0],
      [0.08, 0.1],
    ],
  };
  const marks = [field, barn, well, track];
  assert.equal(drawMarkAt(marks, { lon: 0.01, lat: 0.09 }, 50), 'field');
  assert.equal(
    drawMarkAt(marks, { lon: 0.05, lat: 0.05 }, 50),
    'barn',
    'the smaller area drawn inside the field',
  );
  assert.equal(
    drawMarkAt(marks, { lon: 0.0203, lat: 0.02 }, 50),
    'well',
    'a pin 33 m away, inside the field',
  );
  assert.equal(
    drawMarkAt(marks, { lon: 0.0803, lat: 0.03 }, 50),
    'track',
    'a line 33 m away',
  );
  assert.equal(
    drawMarkAt(marks, { lon: 0.1003, lat: 0.05 }, 50),
    'field',
    'just outside an area, by its edge',
  );
  assert.equal(drawMarkAt(marks, { lon: 0.2, lat: 0.05 }, 50), null);
  assert.equal(
    drawMarkAt(marks, { lon: 0.1003, lat: 0.05 }, 0),
    null,
    'no reach: only inside counts',
  );
  assert.equal(
    drawMarkAt(marks, { lon: 360.05, lat: 0.05 }, 50),
    'barn',
    'the spot’s longitude is wrapped',
  );
  assert.equal(
    drawMarkAt(
      [field, { ...barn, hidden: true }],
      { lon: 0.05, lat: 0.05 },
      50,
    ),
    'field',
    'a hidden shape is skipped',
  );
  assert.equal(
    drawMarkAt(
      [
        { ...field, manual: false },
        { ...barn, owner: 'imagery' },
      ],
      { lon: 0.05, lat: 0.05 },
      50,
    ),
    null,
    'marks that are not the person’s own are skipped',
  );
  const twin = { ...barn, id: 'twin' };
  assert.equal(
    drawMarkAt([barn, twin], { lon: 0.05, lat: 0.05 }, 50),
    'twin',
    'the one drawn last lies on top',
  );
  const yard = {
    id: 'yard',
    type: 'area',
    manual: true,
    polygons: [
      [
        [
          [0, 0],
          [0.1, 0],
          [0.1, 0.1],
          [0, 0.1],
        ],
        [
          [0.04, 0.04],
          [0.06, 0.04],
          [0.06, 0.06],
          [0.04, 0.06],
        ],
      ],
      [
        [
          [1, 1],
          [1.1, 1],
          [1.1, 1.1],
        ],
      ],
    ],
  };
  assert.equal(drawMarkAt([yard], { lon: 0.05, lat: 0.05 }, 0), null, 'a hole');
  assert.equal(drawMarkAt([yard], { lon: 0.02, lat: 0.05 }, 0), 'yard');
  assert.equal(
    drawMarkAt([yard], { lon: 1.08, lat: 1.02 }, 0),
    'yard',
    'its second part',
  );
  assert.equal(drawMarkAt(marks, { lon: Number.NaN, lat: 0 }, 50), null);
});

test('every colour has its swatch', () => {
  assert.deepEqual(Object.keys(DRAW_COLOR_CSS), [...DRAW_COLORS]);
});

test("a drawn shape's geometry is GeoJSON in [lon, lat]: a closed area, a line, no pin", () => {
  assert.deepEqual(
    drawMarkGeometry({
      type: 'area',
      ring: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    }),
    {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
  );
  assert.deepEqual(
    drawMarkGeometry({
      type: 'area',
      ring: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    }).coordinates[0].at(-1),
    [0, 0],
    'an open ring is closed',
  );
  assert.equal(
    drawMarkGeometry({
      type: 'area',
      ring: [
        [0, 0],
        [1, 0],
      ],
    }),
    null,
  );
  assert.deepEqual(
    drawMarkGeometry({
      type: 'route',
      path: [
        { lon: 1, lat: 2, height: 9 },
        { lon: 3, lat: 4, height: 0 },
      ],
    }),
    {
      type: 'LineString',
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    },
  );
  assert.equal(
    drawMarkGeometry({ type: 'pin', longitude: 1, latitude: 2 }),
    null,
  );
  const square = (x) => [
    [x, 0],
    [x + 1, 0],
    [x + 1, 1],
    [x, 0],
  ];
  assert.deepEqual(
    drawMarkGeometry({
      type: 'area',
      ring: square(0),
      polygons: [[square(0)], [square(5)]],
    }),
    { type: 'MultiPolygon', coordinates: [[square(0)], [square(5)]] },
    'an area handle with several parts keeps them all',
  );
  assert.equal(
    drawMarkGeometry({
      type: 'area',
      polygons: [
        [
          square(0),
          [
            [0.2, 0.2],
            [0.3, 0.2],
          ],
        ],
      ],
    }),
    null,
    'a hole that cannot be given whole is never dropped silently',
  );
});

test('longitudes are wrapped into range, and a shape across the antimeridian has no geometry', () => {
  assert.deepEqual(
    drawMarkGeometry({
      type: 'route',
      path: [
        [370, 1],
        [371, 1],
      ],
    }).coordinates,
    [
      [10, 1],
      [11, 1],
    ],
  );
  assert.deepEqual(
    drawMarkGeometry({
      type: 'area',
      ring: [
        [180, 0],
        [179, 0],
        [179, 1],
      ],
    }).coordinates[0][0],
    [180, 0],
    'the antimeridian itself stays put',
  );
  assert.equal(
    drawMarkGeometry({
      type: 'area',
      ring: [
        [179.9, 0],
        [-179.9, 0],
        [-179.9, 1],
      ],
    }),
    null,
  );
  assert.equal(
    drawMarkGeometry({
      type: 'route',
      path: [
        [179.5, 0],
        [180.5, 0],
      ],
    }),
    null,
  );
  assert.equal(
    drawMarkGeometry({
      type: 'route',
      path: [
        [0, 91],
        [1, 0],
      ],
    }),
    null,
  );
});

test('row actions are checked once: malformed ones and repeated ids are dropped', () => {
  const run = () => {};
  const label = () => 'x';
  const actions = drawMarkActions([
    { id: 'Bad Id', icon: 'a', label, run, shapes: ['area'] },
    { id: 'tag', icon: 'a', label: 'not a function', run, shapes: ['area'] },
    {
      id: 'tag',
      icon: 'sell',
      label,
      run,
      shapes: ['area', 'line', 'pin'],
    },
    { id: 'tag', icon: 'other', label, run, shapes: ['area'] },
    null,
  ]);
  assert.deepEqual(
    actions.map(({ id, icon, shapes }) => ({ id, icon, shapes: [...shapes] })),
    [{ id: 'tag', icon: 'sell', shapes: ['area', 'line'] }],
  );
  assert.deepEqual(drawMarkActions('nope'), []);
  const area = {
    type: 'area',
    ring: [
      [0, 0],
      [1, 0],
      [1, 1],
    ],
  };
  const offer = drawMarkActionsFor(area, actions);
  assert.equal(offer.shape, 'area');
  assert.deepEqual(
    offer.actions.map((a) => a.id),
    ['tag'],
  );
  const refusing = drawMarkActions([
    {
      id: 'measure',
      icon: 'a',
      label,
      run,
      shapes: ['area'],
      accepts: () => {
        throw new Error('no');
      },
    },
  ]);
  assert.deepEqual(
    drawMarkActionsFor(area, refusing).actions,
    [],
    'an accepts that throws offers nothing',
  );
  assert.deepEqual(
    presentDrawMarks([{ id: 'p', type: 'pin', manual: true }], actions)[0]
      .actions,
    [],
  );
});

test("a drawn area's row says how it was drawn", () => {
  const ring = [
    [30, 50],
    [30.02, 50],
    [30.02, 50.01],
    [30, 50],
  ];
  const [box, plain] = presentDrawMarks([
    { id: 'a1', type: 'area', manual: true, ring, drawnAs: 'rect' },
    { id: 'a2', type: 'area', manual: true, ring },
  ]);
  assert.equal(box.drawnAs, 'rect');
  assert.equal(plain.drawnAs, null);
});

test('a new shape is named by its kind and the next number, in the page language', () => {
  assert.equal(nextDrawMarkName('area', []), 'Area 1');
  const board = [
    { type: 'area', name: 'Area 1' },
    { type: 'area', name: 'Area 3' },
    { type: 'area', name: 'Yard 9' },
    { type: 'area', name: 'Area 2b' },
    { type: 'route', name: 'Line 2' },
    { type: 'pin', label: 'Point 4' },
  ];
  assert.equal(
    nextDrawMarkName('area', board),
    'Area 4',
    'never a name in use',
  );
  assert.equal(nextDrawMarkName('route', board), 'Line 3');
  assert.equal(nextDrawMarkName('pin', board), 'Point 5');
  assert.equal(
    inLocale('de', () =>
      nextDrawMarkName('area', [{ type: 'area', name: 'Fläche 2' }]),
    ),
    'Fläche 3',
  );
});

test("a row carries its shape's GeoJSON, so Copy needs no run place", () => {
  const ring = [
    [11.2, 43.7],
    [11.3, 43.7],
    [11.3, 43.8],
    [11.2, 43.8],
    [11.2, 43.7],
  ];
  const [area, line, pin, seam] = presentDrawMarks([
    { id: 'a', type: 'area', manual: true, ring },
    {
      id: 'l',
      type: 'route',
      manual: true,
      path: [
        [11.2, 43.7],
        [11.3, 43.8],
      ],
    },
    { id: 'p', type: 'pin', manual: true, anchor: { lat: 43.7, lon: 11.2 } },
    {
      id: 's',
      type: 'area',
      manual: true,
      ring: [
        [179.9, 0],
        [-179.9, 0],
        [-179.9, 0.1],
        [179.9, 0.1],
        [179.9, 0],
      ],
    },
  ]);
  assert.deepEqual(area.geometry, { type: 'Polygon', coordinates: [ring] });
  assert.equal(area.crossesDateLine, false);
  assert.deepEqual(line.geometry, {
    type: 'LineString',
    coordinates: [
      [11.2, 43.7],
      [11.3, 43.8],
    ],
  });
  assert.deepEqual(pin.geometry, { type: 'Point', coordinates: [11.2, 43.7] });
  assert.equal(seam.geometry, null, 'a shape over ±180° has none');
  assert.equal(seam.crossesDateLine, true);
  // Frozen, so the display store does not make every point reactive.
  assert.equal(Object.isFrozen(area.geometry), true);
});

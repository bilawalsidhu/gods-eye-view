// src/ui/cockpitChartPainter.test.mjs — what the bridge radar chart draws,
// in which order, and what it leaves out, on a recording 2D context.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartProjector, chartTiles } from '../cockpitChart.js';
import { paintChart } from './cockpitChartPainter.js';
import { recordingContext } from '../testSupport/recordingCanvas.mjs';

const DRAWS = new Set(['fill', 'fillRect', 'stroke', 'drawImage', 'fillText']);

const VIEW = Object.freeze({
  latitude: 41.11,
  longitude: 29.059,
  headingDeg: 80,
  rangeNm: 3,
});
const TILES = chartTiles(VIEW);
const RINGS = [[0, 0, 1, 0, 1, 1, 0, 1, 0, 0]];
const IMAGE = { width: 256, height: 256 };
const store = {
  water: () => RINGS,
  seamark: () => IMAGE,
};
const CABLES = [
  [
    { lat: 41.0, lon: 29.059 },
    { lat: 41.2, lon: 29.059 },
  ],
];

function paint(show) {
  const ctx = recordingContext();
  paintChart(ctx, {
    size: 240,
    project: chartProjector(VIEW),
    tiles: store,
    tileList: { water: TILES, seaMarks: TILES },
    cables: CABLES,
    show: { chart: true, seaMarks: true, cables: true, ...show },
  });
  return ctx.calls;
}

const draws = (calls) => calls.filter((call) => DRAWS.has(call.name));

test('with the chart off nothing is drawn', () => {
  assert.deepEqual(draws(paint({ chart: false })), []);
});

test('everything is drawn inside the range circle', () => {
  const calls = paint({});
  const clip = calls.findIndex((call) => call.name === 'clip');
  const arc = calls.findIndex((call) => call.name === 'arc');
  assert.ok(arc >= 0 && arc < clip, 'the circle is the first clip');
  assert.deepEqual(calls[arc].args.slice(0, 3), [120, 120, 120]);
  const first = calls.findIndex((call) => DRAWS.has(call.name));
  assert.ok(first > clip, 'nothing drawn before the clip');
  const saves = calls.filter((call) => call.name === 'save').length;
  const restores = calls.filter((call) => call.name === 'restore').length;
  assert.equal(saves, restores, 'every save restored');
  assert.equal(calls.at(-1).name, 'restore', 'the circle clip ends last');
});

test('land first, then water, sea marks and cables, in that order', () => {
  const calls = paint({});
  const order = draws(calls).map((call) =>
    call.name === 'drawImage' ? 'image' : call.dashed ? 'cable' : call.name,
  );
  assert.equal(order[0], 'fillRect', 'land under everything');
  const lastWater = order.lastIndexOf('fill');
  const firstImage = order.indexOf('image');
  const firstCable = order.indexOf('cable');
  assert.ok(lastWater < firstImage && firstImage < firstCable);
  assert.equal(
    draws(calls).filter((call) => call.name === 'drawImage').length,
    TILES.length,
  );
});

test('sea marks off: no images', () => {
  assert.equal(
    draws(paint({ seaMarks: false })).some((call) => call.name === 'drawImage'),
    false,
  );
});

test('cables off: no dashed strokes', () => {
  assert.equal(
    draws(paint({ cables: false })).some((call) => call.dashed),
    false,
  );
  assert.equal(
    draws(paint({})).some((call) => call.dashed),
    true,
    'and dashed with them on',
  );
});

test('a tile not yet loaded leaves land showing', () => {
  const ctx = recordingContext();
  paintChart(ctx, {
    size: 240,
    project: chartProjector(VIEW),
    tiles: { water: () => null, seamark: () => null },
    tileList: { water: TILES, seaMarks: TILES },
    cables: [],
    show: { chart: true, seaMarks: true, cables: true },
  });
  assert.deepEqual(
    draws(ctx.calls).map((call) => call.name),
    ['fillRect'],
  );
});

test("a tile's cut edges are filled but never drawn as coastline", () => {
  const coastLines = (ring) => {
    const ctx = recordingContext();
    paintChart(ctx, {
      size: 240,
      project: chartProjector(VIEW),
      tiles: { water: () => [ring], seamark: () => null },
      tileList: { water: TILES.slice(0, 1), seaMarks: [] },
      cables: [],
      show: { chart: true, seaMarks: false, cables: false },
    });
    const calls = ctx.calls;
    const fill = calls.findIndex((call) => call.name === 'fill');
    const stroke = calls.findIndex((call) => call.name === 'stroke');
    assert.ok(fill > 0 && stroke > fill);
    return calls.slice(fill, stroke).filter((call) => call.name === 'lineTo')
      .length;
  };
  // Open sea: the ring runs round the tile's buffer, all of it a cut.
  assert.equal(
    coastLines([-0.02, -0.02, 1.02, -0.02, 1.02, 1.02, -0.02, 1.02]),
    0,
  );
  // A shore across the tile: two real edges, two cuts.
  assert.equal(coastLines([-0.02, 0.5, 0.5, 0.5, 0.5, 1.02, -0.02, 1.02]), 2);
});

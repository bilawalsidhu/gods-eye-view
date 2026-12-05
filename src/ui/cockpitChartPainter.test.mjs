// src/ui/cockpitChartPainter.test.mjs — what the bridge radar chart draws,
// in which order, and what it leaves out, on a recording 2D context; and
// when the north-up chart is drawn again rather than only turned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartProjector, chartTiles } from '../cockpitChart.js';
import {
  CHART_MARGIN,
  createChartPainter,
  paintChartLayers,
} from './cockpitChartPainter.js';
import { recordingContext } from '../testSupport/recordingCanvas.mjs';

const DRAWS = new Set(['fill', 'fillRect', 'stroke', 'drawImage', 'fillText']);

const VIEW = Object.freeze({
  latitude: 41.11,
  longitude: 29.059,
  headingDeg: 80,
  rangeNm: 3,
});
const NORTH_UP = chartProjector({ ...VIEW, headingDeg: 0 });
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

function layers(show, { tiles = store, tileList, cables = CABLES } = {}) {
  const ctx = recordingContext();
  paintChartLayers(ctx, {
    size: 240,
    project: NORTH_UP,
    tiles,
    tileList: tileList ?? { water: TILES, seaMarks: TILES },
    cables,
    show: { water: true, seaMarks: true, cables: true, ...show },
  });
  return ctx.calls;
}

const draws = (calls) => calls.filter((call) => DRAWS.has(call.name));

test('land first, then water, sea marks and cables, in that order', () => {
  const calls = layers({});
  const order = draws(calls).map((call) =>
    call.name === 'drawImage' ? 'image' : call.dashed ? 'cable' : call.name,
  );
  assert.equal(order[0], 'fill', 'land under everything');
  const lastWater = order.lastIndexOf('fill');
  const firstImage = order.indexOf('image');
  const firstCable = order.indexOf('cable');
  assert.ok(lastWater < firstImage && firstImage < firstCable);
  assert.equal(
    draws(calls).filter((call) => call.name === 'drawImage').length,
    TILES.length,
  );
  const saves = calls.filter((call) => call.name === 'save').length;
  const restores = calls.filter((call) => call.name === 'restore').length;
  assert.equal(saves, restores, 'every save restored');
});

test('sea marks off: no images', () => {
  assert.equal(
    draws(layers({ seaMarks: false })).some(
      (call) => call.name === 'drawImage',
    ),
    false,
  );
});

test('cables off: no dashed strokes', () => {
  assert.equal(
    draws(layers({ cables: false })).some((call) => call.dashed),
    false,
  );
  assert.equal(
    draws(layers({})).some((call) => call.dashed),
    true,
    'and dashed with them on',
  );
});

test('a tile not yet loaded (or failed) is neither land nor water', () => {
  const calls = layers(
    { seaMarks: false, cables: false },
    { tiles: { water: () => null, seamark: () => null } },
  );
  assert.deepEqual(draws(calls), [], 'the scope background shows');
  // One tile loaded: land and water under that tile only.
  const [first] = TILES;
  const one = layers(
    { seaMarks: false, cables: false },
    {
      tiles: {
        water: (z, x, y) =>
          z === first.z && x === first.x && y === first.y ? RINGS : null,
        seamark: () => null,
      },
    },
  );
  const landFill = one.findIndex((call) => call.name === 'fill');
  const traced = one
    .slice(0, landFill)
    .filter((call) => call.name === 'moveTo').length;
  assert.equal(traced, 1, "land is the one loaded tile's square");
});

test('with the water source down there is no land and no water', () => {
  const calls = layers({ water: false });
  assert.equal(
    draws(calls).some((call) => call.name === 'fill'),
    false,
  );
  assert.ok(
    draws(calls).some((call) => call.name === 'drawImage'),
    'sea marks still drawn',
  );
});

/**
 * Whether the recorded path that a `fill` call fills contains a point under
 * the fill rule it was given: each subpath closed back to its start, its
 * crossings counted (even-odd) or summed by direction (nonzero).
 */
function filledAt(calls, fillIndex, point) {
  let start = fillIndex;
  while (start > 0 && calls[start].name !== 'beginPath') start -= 1;
  const subpaths = [];
  for (const call of calls.slice(start, fillIndex)) {
    if (call.name === 'moveTo') subpaths.push([call.args]);
    else if (call.name === 'lineTo') subpaths.at(-1).push(call.args);
  }
  let winding = 0;
  let crossings = 0;
  for (const path of subpaths) {
    for (let i = 0; i < path.length; i++) {
      const [ax, ay] = path[i];
      const [bx, by] = path[(i + 1) % path.length];
      const side = (bx - ax) * (point[1] - ay) - (point[0] - ax) * (by - ay);
      if (ay <= point[1] && by > point[1] && side > 0) {
        winding += 1;
        crossings += 1;
      } else if (ay > point[1] && by <= point[1] && side < 0) {
        winding -= 1;
        crossings += 1;
      }
    }
  }
  const rule = calls[fillIndex].args[0] ?? 'nonzero';
  return rule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
}

test('water inside water stays water; a hole stays land', () => {
  // The format's winding: outer rings clockwise (v down), holes the other
  // way. A harbour basin over the whole tile, a dock inside it (a second
  // water polygon) and an island (a hole of the basin).
  const basin = [-0.02, -0.02, 1.02, -0.02, 1.02, 1.02, -0.02, 1.02];
  const dock = [0.2, 0.2, 0.4, 0.2, 0.4, 0.4, 0.2, 0.4];
  const island = [0.6, 0.6, 0.6, 0.8, 0.8, 0.8, 0.8, 0.6];
  const [tile] = TILES;
  const calls = layers(
    { seaMarks: false, cables: false },
    {
      tiles: { water: () => [basin, dock, island], seamark: () => null },
      tileList: { water: [tile], seaMarks: [] },
    },
  );
  const fill = calls.findLastIndex((call) => call.name === 'fill');
  const place = NORTH_UP.tile(tile.z, tile.x, tile.y);
  const at = (u, v) => [
    (place.x + u * place.ux + v * place.vx) * 240,
    (place.y + u * place.uy + v * place.vy) * 240,
  ];
  assert.equal(filledAt(calls, fill, at(0.3, 0.3)), true, 'the dock is water');
  assert.equal(filledAt(calls, fill, at(0.1, 0.9)), true, 'the basin is water');
  assert.equal(
    filledAt(calls, fill, at(0.7, 0.7)),
    false,
    'the island is land',
  );
});

test("a tile's cut edges are filled but never drawn as coastline", () => {
  const coastLines = (ring) => {
    const calls = layers(
      { seaMarks: false, cables: false },
      {
        tiles: { water: () => [ring], seamark: () => null },
        tileList: { water: TILES.slice(0, 1), seaMarks: [] },
      },
    );
    const fill = calls.findLastIndex((call) => call.name === 'fill');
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

/** A painter whose north-up canvases record what is drawn on them. */
function painter() {
  const bases = [];
  const canvases = [];
  const paint = createChartPainter({
    createCanvas: (width, height) => {
      const ctx = recordingContext();
      const canvas = { width, height, getContext: () => ctx };
      bases.push(ctx);
      canvases.push(canvas);
      return canvas;
    },
  });
  const baseDraws = () => bases.flatMap((ctx) => draws(ctx.calls)).length;
  return { paint, bases, canvases, baseDraws };
}

function chartFor(view, extra = {}) {
  return {
    view,
    project: chartProjector({ ...view, headingDeg: 0 }),
    tiles: store,
    tileList: { water: TILES, seaMarks: [] },
    tilesVersion: 1,
    cables: null,
    show: { chart: true, water: true, seaMarks: false, cables: false },
    ...extra,
  };
}

test('at 0 px nothing is drawn at all', () => {
  const { paint, bases } = painter();
  const ctx = recordingContext();
  paint(ctx, { size: 0, chart: chartFor(VIEW) });
  assert.deepEqual(ctx.calls, []);
  assert.equal(bases.length, 0, 'no north-up canvas either');
});

test('with the chart off the canvas is only cleared, and the north-up one let go', () => {
  const { paint, canvases } = painter();
  const ctx = recordingContext();
  paint(ctx, { size: 240, chart: chartFor(VIEW) });
  const before = ctx.calls.length;
  paint(ctx, {
    size: 240,
    chart: chartFor(VIEW, {
      show: { chart: false, seaMarks: false, cables: false },
    }),
  });
  assert.deepEqual(draws(ctx.calls.slice(before)), []);
  assert.ok(ctx.calls.slice(before).some((call) => call.name === 'clearRect'));
  assert.equal(canvases[0].width, 0, 'its pixels released');
  paint(ctx, { size: 240, chart: null });
  assert.equal(canvases.length, 1, 'none made while there is no chart');
});

test('a turn only turns the chart: one image, nothing traced again', () => {
  const { paint, baseDraws } = painter();
  const ctx = recordingContext();
  paint(ctx, { size: 240, chart: chartFor(VIEW) });
  const drawn = baseDraws();
  assert.ok(drawn > 0, 'the north-up chart is drawn once');
  const before = ctx.calls.length;
  paint(ctx, { size: 240, chart: chartFor({ ...VIEW, headingDeg: 140 }) });
  assert.equal(baseDraws(), drawn, 'not drawn again for a turn');
  const turn = ctx.calls.slice(before);
  assert.deepEqual(
    draws(turn).map((call) => call.name),
    ['drawImage'],
  );
  // Inside the range circle.
  const clip = turn.findIndex((call) => call.name === 'clip');
  const arc = turn.findIndex((call) => call.name === 'arc');
  const image = turn.findIndex((call) => call.name === 'drawImage');
  assert.ok(arc >= 0 && arc < clip && clip < image);
  assert.deepEqual(turn[arc].args.slice(0, 3), [120, 120, 120]);
});

test('heading up: the image is turned about the ship, the ship at the centre', () => {
  const { paint } = painter();
  const ctx = recordingContext();
  paint(ctx, { size: 240, chart: chartFor(VIEW) });
  const [a, b, c, d, e, f] = ctx.calls.findLast(
    (call) => call.name === 'setTransform' && call.args[0] !== 1,
  ).args;
  const ship = Math.ceil(240 * (1 + 2 * CHART_MARGIN)) / 2;
  const near = (actual, expected) => Math.abs(actual - expected) < 1e-6;
  assert.ok(near(a * ship + c * ship + e, 120), 'the ship at the centre, x');
  assert.ok(near(b * ship + d * ship + f, 120), 'and y');
  // North of the ship on the north-up chart: heading 80° puts it 80° to port.
  const north = [ship, ship - 100];
  const x = a * north[0] + c * north[1] + e - 120;
  const y = b * north[0] + d * north[1] + f - 120;
  const bearing = (Math.atan2(x, -y) * 180) / Math.PI;
  assert.ok(near(bearing, -80), `north at ${bearing}°`);
});

test('the north-up chart is drawn again for a tile, a range, a long move or a size', () => {
  const { paint, baseDraws } = painter();
  const ctx = recordingContext();
  paint(ctx, { size: 240, chart: chartFor(VIEW) });
  let drawn = baseDraws();
  paint(ctx, {
    size: 240,
    chart: chartFor({ ...VIEW, latitude: VIEW.latitude + 0.5 / 60 }),
  });
  assert.equal(baseDraws(), drawn, 'half a mile at 3 NM: shifted only');
  paint(ctx, { size: 240, chart: chartFor(VIEW, { tilesVersion: 2 }) });
  assert.ok(baseDraws() > drawn, 'a landed tile');
  drawn = baseDraws();
  paint(ctx, { size: 240, chart: chartFor({ ...VIEW, rangeNm: 6 }) });
  assert.ok(baseDraws() > drawn, 'a new range');
  drawn = baseDraws();
  paint(ctx, {
    size: 240,
    chart: chartFor({ ...VIEW, rangeNm: 6, latitude: VIEW.latitude + 4 / 60 }),
  });
  assert.ok(baseDraws() > drawn, 'four miles at 6 NM: past the margin');
  drawn = baseDraws();
  paint(ctx, { size: 300, chart: chartFor(VIEW) });
  assert.ok(baseDraws() > drawn, 'a new size');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TILE_RENDER_REASON,
  createImageryBoxPreview,
  createRecentImageryRenderer,
  hatchTile,
  minDrapeLevel,
} from './rendering.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import {
  PRODUCTS,
  boxKey,
  creditFor,
  gibsTemplate,
  nonCrossingBoxes,
} from './model.js';
import { BOX, FIJI_BOX } from './testDoubles.mjs';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import { displayFor } from './displays.js';
import { DATA_CREDITS, registerDataCredits } from '../../data/dataCredits.js';
import { rendererOf } from '../../render/rendererOf.js';
import { bindFakeCesiumCredits } from '../../testSupport/fakeCreditsPort.mjs';
import { fakeGlobePort } from '../../testSupport/fakeGlobePort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';

const S30 = { key: 'S30:2026-09-18', product: 'S30', day: '2026-09-18' };
const L30 = { key: 'L30:2026-09-16', product: 'L30', day: '2026-09-16' };
const VIIRS = { key: 'VIIRS:2026-09-20', product: 'VIIRS', day: '2026-09-20' };

/** A tile fetch that stays pending until the test settles it. */
function pendingFetches() {
  const pending = [];
  const fetch = () => new Promise((resolve) => pending.push(resolve));
  return { pending, fetch };
}

function fixture({ maxTileRequests, ...options } = {}) {
  const renders = [];
  const renderer = createRecentImageryRenderer({
    tileTemplate: gibsTemplate,
    creditFor,
    cog: { tile: async () => ({ bytes: null, drawn: false }) },
    ...options,
    maxTileRequests,
    requestRender: (reason) => renders.push(reason),
  });
  const globe = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  const tileFrames = () =>
    renders.filter((reason) => reason === TILE_RENDER_REASON).length;
  return { renderer, globe, renders, tileFrames };
}

const tile = (x, level = 1) => ({ x, y: 0, level });

test('a slot drapes one GIBS layer bounded to the box; the same day only restyles it', () => {
  const { renderer, globe, renders } = fixture();
  assert.equal(renderer.showSlot('a', S30, BOX, { alpha: 0.8 }), true);
  const [layer] = globe.layers;
  assert.match(
    layer.spec.url,
    /^https:\/\/gibs-\{s\}\.earthdata\.nasa\.gov\/.*HLS_S30.*\/2026-09-18\/GoogleMapsCompatible_Level12\/\{z\}\/\{y\}\/\{x\}\.png$/,
  );
  assert.equal(layer.spec.kind, 'xyz');
  assert.equal(layer.spec.tiling, 'webMercator');
  assert.deepEqual(layer.spec.subdomains, ['a', 'b', 'c']);
  assert.deepEqual(layer.spec.credit, { text: 'NASA GIBS' });
  assert.deepEqual(layer.spec.rectangle, BOX);
  assert.equal(layer.alpha, 0.8);
  assert.deepEqual(renders, ['recent-imagery-show']);
  assert.deepEqual(renderer.getOwned().a, {
    key: 'S30:2026-09-18',
    kind: 'globe',
    alpha: 0.8,
    split: 'none',
  });
  renderer.showSlot('a', S30, BOX, { alpha: 0.5, splitDirection: 'left' });
  assert.deepEqual(globe.layers, [layer], 'the layer is reused');
  assert.equal(layer.split, 'left');
  // A different day replaces the layer.
  renderer.showSlot('a', L30, BOX);
  assert.equal(layer.removed, true);
  assert.equal(globe.layers.length, 1);
  // VIIRS is a level-9 overview.
  renderer.showSlot('b', VIIRS, BOX, { splitDirection: 'right' });
  assert.equal(globe.layers[1].spec.maxLevel, 9);
  assert.equal(globe.layers[1].split, 'right');
  renderer.setAlpha('b', 7);
  assert.equal(globe.layers[1].alpha, 1, 'alpha clamps to 0–1');
});

test('rapid replacement never owns more than two layers', () => {
  const { renderer, globe } = fixture();
  const days = [S30, L30, VIIRS];
  for (let i = 0; i < 10; i += 1) {
    renderer.showSlot('a', days[i % 3], BOX);
    renderer.showSlot('b', days[(i + 1) % 3], BOX);
    if (i % 4 === 0) renderer.hideSlot('a');
    assert.ok(globe.layers.length <= 2 && renderer.ownedCount() <= 2);
  }
  renderer.hideSlot('a');
  renderer.hideSlot('b');
  assert.equal(globe.layers.length, 0);
});

test('the renderer leaves the surface to the globe port; no host removes the layers; a new port rebuilds them', () => {
  const { renderer, globe, renders } = fixture();
  renderer.showSlot('a', S30, BOX, { alpha: 0.6, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { splitDirection: 'right' });
  const layers = [...globe.layers];
  renders.length = 0;
  renderer.rebind({ collection: {}, kind: 'tileset', globe, tileset: {} });
  assert.deepEqual(globe.layers, layers, 'the port drapes them on the tiles');
  assert.ok(
    layers.every((layer) => layer.drapeOn === 'all'),
    'the renderer never narrows where they drape',
  );
  assert.equal(renderer.getOwned().a.kind, 'tileset');
  assert.deepEqual(renders, ['recent-imagery-rebind'], 'the move gets a frame');
  renderer.rebind({ collection: {}, kind: 'globe', globe: null });
  assert.equal(
    globe.layers.length,
    0,
    'a host with no globe port drapes nothing',
  );
  assert.equal(renderer.showSlot('a', S30, BOX), false);
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  renderer.rebind({ collection: null, kind: 'none', globe });
  assert.equal(globe.layers.length, 0);
  assert.equal(renderer.showSlot('a', S30, BOX), false);
  const other = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  renderer.showSlot('a', S30, BOX, { alpha: 0.6, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { splitDirection: 'right' });
  renderer.rebind({ collection: {}, kind: 'globe', globe: other });
  assert.equal(globe.layers.length, 0);
  assert.deepEqual(
    other.layers.map((layer) => [layer.alpha, layer.split]),
    [
      [0.6, 'left'],
      [1, 'right'],
    ],
  );
  renderer.destroy();
  assert.equal(other.layers.length, 0);
  assert.equal(renderer.showSlot('a', S30, BOX), false, 'destroyed');
});

test('above the tile limit a request defers silently; its settlement asks for exactly one frame', async () => {
  const { renderer, globe, tileFrames } = fixture({ maxTileRequests: 1 });
  renderer.showSlot('a', S30, BOX);
  const [layer] = globe.layers;
  const { pending, fetch } = pendingFetches();
  const first = layer.request(tile(0), fetch);
  assert.ok(first instanceof Promise);
  for (let i = 1; i <= 120; i += 1)
    assert.equal(layer.request(tile(i), fetch), undefined);
  assert.equal(pending.length, 1, 'deferred requests never go out');
  assert.equal(tileFrames(), 0, 'a deferral asks for no frame');
  pending[0]('tile');
  await first;
  assert.equal(tileFrames(), 1, 'the settlement asks for the retry frame');
  assert.ok(layer.request(tile(200), fetch) instanceof Promise);
});

test('both slots share the budget; a renderer deferral or throw frees its slot', async () => {
  const { renderer, globe, tileFrames } = fixture({ maxTileRequests: 1 });
  renderer.showSlot('a', S30, BOX);
  renderer.showSlot('b', L30, BOX);
  const [a, b] = globe.layers;
  const { pending, fetch } = pendingFetches();
  const held = a.request(tile(0), fetch);
  assert.equal(b.request(tile(0), fetch), undefined, 'the other slot waits');
  pending[0]('tile');
  await held;
  // The renderer itself defers: the slot is free at once.
  for (let i = 0; i < 40; i += 1)
    assert.equal(
      b.request(tile(i), () => undefined),
      undefined,
    );
  assert.throws(
    () =>
      a.request(tile(0), () => {
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.ok(b.request(tile(1), fetch) instanceof Promise, 'still room');
  assert.equal(tileFrames(), 1);
  renderer.destroy();
});

test('against the basemap slot a splits left with no second layer, and leaving the swipe only restyles it', () => {
  const { renderer, globe, renders } = fixture();
  renderer.showSlot('a', S30, BOX, { splitDirection: 'left' });
  renderer.hideSlot('b');
  assert.equal(globe.layers.length, 1, 'the basemap is the right side');
  assert.equal(globe.layers[0].split, 'left');
  assert.equal(renderer.getOwned().b, null);
  const [layer] = globe.layers;
  renderer.showSlot('a', S30, BOX, { splitDirection: 'none' });
  assert.deepEqual(globe.layers, [layer], 'no rebuild for a new look');
  assert.equal(layer.split, 'none');
  assert.deepEqual(renders, ['recent-imagery-show', 'recent-imagery-look']);
});

test('replacement imagery uses source-owned tile URLs and credit and tears down normally', () => {
  const { renderer, globe } = fixture({
    tileTemplate: (product, day) =>
      `https://tiles.example/${product}/${day}/{z}/{x}/{y}`,
    creditFor: () => 'Example imagery',
  });
  assert.equal(renderer.showSlot('a', S30, BOX), true);
  const layer = globe.layers[0];
  assert.equal(
    layer.spec.url,
    'https://tiles.example/S30/2026-09-18/{z}/{x}/{y}',
  );
  assert.deepEqual(layer.spec.credit, { text: 'Example imagery' });
  renderer.destroy();
  assert.equal(globe.layers.length, 0);
  assert.equal(layer.removed, true);
});

test('the box preview draws a ground fill and a draped dashed edge, hidden rather than dropped between drags', async () => {
  const draw = fakeDrawPort();
  let box = null;
  const preview = createImageryBoxPreview({}, () => box, { draw });
  const sets = [...draw.sets.values()];
  assert.deepEqual(
    sets.map((r) => [r.kind, r.spec.pickable]),
    [
      ['shapes', false],
      ['lines', false],
    ],
  );
  const [fills, lines] = sets;
  preview.setVisible(true);
  assert.equal(fills.items.size, 0, 'no box yet');
  box = { west: -98, south: 30, east: -98, north: 30 };
  preview.changed();
  assert.equal(fills.items.size, 0, 'a press draws nothing');
  assert.equal(lines.items.size, 0);
  // Dragged along one axis: the edge draws as a line, the fill has no area.
  box = { west: -98, south: 30, east: -97.9, north: 30 };
  preview.changed();
  assert.equal(fills.items.size, 0, 'no fill without an area');
  assert.equal(lines.items.get('edge').show, true, 'the edge along the drag');
  box = { west: -98, south: 30, east: -97.9, north: 30.1 };
  preview.changed();
  const fill = fills.items.get('box');
  assert.deepEqual(fill.geometry.rect, box);
  assert.equal(fill.height, 'clampGround');
  assert.equal(fill.clampTo, 'both');
  assert.deepEqual(fill.fill, [139 / 255, 233 / 255, 1, 0.12]);
  assert.equal(fill.show, true);
  const edge = lines.items.get('edge');
  assert.equal(edge.mode, 'draped');
  assert.equal(edge.clampTo, 'both');
  assert.equal(edge.widthPx, 2);
  assert.deepEqual(edge.style, {
    kind: 'dash',
    color: [139 / 255, 233 / 255, 1, 0.95],
    length: 12,
  });
  assert.equal(edge.positions.length, 5, 'round the corners and back');
  assert.deepEqual(edge.positions[0], edge.positions[4]);
  preview.setVisible(false);
  assert.equal(fills.items.get('box').show, false, 'hidden, kept to move');
  assert.equal(lines.items.get('edge').show, false);
  // The next drag moves it and shows it again.
  box = { west: -97, south: 31, east: -96.5, north: 31.5 };
  preview.setVisible(true);
  assert.deepEqual(fills.items.get('box').geometry.rect, box);
  assert.equal(fills.items.get('box').show, true);
  assert.equal(lines.items.get('edge').show, true);
  // A press with no extent hides the last box.
  box = { west: -97, south: 31, east: -97, north: 31 };
  preview.changed();
  assert.equal(fills.items.get('box').show, false);
  assert.equal(lines.items.get('edge').show, false);
  const gone = preview.destroy();
  assert.equal(preview.destroy(), gone, 'the same promise every time');
  await gone;
  assert.ok(fills.disposed && lines.disposed);
  // Gone: changes after do nothing.
  box = { west: -96, south: 32, east: -95, north: 33 };
  assert.doesNotThrow(() => preview.changed());
});

test('a dateline box drapes one layer on each side of ±180 and removes both', () => {
  const { renderer, globe } = fixture();
  const box = { west: 179, south: 0, east: -179, north: 1 };
  assert.equal(
    renderer.showSlot('a', S30, box, { alpha: 0.4, splitDirection: 'left' }),
    true,
  );
  assert.equal(renderer.ownedCount(), 1);
  assert.equal(globe.layers.length, 2);
  assert.deepEqual(
    globe.layers.map((item) => item.spec.rectangle),
    [
      { west: 179, south: 0, east: 180, north: 1 },
      { west: -180, south: 0, east: -179, north: 1 },
    ],
  );
  assert.equal(globe.layers[0].alpha, 0.4);
  assert.equal(globe.layers[1].alpha, 0.4);
  assert.equal(globe.layers[0].split, 'left');
  assert.equal(globe.layers[1].split, 'left');
  renderer.setAlpha('a', 0.2);
  assert.equal(globe.layers[0].alpha, 0.2);
  assert.equal(globe.layers[1].alpha, 0.2);
  renderer.showSlot('a', S30, box, { alpha: 0.2 });
  assert.equal(globe.added.length, 2, 'the same box does not remount');
  renderer.hideSlot('a');
  assert.equal(globe.layers.length, 0);
});

test('the renderer drapes only the halves the probe allows, and rebind keeps them', () => {
  const { renderer, globe } = fixture();
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  assert.equal(
    renderer.showSlot('a', VIIRS, FIJI_BOX, { availableBoxes: [east] }),
    true,
  );
  assert.deepEqual(
    globe.layers.map((layer) => layer.spec.rectangle),
    [east],
  );
  renderer.showSlot('b', VIIRS, FIJI_BOX, {
    availableBoxes: [east, west],
    splitDirection: 'right',
  });
  assert.deepEqual(
    globe.layers.map((layer) => layer.split),
    ['none', 'right', 'right'],
  );
  assert.equal(globe.layers.length, 3);

  const next = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe: next });
  assert.deepEqual(
    next.layers.map((layer) => layer.spec.rectangle),
    [east, west, east],
  );
  renderer.showSlot('a', VIIRS, FIJI_BOX, { availableBoxes: [west, east] });
  assert.equal(next.layers.length, 4);
  renderer.destroy();
  assert.equal(next.layers.length, 0);
});

test('no allowed half, or halves of another box, drapes nothing', () => {
  const { renderer, globe } = fixture();
  for (const availableBoxes of [[], [BOX]]) {
    assert.equal(
      renderer.showSlot('a', VIIRS, FIJI_BOX, { availableBoxes }),
      false,
    );
    assert.equal(globe.layers.length, 0);
  }
});

test('without per-half evidence a VIIRS dateline box drapes nothing, a plain VIIRS box and an HLS dateline box still drape', () => {
  const { renderer, globe } = fixture();
  assert.equal(renderer.showSlot('a', VIIRS, FIJI_BOX), false);
  assert.equal(globe.layers.length, 0);
  assert.equal(renderer.showSlot('a', VIIRS, BOX), true);
  assert.equal(globe.layers.length, 1);
  assert.equal(renderer.showSlot('b', S30, FIJI_BOX), true);
  assert.equal(globe.layers.length, 3);
  renderer.destroy();
});

test('evidence going from none to empty removes the drape', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, FIJI_BOX);
  assert.equal(globe.layers.length, 2);
  assert.equal(
    renderer.showSlot('a', S30, FIJI_BOX, {
      availableBoxes: [],
      emptyBoxes: nonCrossingBoxes(FIJI_BOX),
    }),
    false,
  );
  assert.equal(globe.layers.length, 0);
  renderer.destroy();
});

test('an HLS dateline day drapes every half not confirmed empty, a VIIRS one only the confirmed halves', () => {
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  for (const [product, expected] of [
    [S30, [west, east]],
    [VIIRS, [east]],
  ]) {
    const { renderer, globe } = fixture();
    renderer.showSlot('a', product, FIJI_BOX, {
      availableBoxes: [east],
      emptyBoxes: [],
    });
    assert.deepEqual(
      globe.layers.map((layer) => layer.spec.rectangle),
      expected,
    );
    renderer.destroy();
  }
});

test('a probe that narrows or widens a dateline drape keeps the layer of the unchanged half', () => {
  const renderer = createRecentImageryRenderer({
    tileTemplate: gibsTemplate,
    creditFor,
  });
  const globe = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  const layerFor = (box) =>
    globe.layers.find((layer) => boxKey(layer.spec.rectangle) === boxKey(box));

  // An HLS day drapes both halves before its probe answers.
  renderer.showSlot('a', S30, FIJI_BOX, { alpha: 0.4, splitDirection: 'left' });
  const kept = layerFor(west);
  assert.ok(kept);
  const added = globe.added.length;

  // The probe confirms the east half empty: only the east layer goes.
  renderer.showSlot('a', S30, FIJI_BOX, {
    alpha: 0.4,
    splitDirection: 'left',
    availableBoxes: [west],
    emptyBoxes: [east],
  });
  assert.equal(kept.removed, false, 'the west layer survives the narrowing');
  assert.equal(globe.added.length, added, 'narrowing adds no layer');
  assert.equal(layerFor(east), undefined);

  // A later probe admits east again: only the east layer is added.
  renderer.showSlot('a', S30, FIJI_BOX, {
    alpha: 0.4,
    splitDirection: 'left',
    availableBoxes: [west, east],
    emptyBoxes: [],
  });
  assert.equal(kept.removed, false, 'the west layer survives the widening');
  assert.equal(globe.added.length, added + 1);
  assert.equal(kept.alpha, 0.4);
  assert.equal(kept.split, 'left');
  renderer.destroy();
});

test('widening slot a over the dateline keeps it below slot b on both sides', () => {
  const { renderer, globe } = fixture();
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  const topOn = (box) =>
    globe.layers
      .filter((layer) => boxKey(layer.spec.rectangle) === boxKey(box))
      .at(-1)
      .spec.url.includes('S30')
      ? 'A'
      : 'B';
  renderer.showSlot('a', S30, FIJI_BOX, { emptyBoxes: [east] });
  renderer.showSlot('b', L30, FIJI_BOX, { emptyBoxes: [] });
  assert.deepEqual([topOn(west), topOn(east)], ['B', 'B']);
  renderer.showSlot('a', S30, FIJI_BOX, { emptyBoxes: [] });
  assert.deepEqual([topOn(west), topOn(east)], ['B', 'B']);
  renderer.destroy();
});

test('the drag preview draws a wrapped fill and outline across the dateline', async () => {
  const draw = fakeDrawPort();
  let box = { west: 179, south: 0, east: 179, north: 0 };
  const preview = createImageryBoxPreview({}, () => box, { draw });
  const [fills, outlines] = draw.sets.values();
  preview.setVisible(true);

  box = { ...box, east: -179 };
  preview.changed();
  assert.equal(fills.items.size, 0);
  assert.equal(outlines.items.get('edge').show, true);
  assert.deepEqual(
    outlines.items.get('edge').positions[1],
    fromDegrees(-179, 0),
  );

  box = { ...box, north: 1 };
  preview.changed();
  assert.equal(fills.items.get('box').show, true);
  assert.deepEqual(fills.items.get('box').geometry.rect, box);
  const edge = outlines.items.get('edge');
  assert.equal(edge.show, true);
  assert.deepEqual(edge.positions, [
    fromDegrees(179, 0),
    fromDegrees(-179, 0),
    fromDegrees(-179, 1),
    fromDegrees(179, 1),
    fromDegrees(179, 0),
  ]);
  await preview.destroy();
});

const S2A = {
  key: 'S2:2026-09-18',
  product: 'S2',
  day: '2026-09-18',
  granules: [{ id: 'scene-a' }],
};
const S2B = {
  key: 'S2:2026-09-13',
  product: 'S2',
  day: '2026-09-13',
  granules: [{ id: 'scene-b' }],
};

test('an S2 day drapes through fetchTile, not a GIBS URL', async () => {
  const calls = [];
  const bytes = new ArrayBuffer(8);
  const cog = {
    tile: async (req, signal) => {
      calls.push({ req, signal });
      return { bytes, drawn: true };
    },
  };
  const { renderer, globe } = fixture({ cog });
  assert.equal(renderer.showSlot('a', S2A, BOX), true);
  const { spec } = globe.layers[0];
  assert.match(spec.url, /^cog:\/\//);
  assert.equal(spec.maxLevel, 16);
  assert.deepEqual(spec.rectangle, BOX);
  const signal = new AbortController().signal;
  const result = await spec.fetchTile({ tile: tile(3), url: spec.url, signal });
  assert.deepEqual(result, { bytes, contentType: 'image/png' });
  assert.deepEqual(calls[0].req, {
    // The globe port's `level` is the worker's `z`.
    tile: { x: 3, y: 0, z: 1 },
    scenes: S2A.granules,
  });
  assert.equal(calls[0].signal, signal);
  assert.equal(globe.layers.length, 1, 'HLS keeps its URL path');
  renderer.showSlot('b', S30, BOX);
  assert.equal(globe.layers[1].spec.fetchTile, undefined);
});

test('a box is drawn from the zoom where it spans 64 pixels, never coarser', () => {
  // Web Mercator tiles are 256 px: 0.1 degrees is 36 px at z9, 73 px at z10.
  assert.equal(minDrapeLevel(BOX, 16), 10);
  // A 7 km box over Doha: 51 px at z10, 102 px at z11.
  const doha = { west: 51.6, south: 25.0, east: 51.67, north: 25.07 };
  assert.equal(minDrapeLevel(doha, 16), 11);
  // The largest box the 10 m tier allows, about 200 km a side.
  const wide = { west: 50.0, south: 24.5, east: 51.8, north: 26.1 };
  assert.equal(minDrapeLevel(wide, 16), 6);
  // A thin half of a box split at the antimeridian is measured by its
  // height: 1 degree of latitude is 48 px at z6, 95 px at z7.
  const sliver = { west: 179.97, south: -18, east: 180, north: -17 };
  assert.equal(minDrapeLevel(sliver, 16), 7);
  // Never above the product's finest level.
  assert.equal(
    minDrapeLevel({ west: 0, south: 0, east: 1e-6, north: 1e-6 }, 16),
    16,
  );
});

test('an S2 day asks for no tiles where its box is a speck; GIBS days are unchanged', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S2A, BOX);
  const { spec } = globe.layers[0];
  // Each S2 tile is a COG read through the worker: one for a box a few
  // pixels wide costs as much as a full one and draws nothing visible.
  assert.equal(spec.minLevel, 10);
  assert.equal(spec.hiddenBelowMinLevel, true);
  renderer.showSlot('b', S30, BOX);
  assert.equal(globe.layers[1].spec.minLevel, 0);
  assert.equal(globe.layers[1].spec.hiddenBelowMinLevel, undefined);
});

test('both halves of a dateline box appear at the zoom of the whole box', () => {
  const { renderer, globe } = fixture();
  // 0.9 + 0.1 degrees across ±180, 0.01 degrees tall: as one 1-degree box it
  // spans 64 px at z7, so neither half waits for its own, finer zoom.
  renderer.showSlot('a', S2A, {
    west: 179.1,
    south: 0,
    east: -179.9,
    north: 0.01,
  });
  assert.deepEqual(
    globe.layers.map((layer) => layer.spec.minLevel),
    [7, 7],
  );
});

test('an undrawn tile answers missing', async () => {
  const { renderer, globe } = fixture({
    cog: { tile: async () => ({ bytes: null, drawn: false }) },
  });
  renderer.showSlot('a', S2A, BOX);
  const { spec } = globe.layers[0];
  assert.deepEqual(await spec.fetchTile({ tile: tile(1), url: spec.url }), {
    missing: true,
  });
});

test('a cancelled tile answers missing and is not cached for another day', async () => {
  const requests = [];
  const cog = {
    tile: (req, signal) =>
      new Promise((resolve, reject) => {
        requests.push(req);
        signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
        if (req.scenes[0].id === 'scene-b')
          resolve({ bytes: new ArrayBuffer(1), drawn: true });
      }),
  };
  const { renderer, globe } = fixture({ cog });
  renderer.showSlot('a', S2A, BOX);
  const first = globe.layers[0];
  const controller = new AbortController();
  const pending = first.spec.fetchTile({
    tile: tile(2),
    url: first.spec.url,
    signal: controller.signal,
  });
  controller.abort();
  assert.deepEqual(await pending, { missing: true });
  renderer.showSlot('a', S2B, BOX);
  assert.equal(first.removed, true);
  const second = globe.layers[0];
  assert.notEqual(second, first);
  const result = await second.spec.fetchTile({
    tile: tile(2),
    url: second.spec.url,
    signal: new AbortController().signal,
  });
  assert.equal(result.contentType, 'image/png');
  assert.equal(requests[1].scenes[0].id, 'scene-b');
});

test('a worker error answers missing and warns once per candidate', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const { renderer, globe } = fixture({
      cog: {
        tile: async () => {
          throw new Error('worker blew up');
        },
      },
    });
    renderer.showSlot('a', S2A, BOX);
    const { spec } = globe.layers[0];
    for (const x of [1, 2, 3]) {
      assert.deepEqual(await spec.fetchTile({ tile: tile(x), url: spec.url }), {
        missing: true,
      });
    }
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = original;
  }
});

test('the drape credit names Copernicus and Earth Search with the scene year', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S2A, BOX);
  assert.deepEqual(globe.layers[0].spec.credit, {
    text: 'Contains modified Copernicus Sentinel data 2026 · Earth Search',
  });
  assert.equal(creditFor(S30), 'NASA GIBS');
  assert.equal(creditFor(VIIRS), 'NASA GIBS');
});

test('a draped 10 m day keeps Copernicus off the map credit line; Data attribution lists it', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S2A, BOX);
  const shown = [];
  const viewer = bindFakeCesiumCredits({
    creditDisplay: { addStaticCredit: (credit) => shown.push(credit) },
  });
  registerDataCredits(viewer);
  rendererOf(viewer).credits.addStatic(globe.layers[0].spec.credit);
  const copernicus = (credit) => /Copernicus Sentinel data/.test(credit.html);
  assert.deepEqual(
    shown.filter((credit) => credit.showOnScreen && copernicus(credit)),
    [],
    'nothing Copernicus on the credit line',
  );
  assert.ok(
    shown.some((credit) => !credit.showOnScreen && copernicus(credit)),
    'the Data attribution list carries the Copernicus credit',
  );
  assert.ok(
    DATA_CREDITS.some(
      (entry) => entry.key === 'copernicus-sentinel' && entry.inline !== true,
    ),
  );
});

test('a too-large box drapes no S2 layer', () => {
  const { renderer, globe } = fixture();
  const big = { west: 0, south: 0, east: 4, north: 4 };
  assert.equal(renderer.showSlot('a', S2A, big), false);
  assert.equal(globe.layers.length, 0);
  assert.equal(renderer.getOwned().a, null);
});

test('export of an S2 day asks the worker at native size up to 4096 px', async () => {
  const calls = [];
  const answer = { bytes: new ArrayBuffer(8), drawn: true };
  const cog = {
    tile: async () => ({ bytes: null, drawn: false }),
    exportImage: async (req, signal) => {
      calls.push({ req, signal });
      return answer;
    },
  };
  const { renderer } = fixture({ cog });
  const signal = new AbortController().signal;
  assert.equal(
    await renderer.exportImage(S2A, BOX, {
      scale: '10 m per pixel',
      signal,
    }),
    answer,
  );
  assert.deepEqual(calls, [
    {
      req: {
        box: BOX,
        scenes: S2A.granules,
        credit:
          'Contains modified Copernicus Sentinel data 2026 · Earth Search',
        scale: '10 m per pixel',
      },
      signal,
    },
  ]);
  // 4096 px is the default; HLS and VIIRS days are not the worker's.
  await renderer.exportImage(S2A, BOX);
  assert.equal(await renderer.exportImage(S30, BOX), null);
  assert.equal(await renderer.exportImage(VIIRS, BOX), null);
  assert.equal(calls.length, 2);
});

/** A 2D canvas stand-in: the image data the hatch is put into. */
function fakeCanvas(size = 256) {
  let put = null;
  return {
    width: size,
    height: size,
    getContext: () => ({
      createImageData: (width, height) => ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: (image) => {
        put = image;
      },
    }),
    alphaAt: (x, y) => put?.data[(y * size + x) * 4 + 3] ?? 0,
    painted: () =>
      put ? put.data.some((v, i) => i % 4 === 3 && v > 0) : false,
  };
}

const WEST_HALF = { west: -180, south: -90, east: 0, north: 90 };
const LEFT_CLOUD = { cols: 2, rows: 1, cloud: Uint8Array.from([1, 0]) };

test('a hatch tile fills only the cloud cells, in diagonal stripes', () => {
  // Geographic level 0, tile 0 is exactly the box: its left half is cloud.
  const canvas = fakeCanvas();
  hatchTile(LEFT_CLOUD, WEST_HALF, { x: 0, y: 0, level: 0 }, canvas);
  let left = 0;
  let right = 0;
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      if (!canvas.alphaAt(x, y)) continue;
      if (x < 128) left += 1;
      else right += 1;
    }
  assert.equal(right, 0, 'the clear cell stays empty');
  assert.ok(left > 0 && left < 128 * 256, 'stripes, not a solid fill');
});

test('hatch stripes run on across neighbouring tiles without a break', () => {
  // Level 1 tiles 0 and 1 split the western hemisphere; all of it is cloud.
  const allCloud = { cols: 1, rows: 1, cloud: Uint8Array.from([1]) };
  const left = fakeCanvas();
  const right = fakeCanvas();
  hatchTile(allCloud, WEST_HALF, { x: 0, y: 0, level: 1 }, left);
  hatchTile(allCloud, WEST_HALF, { x: 1, y: 0, level: 1 }, right);
  // Side by side the two tiles are one 512 px strip: a stripe that leaves
  // the left tile's last column enters the right tile's first one.
  for (let y = 0; y < 256; y++) {
    const joined = (x) =>
      x < 256 ? left.alphaAt(x, y) > 0 : right.alphaAt(x - 256, y) > 0;
    for (let x = 250; x < 262; x++)
      assert.equal(
        joined(x),
        joined(x + 7),
        `stripe breaks at row ${y}, column ${x}`,
      );
  }
});

test('a hatch tile outside the box draws nothing', () => {
  const canvas = fakeCanvas();
  // Tile 1 at level 0 is the eastern hemisphere.
  hatchTile(LEFT_CLOUD, WEST_HALF, { x: 1, y: 0, level: 0 }, canvas);
  assert.equal(canvas.painted(), false);
});

test('clouds hatch above the slot’s picture with its split and go with it', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, BOX, {
    splitDirection: 'left',
    clouds: LEFT_CLOUD,
  });
  assert.equal(globe.layers.length, 2);
  const [picture, hatch] = globe.layers;
  assert.equal(picture.spec.kind, 'xyz');
  assert.equal(hatch.spec.kind, 'canvas');
  assert.equal(hatch.spec.tiling, 'geographic');
  assert.deepEqual(hatch.spec.rectangle, BOX);
  assert.equal(hatch.split, 'left');
  // Opacity dims the picture, never the hatching.
  renderer.setAlpha('a', 0.3);
  assert.equal(picture.alpha, 0.3);
  assert.equal(hatch.alpha, 1);
  renderer.showSlot('a', S30, BOX, {
    splitDirection: 'right',
    clouds: LEFT_CLOUD,
  });
  assert.deepEqual(
    globe.layers,
    [picture, hatch],
    'the same mask keeps its layer',
  );
  assert.equal(hatch.split, 'right');
  renderer.showSlot('a', S30, BOX, { splitDirection: 'right', clouds: null });
  assert.equal(hatch.removed, true);
  assert.deepEqual(globe.layers, [picture]);
  renderer.showSlot('a', S30, BOX, { clouds: LEFT_CLOUD });
  renderer.hideSlot('a');
  assert.deepEqual(globe.layers, []);
});

test('an S2 day’s hatching hides with its picture when zoomed out', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S2A, BOX, { clouds: LEFT_CLOUD });
  const [picture, hatch] = globe.layers;
  assert.equal(picture.spec.minLevel, 10);
  // Geographic hatch tiles are twice a Web Mercator tile's size at a level,
  // so one level up hides them at the same globe level as the picture.
  assert.equal(hatch.spec.minLevel, 9);
  assert.equal(hatch.spec.hiddenBelowMinLevel, true);
  renderer.showSlot('b', S30, BOX, { clouds: LEFT_CLOUD });
  const s30Hatch = globe.layers.at(-1);
  assert.equal(s30Hatch.spec.kind, 'canvas');
  assert.equal(s30Hatch.spec.hiddenBelowMinLevel, undefined);
});

test('a mask with no cloud cell adds no hatch layer', () => {
  const { renderer, globe } = fixture();
  const clear = { cols: 2, rows: 1, cloud: Uint8Array.from([0, 0]) };
  renderer.showSlot('a', S30, BOX, { clouds: clear });
  assert.equal(globe.layers.length, 1);
});

test('a dateline box hatches each side of ±180 above both picture halves', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, FIJI_BOX, { clouds: LEFT_CLOUD });
  const kinds = globe.layers.map((layer) => layer.spec.kind);
  assert.deepEqual(kinds, ['xyz', 'xyz', 'canvas', 'canvas']);
  assert.deepEqual(
    globe.layers.slice(2).map((layer) => layer.spec.rectangle),
    nonCrossingBoxes(FIJI_BOX),
  );
});

test('a rebuilt globe port gets the hatching back', () => {
  const { renderer } = fixture();
  renderer.showSlot('a', S30, BOX, { clouds: LEFT_CLOUD });
  const next = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe: next });
  assert.deepEqual(
    next.layers.map((layer) => layer.spec.kind),
    ['xyz', 'canvas'],
  );
});

// ---- display presets (recipes) ----------------------------------------------
const preset = (recipe, products = ['S30', 'L30']) => ({
  id: 'p',
  label: 'Preset',
  kinds: ['optical'],
  products,
  notes: 'Notes.',
  recipe,
});

test('specFor with a layer recipe swaps the GIBS layer', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, BOX, {
    display: preset({ type: 'layer', gibsLayer: 'OTHER_LAYER' }),
  });
  const [layer] = globe.layers;
  assert.match(layer.spec.url, /\/OTHER_LAYER\/default\/2026-09-18\//);
  assert.equal(layer.spec.tileTransform, undefined);
});

test('a layer recipe with a layer per product draws the day its own', () => {
  const { renderer, globe } = fixture();
  const display = preset({
    type: 'layer',
    gibsLayer: { S30: 'S30_OTHER', L30: 'L30_OTHER' },
  });
  renderer.showSlot('a', S30, BOX, { display, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { display, splitDirection: 'right' });
  const [a, b] = globe.layers;
  assert.match(a.spec.url, /\/S30_OTHER\/default\/2026-09-18\//);
  assert.match(b.spec.url, /\/L30_OTHER\/default\/2026-09-16\//);
});

test('specFor with a channels recipe adds a tile transform', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, BOX, {
    display: preset({ type: 'channels', expr: { grey: 'r' } }),
  });
  const [layer] = globe.layers;
  assert.equal(layer.spec.url, gibsTemplate('S30', '2026-09-18'));
  assert.equal(typeof layer.spec.tileTransform, 'function');
});

test('before/after: the side that cannot make the preset draws true colour', () => {
  const { renderer, globe } = fixture();
  const display = preset({ type: 'layer', gibsLayer: 'OTHER_LAYER' }, ['S30']);
  renderer.showSlot('a', S30, BOX, { display, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { display, splitDirection: 'right' });
  const [a, b] = globe.layers;
  assert.match(a.spec.url, /OTHER_LAYER/);
  assert.equal(b.spec.url, gibsTemplate('L30', '2026-09-16'));
});

test('a new preset on the same day redraws the slot', () => {
  const { renderer, globe } = fixture();
  renderer.showSlot('a', S30, BOX, {});
  const first = globe.layers[0];
  renderer.showSlot('a', S30, BOX, {
    display: preset({ type: 'layer', gibsLayer: 'OTHER_LAYER' }),
  });
  assert.equal(globe.layers.includes(first), false);
  assert.match(globe.layers.at(-1).spec.url, /OTHER_LAYER/);
});

test('a bands preset sends its bands with each COG tile request', async () => {
  const calls = [];
  const cog = {
    tile: async (req) => {
      calls.push(req);
      return { bytes: new ArrayBuffer(8), drawn: true };
    },
  };
  const { renderer, globe } = fixture({ cog });
  const ramp = [
    [-1, '#000000'],
    [1, '#00ff00'],
  ];
  renderer.showSlot('a', S2A, BOX, {
    display: preset({ type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp }, [
      'S2',
    ]),
  });
  const { spec } = globe.layers[0];
  await spec.fetchTile({ tile: tile(3), url: spec.url });
  assert.deepEqual(calls[0].display, { bands: ['nir', 'red'], op: 'nd', ramp });
  // A day the preset does not name draws as before: no display sent.
  renderer.showSlot('b', S2B, BOX, {
    display: preset({ type: 'layer', gibsLayer: 'OTHER_LAYER' }, ['S30']),
  });
  await globe.layers[1].spec.fetchTile({ tile: tile(3), url: spec.url });
  assert.equal('display' in calls[1], false);
});

test('export of an S2 day sends the bands preset the map draws with', async () => {
  const calls = [];
  const cog = {
    tile: async () => ({ bytes: null, drawn: false }),
    exportImage: async (req) => {
      calls.push(req);
      return { bytes: new ArrayBuffer(8), drawn: true };
    },
  };
  const { renderer } = fixture({ cog });
  const ramp = [
    [-1, '#000000'],
    [1, '#00ff00'],
  ];
  const bands = { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp };
  await renderer.exportImage(S2A, BOX, { display: preset(bands, ['S2']) });
  assert.deepEqual(calls[0].display, { bands: ['nir', 'red'], op: 'nd', ramp });
  // A preset the day cannot make, or none, exports its own picture.
  await renderer.exportImage(S2A, BOX, { display: preset(bands, ['S30']) });
  await renderer.exportImage(S2A, BOX);
  assert.equal('display' in calls[1], false);
  assert.equal('display' in calls[2], false);
});

test('a day that cannot make the pick draws the first registered preset it can', (t) => {
  t.after(() => resetRecentImageryExtensionsForTests());
  registerRecentImageryExtensions({
    products: {},
    displays: [
      {
        id: 'own',
        label: 'Own',
        kinds: ['optical'],
        products: ['S30'],
        notes: 'Notes.',
        recipe: { type: 'layer', gibsLayer: 'S30_ALT' },
      },
      {
        id: 'alt',
        label: 'Alt',
        kinds: ['optical'],
        products: ['L30'],
        notes: 'Notes.',
        recipe: { type: 'layer', gibsLayer: 'L30_ALT' },
      },
    ],
  });
  const { renderer, globe } = fixture();
  const display = displayFor('own');
  renderer.showSlot('a', S30, BOX, { display, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { display, splitDirection: 'right' });
  const [a, b] = globe.layers;
  assert.match(a.spec.url, /S30_ALT/);
  assert.match(b.spec.url, /L30_ALT/);
});

test('an hour of frames draws its open step and redraws when the step moves', () => {
  registerRecentImageryExtensions({
    products: {
      GX: {
        label: 'GX',
        name: 'Weather test',
        source: 'weather',
        sensor: 'Test imager',
        resolutionM: 1000,
        gibsLayer: 'TEST_GEO_LAYER',
        maxLevel: 7,
        format: 'png',
        cmrCollection: null,
        overview: true,
        kind: 'weather',
        cloud: false,
        linkLetter: 'W',
        credit: 'Test credit',
        frames: { stepMinutes: 10, hours: 6, latencyMinutes: 30 },
      },
    },
  });
  try {
    const { renderer, globe } = fixture();
    const hour = {
      key: 'GX:2026-12-14T17',
      product: 'GX',
      day: '2026-12-14',
      hour: 17,
      granules: [],
    };
    renderer.showSlot('a', { ...hour, minute: 20 }, BOX, {});
    const first = globe.layers[0];
    assert.match(first.spec.url, /\/default\/2026-12-14T17:20:00Z\//);
    renderer.showSlot('a', { ...hour, minute: 20 }, BOX, {});
    assert.equal(globe.layers[0], first);
    renderer.showSlot('a', { ...hour, minute: 30 }, BOX, {});
    assert.equal(globe.layers.includes(first), false);
    assert.match(globe.layers[0].spec.url, /\/default\/2026-12-14T17:30:00Z\//);
  } finally {
    resetRecentImageryExtensionsForTests();
  }
});

test('a layer recipe with its own level draws that grid and stops there', () => {
  const { renderer, globe } = fixture();
  const display = preset({
    type: 'layer',
    gibsLayer: { S30: 'S30_COARSE', L30: 'L30_OTHER' },
    maxLevel: { S30: 6 },
  });
  renderer.showSlot('a', S30, BOX, { display, splitDirection: 'left' });
  renderer.showSlot('b', L30, BOX, { display, splitDirection: 'right' });
  const [a, b] = globe.layers;
  assert.match(
    a.spec.url,
    /\/S30_COARSE\/default\/2026-09-18\/GoogleMapsCompatible_Level6\//,
  );
  assert.equal(a.spec.maxLevel, 6);
  // The product without a level of its own keeps the product's grid.
  assert.match(b.spec.url, /GoogleMapsCompatible_Level12\//);
});

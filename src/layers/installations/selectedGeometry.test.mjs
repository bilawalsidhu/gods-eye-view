import test from 'node:test';
import assert from 'node:assert/strict';
import { installationsLayerHarness } from '../../testSupport/installationsLayerHarness.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { createIngestion } from './ingestion.js';
import { createLifecycle } from './lifecycle.js';
import { createSelection } from './selection.js';
import { createInstallationSource, installationTileZoom } from './source.js';

const SELECTED = 'osm:military:w123';
const OTHER = 'osm:military:w456';

/** A closed square ring of `[lon, lat]` from its south-west corner. */
const square = (west, south, size) => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
  [west, south],
];

/** One tile fragment of a mapped area, as the tile decoder gives it. */
const fragment = (featureKey, ring, tileZoom) => ({
  featureKey,
  footprint: ring,
  tileZoom,
  kind: 'installation',
  class: 'military_land',
  name: 'Mapped military area',
  sources: [{ name: 'OpenStreetMap tiles', id: String(featureKey) }],
});

/** One site of the bundled names pack: a named point without a footprint. */
const namedPoint = (osmKey, name, longitude, latitude, areaM2) => ({
  id: `osm:military:${osmKey}`,
  osmKey,
  name,
  longitude,
  latitude,
  bbox: [longitude - 0.1, latitude - 0.1, longitude + 0.1, latitude + 0.1],
  class: 'range',
  areaM2,
  kind: 'installation',
  namedArea: true,
  pointOnly: true,
  validation: 'unreviewed',
  sources: [{ name: 'OpenStreetMap', id: osmKey }],
});

// A training area at 49.7° N, 11.9° E and a second site one degree east of it.
const CLOSE = { south: 49.6, west: 11.8, north: 49.8, east: 13 };
// Eight degrees across: more z9 tiles than the cap, so bundled points only.
const PAST_TILE_CAP = { south: 46, west: 8, north: 54, east: 16 };
const GLOBAL = { south: -10, west: -60, north: 80, east: 80 };

/**
 * The layer's rendering, selection and ingestion over the real installation
 * source, whose map tiles and names pack are given here. `load(box)` is one
 * settled camera view; `tileReads` counts the tile fetches it made. With
 * `clipCloseTiles` a view closer than z9 gets a corner of the selected area.
 */
function harness(t, { clipCloseTiles = false } = {}) {
  const previousDocument = globalThis.document;
  globalThis.document = new EventTarget();
  const h = installationsLayerHarness(t, []);
  const { state, ctx, parts } = h;
  const names = [
    namedPoint('w123', 'Truppenübungsplatz', 11.9, 49.7, 2e8),
    namedPoint('w456', 'Kaserne', 12.9, 49.7, 1e6),
  ];
  const tileReads = [];
  let tileGate = null;
  ctx.source = createInstallationSource({
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 'OVERPASS_NOT_CONFIGURED' }), {
        status: 503,
      }),
    loadNames: async () => ({
      records: names,
      byId: new Map(names.map((record) => [record.osmKey, record])),
    }),
    mapTiles: {
      clear() {},
      async fetchBounds(box, { zoom, signal }) {
        tileReads.push({ box, zoom });
        await tileGate;
        signal?.throwIfAborted();
        return {
          partial: false,
          tiles: [
            {
              military: [
                // A close view's tiles hold only the part of the area in view.
                fragment(
                  1232,
                  clipCloseTiles && zoom > 9
                    ? square(11.89, 49.69, 0.02)
                    : square(11.85, 49.65, 0.1),
                  zoom,
                ),
                fragment(4562, square(12.89, 49.69, 0.02), zoom),
              ],
            },
          ],
        };
      },
    },
  });
  let box = CLOSE;
  ctx.services.ground.resolveGroundFloorCellsBounded = async () => {};
  ctx.services.picking = { registerPickOwner() {}, unregisterPickOwner() {} };
  parts.viewport = {
    loadArea: () => ({ box, coverage: { kind: 'viewport' } }),
    clearUnavailableRetry() {},
    scheduleUnavailableRetry() {},
  };
  parts.ingestion = createIngestion(ctx);
  parts.selection = createSelection(ctx);
  const lifecycle = createLifecycle(ctx).methods;
  const input = fakeInput(state.viewer);
  parts.selection.installInteraction(state.viewer);
  t.after(() => {
    parts.selection.destroy();
    state.clickSubscription?.();
    input.destroy();
    h.dispose();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  const set = (name) => h.draw.set(state.sets[name].id);
  return {
    state,
    parts,
    lifecycle,
    tileReads,
    /** Hold tile reads until the returned release is called. */
    holdTiles() {
      let release;
      tileGate = new Promise((resolve) => (release = resolve));
      return () => {
        tileGate = null;
        release();
      };
    },
    async load(next) {
      box = next;
      await parts.ingestion.loadInstallations();
      await state.footprintLookup?.done;
    },
    fills: () => [...set('fills').items.values()],
    fillWrites: () => set('fills').writes,
    outlinesOf: (id) =>
      [...set('outlines').items.values()].filter(
        (item) => item.meta.installationId === id,
      ),
    /** A click on empty map: nothing drawn under it. */
    clickEmptyMap: () => input.tap({ x: 640, y: 400 }),
  };
}

/** The selected site's footprint fill and outline are both drawn. */
function assertHighlighted(h) {
  assert.equal(h.state.selectedId, SELECTED);
  const fills = h.fills();
  assert.equal(fills.length, 1, 'the footprint fill is drawn');
  assert.equal(fills[0].meta.installationId, SELECTED);
  assert.equal(h.outlinesOf(SELECTED).length, 1, 'the outline is drawn');
}

test('the selected site keeps its fill and outline out past the tile cap, back in, and loses them on deselect', async (t) => {
  const h = harness(t);
  await h.load(CLOSE);
  assert.equal(h.parts.selection.selectRecord(SELECTED), true);
  assertHighlighted(h);
  assert.equal(h.outlinesOf(OTHER).length, 1);
  const drawn = h.fills()[0];
  const writes = h.fillWrites();
  const outline = h.outlinesOf(SELECTED)[0];

  for (const wide of [PAST_TILE_CAP, GLOBAL]) {
    assert.equal(installationTileZoom(wide), null, 'no tile zoom fits');
    await h.load(wide);
    assertHighlighted(h);
    assert.equal(h.fills()[0], drawn, 'the same fill, not drawn again');
    assert.equal(h.fillWrites(), writes);
    assert.equal(h.outlinesOf(SELECTED)[0], outline, 'the same outline');
    // Every other site thins to its bundled point as before.
    const other = h.state.recordById.get(OTHER);
    assert.ok(!other || other.pointOnly, 'a bundled point, or thinned out');
    assert.equal(h.outlinesOf(OTHER).length, 0);
    assert.equal(
      h.state.records.filter((record) => record.id === SELECTED).length,
      1,
      'the kept record replaces the bundled point, not joins it',
    );
  }

  await h.load(CLOSE);
  assertHighlighted(h);
  assert.equal(h.outlinesOf(OTHER).length, 1);

  await h.load(PAST_TILE_CAP);
  h.clickEmptyMap();
  assert.equal(h.state.selectedId, null);
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
  assert.equal(h.state.selectedGeometry, null, 'nothing is kept');
  assert.ok(!h.state.retained);
  assert.equal(
    h.state.recordById.get(SELECTED).pointOnly,
    true,
    'the bundled point is back at once',
  );

  // The next wide view has the site as its bundled point again.
  await h.load(GLOBAL);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
});

test('selecting another site moves the kept geometry to it', async (t) => {
  const h = harness(t);
  await h.load(CLOSE);
  h.parts.selection.selectRecord(SELECTED);
  h.parts.selection.selectRecord(OTHER);
  assert.equal(h.state.selectedGeometry.id, OTHER);
  await h.load(PAST_TILE_CAP);
  assert.equal(h.state.selectedId, OTHER);
  assert.equal(h.fills().length, 1);
  assert.equal(h.fills()[0].meta.installationId, OTHER);
  assert.equal(h.outlinesOf(OTHER).length, 1);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
});

test('the kept geometry leaves with a view that no longer holds the site', async (t) => {
  const h = harness(t);
  await h.load(CLOSE);
  h.parts.selection.selectRecord(SELECTED);
  await h.load({ south: -40, west: 100, north: -20, east: 140 });
  assert.equal(h.state.selectedId, null);
  assert.equal(h.fills().length, 0);
  assert.equal(h.state.selectedGeometry, null);
});

test('turning the layer off drops the kept geometry and never revives it', async (t) => {
  const h = harness(t);
  h.lifecycle.enable();
  await h.load(CLOSE);
  h.parts.selection.selectRecord(SELECTED);
  await h.load(PAST_TILE_CAP);
  assertHighlighted(h);
  h.lifecycle.disable();
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
  assert.equal(h.state.selectedGeometry, null);
  assert.ok(!h.state.retained);
  assert.ok(!h.state.footprintLookup);
  h.lifecycle.enable();
  await h.load(PAST_TILE_CAP);
  assert.equal(h.state.selectedId, null);
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
  h.lifecycle.disable();
});

test('a site selected past the tile cap draws the footprint found in the tiles around it', async (t) => {
  const h = harness(t);
  await h.load(PAST_TILE_CAP);
  assert.equal(h.tileReads.length, 0);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
  assert.equal(h.parts.selection.selectRecord(SELECTED), true);
  assert.equal(h.fills().length, 0, 'a bare point until the tiles answer');
  await h.state.footprintLookup.done;
  assert.ok(!h.state.footprintLookup, 'the finished lookup is let go');
  assert.equal(h.tileReads.length, 1, 'one lookup for the selection');
  assertHighlighted(h);
  const record = h.state.recordById.get(SELECTED);
  assert.equal(record.name, 'Truppenübungsplatz');
  assert.deepEqual([record.longitude, record.latitude], [11.9, 49.7]);
  assert.equal(h.outlinesOf(OTHER).length, 0, 'no other site gains geometry');

  // It holds through the next wide refresh without another lookup.
  const drawn = h.fills()[0];
  await h.load(GLOBAL);
  assertHighlighted(h);
  assert.equal(h.fills()[0], drawn);
  assert.equal(h.tileReads.length, 1);
});

test('deselecting while the footprint lookup runs aborts it and draws nothing', async (t) => {
  const h = harness(t);
  await h.load(PAST_TILE_CAP);
  const release = h.holdTiles();
  h.parts.selection.selectRecord(SELECTED);
  const lookup = h.state.footprintLookup;
  assert.equal(lookup.id, SELECTED);
  h.clickEmptyMap();
  assert.equal(h.state.selectedId, null);
  assert.equal(lookup.abort.signal.aborted, true);
  assert.equal(h.state.footprintLookup, null);
  release();
  await lookup.done;
  assert.equal(h.fills().length, 0);
  assert.equal(h.state.selectedGeometry, null);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
});

test('a footprint a close view clipped is read whole once the view is past the tile cap', async (t) => {
  const h = harness(t, { clipCloseTiles: true });
  const lonSpan = () => {
    const lons = h.fills()[0].geometry.rings[0].map((point) => point.lon);
    return Math.max(...lons) - Math.min(...lons);
  };
  await h.load(CLOSE);
  h.parts.selection.selectRecord(SELECTED);
  assert.ok(Math.abs(lonSpan() - 0.02) < 1e-9, 'the close view has a corner');
  const reads = h.tileReads.length;
  await h.load(PAST_TILE_CAP);
  assertHighlighted(h);
  assert.ok(Math.abs(lonSpan() - 0.1) < 1e-9, 'the whole area');
  assert.equal(h.tileReads.length, reads + 1);
  assert.equal(h.tileReads.at(-1).zoom, 9);
  // Whole already: further wide views read nothing more.
  await h.load(GLOBAL);
  assertHighlighted(h);
  assert.ok(Math.abs(lonSpan() - 0.1) < 1e-9);
  assert.equal(h.tileReads.length, reads + 1);
  h.clickEmptyMap();
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
  assert.equal(h.state.selectedGeometry, null);
});

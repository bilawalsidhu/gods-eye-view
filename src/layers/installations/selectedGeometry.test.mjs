import test from 'node:test';
import assert from 'node:assert/strict';
import { installationsLayerHarness } from '../../testSupport/installationsLayerHarness.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { tileToBBox, tilesForBounds } from '../../data/tomtomTiles.js';
import {
  clipTileRing,
  militaryOutlineLines,
} from '../../sources/militaryTileGeometry.js';
import { createIngestion } from './ingestion.js';
import { createLifecycle } from './lifecycle.js';
import { createSelection } from './selection.js';
import {
  createInstallationSource,
  installationTileZoom,
  SITE_FOOTPRINT_TILE_MAX,
} from './source.js';

const SELECTED = 'osm:military:w123';
const NEIGHBOUR = 'osm:military:w789';
const OTHER = 'osm:military:w456';
const DEPOT = 'osm:military:w321';

/** A closed rectangular ring of `[lon, lat]`. */
const rectangle = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];

/**
 * A training area about 80 km across, a barracks that touches its east edge
 * and a separate site further east: `[west, south, east, north]` by OSM way.
 */
const AREAS = {
  w123: { name: 'Truppenübungsplatz', box: [11.5, 49.3, 12.6, 50.1] },
  w789: { name: 'Kaserne Nord', box: [12.6, 49.6, 12.8, 49.8] },
  w456: { name: 'Standortübungsplatz', box: [13.5, 49.69, 13.52, 49.71] },
  // A depot inside one tile, whose named box takes in its neighbours.
  w321: {
    name: 'Depot',
    box: [14.0, 49.7, 14.01, 49.71],
    named: [13.9, 49.6, 14.15, 49.8],
  },
};
/** The tile feature id of an OSM way (`militaryOsmKey`). */
const featureKey = (osmKey) => `${osmKey.slice(1)}2`;

/**
 * Map tiles of the given areas, cut as the tile decoder cuts them: each
 * tile holds the part of an area inside it, and outlines leave out the
 * tile's own edges. `reads` lists every tile asked for.
 */
function fakeMapTiles(areas, reads, gate = () => null, lost = () => false) {
  return {
    clear() {},
    async fetchBounds(box, { zoom, signal, tiles } = {}) {
      const asked = tiles ?? tilesForBounds(box, zoom, { maxTiles: 17 });
      assert.ok(asked.length <= 16, 'one read stays within the tile cap');
      reads.push(...asked.map((tile) => ({ ...tile })));
      await gate();
      signal?.throwIfAborted();
      // A tile that fails is left out, and the answer says it is partial.
      const good = asked.filter((tile, index) => !lost(tile, index));
      // As the tile source: no tile at all is an error, not an answer.
      if (!good.length) throw new Error('tiles unavailable');
      return {
        partial: good.length !== asked.length,
        tiles: good.map(({ x, y }) => {
          const bounds = tileToBBox(zoom, x, y);
          const military = [];
          for (const [osmKey, area] of Object.entries(areas)) {
            const ring = clipTileRing(rectangle(...area.box), bounds);
            if (ring.length < 4) continue;
            military.push({
              featureKey: featureKey(osmKey),
              kind: 'installation',
              class: 'military_land',
              name: 'Mapped military area',
              latitude: ring[0][1],
              longitude: ring[0][0],
              footprint: ring,
              rings: [ring],
              tileBounds: bounds,
              tileZoom: zoom,
              tileEpsilon: (bounds.east - bounds.west) / 4096,
              outlineLines: militaryOutlineLines(ring, bounds),
              sources: [
                { name: 'OpenStreetMap', id: `tile:${zoom}/${x}/${y}` },
              ],
            });
          }
          return { military };
        }),
      };
    },
  };
}

/** Whether a tile holds any of a `[west, south, east, north]` box. */
function overlaps({ z, x, y }, [west, south, east, north]) {
  const tile = tileToBBox(z, x, y);
  return (
    tile.west <= east &&
    tile.east >= west &&
    tile.south <= north &&
    tile.north >= south
  );
}

/** The bundled names pack's record of an area: a named point, no footprint. */
function namedPoint(osmKey, { name, box, named = box }) {
  const [west, south, east, north] = box;
  return {
    id: `osm:military:${osmKey}`,
    osmKey,
    name,
    longitude: (west + east) / 2,
    latitude: (south + north) / 2,
    bbox: named,
    class: 'range',
    areaM2: (east - west) * (north - south) * 1e10,
    kind: 'installation',
    namedArea: true,
    pointOnly: true,
    validation: 'unreviewed',
    sources: [{ name: 'OpenStreetMap', id: osmKey }],
  };
}

// Inside the training area: its tiles hold squares of it and no outline.
const INSIDE = { south: 49.65, west: 11.95, north: 49.75, east: 12.15 };
// Its east edge, the barracks touching it and the separate site.
const EAST_EDGE = { south: 49.55, west: 12.3, north: 49.85, east: 13.6 };
// Eight degrees across: more z9 tiles than the cap, so bundled points only.
const PAST_TILE_CAP = { south: 46, west: 8, north: 54, east: 16 };
const GLOBAL = { south: -10, west: -60, north: 80, east: 80 };

/**
 * The layer's rendering, selection and ingestion over the real installation
 * source, whose map tiles and names pack are given here. `load(box)` is one
 * settled camera view; `select(id)` selects and waits for the footprint read.
 */
function harness(t) {
  const previousDocument = globalThis.document;
  globalThis.document = new EventTarget();
  const h = installationsLayerHarness(t, []);
  const { state, ctx, parts } = h;
  const names = Object.entries(AREAS).map(([key, area]) =>
    namedPoint(key, area),
  );
  const tileReads = [];
  let gate = null;
  let namesGate = null;
  let failNames = false;
  let failTiles = false;
  let loseTile = false;
  let loseTilesOf = null;
  ctx.source = createInstallationSource({
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 'OVERPASS_NOT_CONFIGURED' }), {
        status: 503,
      }),
    loadNames: async () => {
      await namesGate;
      if (failNames) throw new Error('names unavailable');
      return {
        records: names,
        byId: new Map(names.map((record) => [record.osmKey, record])),
      };
    },
    mapTiles: fakeMapTiles(
      AREAS,
      tileReads,
      async () => {
        await gate;
        if (failTiles) throw new Error('tiles unavailable');
      },
      (tile, index) =>
        (loseTile && index === 0) ||
        (loseTilesOf && overlaps(tile, AREAS[loseTilesOf].box)),
    ),
  });
  let box = INSIDE;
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
  const fills = () => [...set('fills').items.values()];
  return {
    state,
    parts,
    lifecycle,
    tileReads,
    /** Hold tile reads until the returned release is called. */
    holdTiles() {
      let release;
      gate = new Promise((resolve) => (release = resolve));
      return () => {
        gate = null;
        release();
      };
    },
    failNames(failing) {
      failNames = failing;
    },
    /** Hold the names pack until the returned release is called and applied. */
    holdNames() {
      let release;
      namesGate = new Promise((resolve) => (release = resolve));
      return async () => {
        namesGate = null;
        release();
        const waiting = () =>
          [...state.recordById.values()].some((r) => r.markerPending);
        while (waiting()) await new Promise((resolve) => setImmediate(resolve));
      };
    },
    failTiles(failing) {
      failTiles = failing;
    },
    /** Each read loses its first tile: the answer is partial. */
    loseTile(losing) {
      loseTile = losing;
    },
    /** Every tile holding any of this area fails; the others answer. */
    loseTilesOf(osmKey) {
      loseTilesOf = osmKey;
    },
    async load(next) {
      box = next;
      await parts.ingestion.loadInstallations();
      await state.footprintLookup?.done;
    },
    async select(id) {
      const selected = parts.selection.selectRecord(id);
      await state.footprintLookup?.done;
      return selected;
    },
    fills,
    fillWrites: () => set('fills').writes,
    /** `[west, south, east, north]` of everything the fill covers. */
    fillBox() {
      const points = fills().flatMap((item) => item.geometry.rings[0]);
      const lons = points.map((point) => point.lon);
      const lats = points.map((point) => point.lat);
      return [
        Math.min(...lons),
        Math.min(...lats),
        Math.max(...lons),
        Math.max(...lats),
      ];
    },
    outlinesOf: (id) =>
      [...set('outlines').items.values()].filter(
        (item) => item.meta.installationId === id,
      ),
    /** The selected site's label card: its title and lines. */
    card: (id) => {
      const label = h.labels.find((entry) => entry.id === id);
      return { title: label.title, details: [...label.details] };
    },
    /** A click on empty map: nothing drawn under it. */
    clickEmptyMap: () => input.tap({ x: 640, y: 400 }),
  };
}

/** How many ends of the outline lines meet no other line's end. */
function openEnds(record) {
  const ends = new Map();
  for (const line of record.outlineLines)
    for (const [lon, lat] of [line[0], line.at(-1)]) {
      const key = `${lon.toFixed(7)},${lat.toFixed(7)}`;
      ends.set(key, (ends.get(key) || 0) + 1);
    }
  return [...ends.values()].filter((count) => count % 2).length;
}

/** The selected site's whole footprint, fill and outline, is drawn. */
function assertWhole(h, id = SELECTED) {
  assert.equal(h.state.selectedId, id);
  const record = h.state.recordById.get(id);
  assert.equal(record.wholeFootprint, true);
  assert.deepEqual(h.fillBox(), AREAS[id.split(':').at(-1)].box);
  for (const fill of h.fills()) assert.equal(fill.meta.installationId, id);
  assert.ok(h.outlinesOf(id).length > 0, 'the outline is drawn');
  assert.equal(openEnds(record), 0, 'the outline closes all the way round');
}

test('selecting a site from inside it reads its whole footprint at once, before the view changes', async (t) => {
  const h = harness(t);
  await h.load(INSIDE);
  // The view's own record: squares of the area, and no outline at all.
  assert.equal(h.state.recordById.get(SELECTED).outlineLines.length, 0);
  const reads = h.tileReads.length;
  const release = h.holdTiles();
  assert.equal(h.parts.selection.selectRecord(SELECTED), true);
  assert.equal(h.state.footprintLookup.state, 'pending');
  assert.equal(
    h.fills().length,
    0,
    'the fill waits for the whole footprint: no squares of it first',
  );
  release();
  await h.state.footprintLookup.done;
  assertWhole(h);
  assert.ok(h.tileReads.length > reads, "the site's own tiles were read");
  assert.ok(h.tileReads.length - reads <= SITE_FOOTPRINT_TILE_MAX);
  // The barracks that touches it is no part of the selected site.
  assert.equal(h.fillBox()[2], 12.6);
});

test('the whole footprint holds out past the tile cap, back in close, and goes on deselect', async (t) => {
  const h = harness(t);
  await h.load(INSIDE);
  await h.select(SELECTED);
  assertWhole(h);
  const drawn = h.fills();
  const writes = h.fillWrites();
  const outlines = h.outlinesOf(SELECTED);
  const reads = h.tileReads.length;
  const unchanged = () => {
    assertWhole(h);
    assert.deepEqual(h.fills(), drawn);
    for (const [i, fill] of h.fills().entries()) assert.equal(fill, drawn[i]);
    assert.equal(h.fillWrites(), writes, 'the fill is not drawn again');
    assert.deepEqual(h.outlinesOf(SELECTED), outlines);
    assert.equal(
      h.state.records.filter((record) => record.id === SELECTED).length,
      1,
    );
  };

  for (const wide of [PAST_TILE_CAP, GLOBAL]) {
    assert.equal(installationTileZoom(wide), null, 'no tile zoom fits');
    const before = h.tileReads.length;
    await h.load(wide);
    unchanged();
    assert.equal(h.tileReads.length, before, 'nothing more is read');
    // Every other site thins to its bundled point as before.
    const other = h.state.recordById.get(OTHER);
    assert.ok(!other || other.pointOnly, 'a bundled point, or thinned out');
    assert.equal(h.outlinesOf(OTHER).length, 0);
  }
  assert.equal(h.tileReads.length, reads);

  // Back in close: the view's tiles hold part of the area again, and do
  // not replace the whole footprint.
  for (const close of [EAST_EDGE, INSIDE]) {
    await h.load(close);
    unchanged();
  }
  await h.load(PAST_TILE_CAP);
  unchanged();

  h.clickEmptyMap();
  assert.equal(h.state.selectedId, null);
  assert.equal(h.fills().length, 0);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
  assert.equal(h.state.selectedGeometry, null, 'nothing is kept');
  assert.ok(!h.state.retained);
  assert.ok(!h.state.footprintLookup);
  assert.equal(
    h.state.recordById.get(SELECTED).pointOnly,
    true,
    'the bundled point is back at once',
  );
});

test("the selected card's title and lines stay as selected while other parcels come into view", async (t) => {
  const h = harness(t);
  // From inside, the barracks is out of view: the card has the class alone.
  await h.load(INSIDE);
  await h.select(SELECTED);
  const card = h.card(SELECTED);
  assert.equal(card.title, 'Truppenübungsplatz');
  const point = h.state.recordById.get(SELECTED);
  const anchor = [point.longitude, point.latitude];
  for (const view of [EAST_EDGE, PAST_TILE_CAP, EAST_EDGE, INSIDE, GLOBAL]) {
    await h.load(view);
    assert.deepEqual(h.card(SELECTED), card);
    const record = h.state.recordById.get(SELECTED);
    assert.deepEqual([record.longitude, record.latitude], anchor);
  }
  // Unselected, the same east-edge view does join the touching barracks.
  h.clickEmptyMap();
  await h.load(EAST_EDGE);
  assert.deepEqual(h.state.recordById.get(SELECTED).memberNames, [
    'Kaserne Nord',
  ]);
});

test('a site selected before the names pack loads takes its name once it has, on its whole footprint', async (t) => {
  const h = harness(t);
  const release = h.holdNames();
  await h.load(INSIDE);
  const id = [...h.state.recordById.values()].find((record) =>
    record.id.includes(SELECTED.split(':').at(-1)),
  ).id;
  await h.select(id);
  assert.equal(h.state.recordById.get(id).markerPending, true);
  assert.notEqual(h.state.recordById.get(id).name, 'Truppenübungsplatz');
  await release();
  // Its extent came with the name: the footprint is read again, to its end.
  await h.state.footprintLookup?.done;
  assert.equal(h.card(id).title, 'Truppenübungsplatz');
  assert.ok(!h.state.recordById.get(id).markerPending);
  assertWhole(h, id);
  // It holds with the next refresh, and goes with the selection.
  await h.load(EAST_EDGE);
  assert.equal(h.card(id).title, 'Truppenübungsplatz');
  assertWhole(h, id);
});

test('a site selected before a names pack that fails keeps what it has', async (t) => {
  const h = harness(t);
  h.failNames(true);
  const release = h.holdNames();
  await h.load(INSIDE);
  await h.select(SELECTED);
  const { name } = h.state.recordById.get(SELECTED);
  await release();
  await h.state.footprintLookup?.done;
  const record = h.state.recordById.get(SELECTED);
  assert.equal(h.state.selectedId, SELECTED);
  assert.equal(record.name, name);
  assert.ok(record.footprints.length > 0);
});

test('an early selected site takes the name of its own element, and none when several could be it', (t) => {
  const h = harness(t);
  const source = (osmKey) => ({
    name: 'OpenStreetMap',
    id: featureKey(osmKey),
  });
  const ring = rectangle(11.95, 49.65, 12.15, 49.75);
  const kept = {
    id: `ofm:installation:${featureKey('w900')}`,
    name: 'Mapped military area',
    markerPending: true,
    longitude: 12,
    latitude: 49.7,
    footprint: ring,
    footprints: [[ring]],
    outlineLines: [ring],
    tileZoom: 12,
    siteFootprint: true,
    wholeFootprint: true,
    sources: [source('w900'), source('w901')],
  };
  const named = (key, name, sources = [key]) => ({
    ...kept,
    id: `osm:military:${key}`,
    osmKey: key,
    name,
    markerPending: undefined,
    siteFootprint: undefined,
    wholeFootprint: undefined,
    sources: sources.map(source),
  });
  const settle = (...records) => {
    h.state.selectedId = kept.id;
    h.state.selectedGeometry = kept;
    return h.parts.selection
      .retainSelected(records)
      .find((record) => record.id === kept.id);
  };
  const own = settle(named('w901', 'Other site'), named('w900', 'Own site'));
  assert.equal(own.name, 'Own site');
  // Nothing it did not hold before: the outline read is still the whole one.
  assert.equal(own.wholeFootprint, true);
  const unclear = settle(
    named('w902', 'One site', ['w900']),
    named('w903', 'Another site', ['w901']),
  );
  assert.equal(unclear.name, 'Mapped military area');
  // A name that brings another member: the outline has to be read again.
  const grown = settle(named('w900', 'Own site', ['w900', 'w904']));
  assert.equal(grown.wholeFootprint, false);
});

test('selecting another site moves the kept geometry to it', async (t) => {
  const h = harness(t);
  await h.load(EAST_EDGE);
  await h.select(SELECTED);
  await h.select(OTHER);
  assert.equal(h.state.selectedGeometry.id, OTHER);
  assertWhole(h, OTHER);
  await h.load(PAST_TILE_CAP);
  assertWhole(h, OTHER);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
  assert.equal(h.outlinesOf(SELECTED).length, 0);
});

test('the kept geometry leaves with a view that no longer holds the site', async (t) => {
  const h = harness(t);
  await h.load(INSIDE);
  await h.select(SELECTED);
  await h.load({ south: -40, west: 100, north: -20, east: 140 });
  assert.equal(h.state.selectedId, null);
  assert.equal(h.fills().length, 0);
  assert.equal(h.state.selectedGeometry, null);
  assert.ok(!h.state.footprintLookup);
});

test('turning the layer off drops the kept geometry and never revives it', async (t) => {
  const h = harness(t);
  h.lifecycle.enable();
  await h.load(INSIDE);
  await h.select(SELECTED);
  await h.load(PAST_TILE_CAP);
  assertWhole(h);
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

test('a site selected past the tile cap draws its whole footprint, read once', async (t) => {
  const h = harness(t);
  await h.load(PAST_TILE_CAP);
  assert.equal(h.tileReads.length, 0);
  assert.equal(h.state.recordById.get(SELECTED).pointOnly, true);
  assert.equal(await h.select(SELECTED), true);
  assertWhole(h);
  const record = h.state.recordById.get(SELECTED);
  assert.equal(record.name, 'Truppenübungsplatz');
  assert.deepEqual([record.longitude, record.latitude], [12.05, 49.7]);
  assert.equal(h.outlinesOf(OTHER).length, 0, 'no other site gains geometry');
  const reads = h.tileReads.length;
  const drawn = h.fills()[0];
  await h.load(GLOBAL);
  assertWhole(h);
  assert.equal(h.fills()[0], drawn);
  assert.equal(h.tileReads.length, reads);
});

test('deselecting while the footprint is read aborts the read and draws nothing', async (t) => {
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

test("a footprint read that fails leaves the view's geometry, kept past the tile cap and read again there", async (t) => {
  const h = harness(t);
  await h.load(EAST_EDGE);
  h.failTiles(true);
  await h.select(SELECTED);
  assert.equal(h.state.footprintLookup.state, 'failed');
  assert.equal(h.state.selectedId, SELECTED);
  assert.ok(h.fills().length > 0, 'the fill no longer waits');
  assert.ok(!h.state.recordById.get(SELECTED).wholeFootprint);
  h.failTiles(false);
  await h.load(PAST_TILE_CAP);
  const record = h.state.recordById.get(SELECTED);
  assert.equal(record.wholeFootprint, true);
  assert.equal(openEnds(record), 0);
  // Selected where the view joined the touching barracks to it, the site is
  // the two together: its card names the barracks and its footprint has it.
  assert.deepEqual(record.memberNames, ['Kaserne Nord']);
  assert.deepEqual(h.fillBox(), [11.5, 49.3, 12.8, 50.1]);
});

test('a read that lost a tile is not taken for the whole footprint, and the next refresh repairs it', async (t) => {
  const h = harness(t);
  await h.load(INSIDE);
  h.loseTile(true);
  await h.select(SELECTED);
  const open = h.state.recordById.get(SELECTED);
  assert.equal(h.state.footprintLookup.state, 'failed');
  assert.equal(open.siteFootprint, true);
  assert.equal(open.wholeFootprint, false, 'an open outline is not whole');
  assert.ok(openEnds(open) > 0);
  assert.ok(h.fills().length > 0, 'what was read is drawn meanwhile');
  const card = h.card(SELECTED);

  // Still losing a tile: the view's own tiles do not replace what was read.
  await h.load(EAST_EDGE);
  assert.equal(h.state.recordById.get(SELECTED).siteFootprint, true);
  assert.equal(h.state.recordById.get(SELECTED).wholeFootprint, false);
  assert.ok(h.fills().length > 0, 'the fill does not wait for a repeat read');

  h.loseTile(false);
  await h.load(INSIDE);
  assertWhole(h);
  assert.equal(h.state.footprintLookup.state, 'found');
  assert.deepEqual(h.card(SELECTED), card);
  const reads = h.tileReads.length;
  await h.load(PAST_TILE_CAP);
  assertWhole(h);
  assert.equal(h.tileReads.length, reads, 'whole: nothing more is read');
});

test('a read whose only tile with the site failed is no answer: the next refresh reads again and draws it', async (t) => {
  const h = harness(t);
  await h.load(PAST_TILE_CAP);
  h.loseTilesOf('w321');
  const reads = h.tileReads.length;
  assert.equal(await h.select(DEPOT), true);
  assert.ok(h.tileReads.length - reads > 1, 'other tiles answered');
  assert.equal(
    h.state.footprintLookup.state,
    'failed',
    'not taken for a site the tiles do not hold',
  );
  assert.equal(h.state.selectedId, DEPOT);
  assert.equal(h.state.recordById.get(DEPOT).pointOnly, true);
  assert.equal(h.fills().length, 0);

  h.loseTilesOf(null);
  await h.load(PAST_TILE_CAP);
  assertWhole(h, DEPOT);
  assert.equal(h.state.footprintLookup.state, 'found');
});

test("a site's footprint is followed across the edge of the tiles its box covers, up to the tile cap", async () => {
  const reads = [];
  const source = createInstallationSource({
    mapTiles: fakeMapTiles({ w123: { box: [11.5, 49.5, 11.9, 49.7] } }, reads),
  });
  const keys = new Set(['w123']);
  // A box over the area's west end only: the rest is found tile by tile.
  const partial = { west: 11.5, south: 49.5, east: 11.6, north: 49.7 };
  const found = await source.getSiteFootprint({ keys, box: partial });
  assert.equal(found.closed, true);
  assert.equal(openEnds(found), 0);
  const lons = found.footprints.flatMap((rings) => rings[0].map(([x]) => x));
  assert.deepEqual([Math.min(...lons), Math.max(...lons)], [11.5, 11.9]);
  assert.ok(reads.length <= SITE_FOOTPRINT_TILE_MAX);

  // An area too large for the cap comes back open, and says so.
  const vast = createInstallationSource({
    mapTiles: fakeMapTiles({ w123: { box: [0, 30, 40, 60] } }, []),
  });
  const open = await vast.getSiteFootprint({
    keys,
    box: { west: 10, south: 44, east: 11, north: 45 },
  });
  assert.equal(open.closed, false);
  assert.equal(open.partial, false, 'the cap, not a failed tile');

  const lossy = createInstallationSource({
    mapTiles: fakeMapTiles(
      AREAS,
      [],
      () => null,
      (_tile, index) => index === 0,
    ),
  });
  const lost = await lossy.getSiteFootprint({
    keys,
    box: { west: 11.5, south: 49.3, east: 12.6, north: 50.1 },
  });
  assert.deepEqual([lost.closed, lost.partial], [false, true]);

  assert.equal(
    await source.getSiteFootprint({ keys: new Set(['w1']), box: partial }),
    null,
    'none of the site in the tiles',
  );
  // The same with a tile missing is no answer.
  const holed = createInstallationSource({
    mapTiles: fakeMapTiles(
      AREAS,
      [],
      () => null,
      (_tile, index) => index === 0,
    ),
  });
  await assert.rejects(
    holed.getSiteFootprint({
      keys: new Set(['w1']),
      box: { west: 11.5, south: 49.3, east: 12.6, north: 50.1 },
    }),
    (error) => error.failureReason === 'tiles_unavailable',
  );
  await assert.rejects(
    source.getSiteFootprint({ keys: new Set(), box: partial }),
    /selected site/,
  );
});

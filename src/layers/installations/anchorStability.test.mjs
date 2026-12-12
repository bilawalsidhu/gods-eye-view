import assert from 'node:assert/strict';
import test from 'node:test';
import { tileToBBox, tilesForBounds } from '../../data/tomtomTiles.js';
import { loadMilitaryNames } from '../../data/militaryNames.js';
import {
  clipTileRing,
  militaryOutlineLines,
} from '../../sources/militaryTileGeometry.js';
import { createIngestion } from './ingestion.js';
import { createInstallationSource, installationTileZoom } from './source.js';

// Fort Campbell (OSM relation 130448) as the names pack holds it: a base wide
// enough to cross four z9 tiles and dozens of z12 tiles.
const FORT_CAMPBELL = 'r130448';
const CANTONMENT = 'r11893888';
// An airfield inside the base, mapped as its own relation.
const AIRFIELD = 'r4675387';
// A mapped way the names pack does not hold: an unnamed training area.
const UNNAMED_WAY = 900000001;

/** The Planetiler tile feature id of an OSM way or relation. */
const featureKey = (osmKey) => `${osmKey.slice(1)}${{ w: 2, r: 3 }[osmKey[0]]}`;

// An L of land inside Fort Campbell's mapped bounds: the area centroid of any
// one arm is far from the label point, as on the real base.
const fortRing = [
  [-87.8047, 36.5355],
  [-87.4231, 36.5355],
  [-87.4231, 36.7268],
  [-87.52, 36.7268],
  [-87.52, 36.66],
  [-87.8047, 36.66],
  [-87.8047, 36.5355],
];
const cantonmentRing = [
  [-87.5146, 36.5594],
  [-87.4231, 36.5594],
  [-87.4231, 36.6891],
  [-87.5146, 36.6891],
  [-87.5146, 36.5594],
];
const airfieldRing = [
  [-87.5117, 36.657],
  [-87.4702, 36.657],
  [-87.4702, 36.6891],
  [-87.5117, 36.6891],
  [-87.5117, 36.657],
];
// A U whose bounds midpoint lies in the gap, outside the land.
const unnamedRing = [
  [-87.9, 37.0],
  [-87.5, 37.0],
  [-87.5, 37.2],
  [-87.6, 37.2],
  [-87.6, 37.06],
  [-87.8, 37.06],
  [-87.8, 37.2],
  [-87.9, 37.2],
  [-87.9, 37.0],
];
const AREAS = [
  [featureKey(FORT_CAMPBELL), fortRing],
  [featureKey(CANTONMENT), cantonmentRing],
  [featureKey(AIRFIELD), airfieldRing],
  [featureKey(`w${UNNAMED_WAY}`), unnamedRing],
];

/**
 * The tiles a view loads, each holding the areas clipped to its core and
 * snapped to that zoom's 4096-unit grid, as decodeOpenFreeMapMilitaryTile
 * returns them.
 */
function tileSource(requests) {
  return {
    clear() {},
    async fetchBounds(box, { zoom }) {
      requests.push(zoom);
      const tiles = tilesForBounds(box, zoom).map(({ z, x, y }) => {
        const core = tileToBBox(z, x, y);
        const step = (core.east - core.west) / 4096;
        const snap = ([lon, lat]) => [
          core.west + Math.round((lon - core.west) / step) * step,
          core.south + Math.round((lat - core.south) / step) * step,
        ];
        const military = [];
        for (const [key, ring] of AREAS) {
          const clipped = clipTileRing(ring, core).map(snap);
          if (clipped.length < 4) continue;
          military.push({
            id: `ofm:${z}/${x}/${y}:${key}:0`,
            kind: 'installation',
            class: 'military_land',
            name: 'Military area',
            longitude: clipped[0][0],
            latitude: clipped[0][1],
            footprint: clipped,
            rings: [clipped],
            featureKey: key,
            tileEpsilon: step,
            tileBounds: core,
            tileZoom: z,
            outlineLines: militaryOutlineLines(clipped, core),
            validation: 'unreviewed',
            sources: [{ name: 'OpenStreetMap', id: `tile:${z}/${x}/${y}` }],
          });
        }
        return { military };
      });
      return { tiles, partial: false };
    },
  };
}

/** What `/api/military-installations` answers for a view over the base. */
const overpassBody = () => ({
  status: 'ready',
  elements: [
    {
      type: 'relation',
      id: 130448,
      bounds: {
        minlon: -87.8047,
        minlat: 36.5355,
        maxlon: -87.4231,
        maxlat: 36.7268,
      },
      tags: { landuse: 'military', name: 'Fort Campbell' },
    },
    {
      type: 'way',
      id: UNNAMED_WAY,
      bounds: { minlon: -87.9, minlat: 37.0, maxlon: -87.5, maxlat: 37.2 },
      geometry: unnamedRing.map(([lon, lat]) => ({ lon, lat })),
      tags: { landuse: 'military' },
    },
  ],
});

/** A source whose Overpass endpoint answers, or times out, per `mode.value`. */
function sourceUnder(mode, requests = []) {
  return createInstallationSource({
    fetchImpl: async () =>
      mode.value === 'overpass'
        ? Response.json(overpassBody())
        : Response.json({ reason: 'timeout' }, { status: 504 }),
    mapTiles: tileSource(requests),
  });
}

const view = (longitude, latitude, halfWidth) => ({
  west: longitude - halfWidth,
  east: longitude + halfWidth,
  south: latitude - halfWidth * 0.6,
  north: latitude + halfWidth * 0.6,
});

/** A view's records once the names pack has joined them. */
async function recordsIn(source, box) {
  const payload = await source.getMappedSites(box);
  return ((await payload.enrichment) || payload).records;
}

/** Ground distance in metres between two `[longitude, latitude]` points. */
function metres(a, b) {
  const latitude = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  return Math.hypot(
    (a[0] - b[0]) * 111_320 * Math.cos(latitude),
    (a[1] - b[1]) * 111_320,
  );
}

const inRing = ([x, y], ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    if (
      a[1] > y !== b[1] > y &&
      x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]
    )
      hit = !hit;
  }
  return hit;
};

test('Fort Campbell keeps one marker point from the globe to street level, across every tile zoom and Overpass', async () => {
  const names = await loadMilitaryNames();
  const canonical = names.byId.get(FORT_CAMPBELL);
  assert.equal(canonical.name, 'Fort Campbell');
  const label = [canonical.longitude, canonical.latitude];
  assert.ok(inRing(label, fortRing), 'the fixture holds the label point');

  const mode = { value: 'tiles' };
  const zooms = [];
  const source = sourceUnder(mode, zooms);
  // [what the camera does, the source that answers, the view]
  const journey = [
    ['regional view: bundled named points', 'tiles', view(...label, 6)],
    ['whole base, z9 tiles', 'tiles', view(...label, 1)],
    ['whole base, z10 tiles', 'tiles', view(...label, 0.3)],
    ['label in view, z12 tiles', 'tiles', view(...label, 0.075)],
    [
      'cantonment only, z12: label tile not loaded',
      'tiles',
      view(-87.47, 36.62, 0.05),
    ],
    [
      'west arm only, z12: label tile not loaded',
      'tiles',
      view(-87.75, 36.6, 0.05),
    ],
    [
      'north arm only, z12: label tile not loaded',
      'tiles',
      view(-87.47, 36.7, 0.04),
    ],
    ['street level off the label, z12', 'tiles', view(-87.45, 36.6, 0.004)],
    ['east edge, z10: label tile not loaded', 'tiles', view(-87.3, 36.62, 0.2)],
    ['whole base, Overpass', 'overpass', view(...label, 0.3)],
    ['cantonment only, Overpass', 'overpass', view(-87.47, 36.62, 0.05)],
    ['back out, z10 tiles', 'tiles', view(...label, 0.3)],
    ['back out, z9 tiles', 'tiles', view(...label, 1)],
    ['back to the regional view', 'tiles', view(...label, 6)],
  ];
  const seenZooms = new Set();
  for (const [step, answeredBy, box] of journey) {
    mode.value = answeredBy;
    const before = zooms.length;
    const records = await recordsIn(source, box);
    if (zooms.length > before) seenZooms.add(zooms.at(-1));
    const forts = records.filter(
      (r) =>
        r.id === `osm:military:${FORT_CAMPBELL}` ||
        r.id === 'osm:relation:130448',
    );
    assert.equal(forts.length, 1, `${step}: one Fort Campbell marker`);
    assert.equal(
      metres([forts[0].longitude, forts[0].latitude], label),
      0,
      `${step}: the marker moved`,
    );
  }
  // The journey really crossed every source the map switches between.
  assert.deepEqual([...seenZooms].sort(), [10, 12, 9]);
  assert.equal(installationTileZoom(view(...label, 6)), null);
});

test('an unnamed area keeps its first marker point across tile zooms, partial views and Overpass', async () => {
  const names = await loadMilitaryNames();
  assert.equal(names.byId.has(`w${UNNAMED_WAY}`), false);
  const mode = { value: 'tiles' };
  const source = sourceUnder(mode);
  const centre = [-87.7, 37.1];
  const journey = [
    ['whole area, z10 tiles', 'tiles', view(...centre, 0.3)],
    ['whole area, z9 tiles', 'tiles', view(...centre, 1)],
    ['west arm only, z12', 'tiles', view(-87.86, 37.15, 0.03)],
    ['east arm only, z12', 'tiles', view(-87.55, 37.15, 0.03)],
    ['south edge only, z12', 'tiles', view(-87.7, 37.01, 0.03)],
    ['whole area, Overpass', 'overpass', view(...centre, 0.3)],
    ['east arm only, Overpass', 'overpass', view(-87.55, 37.15, 0.03)],
    ['whole area again, z10 tiles', 'tiles', view(...centre, 0.3)],
  ];
  let first = null;
  for (const [step, answeredBy, box] of journey) {
    mode.value = answeredBy;
    const records = await recordsIn(source, box);
    const areas = records.filter(
      (r) =>
        r.id === `osm:military:w${UNNAMED_WAY}` ||
        r.id === `osm:way:${UNNAMED_WAY}`,
    );
    assert.equal(areas.length, 1, `${step}: one marker`);
    const point = [areas[0].longitude, areas[0].latitude];
    first ??= point;
    assert.ok(inRing(point, unnamedRing), `${step}: the marker is on the area`);
    assert.equal(metres(point, first), 0, `${step}: the marker moved`);
  }
});

test('an Overpass bounds midpoint off the land gives way once to a tile point, then both sources agree', async () => {
  const mode = { value: 'overpass' };
  const source = sourceUnder(mode);
  const whole = view(-87.7, 37.1, 0.3);
  const find = (records) =>
    records.find(
      (r) =>
        r.id === `osm:military:w${UNNAMED_WAY}` ||
        r.id === `osm:way:${UNNAMED_WAY}`,
    );
  const midpoint = find(await recordsIn(source, whole));
  // Overpass sends ways no centre, only bounds: the U's midpoint is its gap.
  assert.deepEqual([midpoint.longitude, midpoint.latitude], [-87.7, 37.1]);
  assert.equal(inRing([-87.7, 37.1], unnamedRing), false);

  mode.value = 'tiles';
  const tile = find(await recordsIn(source, whole));
  const point = [tile.longitude, tile.latitude];
  assert.ok(inRing(point, unnamedRing));

  for (const answeredBy of ['overpass', 'tiles', 'overpass']) {
    mode.value = answeredBy;
    for (const box of [whole, view(-87.55, 37.15, 0.03)]) {
      const record = find(await recordsIn(source, box));
      assert.equal(metres([record.longitude, record.latitude], point), 0);
    }
  }
});

test('an airfield inside Fort Campbell keeps its own marker at tile zooms, and a wide view draws the base alone', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get(FORT_CAMPBELL);
  const airfield = names.byId.get(AIRFIELD);
  assert.equal(airfield.name, 'Campbell Army Airfield');
  assert.equal(airfield.class, 'airfield');
  const runway = [airfield.longitude, airfield.latitude];
  assert.ok(inRing(runway, airfieldRing), 'the fixture holds its label point');

  const source = sourceUnder({ value: 'tiles' });
  const byId = (records, osmKey) =>
    records.filter((r) => r.id === `osm:military:${osmKey}`);
  for (const [step, box] of [
    ['whole base, z9 tiles', view(fort.longitude, fort.latitude, 1)],
    ['whole base, z10 tiles', view(fort.longitude, fort.latitude, 0.3)],
    ['over the runways, z12 tiles', view(...runway, 0.04)],
    ['cantonment, z12: runway label tile not loaded', view(-87.5, 36.6, 0.04)],
    ['whole base again, z10 tiles', view(fort.longitude, fort.latitude, 0.3)],
  ]) {
    const records = await recordsIn(source, box);
    const [base] = byId(records, FORT_CAMPBELL);
    const fields = byId(records, AIRFIELD);
    assert.equal(fields.length, 1, `${step}: the airfield has its own marker`);
    assert.equal(fields[0].name, 'Campbell Army Airfield');
    assert.equal(fields[0].class, 'airfield');
    assert.equal(
      metres([fields[0].longitude, fields[0].latitude], runway),
      0,
      `${step}: the airfield marker moved`,
    );
    // The base still stands at its own point and does not list the airfield
    // as a part of itself; the cantonment remains a part.
    assert.equal(
      metres([base.longitude, base.latitude], [fort.longitude, fort.latitude]),
      0,
      step,
    );
    assert.equal(
      base.memberNames.includes('Campbell Army Airfield'),
      false,
      step,
    );
    assert.ok(base.memberNames.includes('Fort Campbell Cantonment'), step);
    assert.equal(byId(records, CANTONMENT).length, 0, step);
  }

  // Wide views draw bundled named points: the base, not the areas within it.
  for (const halfWidth of [6, 8, 12, 20]) {
    const records = await recordsIn(
      source,
      view(fort.longitude, fort.latitude, halfWidth),
    );
    assert.equal(byId(records, FORT_CAMPBELL).length, 1, `${halfWidth}°`);
    assert.equal(byId(records, CANTONMENT).length, 0, `${halfWidth}°`);
    assert.equal(byId(records, AIRFIELD).length, 0, `${halfWidth}°`);
  }
});

/**
 * The layer's loader over a source, recording every set of records it hands
 * the renderer: each entry is one visible render.
 */
function loaderOver(source) {
  const publications = [];
  const view = { box: null };
  const state = { enabled: true, viewer: {}, records: [] };
  const ingestion = createIngestion({
    state,
    source,
    services: {
      render: { governorRequestRender() {} },
      ground: { resolveGroundFloorCellsBounded: async () => {} },
    },
    parts: {
      viewport: {
        loadArea: () => ({ box: view.box, coverage: {} }),
        clearUnavailableRetry() {},
        scheduleUnavailableRetry() {},
      },
      rendering: {
        renderRecords: () => publications.push(state.records),
        warmInstallationFloors() {},
      },
    },
  });
  return {
    publications,
    state,
    async load(box) {
      view.box = box;
      await ingestion.loadInstallations();
    },
  };
}

/** A names pack whose loads the test completes by hand, in call order. */
function heldNames() {
  const waiting = [];
  return {
    loadNames: () => new Promise((resolve) => waiting.push(resolve)),
    async release() {
      const names = await loadMilitaryNames();
      for (const resolve of waiting.splice(0)) resolve(names);
      for (let i = 0; i < 40; i++) await Promise.resolve();
    },
  };
}

/** Fort Campbell's records in one render: by id, or as the group holding it. */
const fortIn = (records) =>
  records.filter(
    (r) =>
      r.id === `osm:military:${FORT_CAMPBELL}` ||
      r.id === 'osm:relation:130448' ||
      r.aliasIds?.includes(`osm:military:${FORT_CAMPBELL}`),
  );

/** Whether a record is drawn with a marker: a badge, or an unnamed dot. */
const hasMarker = (record) => record.namedArea || !record.markerPending;

test('tiles ahead of the names pack draw polygons at once and no marker until its point is known', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get(FORT_CAMPBELL);
  const label = [fort.longitude, fort.latitude];
  const pack = heldNames();
  const loader = loaderOver(
    createInstallationSource({
      loadNames: pack.loadNames,
      fetchImpl: async () => Response.json({ unavailable: true }),
      mapTiles: tileSource([]),
    }),
  );
  // A stationary camera over the whole base; the pack has not arrived.
  await loader.load(view(...label, 0.3));
  assert.equal(loader.publications.length, 1, 'polygons do not wait');
  const [cold] = loader.publications;
  assert.ok(cold.length > 0);
  assert.ok(
    cold.every((r) => r.footprints?.length > 0),
    'every area is drawn as its outline',
  );
  assert.deepEqual(
    cold.filter(hasMarker),
    [],
    'no marker stands at a point the pack may replace',
  );

  await pack.release();
  assert.equal(loader.publications.length, 2);
  const [named] = fortIn(loader.publications[1]);
  assert.equal(named.name, 'Fort Campbell');
  assert.ok(hasMarker(named));

  // Every render, first to last: wherever the marker is drawn, it is drawn
  // at the one point.
  let drawn = 0;
  for (const records of loader.publications)
    for (const record of fortIn(records).filter(hasMarker)) {
      drawn++;
      assert.equal(metres([record.longitude, record.latitude], label), 0);
    }
  assert.equal(drawn, 1);
  loader.state.abort.abort();
});

test('a named point handed to polygons that arrive ahead of the names pack keeps its place', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get(FORT_CAMPBELL);
  const label = [fort.longitude, fort.latitude];
  // The wide view reads the pack; the close view's read of it is then held.
  let reads = 0;
  const pack = heldNames();
  const loader = loaderOver(
    createInstallationSource({
      loadNames: () => (reads++ ? pack.loadNames() : loadMilitaryNames()),
      fetchImpl: async () => Response.json({ unavailable: true }),
      mapTiles: tileSource([]),
    }),
  );
  await loader.load(view(...label, 6));
  await loader.load(view(...label, 0.3));
  assert.equal(loader.publications.length, 2);
  await pack.release();
  assert.equal(loader.publications.length, 3);
  for (const [index, records] of loader.publications.entries()) {
    const marked = fortIn(records).filter(hasMarker);
    assert.equal(marked.length, 1, `render ${index + 1} draws the marker`);
    assert.equal(marked[0].name, 'Fort Campbell');
    assert.equal(
      metres([marked[0].longitude, marked[0].latitude], label),
      0,
      `render ${index + 1}: the marker moved`,
    );
  }
  // The second render is the polygons, already under the marker.
  assert.ok(fortIn(loader.publications[1])[0].footprints.length > 0);
  loader.state.abort.abort();
});

test('Overpass never draws a named site at its bounds midpoint ahead of the names pack', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get(FORT_CAMPBELL);
  const label = [fort.longitude, fort.latitude];
  // What Overpass alone would give it: 160 m from the label point.
  const midpoint = [(-87.8047 + -87.4231) / 2, (36.5355 + 36.7268) / 2];
  assert.ok(metres(midpoint, label) > 100);
  const pack = heldNames();
  const loader = loaderOver(
    createInstallationSource({
      loadNames: pack.loadNames,
      fetchImpl: async () => Response.json(overpassBody()),
      mapTiles: tileSource([]),
    }),
  );
  const loading = loader.load(view(...label, 0.3));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.equal(loader.publications.length, 0, 'nothing is drawn provisionally');
  await pack.release();
  await loading;
  assert.equal(loader.publications.length, 1);
  const [relation] = fortIn(loader.publications[0]);
  assert.equal(relation.id, 'osm:relation:130448');
  assert.ok(hasMarker(relation));
  assert.equal(metres([relation.longitude, relation.latitude], label), 0);
  // The same view again: the same point.
  const again = loader.load(view(...label, 0.3));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await pack.release();
  await again;
  assert.equal(loader.publications.length, 2);
  for (const records of loader.publications)
    for (const record of fortIn(records))
      assert.equal(metres([record.longitude, record.latitude], label), 0);
  loader.state.abort.abort();
});

test('a names pack that cannot be read leaves polygons their own markers, drawn once it is known', async () => {
  const loader = loaderOver(
    createInstallationSource({
      loadNames: () => Promise.reject(new Error('pack unavailable')),
      fetchImpl: async () => Response.json({ unavailable: true }),
      mapTiles: tileSource([]),
    }),
  );
  await loader.load(view(-87.61569, 36.63134, 0.3));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  const last = loader.publications.at(-1);
  assert.ok(last.length > 0);
  assert.ok(last.every(hasMarker), 'each area has its dot');
  // Whatever was drawn before with a marker is where it still is.
  const first = new Map(
    loader.publications[0].filter(hasMarker).map((r) => [r.id, r]),
  );
  for (const record of last) {
    const before = first.get(record.id);
    if (before)
      assert.equal(
        metres(
          [record.longitude, record.latitude],
          [before.longitude, before.latitude],
        ),
        0,
      );
  }
  loader.state.abort.abort();
});

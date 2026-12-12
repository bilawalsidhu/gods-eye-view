import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  anchorMilitaryRecord,
  MILITARY_PARENT_AREA_RATIO,
  loadMilitaryNames,
  militaryOsmKey,
  nameMilitaryFragment,
  militaryNamesInView,
  MILITARY_POINT_CAP,
} from './militaryNames.js';
import { decodeOpenFreeMapMilitaryTile } from '../sources/openFreeMap.js';
import { createControls } from '../layers/installations/controls.js';
import { mergeMilitaryFragments } from '../sources/militaryTileGeometry.js';

const sites = [
  ['w27894251', 'Camp Mabry'],
  ['r317712', 'Marine Corps Base Camp Pendleton'],
  ['r253814', 'Marine Corps Air Station Miramar'],
  ['w60546523', 'Ramstein Air Base'],
  ['w102826331', 'RAF Lakenheath'],
  ['r13529728', 'Fort Hood'],
];

test('wide-view counts report visible points rather than retained off-screen candidates', () => {
  const state = {
    wide: true,
    records: Array.from({ length: 8 }, () => ({ kind: 'installation' })),
    lastUpdate: 1,
    status: 'ready',
  };
  const { methods } = createControls({
    state,
    services: {},
    source: {},
    parts: {
      namedMarkers: {
        stats: () => ({
          namedMarkers: 8,
          pointsOnScreen: 3,
          labelsOnScreen: 2,
          labelCap: 24,
        }),
      },
    },
  });
  const stats = methods.getStats();
  assert.equal(stats.count, 3);
  assert.equal(stats.namedMarkers, 8);
  assert.equal(stats.statusMessage, '3 mapped sites in view');
});

test('the separately licensed pack has unique typed identities, areas, names and a pinned lean output', async () => {
  const raw = readFileSync(
    new URL('./local_data/osm_military_names/names.json', import.meta.url),
  );
  const hash = readFileSync(
    new URL('./local_data/osm_military_names/names.sha256', import.meta.url),
    'utf8',
  ).split(' ')[0];
  assert.equal(createHash('sha256').update(raw).digest('hex'), hash);
  assert.ok(gzipSync(raw, { level: 9 }).length <= 2_000_000);
  const names = await loadMilitaryNames();
  assert.equal(names.records.length, 36466);
  assert.equal(names.byId.size, names.records.length);
  assert.ok(
    names.records.every(
      (r) => r.areaM2 > 0 && Number.isFinite(r.latitude + r.longitude),
    ),
  );
  for (const [id, name] of sites) assert.equal(names.byId.get(id).name, name);
});

test('checked-in OpenFreeMap fixtures retain typed OSM feature ids and geographical identity', async () => {
  const names = await loadMilitaryNames();
  const bytes = readFileSync(
    new URL('./fixtures/ofm-camp-mabry-12-935-1685.pbf', import.meta.url),
  );
  const tile = decodeOpenFreeMapMilitaryTile(bytes, 12, 935, 1685);
  const mabry = tile.military.find((r) => r.featureKey === '278942512');
  assert.ok(mabry);
  assert.equal(militaryOsmKey(mabry.featureKey), 'w27894251');
  assert.equal(nameMilitaryFragment(mabry, names).name, 'Camp Mabry');
  assert.equal(militaryOsmKey('3177123'), 'r317712');
  for (const value of [
    'tile:12/935/1685:0',
    '278942510',
    '3177127',
    'bad',
    1e20,
  ])
    assert.equal(militaryOsmKey(value), null);
  assert.equal(
    nameMilitaryFragment({ ...mabry, featureKey: '3177123' }, names).name,
    'Military area',
    'a valid but distant id fails soft',
  );
  assert.equal(
    nameMilitaryFragment({ ...mabry, featureKey: '278942510' }, names).name,
    'Military area',
  );
});

test('a merged title uses the largest named member and exposes all other member names', async () => {
  const names = await loadMilitaryNames();
  const bytes = readFileSync(
    new URL('./fixtures/ofm-camp-mabry-12-935-1685.pbf', import.meta.url),
  );
  const fragment = decodeOpenFreeMapMilitaryTile(bytes, 12, 935, 1685)
    .military[0];
  const parent = nameMilitaryFragment(fragment, names);
  const child = {
    ...parent,
    featureKey: '12',
    osmKey: 'w1',
    nameRecord: {
      ...parent.nameRecord,
      id: 'osm:military:w1',
      osmKey: 'w1',
      name: 'Small barracks',
      areaM2: 1,
    },
  };
  for (const records of [
    [child, parent],
    [parent, child],
  ]) {
    const merged = mergeMilitaryFragments(records)[0];
    assert.equal(merged.name, 'Camp Mabry');
    assert.equal(merged.id, 'osm:military:w27894251');
    assert.deepEqual(
      [merged.longitude, merged.latitude],
      [parent.nameRecord.longitude, parent.nameRecord.latitude],
    );
    assert.deepEqual(merged.memberNames, ['Small barracks']);
  }
});

test('wide views rank and thin names within a bounded viewport, including the dateline', async () => {
  const names = await loadMilitaryNames();
  for (const box of [
    { west: -130, south: 20, east: -60, north: 60 },
    { west: -15, south: 35, east: 35, north: 65 },
    { west: 170, south: -60, east: -150, north: 70 },
  ]) {
    const view = militaryNamesInView(names, box);
    assert.ok(view.records.length > 0);
    assert.ok(view.records.length <= MILITARY_POINT_CAP);
    assert.ok(view.count >= view.records.length);
    assert.equal(
      new Set(view.records.map((r) => r.id)).size,
      view.records.length,
    );
    for (const r of view.records) {
      assert.ok(r.latitude >= box.south && r.latitude <= box.north);
      assert.ok(
        box.east < box.west
          ? r.longitude >= box.west || r.longitude <= box.east
          : r.longitude >= box.west && r.longitude <= box.east,
      );
    }
  }
});

test('an Overpass way or relation stands at its names-pack label point, and an unnamed one at its remembered point', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get('r130448');
  const anchors = new Map();
  // Overpass gives a relation only its bounds midpoint.
  const relation = {
    id: 'osm:relation:130448',
    name: 'Fort Campbell',
    longitude: -87.6139,
    latitude: 36.63115,
  };
  const anchored = anchorMilitaryRecord(relation, names, anchors);
  assert.equal(anchored.id, relation.id);
  assert.deepEqual(
    [anchored.longitude, anchored.latitude],
    [fort.longitude, fort.latitude],
  );
  // Before the pack loads the record keeps its own point, which a later
  // loaded pack still overrides.
  assert.equal(anchorMilitaryRecord(relation, null, anchors), relation);
  assert.deepEqual(
    [
      anchorMilitaryRecord(relation, names, anchors).longitude,
      anchorMilitaryRecord(relation, names, anchors).latitude,
    ],
    [fort.longitude, fort.latitude],
  );

  const way = { id: 'osm:way:900000001', longitude: 5, latitude: 6 };
  assert.equal(anchorMilitaryRecord(way, names, anchors), way);
  assert.deepEqual(anchors.get('w900000001'), [5, 6]);
  // A later answer with another midpoint does not move it.
  const later = anchorMilitaryRecord(
    { ...way, longitude: 5.5, latitude: 6.5 },
    names,
    anchors,
  );
  assert.deepEqual([later.longitude, later.latitude], [5, 6]);
  // A point a tile view already found for the same way wins.
  anchors.set('w900000002', [1, 2]);
  const drawn = anchorMilitaryRecord(
    { id: 'osm:way:900000002', longitude: 9, latitude: 9 },
    names,
    anchors,
  );
  assert.deepEqual([drawn.longitude, drawn.latitude], [1, 2]);
  // A node is a point already.
  const node = { id: 'osm:node:130448', longitude: 3, latitude: 4 };
  assert.equal(anchorMilitaryRecord(node, names, anchors), node);
  assert.equal(anchors.has('n130448'), false);
});

test('a wide view draws a base as one point: the areas within it never stand beside it or in its place', async () => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get('r130448');
  // Fort Campbell's cantonment and airfields lie within its bounds.
  for (const child of ['r11893888', 'r4675387', 'r12094616']) {
    assert.equal(names.byId.get(child).within, 'r130448');
    assert.ok(
      fort.areaM2 >= names.byId.get(child).areaM2 * MILITARY_PARENT_AREA_RATIO,
    );
  }
  assert.equal(fort.within, undefined);
  const parts = new Set(
    names.records.filter((r) => r.within === 'r130448').map((r) => r.id),
  );
  assert.ok(parts.size >= 3);
  // Every wide zoom and pan that holds the base's point draws the base and
  // none of its parts.
  for (const halfWidth of [5.5, 7, 10, 14, 20])
    for (const [dx, dy] of [
      [0, 0],
      [3, 1],
      [-4, -2],
    ]) {
      const box = {
        west: fort.longitude + dx - halfWidth,
        east: fort.longitude + dx + halfWidth,
        south: fort.latitude + dy - halfWidth * 0.6,
        north: fort.latitude + dy + halfWidth * 0.6,
      };
      const drawn = militaryNamesInView(names, box).records;
      assert.ok(
        drawn.some((r) => r.id === fort.id),
        `Fort Campbell is drawn at ${halfWidth}° (${dx}, ${dy})`,
      );
      assert.deepEqual(
        drawn.filter((r) => parts.has(r.id)),
        [],
      );
    }
  // A query still lists every site.
  const all = militaryNamesInView(
    names,
    { west: -88, south: 36.4, east: -87.3, north: 36.8 },
    Infinity,
    false,
  ).records;
  assert.ok(all.some((r) => r.id === 'osm:military:r4675387'));
  assert.ok(all.some((r) => r.id === fort.id));
});

test('display cells belong to the world: a pan swaps no drawn site and a zoom only adds or only removes', async () => {
  const names = await loadMilitaryNames();
  const view = (longitude, latitude, halfWidth) => ({
    west: longitude - halfWidth,
    east: longitude + halfWidth,
    south: latitude - halfWidth * 0.6,
    north: latitude + halfWidth * 0.6,
  });
  const inside = (record, box) =>
    record.longitude >= box.west &&
    record.longitude <= box.east &&
    record.latitude >= box.south &&
    record.latitude <= box.north;
  const drawnIn = (box) =>
    new Map(militaryNamesInView(names, box).records.map((r) => [r.id, r]));
  // Pans of a twentieth of the view: what both views hold is drawn the same.
  let previousBox = view(-87.6, 36.6, 6);
  let previous = drawnIn(previousBox);
  for (let step = 1; step <= 12; step++) {
    const box = view(-87.6 + step * 0.6, 36.6 + step * 0.2, 6);
    const drawn = drawnIn(box);
    for (const [id, record] of drawn)
      if (inside(record, previousBox))
        assert.ok(previous.has(id), `${record.name} appeared without moving`);
    for (const [id, record] of previous)
      if (inside(record, box))
        assert.ok(drawn.has(id), `${record.name} vanished without moving`);
    previousBox = box;
    previous = drawn;
  }
  // Zooming out: no site is drawn in the area the closer view already held
  // unless it was drawn there before. Zooming in: none drawn before and
  // still in view is dropped.
  const widths = [5.2, 5.6, 6, 7, 8, 9, 11, 13, 16, 20];
  for (let i = 1; i < widths.length; i++) {
    const near = view(-87.6, 36.6, widths[i - 1]);
    const closer = drawnIn(near);
    const wider = drawnIn(view(-87.6, 36.6, widths[i]));
    for (const [id, record] of wider)
      if (inside(record, near))
        assert.ok(
          closer.has(id),
          `${record.name} replaced another site zooming out to ${widths[i]}°`,
        );
  }
});

test('queries can take every named site in a box instead of one per display cell', async () => {
  const names = await loadMilitaryNames();
  const box = { west: -2, south: 50, east: 2, north: 54 };
  const thinned = militaryNamesInView(names, box);
  const all = militaryNamesInView(names, box, Infinity, false);
  assert.equal(all.count, thinned.count);
  assert.equal(all.records.length, all.count);
  assert.ok(all.records.length > thinned.records.length);
});

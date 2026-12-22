// The Areas tab's model: drawn shapes and imported features as one list of
// groups, with names, sizes, search, sort and the runs on each.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AREA_FOLD_AFTER,
  areaById,
  areaGeoJson,
  areaGroups,
  areaRuns,
  featureName,
  importedScopeOf,
} from './areaList.js';
import { formatAreaText, formatDistanceText } from '../data/distanceFormat.js';

const mark = (id, extra = {}) => ({
  id,
  kind: 'area',
  title: id,
  color: '#ff0',
  hidden: false,
  summary: { areaM2: 1000, lengthM: null, centre: { lat: 1, lon: 2 } },
  ...extra,
});
const square = (x) => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, 0],
      [x + 0.01, 0],
      [x + 0.01, 0.01],
      [x, 0.01],
      [x, 0],
    ],
  ],
});
const feature = (importId, index, name, geometry = square(index)) => ({
  id: `import:${importId}:${index}`,
  index,
  kind: geometry.type === 'Point' ? 'point' : 'polygon',
  geometry,
  source: { importId, name: `${importId}.geojson` },
  properties: name ? { name } : {},
});
const file = (id, n, name = (i) => `F${i}`) => ({
  id,
  name: `${id}.geojson`,
  color: '#39d0ff',
  visible: true,
  count: n,
  features: Array.from({ length: n }, (_, i) => feature(id, i, name(i))),
});
const run = (id, scope, createdAt, extra = {}) => ({
  id,
  createdAt,
  toolSummary: null,
  summary: null,
  resolvedInput: { scope },
  ...extra,
});

test('drawn shapes come first, then each file in import order', () => {
  const a = file('import-1', 3);
  const b = file('import-2', AREA_FOLD_AFTER + 5);
  const model = areaGroups({
    marks: [mark('anno-1'), mark('anno-2')],
    files: [a, b],
  });
  assert.deepEqual(
    model.groups.map((g) => g.id),
    ['drawn', 'import-1', 'import-2'],
  );
  assert.equal(model.groups[0].foldedByDefault, false);
  assert.equal(model.groups[1].foldedByDefault, false);
  assert.equal(model.groups[2].foldedByDefault, true);
  assert.equal(model.total, 2 + 3 + 25);
  assert.equal(model.drawnCount, 2);
  assert.equal(model.fileCount, 2);
  assert.equal(model.featureCount, 28);
  assert.equal(model.groups[1].title, 'import-1.geojson');
  assert.equal(model.groups[1].color, '#39d0ff');
});

test('no drawn shapes, no Drawn group', () => {
  const model = areaGroups({ files: [file('import-1', 1)] });
  assert.deepEqual(
    model.groups.map((g) => g.id),
    ['import-1'],
  );
});

test('a feature with no name reads as its layer and number; duplicate names stay separate', () => {
  const f = file('import-1', 3, (i) => [null, 'Port', 'Port'][i]);
  // The layer is the file's name without its extension. Sorted by name.
  const rows = areaGroups({ files: [f], sort: 'name' }).groups[0].rows;
  assert.deepEqual(
    rows.map((r) => r.name),
    ['import-1 1', 'Port', 'Port'],
  );
  assert.equal(new Set(rows.map((r) => r.id)).size, 3);
  assert.deepEqual(rows[0], {
    ...rows[0],
    source: 'import',
    importId: 'import-1',
    index: 0,
    kind: 'area',
    icon: 'pentagon',
  });
});

test('size text matches the map label', () => {
  const [row] = areaGroups({
    marks: [mark('anno-1', { summary: { areaM2: 268000 } })],
  }).groups[0].rows;
  assert.equal(row.sizeText, formatAreaText(268000));
  const line = areaGroups({
    marks: [mark('anno-2', { kind: 'line', summary: { lengthM: 1500 } })],
  }).groups[0].rows[0];
  assert.equal(line.sizeText, formatDistanceText(1500));
  assert.equal(line.icon, 'timeline');
  const point = areaGroups({
    files: [
      {
        ...file('import-1', 0),
        features: [
          feature('import-1', 0, 'Pin', {
            type: 'Point',
            coordinates: [2.35222, 48.85661],
          }),
        ],
      },
    ],
  }).groups[0].rows[0];
  assert.equal(point.sizeText, '48.857°, 2.352°');
  assert.equal(point.kind, 'point');
  // An imported square about 1.1 km on a side, measured as drawn ones are.
  const sq = areaGroups({ files: [file('import-2', 1)] }).groups[0].rows[0];
  assert.match(sq.sizeText, /^1\.2\d km²$/);
});

test('the query narrows every group by name', () => {
  const f = file('import-1', 4, (i) => ['Port A', 'Dock', 'port b', 'Pier'][i]);
  const g = file('import-2', 2, (i) => ['North', 'South'][i]);
  const model = areaGroups({
    marks: [mark('Harbour port'), mark('Field')],
    files: [f, g],
    query: 'PORT',
  });
  const [drawn, first, second] = model.groups;
  assert.equal(drawn.count, 2);
  assert.equal(drawn.matched, 1);
  assert.equal(first.count, 4);
  assert.equal(first.matched, 2);
  assert.deepEqual(first.rows.map((r) => r.name).sort(), ['Port A', 'port b']);
  assert.equal(second.count, 2);
  assert.equal(second.matched, 0);
  assert.deepEqual(second.rows, []);
});

test("an area's runs are the runs on it", () => {
  const runs = [
    run('run-1', { kind: 'aoi', markId: 'anno-1' }, 100),
    run('run-2', { kind: 'aoi', markId: 'anno-2' }, 200),
    run('run-3', { kind: 'aoi', markId: 'anno-1' }, 300, {
      toolSummary: 'Found 12 vessels inside the area over the last six hours',
    }),
    run('run-4', { kind: 'aoi', areaId: 'import:import-1:0' }, 400),
  ];
  const model = areaGroups({
    marks: [mark('anno-1'), mark('anno-2')],
    files: [file('import-1', 1)],
    runs,
  });
  const row = model.groups[0].rows.find((r) => r.id === 'drawn:anno-1');
  assert.equal(row.runCount, 2);
  assert.equal(row.latestText, 'Found 12 vessels inside the area over t…');
  assert.equal(row.latestText.length, 40);
  assert.deepEqual(
    areaRuns('drawn:anno-1', runs).map((r) => r.id),
    ['run-3', 'run-1'],
  );
  assert.deepEqual(
    areaRuns('import:import-1:0', runs).map((r) => r.id),
    ['run-4'],
  );
  // A scope naming its area wins over its mark.
  assert.deepEqual(
    areaRuns('drawn:anno-9', [
      run('run-5', { areaId: 'drawn:anno-9', markId: 'anno-1' }, 1),
    ]).map((r) => r.id),
    ['run-5'],
  );
  assert.equal(model.groups[1].rows[0].runCount, 1);
});

test('sort by name, size and last used', () => {
  const marks = [
    mark('anno-1', { title: 'Bravo', summary: { areaM2: 50 } }),
    mark('anno-2', { title: 'alpha', summary: { areaM2: 900 } }),
    mark('anno-3', { title: 'Charlie', summary: { areaM2: 10 } }),
  ];
  const runs = [run('run-1', { markId: 'anno-1' }, 1_700_000_000_000)];
  const names = (sort) =>
    areaGroups({ marks, runs, sort }).groups[0].rows.map((r) => r.name);
  assert.deepEqual(names('name'), ['alpha', 'Bravo', 'Charlie']);
  assert.deepEqual(names('size'), ['alpha', 'Bravo', 'Charlie']);
  // Used first, then the newest drawn.
  assert.deepEqual(names('used'), ['Bravo', 'Charlie', 'alpha']);
});

test('an imported feature becomes a run place like a drawn shape', () => {
  const f = feature('import-1', 3, 'Basin');
  const scope = importedScopeOf(f);
  assert.equal(scope.kind, 'aoi');
  assert.equal(scope.geometry, 'polygon');
  assert.equal(scope.name, 'Basin');
  assert.equal(scope.areaId, 'import:import-1:3');
  assert.equal(scope.positions.length, 4, 'the closing point is dropped');
  assert.deepEqual(scope.positions[0], { lat: 0, lon: 3 });
  assert.deepEqual(scope.outline, f.geometry);
  assert.equal('drawn' in scope, false);
  assert.equal(
    importedScopeOf(feature('import-1', 0, null)).name,
    'import-1 1',
  );
  // Without a file name it falls back to Feature N.
  assert.equal(
    featureName({ index: 4, properties: {}, source: { name: '' } }),
    'Feature 5',
  );
  // Only the last extension goes: roads.v2.geojson → roads.v2.
  assert.equal(
    featureName({
      index: 0,
      properties: {},
      source: { name: 'roads.v2.geojson' },
    }),
    'roads.v2 1',
  );
  // A name with no extension is kept whole.
  assert.equal(
    featureName({ index: 1, properties: {}, source: { name: 'parks' } }),
    'parks 2',
  );
  const pin = importedScopeOf(
    feature('import-1', 1, 'P', { type: 'Point', coordinates: [5, 6] }),
  );
  assert.deepEqual(pin.positions, [{ lat: 6, lon: 5 }]);
  assert.equal(pin.geometry, 'point');
});

test('areas look up by id and copy as GeoJSON', () => {
  const marks = [mark('anno-1', { title: 'Field' })];
  const files = [file('import-1', 2)];
  const drawn = areaById('drawn:anno-1', { marks, files });
  assert.equal(drawn.source, 'drawn');
  assert.equal(drawn.mark, marks[0]);
  const imported = areaById('import:import-1:1', { marks, files });
  assert.equal(imported.source, 'import');
  assert.equal(imported.feature, files[0].features[1]);
  assert.equal(imported.fileName, 'import-1.geojson');
  assert.equal(areaById('import:import-9:0', { marks, files }), null);
  assert.equal(areaById('drawn:gone', { marks, files }), null);
  // A drawn area copies its own outline (its Draw row's geometry), with or
  // without workflows to offer it as a run place.
  const outline = square(7);
  const shaped = [mark('anno-1', { title: 'Field', geometry: outline })];
  assert.deepEqual(areaGeoJson(areaById('drawn:anno-1', { marks: shaped })), {
    type: 'Feature',
    properties: { name: 'Field' },
    geometry: outline,
  });
  assert.equal(areaGeoJson(drawn), null, 'no outline, nothing to copy');
  assert.deepEqual(areaGeoJson(imported), {
    type: 'Feature',
    properties: { name: 'F1' },
    geometry: square(1),
  });
});

test('sorting by name compares with one collator, not one built per pair', (t) => {
  // localeCompare with options builds a collator on every call: a
  // 20,000-feature file took over a second to sort by name.
  let calls = 0;
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = function (...args) {
    calls += 1;
    return original.apply(this, args);
  };
  t.after(() => (String.prototype.localeCompare = original));
  const names = ['delta', 'Alpha', 'charlie', 'Bravo'];
  const { groups } = areaGroups({
    files: [file('i1', 4, (i) => names[i])],
    sort: 'name',
  });
  assert.deepEqual(
    groups[0].rows.map((row) => row.name),
    ['Alpha', 'Bravo', 'charlie', 'delta'],
  );
  assert.equal(calls, 0);
});

test("'Group: kind' folds drawn shapes and features into Areas, Lines and Points", () => {
  const pin = {
    type: 'Point',
    coordinates: [2, 1],
  };
  const files = [
    {
      ...file('import-1', 1),
      features: [
        feature('import-1', 0, 'Port'),
        feature('import-1', 1, 'Pier', pin),
      ],
    },
  ];
  const model = areaGroups({
    marks: [mark('anno-1'), mark('anno-2', { kind: 'point', title: 'Gate' })],
    files,
    sort: 'kind',
  });
  assert.deepEqual(
    model.groups.map((g) => [g.id, g.type, g.title, g.icon, g.count]),
    [
      ['kind:area', 'kind', 'Areas', 'pentagon', 2],
      ['kind:point', 'kind', 'Points', 'location_on', 2],
    ],
  );
  assert.deepEqual(model.groups[1].rows.map((r) => [r.name, r.source]).sort(), [
    ['Gate', 'drawn'],
    ['Pier', 'import'],
  ]);
  // Each group knows every member, so its eye can hide them all.
  assert.deepEqual(model.groups[0].members.map((m) => m.source).sort(), [
    'drawn',
    'import',
  ]);
});

test('your own groups come first, files next, the rest last as Not in a group', () => {
  const model = areaGroups({
    marks: [
      mark('anno-1', { title: 'Downtown' }),
      mark('anno-2', { title: 'Capitol' }),
    ],
    files: [file('import-1', 2)],
    folders: [
      { id: 'g1', name: 'Port survey' },
      { id: 'g2', name: 'Empty' },
    ],
    members: {
      'drawn:anno-1': 'g1',
      'import:import-1:1': 'g1',
      'drawn:gone': 'g1',
    },
  });
  assert.deepEqual(
    model.groups.map((g) => [g.id, g.type, g.title, g.count]),
    [
      ['folder:g1', 'folder', 'Port survey', 2],
      ['folder:g2', 'folder', 'Empty', 0],
      ['import-1', 'file', 'import-1.geojson', 1],
      ['drawn', 'drawn', 'Not in a group', 1],
    ],
  );
  assert.deepEqual(
    model.groups[0].rows.map((r) => [r.name, r.folderId]).sort(),
    [
      ['Downtown', 'g1'],
      ['F1', 'g1'],
    ],
  );
  assert.equal(model.folderCount, 2);
  assert.equal(model.total, 4);
});

test('a member of a group that no longer exists stays where it was', () => {
  const model = areaGroups({
    marks: [mark('anno-1')],
    members: { 'drawn:anno-1': 'gone' },
  });
  assert.deepEqual(
    model.groups.map((g) => [g.id, g.title]),
    [['drawn', 'Drawn']],
  );
  assert.equal(model.groups[0].rows[0].folderId, null);
});

test('grouped by kind, a file with nothing to list keeps a group of its own', () => {
  const overlay = { ...file('import-2', 0), name: 'overlay.kmz' };
  const model = areaGroups({
    marks: [mark('anno-1')],
    files: [file('import-1', 1), overlay],
    sort: 'kind',
  });
  assert.deepEqual(
    model.groups.map((g) => [g.id, g.type, g.count]),
    [
      ['kind:area', 'kind', 2],
      ['import-2', 'file', 0],
    ],
  );
});

test('a file simplified to fit says so on its group', () => {
  const model = areaGroups({
    files: [{ ...file('import-1', 2), simplified: 270 }, file('import-2', 1)],
  });
  assert.equal(model.groups[0].note, 'simplified ~270 m');
  assert.equal(model.groups[1].note, null);
  const far = areaGroups({
    files: [{ ...file('import-1', 2), simplified: 1300 }],
  });
  assert.equal(far.groups[0].note, 'simplified ~1.3 km');
});

test('a file converted from a projected system says so under its group', () => {
  const converted = {
    ...file('import-1', 1),
    convertedFrom: 'British National Grid',
  };
  const [group, plain] = areaGroups({
    files: [converted, file('import-2', 1)],
  }).groups;
  assert.equal(group.converted, 'Converted from British National Grid');
  assert.equal(plain.converted, null);
  // Converted and simplified, it says both.
  const [both] = areaGroups({
    files: [{ ...converted, simplified: 270 }],
  }).groups;
  assert.equal(both.converted, 'Converted from British National Grid');
  assert.equal(both.note, 'simplified ~270 m');
});

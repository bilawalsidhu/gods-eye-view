import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerDetailInside } from './areaLayerDetail.js';
import { describeEntity, layerCountsInside } from './entityContext.js';
import { getLocale, setLocale } from '../i18n/index.js';
import { sayWords } from '../ui/stores/entityCard.js';

function manager(layers) {
  const map = new Map(
    Object.entries(layers).map(([id, { name, records, module = {} }]) => [
      id,
      {
        id,
        name,
        enabled: true,
        module: { getAnalystRecords: () => records, ...module },
      },
    ]),
  );
  return {
    layers: map,
    isEnabled: (id) => map.get(id)?.enabled === true,
    getAll: () => [...map.values()],
  };
}

const square = {
  type: 'Polygon',
  coordinates: [
    [
      [54, 25],
      [56, 25],
      [56, 27],
      [54, 27],
      [54, 25],
    ],
  ],
};

const things = () =>
  manager({
    things: {
      name: 'Things',
      records: [
        { id: 'a', name: 'Alpha', lat: 26, lon: 55, size: 1, kind: 'x' },
        { id: 'b', name: 'Bravo', lat: 26, lon: 55, size: 30, kind: 'y' },
        { id: 'c', name: 'Charlie', lat: 26, lon: 55, size: 7, kind: 'y' },
        { id: 'd', name: 'Delta', lat: 26, lon: 55.5, size: 2, kind: 'y' },
        { id: 'far', name: 'Far', lat: 40, lon: 55, size: 3, kind: 'x' },
      ],
    },
  });

const kind = {
  key: 'kind',
  title: 'Kind',
  bucketOf: (record) => ({
    key: record.kind,
    label: record.kind.toUpperCase(),
  }),
};
const size = {
  key: 'size',
  title: 'Size',
  order: ['small', 'big'],
  bucketOf: (record) =>
    record.size < 5
      ? { key: 'small', label: 'Small' }
      : { key: 'big', label: 'Big' },
};
const row = (record) => ({
  detail: record.kind,
  value: `${record.size} u`,
  trend: record.size > 5 ? 'up' : null,
  trendLabel: record.size > 5 ? 'Growing' : '',
  dot: record.size > 20 ? 'red' : '',
  sort: record.size,
});

test('with no application splits, an opened row lists every item inside by name', () => {
  const detail = layerDetailInside(things(), 'things', square);
  assert.deepEqual(detail.fields, []);
  assert.equal(detail.field, null);
  assert.equal(detail.records.length, 4);
  assert.deepEqual(
    detail.items.map(({ title, detail: second, value }) => [
      title,
      second,
      value,
    ]),
    [
      ['Alpha', '', ''],
      ['Bravo', '', ''],
      ['Charlie', '', ''],
      ['Delta', '', ''],
    ],
  );
  assert.equal(detail.items[0].identity.layerId, 'things');
  assert.equal(detail.records.length, 4);
});

test("the application's first field opens, largest group first; no list before a bar is picked", () => {
  const detail = layerDetailInside(
    things(),
    'things',
    square,
    {},
    { fields: [kind, size], row },
  );
  assert.deepEqual(detail.fields, [
    { key: 'kind', title: 'Kind' },
    { key: 'size', title: 'Size' },
  ]);
  assert.equal(detail.field, 'kind');
  assert.deepEqual(
    detail.buckets.map(({ label, count }) => [label, count]),
    [
      ['Y', 3],
      ['X', 1],
    ],
  );
  assert.deepEqual(detail.items, []);
});

test("a field's own order places its bars; the picked bar lists its items as the application's row says", () => {
  const detail = layerDetailInside(
    things(),
    'things',
    square,
    { field: 'size', bucket: 'big' },
    { fields: [kind, size], row },
  );
  assert.deepEqual(
    detail.buckets.map(({ key, count }) => [key, count]),
    [
      ['small', 2],
      ['big', 2],
    ],
  );
  assert.equal(detail.bucket, 'big');
  assert.deepEqual(
    detail.items.map(
      ({ title, detail: second, value, trend, trendLabel, dot }) => [
        title,
        second,
        value,
        trend,
        trendLabel,
        dot,
      ],
    ),
    [
      ['Charlie', 'y', '7 u', 'up', 'Growing', ''],
      ['Bravo', 'y', '30 u', 'up', 'Growing', 'red'],
    ],
  );
});

test('a bar that is gone falls back to no pick', () => {
  const detail = layerDetailInside(
    things(),
    'things',
    square,
    { field: 'size', bucket: 'gone' },
    { fields: [size] },
  );
  assert.equal(detail.bucket, null);
  assert.deepEqual(detail.items, []);
});

test('more than five groups fold the tail into one Other bar', () => {
  const dm = manager({
    things: {
      name: 'Things',
      records: ['A', 'B', 'C', 'D', 'E', 'F'].map((group, index) => ({
        id: `t${index}`,
        lat: 26,
        lon: 55,
        group,
      })),
    },
  });
  const byGroup = {
    key: 'group',
    title: 'Group',
    bucketOf: (record) => ({ key: record.group, label: record.group }),
  };
  const detail = layerDetailInside(
    dm,
    'things',
    square,
    {},
    { fields: [byGroup] },
  );
  assert.equal(detail.buckets.length, 5);
  assert.deepEqual(detail.buckets.at(-1), {
    key: 'other',
    label: 'Other',
    count: 2,
  });
});

test("a layer's area records count once when any of their places is inside", () => {
  const dm = manager({
    news: {
      name: 'News',
      records: [],
      module: {
        getAreaRecords: () => [
          {
            id: 'roundup',
            title: 'Roundup',
            lat: 40,
            lon: 10,
            positions: [
              { lat: 40, lon: 10 },
              { lat: 26, lon: 55 },
            ],
          },
          { id: 'away', title: 'Away', lat: 40, lon: 10 },
        ],
      },
    },
  });
  const detail = layerDetailInside(dm, 'news', square);
  assert.equal(detail.records.length, 1);
  assert.deepEqual(
    detail.items.map((item) => item.title),
    ['Roundup'],
  );
  const [item] = detail.items;
  assert.deepEqual(
    [item.identity.lat, item.identity.lon, item.pin],
    [26, 55, 1],
    'opens at the pin inside, not the first one',
  );
});

test('no outline, an unknown layer or a line give nothing', () => {
  const empty = {
    fields: [],
    field: null,
    buckets: [],
    bucket: null,
    items: [],
    records: [],
  };
  assert.deepEqual(layerDetailInside(things(), 'things', null), empty);
  assert.deepEqual(layerDetailInside(things(), 'nope', square), empty);
  assert.deepEqual(
    layerDetailInside(things(), 'things', {
      type: 'LineString',
      coordinates: [],
    }),
    empty,
  );
});

test('an untitled item reads in the UI language', (t) => {
  const before = getLocale();
  setLocale('fr');
  t.after(() => setLocale(before));
  const photo = {
    id: 'mapillary:3640240722906662',
    name: null,
    providerId: 'mapillary',
    lat: 26,
    lon: 55,
  };
  const dm = manager({ 'street-level': { name: 'Street', records: [photo] } });
  const [item] = layerDetailInside(dm, 'street-level', square).items;
  assert.equal(
    sayWords(item.titleWords, item.title),
    'Photo au niveau de la rue',
  );
});

test("Core's own list credits a report's publisher; an application's row replaces it", () => {
  const dm = manager({
    news: {
      name: 'News',
      records: [],
      module: {
        getAreaRecords: () => [
          {
            id: 'r',
            title: 'Port reopens',
            publisher: 'Example',
            lat: 26,
            lon: 55,
          },
        ],
      },
    },
  });
  assert.equal(
    layerDetailInside(dm, 'news', square).items[0].detail,
    'Example',
  );
  assert.equal(
    layerDetailInside(dm, 'news', square, {}, { row: () => ({}) }).items[0]
      .detail,
    '',
  );
});

test('a throwing application callback falls back instead of failing the row', (t) => {
  const warned = [];
  t.mock.method(console, 'warn', (...args) => warned.push(args));
  const broken = {
    key: 'kind',
    title: 'Kind',
    bucketOf: (record) => {
      if (record.id === 'a') throw new Error('no kind');
      return { key: record.kind, label: record.kind };
    },
  };
  const detail = layerDetailInside(
    things(),
    'things',
    square,
    { bucket: 'other' },
    {
      fields: [broken],
      row: (record) => {
        if (record.id === 'a') throw new Error('no row');
        return { value: String(record.size) };
      },
    },
  );
  assert.deepEqual(
    detail.buckets.map(({ key, count }) => [key, count]),
    [
      ['y', 3],
      ['other', 1],
    ],
  );
  assert.deepEqual(
    detail.items.map((item) => [item.title, item.value]),
    [['Alpha', '']],
  );
  assert.equal(warned.length, 2);
});

test('number and word sort keys give one order whatever order the records come in', () => {
  const a = { id: 'a', name: 'Alpha', lat: 26, lon: 55, v: 2 };
  const b = { id: 'b', name: 'Bravo', lat: 26.1, lon: 55, v: 10 };
  const c = { id: 'c', name: '15', lat: 26.2, lon: 55 };
  const orders = new Set(
    [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ].map((records) =>
      layerDetailInside(
        manager({ custom: { name: 'Custom', records } }),
        'custom',
        square,
        {},
        { row: (record) => (record.v === undefined ? {} : { sort: record.v }) },
      )
        .items.map((item) => item.title)
        .join(','),
    ),
  );
  assert.deepEqual([...orders], ['Alpha,Bravo,15']);
});

test("an opened row reads the count's records instead of testing the outline again", () => {
  const dm = things();
  const { inside } = layerCountsInside(dm, square, { withRecords: true });
  const found = inside.get('things').slice(0, 1);
  const detail = layerDetailInside(dm, 'things', square, {}, null, found);
  assert.deepEqual(
    detail.items.map((item) => item.title),
    [found[0].record.name],
  );
});

test("an area-opened report's Inspect facts leave out what the area record keeps for a host", () => {
  const record = {
    id: 'news-report:r1',
    lat: 26,
    lon: 55,
    title: 'Synthetic headline',
    category: 'conflict',
    categoryLabel: 'Conflict',
    newsSeverity: 2,
    severityLabel: 'Significant',
    color: '#ff0000',
    age: '1 h',
    reportId: 'r1',
    publisher: 'Example',
    publishedAt: '2026-12-16T10:00:00Z',
    positions: [{ lat: 26, lon: 55 }],
  };
  const dm = manager({
    news: {
      name: 'News',
      records: [],
      module: { getAreaRecords: () => [record] },
    },
  });
  const [item] = layerDetailInside(dm, 'news', square).items;
  const fields = describeEntity(dm, item.identity).facts.map(
    (fact) => fact.field,
  );
  for (const field of [
    'categoryLabel',
    'severityLabel',
    'color',
    'age',
    'reportId',
  ])
    assert.equal(fields.includes(field), false, field);
  assert.ok(fields.includes('publisher'));
});

test('an opened row starts on the field marked start, and a pick still wins', () => {
  const marked = { ...size, start: true };
  const detail = layerDetailInside(
    things(),
    'things',
    square,
    {},
    {
      fields: [kind, marked],
    },
  );
  assert.deepEqual(
    detail.fields.map((entry) => entry.key),
    ['kind', 'size'],
    'the switch keeps its order',
  );
  assert.equal(detail.field, 'size');
  assert.equal(
    layerDetailInside(
      things(),
      'things',
      square,
      { field: 'kind' },
      {
        fields: [kind, marked],
      },
    ).field,
    'kind',
  );
});

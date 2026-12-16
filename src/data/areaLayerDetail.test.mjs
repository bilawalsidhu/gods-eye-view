import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerDetailInside } from './areaLayerDetail.js';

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
  assert.equal(detail.total, 4);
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
  assert.equal(detail.total, 1);
  assert.deepEqual(
    detail.items.map((item) => item.title),
    ['Roundup'],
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
    total: 0,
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

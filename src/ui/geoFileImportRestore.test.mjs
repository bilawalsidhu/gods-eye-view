// A host that keeps imported files across a reload gives them back with
// their saved id, colour and shown state, and asks for the original bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initGeoFileImport } from './geoFileImport.js';
import { createImportedDrawing } from '../data/geoImportPins.js';
import { readGeoJsonFeatures } from '../data/geoImportFeatures.js';
import { importFields } from '../data/geoImportShared.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

const TWO = {
  type: 'FeatureCollection',
  features: [0, 5].map((x) => ({
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, 0],
          [x + 1, 0],
          [x + 1, 1],
          [x, 0],
        ],
      ],
    },
  })),
};

function setup({ fields = [] } = {}) {
  const button = { addEventListener() {}, removeEventListener() {} };
  const document = {
    body: null,
    getElementById: (id) => (id === 'geo-import-button' ? button : null),
    addEventListener() {},
    removeEventListener() {},
  };
  const flights = [];
  const loads = [];
  const viewer = { container: button, scene: { requestRender() {} } };
  const load = async (f, opts) => {
    loads.push(opts);
    const v = {};
    bindFakeGroundRenderer(v);
    const drawing = createImportedDrawing(
      v,
      readGeoJsonFeatures(TWO, opts.color).features,
    );
    return {
      drawing,
      name: f.name,
      format: 'geojson',
      entityCount: 2,
      fields,
      removed: 0,
      revoke() {},
      mount: () => drawing.mount(),
    };
  };
  let published = null;
  let actions = null;
  const tool = initGeoFileImport({
    viewer,
    load,
    document,
    flyToSource: (_v, d) => flights.push(d),
    publish: (view) => (published = view),
    connect: (given) => {
      actions = given;
      return () => {};
    },
  });
  return {
    tool,
    flights,
    loads,
    published: () => published,
    act: (name, ...args) => actions[name](...args),
  };
}
const file = (name) => ({ name, size: 10 });

test('a restored file keeps its id, colour and visible state', async () => {
  const t = setup();
  const [out] = await t.tool.importFiles([file('a.geojson')], {
    restore: [{ id: 'import-4', color: '#123456', visible: false }],
  });
  assert.equal(out.id, 'import-4');
  const shown = t.published().files.find((f) => f.id === 'import-4');
  assert.equal(shown.color, '#123456');
  assert.equal(shown.visible, false);
  assert.equal(t.loads[0].color, '#123456');
  assert.deepEqual(
    t.tool.features('import-4').map((f) => f.id),
    ['import:import-4:0', 'import:import-4:1'],
  );
});

test('a restored file does not fly the camera', async () => {
  const t = setup();
  await t.tool.importFiles([file('a.geojson')], {
    restore: [{ id: 'import-4', color: '#123456', visible: true }],
  });
  assert.equal(t.flights.length, 0);
});

test('fileBytes returns the file the person imported', async () => {
  const t = setup();
  const given = file('a.geojson');
  const [out] = await t.tool.importFiles([given]);
  assert.equal(t.tool.fileBytes(out.id), given);
  assert.equal(t.tool.fileBytes('import-99'), null);
  t.tool.remove(out.id);
  assert.equal(t.tool.fileBytes(out.id), null);
});

test('a file imported after a restore never takes a restored id', async () => {
  const t = setup();
  await t.tool.importFiles([file('a.geojson')], {
    restore: [{ id: 'import-4', color: '#123456', visible: true }],
  });
  const [next] = await t.tool.importFiles([file('b.geojson')]);
  assert.equal(next.id, 'import-5');
});

test('a restore id already in use falls back to a fresh id', async () => {
  const t = setup();
  await t.tool.importFiles([file('a.geojson')], {
    restore: [{ id: 'import-2', color: '#111111', visible: true }],
  });
  const [out] = await t.tool.importFiles([file('b.geojson')], {
    restore: [{ id: 'import-2', color: '#222222', visible: true }],
  });
  assert.notEqual(out.id, 'import-2');
  assert.equal(t.tool.list().length, 2);
});

test('reserveIds accepts feature ids', async () => {
  const t = setup();
  t.tool.reserveIds(['import:import-9:2', 'import-3', 'other']);
  const [out] = await t.tool.importFiles([file('a.geojson')]);
  assert.ok(Number(out.id.replace('import-', '')) > 9);
});

test('a file imported after a restore takes the next colour, not the restored one', async () => {
  const before = setup();
  const [first] = await before.tool.importFiles([file('a.geojson')]);
  await before.tool.importFiles([file('b.geojson')]);
  const colors = before.published().files.map((f) => f.color);
  assert.notEqual(colors[0], colors[1]);
  // After a reload the first file comes back with its colour, then b again.
  const after = setup();
  await after.tool.importFiles([file('a.geojson')], {
    restore: [{ id: first.id, color: colors[0], visible: true }],
  });
  await after.tool.importFiles([file('b.geojson')]);
  assert.deepEqual(
    after.published().files.map((f) => f.color),
    colors,
  );
});

test('a Shapefile picked as parts keeps one file of bytes a reload can import', async () => {
  const t = setup();
  const parts = ['roads.shp', 'roads.dbf', 'roads.prj'].map(
    (name) => new File([new Uint8Array([1, 2, 3])], name),
  );
  const [out] = await t.tool.importFiles(parts);
  assert.equal(out.ok, true);
  const kept = t.tool.fileBytes(out.id);
  assert.ok(kept instanceof Blob, 'the kept bytes are one file, not a bundle');
  assert.equal(kept.name, 'roads.shp');
  const head = new Uint8Array(await kept.slice(0, 4).arrayBuffer());
  assert.deepEqual([...head], [0x50, 0x4b, 0x03, 0x04], 'its parts zipped');
});

const FIELDS = [
  [
    ['CONTINENT', 'Africa'],
    ['POP_EST', 58005463],
  ],
  undefined,
];

test("each area carries its feature's own fields from the file", async () => {
  const t = setup({ fields: FIELDS });
  const [out] = await t.tool.importFiles([file('a.zip')]);
  const [first, second] = t.tool.features(out.id);
  assert.deepEqual(first.fields, FIELDS[0]);
  assert.equal(second.fields, null);
  const shown = t.published().files[0];
  assert.deepEqual(shown.features[0].fields, FIELDS[0]);
  assert.deepEqual(shown.lines, []);
});

test('the lines chosen for a file are published with it, up to three', async () => {
  const t = setup({ fields: FIELDS });
  const [out] = await t.tool.importFiles([file('a.zip')]);
  assert.equal(
    t.act('setGeoImportLines', out.id, [
      'POP_EST',
      'CONTINENT',
      'POP_EST',
      'A',
      'B',
    ]),
    true,
  );
  assert.deepEqual(t.published().files[0].lines, ['POP_EST', 'CONTINENT', 'A']);
  assert.deepEqual(t.tool.list()[0].lines, ['POP_EST', 'CONTINENT', 'A']);
  assert.equal(t.act('setGeoImportLines', 'import-99', ['A']), false);
  t.act('setGeoImportLines', out.id, []);
  assert.deepEqual(t.published().files[0].lines, []);
});

test('a restored file keeps the lines chosen for it', async () => {
  const t = setup({ fields: FIELDS });
  await t.tool.importFiles([file('a.zip')], {
    restore: [
      {
        id: 'import-4',
        color: '#123456',
        visible: true,
        lines: ['CONTINENT', 7],
      },
    ],
  });
  assert.deepEqual(t.published().files[0].lines, ['CONTINENT']);
  assert.deepEqual(t.tool.features('import-4')[0].fields, FIELDS[0]);
});

test('an area counts all its fields, the kept ones and the rest, after a restore too', async () => {
  const wide = importFields(
    Array.from({ length: 250 }, (_, i) => [`F${i}`, i]),
  );
  const t = setup({ fields: [wide] });
  const [out] = await t.tool.importFiles([file('a.zip')]);
  const [first, second] = t.tool.features(out.id);
  assert.equal(first.fields.length, 200);
  assert.equal(first.fieldCount, 250);
  assert.equal(second.fieldCount, 0);
  const r = setup({ fields: [wide] });
  await r.tool.importFiles([file('a.zip')], {
    restore: [{ id: 'import-4', color: '#123456', visible: true }],
  });
  assert.equal(r.published().files[0].features[0].fieldCount, 250);
});

test('a restored file is fitted as it was before the reload, without asking again', async () => {
  const t = setup();
  await t.tool.importFiles([file('counties.zip')], {
    restore: [
      {
        id: 'import-2',
        color: '#123456',
        visible: true,
        fit: { simplify: 263.4 },
      },
    ],
  });
  assert.deepEqual(t.loads[0].fit, { simplify: 263.4 });
});

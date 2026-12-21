// Behavioral tests for DISPLAY ▸ Import: the controller is driven against
// fake DOM and viewer doubles with an injected loader, and its observable
// effects are asserted — drawings mounted and removed, the rows and hint it
// publishes, drop handling, the file limit, and what destroy() gives back.
// The Display panel renders the published list (`displayPanel.test.mjs`);
// real parsing and rendering run in `scripts/qa-geo-import.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initGeoFileImport, summarize } from './geoFileImport.js';
import {
  GeoImportError,
  MAX_IMPORT_ENTITIES,
  MAX_IMPORTED_FILES,
} from '../data/geoFileImport.js';
import { bindRenderer } from '../render/rendererOf.js';
import { isReactive, reactive } from 'vue';
import {
  createImportedDrawing,
  settleImportedDrawing,
} from '../data/geoImportPins.js';
import { formatNumber, setLocale } from '../i18n/index.js';
import { readGeoJsonFeatures } from '../data/geoImportFeatures.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

class FakeClassList {
  constructor() {
    this.names = new Set();
  }
  add(...n) {
    n.forEach((x) => this.names.add(x));
  }
  remove(...n) {
    n.forEach((x) => this.names.delete(x));
  }
  contains(n) {
    return this.names.has(n);
  }
  toggle(n, force) {
    const on = force === undefined ? !this.names.has(n) : Boolean(force);
    if (on) this.names.add(n);
    else this.names.delete(n);
    return on;
  }
}

class FakeElement {
  constructor(tagName = 'div', id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.classList = new FakeClassList();
    this.listeners = [];
  }
  addEventListener(type, listener, options) {
    this.listeners.push({ type, listener, options });
  }
  removeEventListener(type, listener) {
    const at = this.listeners.findIndex(
      (l) => l.type === type && l.listener === listener,
    );
    if (at >= 0) this.listeners.splice(at, 1);
  }
  emit(type, event = {}) {
    for (const { listener } of this.listeners.filter((l) => l.type === type))
      listener({
        target: this,
        preventDefault() {
          this.prevented = true;
        },
        ...event,
      });
  }
}

function setup({
  load,
  navigation,
  flyToSource,
  subscribeMapSource,
  ports,
  highlight,
} = {}) {
  const els = {
    'geo-import-button': new FakeElement('button', 'geo-import-button'),
  };
  const document = {
    body: new FakeElement('body'),
    getElementById: (id) => els[id] ?? null,
  };
  Object.setPrototypeOf(document, new FakeElement('document'));
  const added = [];
  const removed = [];
  const flights = [];
  let renders = 0;
  let shown = null;
  // The view's pick and row buttons, as the display store holds them.
  let actions = null;
  const viewer = {
    container: new FakeElement('div', 'cesiumContainer'),
    scene: { requestRender: () => (renders += 1) },
    flyTo: (target) => flights.push(target),
  };
  // The renderer's ports, when the test gives them, bound before the import
  // starts as the application binds its renderer.
  if (ports) bindRenderer(viewer, ports);
  const revoked = [];
  const loads = [];
  const defaultLoad = async (file, opts) => {
    loads.push({ file, opts });
    if (file.fail) throw new GeoImportError(file.fail);
    if (file.crash) throw new Error('boom');
    return {
      drawing: { show: true },
      name: file.name,
      format: 'geojson',
      entityCount: 3,
      removed: file.removed || 0,
      revoke: () => revoked.push(file.name),
    };
  };
  // Each loaded file's drawing, recorded when the import mounts it and when
  // it takes it off the globe.
  const recorded = async (file, opts) => {
    const loaded = await (load || defaultLoad)(file, opts);
    const drawing = loaded.drawing ?? {};
    drawing.destroy = () => removed.push({ ds: drawing, destroy: true });
    return {
      ...loaded,
      drawing,
      mount() {
        loaded.mount?.();
        added.push(drawing);
      },
    };
  };
  const tool = initGeoFileImport({
    viewer,
    load: recorded,
    document,
    ...(navigation ? { navigation } : {}),
    ...(subscribeMapSource ? { subscribeMapSource } : {}),
    ...(highlight ? { highlight } : {}),
    flyToSource: flyToSource || ((_viewer, ds) => flights.push(ds)),
    publish: (view) => {
      shown = view;
    },
    connect: (next) => {
      actions = next;
      return () => (actions = null);
    },
  });
  return {
    tool,
    els,
    document,
    viewer,
    added,
    removed,
    flights,
    revoked,
    loads,
    renders: () => renders,
    shown: () => shown,
    actions: () => actions,
    /** A control's change, as the view sends it. */
    act: (name, ...args) => actions?.[name]?.(...args),
  };
}
const file = (name, extra = {}) => ({ name, size: 10, ...extra });
const rows = (t) => t.shown().rows;
const action = (row, name) => row.actions.find((a) => a.action === name);
// A row button's click, as the view sends it.
const ROW_ACTIONS = {
  toggle: 'toggleGeoImport',
  fly: 'flyToGeoImport',
  remove: 'removeGeoImport',
};
const press = (t, row, name) => t.act(ROW_ACTIONS[name], row.id);

test('returns null without its markup or viewer', () => {
  const document = { getElementById: () => null };
  assert.equal(initGeoFileImport({ viewer: {}, document }), null);
  assert.equal(
    initGeoFileImport({
      viewer: null,
      document: { getElementById: () => new FakeElement() },
    }),
    null,
  );
});

test('a pick imports each file', async () => {
  const t = setup();
  t.act('importGeoFiles', [file('a.geojson'), file('b.kml')]);
  for (let turn = 0; turn < 20 && t.added.length < 2; turn += 1)
    await new Promise((r) => setImmediate(r));
  assert.equal(t.added.length, 2);
  assert.notEqual(
    t.loads[0].opts.color,
    t.loads[1].opts.color,
    'each file gets its own color',
  );
  assert.equal(rows(t).length, 2);
  assert.equal(t.flights.length, 1, 'the first file of a batch is flown to');
  assert.equal(t.shown().hint, 'Added 2 files.');
  assert.deepEqual(
    t.tool.list().map((f) => f.name),
    ['a.geojson', 'b.kml'],
  );
});

test('file names are published as given, for the view to show as text', async () => {
  const t = setup();
  await t.tool.importFiles([file('<img src=x onerror=alert(1)>.kml')]);
  assert.equal(rows(t)[0].name, '<img src=x onerror=alert(1)>.kml');
});

test('row buttons hide, show, fly to and remove a file', async () => {
  const t = setup();
  await t.tool.importFiles([file('a.gpx')]);
  const [{ id }] = t.tool.list();
  const ds = t.added[0];
  ds.ids = { icons: 'i', lines: 'l', shapes: 's' };
  ds.items = () => ({ icons: [{ id: 'p0' }], lines: [], shapes: [] });
  const glyphClick = (name) => press(t, rows(t)[0], name);
  assert.equal(ds.show, true);
  glyphClick('toggle');
  assert.equal(ds.show, false);
  assert.deepEqual(t.tool.drawn(id), {
    sets: { icons: 'i', lines: 'l', shapes: 's' },
    show: false,
    icons: [{ id: 'p0' }],
    lines: [],
    shapes: [],
  });
  assert.equal(t.tool.list()[0].visible, false);
  assert.equal(action(rows(t)[0], 'toggle').pressed, false);
  assert.equal(action(rows(t)[0], 'toggle').icon, 'visibility_off');
  assert.equal(action(rows(t)[0], 'toggle').label, 'Show a.gpx');
  glyphClick('fly');
  assert.equal(ds.show, true, 'flying to a hidden file shows it');
  assert.equal(t.flights.at(-1), ds);
  glyphClick('remove');
  assert.deepEqual(t.removed, [{ ds, destroy: true }]);
  assert.deepEqual(t.revoked, ['a.gpx']);
  assert.equal(t.tool.list().length, 0);
  assert.deepEqual(rows(t), []);
  assert.equal(t.tool.drawn(id), null);
  assert.equal(t.tool.remove(id), false);
});

test('a refused file says why and does not stop the rest of the batch', async () => {
  const t = setup();
  const out = await t.tool.importFiles([
    file('bad.kml', { fail: 'That KML file is not valid XML.' }),
    file('odd.gpx', { crash: true }),
    file('good.geojson'),
  ]);
  assert.deepEqual(
    out.map((o) => o.ok),
    [false, false, true],
  );
  assert.equal(out[0].error, 'That KML file is not valid XML.');
  assert.match(out[1].error, /could not be read\./);
  assert.match(
    t.shown().hint,
    /^Added 1 file\. 2 files could not be added \(bad\.kml: That KML file is not valid XML\.\)/,
  );
  assert.equal(t.tool.list().length, 1);
});

test('a file the renderer will not draw is refused and released, and the batch goes on', async () => {
  const t = setup({
    load: async (file) => ({
      drawing: { show: true },
      name: file.name,
      format: 'kml',
      entityCount: 1,
      revoke: () => t.revoked.push(file.name),
      mount() {
        if (file.name === 'odd.kml') throw new Error('refused');
      },
    }),
  });
  const out = await t.tool.importFiles([file('odd.kml'), file('good.kml')]);
  assert.deepEqual(
    out.map((o) => o.ok),
    [false, true],
  );
  assert.match(out[0].error, /could not be read\./);
  assert.deepEqual(t.revoked, ['odd.kml']);
  assert.deepEqual(
    t.tool.list().map((f) => f.name),
    ['good.kml'],
  );
});

test('the number of files on the globe is bounded', async () => {
  const t = setup();
  const many = Array.from({ length: MAX_IMPORTED_FILES + 2 }, (_, i) =>
    file(`f${i}.geojson`),
  );
  const out = await t.tool.importFiles(many);
  assert.equal(out.filter((o) => o.ok).length, MAX_IMPORTED_FILES);
  assert.match(out.at(-1).error, /At most 12 files/);
  assert.equal(
    t.loads.length,
    MAX_IMPORTED_FILES,
    'files over the limit are not even read',
  );
});

test('dropping files on the globe imports them; other drags are left alone', async () => {
  const t = setup();
  const c = t.viewer.container;
  const files = { types: ['Files'], files: [file('drop.kmz')] };
  let ev = { dataTransfer: { types: ['text/plain'] } };
  t.document.emit('dragover', ev);
  c.emit('dragenter', { dataTransfer: files });
  assert.ok(t.document.body.classList.contains('gev-geo-import-drag'));
  c.emit('dragleave', { dataTransfer: files });
  assert.ok(!t.document.body.classList.contains('gev-geo-import-drag'));
  c.emit('dragenter', { dataTransfer: files });
  t.document.emit('drop', { dataTransfer: files });
  assert.ok(!t.document.body.classList.contains('gev-geo-import-drag'));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    t.tool.list().map((f) => f.name),
    ['drop.kmz'],
  );
});

test('stripped KML content is mentioned once, for the batch that had it', () => {
  assert.equal(
    summarize([{ name: 'a.kml', ok: true, removed: 3 }]),
    'Added 1 file. Some KML content was left out.',
  );
  assert.equal(
    summarize([{ name: 'b.geojson', ok: true, removed: 0 }]),
    'Added 1 file.',
  );
});

test('destroy removes every file and listener and the window handle', async () => {
  globalThis.window = {};
  try {
    const t = setup();
    assert.equal(globalThis.window.__gevGeoImport, t.tool);
    await t.tool.importFiles([file('a.geojson'), file('b.geojson')]);
    t.tool.destroy();
    assert.equal(t.removed.length, 2);
    assert.deepEqual(t.revoked.sort(), ['a.geojson', 'b.geojson']);
    assert.equal(t.viewer.container.listeners.length, 0);
    assert.equal(t.document.listeners.length, 0);
    assert.equal(t.actions(), null, 'the view is disconnected');
    assert.deepEqual(t.shown(), {
      overLimit: null,
      files: [],
      rows: [],
      hint: '',
    });
    assert.equal(globalThis.window.__gevGeoImport, undefined);
    assert.equal(t.tool.diagnostics().destroyed, true);
  } finally {
    delete globalThis.window;
  }
});

test('a file that finishes loading after destroy is released, not added', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const revoked = [];
  const t = setup({
    load: async () => {
      await gate;
      return {
        drawing: {},
        name: 'late',
        format: 'kml',
        entityCount: 1,
        removed: 0,
        revoke: () => revoked.push('late'),
      };
    },
  });
  const pending = t.tool.importFiles([file('late.kml')]);
  // Imports are queued: let the batch start loading before destroy lands.
  await new Promise((r) => setImmediate(r));
  t.tool.destroy();
  release();
  await pending;
  assert.equal(t.added.length, 0);
  assert.deepEqual(revoked, ['late']);
});

test('two imports at once never pass the file cap: batches run one after another', async () => {
  const t = setup();
  const first = t.tool.importFiles(
    Array.from({ length: 8 }, (_, i) => file(`a${i}.geojson`)),
  );
  const second = t.tool.importFiles(
    Array.from({ length: 8 }, (_, i) => file(`b${i}.geojson`)),
  );
  const [a, b] = await Promise.all([first, second]);
  assert.equal(t.tool.list().length, MAX_IMPORTED_FILES);
  assert.equal(a.filter((o) => o.ok).length, 8);
  assert.equal(b.filter((o) => o.ok).length, MAX_IMPORTED_FILES - 8);
  assert.equal(b.filter((o) => !o.ok).length, 16 - MAX_IMPORTED_FILES);
  // The second batch's loads started only after the first batch finished.
  assert.deepEqual(
    t.loads.map((l) => l.file.name.slice(0, 1)).join(''),
    'a'.repeat(8) + 'b'.repeat(MAX_IMPORTED_FILES - 8),
  );
});

function navigationDouble({ immediate = true, reassert = true } = {}) {
  const calls = [];
  let generation = 0;
  return {
    calls,
    runImmediateNavigation(noun, navigate) {
      calls.push(['immediate', noun]);
      return immediate ? navigate(++generation) : false;
    },
    beginDeferredLocationNavigation() {
      calls.push(['begin']);
      return ++generation;
    },
    reassertDeferredLocationNavigation(g) {
      calls.push(['reassert', g]);
      return reassert;
    },
  };
}

test('a direct camera gesture cancels the fly-to of a file still being read', async () => {
  for (const gesture of ['pointerdown', 'wheel']) {
    let release;
    const t = setup({
      load: async () => {
        await new Promise((r) => (release = r));
        return {
          name: 'slow.geojson',
          format: 'geojson',
          entityCount: 1,
          drawing: {},
        };
      },
    });
    const result = t.tool.importFiles([file('slow.geojson')]);
    await new Promise((r) => setImmediate(r));
    t.viewer.container.emit(gesture);
    release();
    await result;
    assert.equal(t.added.length, 1);
    assert.equal(t.flights.length, 0);
    t.tool.destroy();
    assert.equal(t.document.listeners.length, 0);
  }
});

test('dropping on panel controls is accepted and file drags prevent browser navigation', async () => {
  const t = setup();
  let prevented = 0;
  const event = {
    target: t.els['geo-import-button'],
    dataTransfer: { types: ['Files'], files: [file('panel.kml')] },
    preventDefault: () => prevented++,
  };
  t.document.emit('dragover', event);
  t.document.emit('drop', event);
  await new Promise((r) => setImmediate(r));
  assert.equal(prevented, 2);
  assert.equal(t.tool.list()[0].name, 'panel.kml');
  t.tool.destroy();
  assert.equal(t.document.listeners.length, 0);
});

test('Fly to is an immediate navigation that Cockpit can refuse', async () => {
  const flown = [];
  const nav = navigationDouble({ immediate: false });
  const t = setup({ navigation: nav, flyToSource: (v, ds) => flown.push(ds) });
  // Batch auto-fly is deferred: stamped at the start, re-asserted before flying.
  await t.tool.importFiles([file('a.geojson')]);
  assert.deepEqual(nav.calls, [['begin'], ['reassert', 1]]);
  assert.equal(flown.length, 1);
  // The button goes through the immediate route; refused, nothing flies.
  const id = t.tool.list()[0].id;
  assert.equal(t.tool.flyTo(id), false);
  assert.deepEqual(nav.calls.at(-1), ['immediate', 'file']);
  assert.equal(flown.length, 1);
  const nav2 = navigationDouble();
  const t2 = setup({
    navigation: nav2,
    flyToSource: (v, ds) => flown.push(ds),
  });
  await t2.tool.importFiles([file('b.geojson')]);
  assert.equal(t2.tool.flyTo(t2.tool.list()[0].id), true);
  assert.equal(flown.length, 3);
});

test('a slow import does not fly once something newer took the camera', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const flown = [];
  const nav = navigationDouble({ reassert: false });
  const t = setup({
    navigation: nav,
    flyToSource: (v, ds) => flown.push(ds),
    load: async (f) => {
      await gate;
      return {
        drawing: {},
        name: f.name,
        format: 'geojson',
        entityCount: 1,
        removed: 0,
        revoke() {},
      };
    },
  });
  const pending = t.tool.importFiles([file('slow.geojson')]);
  release();
  const [out] = await pending;
  assert.equal(out.ok, true);
  assert.deepEqual(nav.calls, [['begin'], ['reassert', 1]]);
  assert.equal(flown.length, 0);
});

test('a queued import cannot fly over navigation that happened while it waited', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let generation = 0;
  const flown = [];
  const nav = {
    beginDeferredLocationNavigation: () => ++generation,
    reassertDeferredLocationNavigation: (stamp) => stamp === generation,
  };
  const t = setup({
    navigation: nav,
    flyToSource: (v, ds) => flown.push(ds),
    load: async (f) => {
      if (f.name === 'first.geojson') await gate;
      return {
        drawing: {},
        name: f.name,
        format: 'geojson',
        entityCount: 1,
        revoke() {},
      };
    },
  });
  const first = t.tool.importFiles([file('first.geojson')]);
  await new Promise((resolve) => setImmediate(resolve));
  const queued = t.tool.importFiles([file('queued.geojson')]);
  generation++; // A newer user camera action while the second batch is waiting.
  release();
  const results = await Promise.all([first, queued]);
  assert.ok(results.every(([outcome]) => outcome.ok));
  assert.equal(t.tool.list().length, 2);
  assert.equal(flown.length, 0);
});

test('a refused deferred stamp (Cockpit) imports without flying', async () => {
  const flown = [];
  const nav = navigationDouble();
  nav.beginDeferredLocationNavigation = () => false;
  nav.reassertDeferredLocationNavigation = () => {
    throw new Error('must not re-assert a refused stamp');
  };
  const t = setup({ navigation: nav, flyToSource: (v, ds) => flown.push(ds) });
  const [out] = await t.tool.importFiles([file('a.geojson')]);
  assert.equal(out.ok, true);
  assert.equal(flown.length, 0);
});

test('KML and KMZ rows say they keep their own styles instead of showing a color', async () => {
  const t = setup({
    load: async (f) => ({
      drawing: {},
      name: f.name,
      format: f.name.endsWith('.kml') ? 'kml' : 'gpx',
      entityCount: 2,
      removed: 0,
      revoke() {},
    }),
  });
  await t.tool.importFiles([file('a.kml'), file('b.gpx')]);
  const [kml, gpx] = rows(t);
  assert.equal(kml.ownStyles, true);
  assert.match(kml.title, /drawn with its own styles/);
  assert.equal(gpx.ownStyles, false);
  assert.ok(gpx.color);
});

test('the map-object count in a row title keeps digit grouping', async () => {
  const t = setup({
    load: async (f) => ({
      drawing: {},
      name: f.name,
      format: 'geojson',
      entityCount: 12345,
      removed: 0,
      revoke() {},
    }),
  });
  await t.tool.importFiles([file('big.geojson')]);
  const [row] = rows(t);
  assert.match(row.title, /12,345 map objects/);
  t.tool.destroy();
});

test('a refusal shows its counts in the language’s numerals, not the browser’s', async () => {
  const t = setup({
    load: async () => {
      throw new GeoImportError(
        'That file has 60,000 map objects; the limit is 50,000.',
        'That file has {count} map objects; the limit is {limit}.',
        { count: 60000, limit: 50000 },
      );
    },
  });
  const [out] = await t.tool.importFiles([file('huge.kml')]);
  assert.equal(
    out.error,
    'That file has 60,000 map objects; the limit is 50,000.',
  );
  t.tool.destroy();
});

test('a refusal that counts words its plural in the page language', async () => {
  await setLocale('ru');
  try {
    const t = setup({
      load: () =>
        settleImportedDrawing(
          {
            features: [],
            entityCount: MAX_IMPORT_ENTITIES + 1,
            drawable: true,
          },
          {},
        ),
    });
    const [out] = await t.tool.importFiles([file('huge.kml')]);
    // 20 001 takes the singular in Russian.
    assert.equal(
      out.error,
      `В файле ${formatNumber(MAX_IMPORT_ENTITIES + 1)} объект карты; лимит — ${formatNumber(MAX_IMPORT_ENTITIES)}.`,
    );
    t.tool.destroy();
  } finally {
    await setLocale('en');
  }
});

/** A load that reads `geojson` and draws it on a renderer double. */
const realLoad = (geojson) => async (f) => {
  const viewer = {};
  bindFakeGroundRenderer(viewer);
  const drawing = createImportedDrawing(
    viewer,
    readGeoJsonFeatures(geojson, '#39d0ff').features,
  );
  return {
    drawing,
    name: f.name,
    format: 'geojson',
    entityCount: 3,
    removed: 0,
    revoke() {},
    mount: () => drawing.mount(),
  };
};
const TWIN = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'Twin' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
          [
            [
              [5, 0],
              [6, 0],
              [6, 1],
              [5, 0],
            ],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [3, 4] },
    },
  ],
};

test('a hit on an imported shape names its file and feature', async () => {
  const t = setup({ load: realLoad(TWIN) });
  await t.tool.importFiles([file('twin.geojson'), file('other.geojson')]);
  const [first, second] = t.tool.list();
  const sets = t.tool.drawn(first.id).sets;
  assert.deepEqual(t.tool.featureAtHit({ set: sets.shapes, id: 's1' }), {
    importId: first.id,
    index: 0,
  });
  assert.deepEqual(t.tool.featureAtHit({ set: sets.icons, id: 'p2' }), {
    importId: first.id,
    index: 1,
  });
  assert.deepEqual(
    t.tool.features(first.id).map((f) => [f.id, f.kind, f.properties]),
    [
      [`import:${first.id}:0`, 'polygon', { name: 'Twin' }],
      [`import:${first.id}:1`, 'point', {}],
    ],
  );
  assert.deepEqual(t.tool.features(first.id)[0].source, {
    importId: first.id,
    name: 'twin.geojson',
  });
  t.tool.remove(first.id);
  assert.equal(t.tool.featureAtHit({ set: sets.shapes, id: 's1' }), null);
  assert.equal(t.tool.featureAtHit({ set: 'flights', id: 's1' }), null);
  assert.ok(
    t.tool.featureAtHit({ set: t.tool.drawn(second.id).sets.shapes, id: 's0' }),
  );
});

test('published files carry features without making them reactive', async () => {
  const t = setup({ load: realLoad(TWIN) });
  await t.tool.importFiles([file('twin.geojson')]);
  const files = t.shown().files;
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'twin.geojson');
  assert.equal(files[0].visible, true);
  assert.equal(files[0].count, 2);
  assert.equal(files[0].features.length, 2);
  assert.equal(isReactive(reactive({ files }).files[0].features), false);
});

test('the open area is highlighted, and goes with its file', async () => {
  const shown = [];
  let destroyed = 0;
  const highlight = {
    show: (geometry) => shown.push(geometry?.type ?? null),
    destroy: () => (destroyed += 1),
  };
  const t = setup({ load: realLoad(TWIN), highlight });
  await t.tool.importFiles([file('twin.geojson'), file('other.geojson')]);
  const [first, second] = t.tool.list();
  t.act('highlightGeoImportFeature', first.id, 0);
  t.act('highlightGeoImportFeature', first.id, 1);
  t.act('highlightGeoImportFeature', null);
  assert.deepEqual(shown, ['MultiPolygon', 'Point', null]);
  t.act('highlightGeoImportFeature', first.id, 0);
  t.tool.remove(second.id);
  assert.equal(shown.at(-1), 'MultiPolygon', 'another file going keeps it');
  t.tool.remove(first.id);
  assert.equal(shown.at(-1), null, 'its own file going clears it');
  t.tool.destroy();
  assert.equal(destroyed, 1);
});

test('hiding a file takes its open area’s highlight; showing it brings it back', async () => {
  const shown = [];
  const highlight = {
    show: (geometry) => shown.push(geometry?.type ?? null),
    destroy() {},
  };
  const t = setup({ load: realLoad(TWIN), highlight });
  await t.tool.importFiles([file('twin.geojson'), file('other.geojson')]);
  const [first, second] = t.tool.list();
  t.act('highlightGeoImportFeature', first.id, 0);
  t.act('toggleGeoImport', second.id);
  assert.equal(shown.at(-1), 'MultiPolygon', 'another file hiding keeps it');
  t.act('toggleGeoImport', first.id);
  assert.equal(shown.at(-1), null, 'its own file hiding takes it');
  t.act('toggleGeoImport', first.id);
  assert.equal(shown.at(-1), 'MultiPolygon', 'shown again, it is back');
  t.act('toggleGeoImport', first.id);
  t.act('highlightGeoImportFeature', first.id, 1);
  assert.equal(shown.at(-1), null, 'an area of a hidden file opens unlit');
  t.act('toggleGeoImport', first.id);
  assert.equal(shown.at(-1), 'Point', 'and lights when its file shows');
  t.tool.destroy();
});

test('Zoom on an area flies to that feature', async () => {
  const flights = [];
  const t = setup({
    load: realLoad(TWIN),
    navigation: {
      runImmediateNavigation: (kind, fly) => {
        flights.push(kind);
        return fly();
      },
    },
  });
  await t.tool.importFiles([file('twin.geojson')]);
  const [first] = t.tool.list();
  assert.equal(t.act('flyToGeoImportFeature', first.id, 1), true);
  assert.equal(t.act('flyToGeoImportFeature', first.id, 9), false);
  assert.deepEqual(flights, ['file']);
});

/** A loader for a file over the limit: it asks until it is told how to fit. */
function overLimitLoad(loads) {
  const overLimit = {
    name: 'counties.zip',
    over: 'positions',
    shapes: 3235,
    points: 1_033_837,
    limit: 250_000,
    first: 522,
    simplify: { tolerance: 263.4, distance: 270, positions: 249_990 },
  };
  return async (f, opts) => {
    loads.push(opts);
    if (!opts.fit) {
      const error = new GeoImportError('That file is over the limit.');
      error.overLimit = overLimit;
      throw error;
    }
    return {
      drawing: { show: true },
      name: f.name,
      format: 'shp',
      entityCount: opts.fit.first ?? 3235,
      removed: 0,
      fit: opts.fit,
      ...(opts.fit.simplify ? { simplified: 270 } : {}),
      revoke() {},
    };
  };
}
const turns = async (until) => {
  for (let turn = 0; turn < 50 && !until(); turn += 1)
    await new Promise((r) => setImmediate(r));
};

test('a file over the limit asks how to fit it, and Simplify loads it simplified', async () => {
  const loads = [];
  const t = setup({ load: overLimitLoad(loads) });
  const done = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  assert.deepEqual(t.shown().overLimit, {
    name: 'counties.zip',
    over: 'positions',
    shapes: 3235,
    points: 1_033_837,
    limit: 250_000,
    first: 522,
    simplify: { tolerance: 263.4, distance: 270, positions: 249_990 },
  });
  assert.equal(t.added.length, 0, 'nothing loads while it asks');
  t.act('fitGeoImport', 'simplify');
  const [out] = await done;
  assert.equal(out.ok, true);
  assert.deepEqual(loads.at(-1).fit, { simplify: 263.4 });
  assert.equal(t.shown().overLimit, null);
  assert.equal(t.added.length, 1);
  const [shown] = t.shown().files;
  assert.deepEqual(shown.fit, { simplify: 263.4 });
  assert.equal(shown.simplified, 270);
  assert.deepEqual(t.tool.list()[0].fit, { simplify: 263.4 });
  assert.equal(t.shown().hint, 'Added 1 file.');
});

test('Load the first shapes loads them; Cancel loads nothing and says nothing', async () => {
  const loads = [];
  const t = setup({ load: overLimitLoad(loads) });
  let done = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  t.act('fitGeoImport', 'first');
  await done;
  assert.deepEqual(loads.at(-1).fit, { first: 522 });
  assert.equal(t.shown().files[0].simplified, undefined);

  done = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  const asked = loads.length;
  t.act('fitGeoImport', 'cancel');
  const [out] = await done;
  assert.equal(out.ok, false);
  assert.equal(out.cancelled, true);
  assert.equal(loads.length, asked, 'not read again');
  assert.equal(t.shown().overLimit, null);
  assert.equal(t.tool.list().length, 1);
  assert.equal(t.shown().hint, '');
});

test('a choice the file does not offer is not taken', async () => {
  const loads = [];
  const load = overLimitLoad(loads);
  const t = setup({
    load: async (f, opts) => {
      try {
        return await load(f, opts);
      } catch (error) {
        error.overLimit = { ...error.overLimit, simplify: null };
        throw error;
      }
    },
  });
  const done = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  t.act('fitGeoImport', 'simplify');
  await new Promise((r) => setImmediate(r));
  assert.ok(t.shown().overLimit, 'still asking');
  t.act('fitGeoImport', 'cancel');
  await done;
});

test('destroy while it asks loads nothing', async () => {
  const loads = [];
  const t = setup({ load: overLimitLoad(loads) });
  const done = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  t.tool.destroy();
  await done;
  assert.equal(loads.length, 1);
  assert.equal(t.added.length, 0);
});

/** The shell as navigation: it opens and reveals panels, and records it. */
function panelShell() {
  const calls = [];
  return {
    calls,
    setPanelCollapsed: (...args) => calls.push(['collapse', ...args]),
    revealPanel: (id) => calls.push(['reveal', id]),
  };
}
const TOOLS_OPENED = [
  ['collapse', 'utilities-panel', false, { explicit: true }],
  ['reveal', 'utilities-panel'],
];
const small = (name) => ({
  drawing: { show: true },
  name,
  format: 'geojson',
  entityCount: 1,
  removed: 0,
  revoke() {},
});

test('a file over the limit opens TOOLS, so its card shows wherever the import started', async () => {
  const shell = panelShell();
  const t = setup({ load: overLimitLoad([]), navigation: shell });
  // A drop on the globe, as Areas › Import and TOOLS › Import do, imports.
  t.document.emit('drop', {
    dataTransfer: { types: ['Files'], files: [file('counties.zip')] },
  });
  await turns(() => t.shown().overLimit);
  assert.ok(t.shown().overLimit, 'the card is published');
  assert.deepEqual(shell.calls, TOOLS_OPENED);
  t.act('fitGeoImport', 'cancel');
});

test('a card that cannot show refuses its file with the reason, and the next import goes on', async () => {
  const load = overLimitLoad([]);
  const t = setup({
    load: async (f, opts) =>
      f.name === 'counties.zip' ? load(f, opts) : small(f.name),
    navigation: panelShell(),
  });
  // TOOLS stays hidden (Cockpit, a clean view): the import control has no box.
  t.els['geo-import-button'].getClientRects = () => [];
  const [out] = await t.tool.importFiles([file('counties.zip')]);
  assert.equal(out.ok, false);
  assert.equal(out.error, 'That file is over the limit.');
  assert.equal(t.shown().overLimit, null);
  const [next] = await t.tool.importFiles([file('small.geojson')]);
  assert.equal(next.ok, true);
});

test('a later import shows the waiting card again; it goes on once the card is answered, or when the card can no longer show', async () => {
  const shell = panelShell();
  const load = overLimitLoad([]);
  const t = setup({
    load: async (f, opts) =>
      f.name === 'counties.zip' ? load(f, opts) : small(f.name),
    navigation: shell,
  });
  let big = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  let smallDone = false;
  let later = t.tool
    .importFiles([file('a.geojson')])
    .then(() => (smallDone = true));
  assert.deepEqual(shell.calls, [...TOOLS_OPENED, ...TOOLS_OPENED]);
  await turns(() => smallDone);
  assert.equal(smallDone, false, 'it waits while the card shows');
  t.act('fitGeoImport', 'cancel');
  await big;
  await later;
  assert.equal(smallDone, true);

  big = t.tool.importFiles([file('counties.zip')]);
  await turns(() => t.shown().overLimit);
  t.els['geo-import-button'].getClientRects = () => [];
  later = t.tool.importFiles([file('b.geojson')]);
  const [refused] = await big;
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'That file is over the limit.');
  assert.equal(t.shown().overLimit, null);
  assert.equal((await later)[0].ok, true);
});

test('ground heights refresh while a file waits for its choice', async () => {
  let refreshed = 0;
  let mapChanged;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const load = overLimitLoad([]);
  const t = setup({
    load: async (f, opts) => {
      if (f.name !== 'counties.zip')
        return {
          ...small(f.name),
          refreshGround: async () => (refreshed += 1),
        };
      await gate;
      return load(f, opts);
    },
    subscribeMapSource: (listener) => {
      mapChanged = listener;
      return () => {};
    },
  });
  await t.tool.importFiles([file('a.geojson')]);
  const big = t.tool.importFiles([file('counties.zip')]);
  // The map changes while the big file is still being read: the refresh
  // queues behind it, and runs once the file waits for the person.
  mapChanged();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(refreshed, 0, 'not while the file is read');
  release();
  await turns(() => t.shown().overLimit && refreshed);
  assert.equal(refreshed, 1);
  mapChanged();
  await new Promise((r) => setTimeout(r, 300));
  await turns(() => refreshed > 1);
  assert.equal(refreshed, 2, 'and again while it still waits');
  t.act('fitGeoImport', 'cancel');
  await big;
});

test('a file converted from a projected system says so in the hint and its published file', async () => {
  assert.equal(
    summarize([
      {
        name: 'british_grid_sample.zip',
        ok: true,
        removed: 0,
        convertedFrom: 'British National Grid',
      },
    ]),
    'Added 1 file · british_grid_sample.zip converted from British National Grid.',
  );
  assert.equal(
    summarize([
      { name: 'a.geojson', ok: true, removed: 0 },
      { name: 'b.zip', ok: true, removed: 0, convertedFrom: 'RD New' },
    ]),
    'Added 2 files · b.zip converted from RD New.',
  );
  const t = setup({
    load: async (picked) => ({
      drawing: { show: true },
      name: picked.name,
      format: 'shp',
      convertedFrom: 'British National Grid',
      entityCount: 1,
      removed: 0,
      revoke: () => {},
    }),
  });
  await t.tool.importFiles([file('british_grid_sample.zip')]);
  assert.equal(
    t.shown().hint,
    'Added 1 file · british_grid_sample.zip converted from British National Grid.',
  );
  assert.equal(t.shown().files[0].convertedFrom, 'British National Grid');
});

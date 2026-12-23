import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvSource, createCctvLayer } from './index.js';
import { createApplicationCctv } from '../../app/layers/cctv.js';
import { createCatalog } from './catalog.js';
import { createLifecycle } from './lifecycle.js';
import { createState } from './state.js';

const noop = () => {};
const services = {
  overlays: {
    clearOverlaySource: noop,
    hitTestWorldOverlay: noop,
    setOverlayEntries: noop,
    setOverlaySourceVisible: noop,
  },
  sprites: {},
  activation: {},
  locations: {},
  picking: { unregisterPickOwner: noop },
  terrain: {},
  ground: {},
  mesh: {},
  focus: {},
  render: { releaseContinuousRender: noop },
};

test('a replaced part is built on the layer context, in its place, and may extend its own factory', () => {
  let catalogContext = null;
  let lifecycle = null;
  const layer = createCctvLayer({
    services,
    source: createCctvSource(),
    parts: {
      catalog(context) {
        catalogContext = context;
        // The parts built before it are there; the ones after it are not yet.
        assert.ok(context.parts.drawSets && context.parts.geometry);
        assert.equal(context.parts.rendering, undefined);
        return createCatalog(context);
      },
      lifecycle(context) {
        const own = createLifecycle(context);
        lifecycle = {
          ...own,
          methods: { ...own.methods, getStats: () => ({ count: 7 }) },
        };
        return lifecycle;
      },
    },
  });
  assert.equal(catalogContext.services, services);
  assert.equal(typeof catalogContext.parts.catalog, 'object');
  // The parts built after it, and the layer's methods, see the replacement.
  assert.equal(catalogContext.parts.lifecycle, lifecycle);
  assert.deepEqual(layer.getStats(), { count: 7 });
});

test('the state part is replaced with the services, as its own factory takes them', () => {
  let given = null;
  createCctvLayer({
    services,
    source: createCctvSource(),
    parts: {
      state: (args) => {
        given = args;
        return createState(args);
      },
    },
  });
  assert.deepEqual(given, { services });
});

test('an unknown part name or a part that is not a function is refused', () => {
  const source = createCctvSource();
  assert.throws(
    () => createCctvLayer({ services, source, parts: { catalogue: noop } }),
    { name: 'TypeError', message: /Unknown camera layer part: catalogue/ },
  );
  assert.throws(
    () => createCctvLayer({ services, source, parts: { catalog: {} } }),
    { name: 'TypeError', message: /catalog must be a function/ },
  );
  assert.throws(
    () =>
      createCctvLayer({
        services,
        source,
        parts: { catalog: () => undefined },
      }),
    { name: 'TypeError', message: /catalog returned no part/ },
  );
  assert.throws(
    () => createCctvLayer({ services, source, parts: { state: () => null } }),
    { name: 'TypeError', message: /state returned no part/ },
  );
  // No replacements at all, null as much as absent.
  assert.equal(
    typeof createCctvLayer({ services, source, parts: null }).getStats,
    'function',
  );
  // Only the replacements' own names count: an inherited one is not a part.
  const layer = createCctvLayer({
    services,
    source,
    parts: Object.create({ catalog: 42 }),
  });
  assert.equal(typeof layer.getStats, 'function');
});

test('the application constructor passes the replacements on to the layer', () => {
  const surface = { terrain: {}, groundFloor: {}, meshFloor: {} };
  const layer = createApplicationCctv({
    surface,
    source: createCctvSource(),
    parts: {
      lifecycle(context) {
        const own = createLifecycle(context);
        return {
          ...own,
          methods: { ...own.methods, getStats: () => ({ count: 3 }) },
        };
      },
    },
  });
  assert.deepEqual(layer.getStats(), { count: 3 });
});

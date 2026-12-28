// src/app/hostExtensionPoints.test.mjs — generic host extension points:
// Cesium draw-set factories, surface service factories, tree-shakeable
// catalog/tools/application entries, pluggable SceneChrome omnibar, and
// H3-independent GNSS model + lazy H3 tool loading.
import '../testSupport/registerDom.mjs';
import '../testSupport/stubMgrs.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { defineComponent, h, inject } from 'vue';
import { createPinia } from 'pinia';
import { createCesiumDraw } from '../render/cesium/draw.js';
import { createSurfaceServices } from './surfaceServices.js';
import { createApplicationOperations } from './operations.js';
import { composeApplicationCatalog } from './composeCatalog.js';
import { createApplicationToolsCore } from './toolsCore.js';
import { createApplicationCore } from './applicationCore.js';
import { mountApplicationViews } from '../ui/views/mount.js';
import { PLACE_SUGGESTER } from '../ui/setupPlace.js';
import {
  useCockpitStore,
  useDisplayStore,
  useEntityCardStore,
  useGlobeActionsStore,
  useLocationStore,
  useOmnibarStore,
  usePinnedStore,
  useRunsStore,
  useSpaceMissionsStore,
  useStatusStore,
  useVoiceStore,
} from '../ui/stores/index.js';
import { ShellFacade } from '../ui/shellFacade.js';
import { createReferenceSourcesCore } from '../sources/referenceCore.js';
import { createToolServicesCore } from '../tools/servicesCore.js';
import { createWindSource } from '../layers/wind/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createWeatherSource } from '../layers/weather/source.js';
import {
  GNSS_H3_RESOLUTION,
  createGnssH3Records,
  gnssIntegrityLevel,
} from '../layers/gnss/model.js';
import { getGnssIntegrity } from '../tools/queries/gnss.js';

function fakeScene() {
  const primitives = {
    _list: [],
    add(item) {
      this._list.push(item);
      return item;
    },
    remove(item) {
      const idx = this._list.indexOf(item);
      if (idx >= 0) this._list.splice(idx, 1);
      return idx >= 0;
    },
    contains(item) {
      return this._list.includes(item);
    },
    get length() {
      return this._list.length;
    },
    get(i) {
      return this._list[i];
    },
  };
  const event = () => ({
    addEventListener: () => () => {},
    removeEventListener: () => {},
  });
  return {
    primitives,
    groundPrimitives: { ...primitives, _list: [] },
    context: { floatingPointTexture: false },
    preRender: event(),
    postRender: event(),
    preUpdate: event(),
    requestRender() {},
    isDestroyed: () => false,
    globe: { ellipsoid: {} },
  };
}

test('createCesiumDraw invokes injected createGpuIcons and createPointSets factories', () => {
  let gpuDeps = null;
  let pointDeps = null;
  const draw = createCesiumDraw({
    scene: fakeScene(),
    report: () => {},
    capabilities: new Set(),
    createGpuIcons(deps) {
      gpuDeps = deps;
      return {
        attach: () => ({ host: { show: true }, dispose() {} }),
        dispose() {},
      };
    },
    createPointSets(deps) {
      pointDeps = deps;
      return {
        buildPoints() {},
        syncPointShown() {},
        patchPoints() {},
        removePoints() {},
        setPointsAlpha() {},
      };
    },
  });
  assert.ok(gpuDeps && typeof gpuDeps.imageOf === 'function');
  assert.ok(pointDeps && typeof pointDeps.replaceHost === 'function');
  draw.dispose();
});

test('createSurfaceServices and createApplicationOperations invoke injected terrain and groundFloor factories', () => {
  const controller = new AbortController();
  const seen = [];
  const customTerrain = {
    sample: () => null,
    getHeight: () => null,
    destroy() {},
  };
  const customFloor = {
    cachedGroundFloor: () => null,
    cachedMeshFloor: () => null,
    GROUND_FLOOR_LIFT_M: 12,
    meshFloorPreferred: () => false,
    warmGroundFloor: () => Promise.resolve(),
    setMeshFloor: () => {},
    destroy() {},
  };
  const terrainSource = { getHeights: async () => [] };
  const surface = createSurfaceServices({
    terrainSource,
    signal: controller.signal,
    createTerrainHeights(opts) {
      seen.push(['terrain', opts.source === terrainSource]);
      return customTerrain;
    },
    createGroundFloor(opts) {
      seen.push(['floor', opts.terrain === customTerrain]);
      return customFloor;
    },
  });
  assert.equal(surface.terrain, customTerrain);
  assert.equal(surface.groundFloor, customFloor);
  assert.equal(surface.controlServices.GROUND_FLOOR_LIFT_M, 12);
  assert.deepEqual(seen, [
    ['terrain', true],
    ['floor', true],
  ]);

  const opsCalls = [];
  const operations = createApplicationOperations({
    requests: {
      terrain: terrainSource,
      regional: { getBrief: async () => ({}) },
      weather: { getConditions: async () => ({}) },
      summary: { summarize: async () => ({}) },
      boundaries: { query: async () => ({ elements: [] }) },
    },
    signal: controller.signal,
    surfaceServices: {
      createTerrainHeights() {
        opsCalls.push('terrain');
        return customTerrain;
      },
      createGroundFloor() {
        opsCalls.push('floor');
        return customFloor;
      },
    },
  });
  assert.equal(operations.surface.terrain, customTerrain);
  assert.equal(operations.surface.groundFloor, customFloor);
  assert.deepEqual(opsCalls, ['terrain', 'floor']);
  controller.abort();
});

test('composeApplicationCatalog fails loudly when a replaceable layer factory is missing', () => {
  const controller = new AbortController();
  assert.throws(
    () =>
      composeApplicationCatalog({
        surface: { terrain: {}, groundFloor: {} },
        sources: {},
        signal: controller.signal,
      }),
    /Missing layer factory: flights/,
  );
  controller.abort();
});

test('createApplicationToolsCore requires dataLibraryFactories unless library is false', () => {
  assert.throws(
    () =>
      createApplicationToolsCore({
        scene: {
          viewer: {},
          renderer: { camera: {}, frame: { suspend() {} } },
          tileset: null,
          mapStackController: null,
          operations: { surface: { groundFloor: {} }, requests: {} },
        },
        controls: {
          styleManager: { initialRestorePromise: Promise.resolve() },
        },
        data: {
          dataManager: { layers: new Map() },
          presentation: { flushVisible() {} },
        },
        smartLayers: false,
        library: {},
        defer() {},
      }),
    /Data Library requires dataLibraryFactories or library: false/,
  );
});

test('createApplicationCore mounts SceneChromeBase with an injected omnibar component', (t) => {
  document.body.replaceChildren();
  const host = document.createElement('div');
  host.className = 'gev-view';
  host.setAttribute('data-gev-view', 'scene-chrome');
  document.body.append(host);
  t.after(() => mountApplicationViews(document, { omit: ['scene-chrome'] }));

  const CustomOmnibar = defineComponent({
    name: 'CustomOmnibar',
    render: () => h('div', { id: 'custom-test-omnibar' }, 'custom-search'),
  });
  const noop = () => ({});
  createApplicationCore({
    createScene: noop,
    createControls: noop,
    createData: noop,
    createTools: noop,
    viewProps: { 'scene-chrome': { omnibar: CustomOmnibar } },
  });
  const el = document.getElementById('custom-test-omnibar');
  assert.ok(el, 'injected omnibar component should mount inside scene-chrome');
  assert.equal(el.textContent, 'custom-search');
});

test('createGnssH3Records and getGnssIntegrity work with an injected H3 provider', async () => {
  const calls = [];
  const fakeH3 = {
    latLngToCell(lat, lon, res) {
      calls.push(['latLngToCell', res]);
      return `cell:${Math.round(lat)},${Math.round(lon)}:${res}`;
    },
    cellToLatLng(id) {
      calls.push(['cellToLatLng', id]);
      return [50, 20];
    },
    cellToBoundary(id) {
      calls.push(['cellToBoundary', id]);
      return [
        [50, 20],
        [50.1, 20],
        [50.1, 20.1],
      ];
    },
  };
  const { gnssCellKey, accumulateGnssObservations, binGnssCells } =
    createGnssH3Records(fakeH3);
  assert.equal(gnssCellKey(50.2, 19.8), `cell:50,20:${GNSS_H3_RESOLUTION}`);
  assert.equal(gnssIntegrityLevel(10, 3).level, 'high');
  const store = accumulateGnssObservations(
    new Map(),
    [{ hex: 'abc123', lat: 50.1, lon: 19.9, degraded: true }],
    10_000,
  );
  const cells = binGnssCells(store);
  assert.equal(cells.length, 1);
  assert.equal(cells[0].id, `cell:50,20:${GNSS_H3_RESOLUTION}`);

  let loadedViaService = false;
  const result = await getGnssIntegrity.run(
    { location: { lat: 50.1, lon: 19.9, label: 'Test Point' } },
    {
      services: {
        gnss: {
          async loadH3() {
            loadedViaService = true;
            return fakeH3;
          },
          async getSnapshot() {
            return {
              ageMs: 1000,
              stale: false,
              rows: [{ hex: 'abc123', lat: 50.1, lon: 19.9, degraded: true }],
            };
          },
        },
      },
    },
  );
  assert.equal(loadedViaService, true);
  assert.equal(
    result.data.location_cell.id,
    `cell:50,20:${GNSS_H3_RESOLUTION}`,
  );
});

test('createApplicationCore forwards viewProvide (including Symbol keys) to mounted views', (t) => {
  document.body.replaceChildren();
  const host = document.createElement('div');
  host.className = 'gev-view';
  host.setAttribute('data-gev-view', 'scene-chrome');
  document.body.append(host);
  t.after(() => mountApplicationViews(document, { omit: ['scene-chrome'] }));

  const customSuggester = { enabled: true, suggest: async () => [] };
  let received = null;
  const ProbeOmnibar = defineComponent({
    name: 'ProbeOmnibar',
    setup() {
      received = inject(PLACE_SUGGESTER, null);
      return () => h('div', { id: 'probe-provide-omnibar' }, 'ok');
    },
  });
  const noop = () => ({});
  createApplicationCore({
    createScene: noop,
    createControls: noop,
    createData: noop,
    createTools: noop,
    viewProps: { 'scene-chrome': { omnibar: ProbeOmnibar } },
    viewProvide: { [PLACE_SUGGESTER]: customSuggester },
  });
  assert.equal(received, customSuggester);
});

test('public UI store composables and ShellFacade.dataManager avoid private internals', () => {
  const pinia = createPinia();
  const stores = [
    useCockpitStore(pinia),
    useDisplayStore(pinia),
    useEntityCardStore(pinia),
    useGlobeActionsStore(pinia),
    useLocationStore(pinia),
    useOmnibarStore(pinia),
    usePinnedStore(pinia),
    useRunsStore(pinia),
    useSpaceMissionsStore(pinia),
    useStatusStore(pinia),
    useVoiceStore(pinia),
  ];
  assert.equal(
    stores.every((store) => store && typeof store === 'object'),
    true,
  );

  const dm = { layers: new Map(), isEnabled: () => true };
  const facade = Object.create(ShellFacade.prototype);
  facade._layerBindings = { _dataManager: dm };
  assert.equal(facade.dataManager, dm);
  facade._layerBindings = null;
  assert.equal(facade.dataManager, null);
});

test('createReferenceSourcesCore and createToolServicesCore accept injected cables without bundled cable source', () => {
  const customCables = { getSnapshot: async () => [] };
  const ref = createReferenceSourcesCore({ cables: customCables });
  assert.equal(ref.cables, customCables);
  assert.equal('cables' in createReferenceSourcesCore(), false);

  const fetchImpl = async () => Response.json({});
  const services = createToolServicesCore({
    fetchImpl,
    appUrl: 'https://host.example',
    cables: customCables,
  });
  assert.equal(services.cables, customCables);
  assert.equal(
    'cables' in
      createToolServicesCore({ fetchImpl, appUrl: 'https://host.example' }),
    false,
  );
  assert.equal(typeof createWindSource({ fetchImpl }).getSnapshot, 'function');
  assert.equal(
    typeof createCycloneSource({ fetchImpl }).getSnapshot,
    'function',
  );
  assert.equal(
    typeof createWeatherSource({ fetchImpl }).getSnapshot,
    'function',
  );
});

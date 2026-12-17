// The child of offDetection.test.mjs, run as
// `node --expose-gc ... offDetection.child.mjs <layer>`: the layer
// (`vessels`, `firms`, `bikeshare` or `rail`) holding contacts, asked for
// its detection objects, then switched off (and its memory released where it
// can be). Prints how many of the objects it handed detection are alive
// after collection by hand; the test's own references are let go first.
import { mock } from 'node:test';
import { adaptFirmsRecords } from '../data/firmsAdapt.js';
import { createIconBook } from '../render/motion/iconBook.js';
import { createVesselLayer } from '../layers/vessels/index.js';
import { createQueries as createFirmsQueries } from '../layers/firms/queries.js';
import { createModel as createFirmsModel } from '../layers/firms/model.js';
import { createState as createBikeshareState } from '../layers/bikeshare/state.js';
import { createQueries as createBikeshareQueries } from '../layers/bikeshare/queries.js';
import { createLifecycle as createBikeshareLifecycle } from '../layers/bikeshare/lifecycle.js';
import { createIngestion as createBikeshareIngestion } from '../layers/bikeshare/ingestion.js';
import { createViewport as createBikeshareViewport } from '../layers/bikeshare/viewport.js';
import { createRendering as createBikeshareRendering } from '../layers/bikeshare/rendering.js';
import { createSelection as createBikeshareSelection } from '../layers/bikeshare/selection.js';
import { bindFakeDraw } from './fakeDrawPort.mjs';
import { fakeInput } from '../input/testDoubles.mjs';
import { railLayerHarness, railTrain } from './railLayerHarness.mjs';
import { publicRailCatalog } from '../data/railFeeds.js';
import { RAIL_POLL_MS, railTrainKey } from '../layers/rail/policy.js';

const [name] = process.argv.slice(2);
const noop = () => {};
globalThis.document ??= {
  addEventListener: noop,
  removeEventListener: noop,
};

/** A macrotask. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The layer with contacts, asked for its objects: `{objects, off}`, `off`
 * switching it off as its data manager does (and freeing its memory where
 * the layer frees it).
 */
async function vessels() {
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: String(366_999_000 + i),
    mmsi: String(366_999_000 + i),
    reference: String(366_999_000 + i),
    latitude: 51.93 + i * 0.001,
    longitude: 4.05,
    name: `SHIP ${i}`,
    observedAtMs: 500,
    speedMps: 4,
    headingDeg: 180,
    courseDeg: 170,
    type: 'Cargo',
  }));
  const layer = createVesselLayer({
    source: {
      async getSnapshot() {
        return {
          records,
          source: 'Fixture vessels',
          complete: true,
          stale: false,
          freshness: 'current',
          observedAtMs: 500,
          transportStatus: 'live',
          rawRowCount: records.length,
        };
      },
    },
    services: {
      context: {
        clearSelectedEntityContextForLayer: noop,
        registerEntityContext: () => null,
      },
      trails: {
        createTrail: () => ({ setPositions: noop, clear: noop, destroy: noop }),
      },
      labels: { formatKnots: (knots) => `${knots} kt` },
      picking: { unregisterPickOwner: noop },
      overlay: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      geoid: {},
      sprites: {},
      focus: {
        focusNowMs: (now) => now,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        forgetSpriteFocus: noop,
      },
      worldFocus: {},
      render: {
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
        governorRequestRender: noop,
      },
    },
  });
  const icons = createIconBook();
  layer.testing._setVesselStateForTest({ viewer: {}, icons });
  layer.testing._setAisRuntimeForTest({
    now: () => 1000,
    setTimeout,
    clearTimeout,
  });
  await layer.update();
  icons.show = true;
  return {
    objects: [...layer.getDetectableObjects()],
    // Off, its records kept (its memory is freed two minutes later).
    off: () => layer.disable(),
  };
}

async function firms() {
  const fires = adaptFirmsRecords(
    Array.from({ length: 12 }, (_, i) => ({
      lat: 10 + i * 0.01,
      lon: 20 + i * 0.01,
      frp: 5 + i * 50,
      acqDate: '2026-12-01',
      acqTime: '0800',
    })),
  ).sort((a, b) => b.frp - a.frp);
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
  };
  const services = {
    anchors: {
      fireAnchorHeight: () => 0,
      fireAnchorPoint: (lat, lon) => ({ lat, lon }),
      fireAnchorHeightAt: (_point, out) => {
        out[0] = 0;
      },
      fireAnchorRevision: () => 1,
    },
  };
  const components = {};
  components.model = createFirmsModel({ layerState, services, components });
  components.viewport = { cameraHeight: () => 900_000 };
  components.rendering = { visitDrawnGlows() {} };
  const queries = createFirmsQueries({
    layerState,
    services,
    components,
    config: { id: 'local-firms' },
  });
  return {
    objects: [...queries.methods.getDetectableObjects({ maxCount: 400 })],
    // As its disable does (`resetCaches`), the fires then let go.
    off: () => {
      layerState._enabled = false;
      queries.resetCaches();
      layerState._firesByFrp = [];
    },
  };
}

async function bikeshare() {
  const state = createBikeshareState();
  const services = {
    render: { governorRequestRender: noop },
    overlays: {
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
      clearOverlaySource: noop,
    },
    sprites: { registerSpriteCollection: noop, restoreSpriteOrder: noop },
    picking: { registerPickOwner: noop, unregisterPickOwner: noop },
  };
  const source = { getStations: async () => ({ data: { stations: [] } }) };
  const parts = {};
  const context = { state, services, parts, source };
  parts.ingestion = createBikeshareIngestion(context);
  parts.viewport = createBikeshareViewport(context);
  parts.rendering = createBikeshareRendering(context);
  parts.selection = createBikeshareSelection(context);
  parts.queries = createBikeshareQueries(context);
  const lifecycle = createBikeshareLifecycle(context);
  const viewer = { scene: { pick: () => undefined, canvas: {} } };
  bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ lat: 40, lon: -74, height: 5_000 }),
      viewRectangle: () => null,
      on: () => noop,
      flyTo: noop,
    },
  });
  fakeInput(viewer);
  lifecycle.methods.init(viewer);
  // Its stations drawn, as its ingestion leaves them.
  state._enabled = true;
  state._stationSet = { show: true };
  for (let i = 0; i < 12; i++)
    state._stationRenderMap.set(`s${i}`, {
      stationId: `s${i}`,
      stationName: `Station ${i}`,
      position: { x: 1 + i, y: 2, z: 3 },
      bikesAvailable: i,
      capacity: 20,
    });
  const objects = [...parts.queries.collectDetectableStations({})];
  return {
    // Its station records too.
    objects: [...objects, ...state._stationRenderMap.values()],
    off: () => {
      lifecycle.methods.disable();
      state._stationRenderMap.clear();
    },
  };
}

async function rail() {
  const feed = 'septa-regional-rail';
  // Its harness's clock and page, as a test's (`mock`) gives them.
  const t = { after: noop, mock };
  const app = railLayerHarness(t, {
    at: { lat: 40.0, lon: -75.25 },
    catalog: publicRailCatalog().filter((entry) => entry.id === feed),
  });
  app.feeds.set(feed, () =>
    Array.from({ length: 8 }, (_, i) =>
      railTrain(`V${i}`, 40.0, -75.4 + i * 0.01, { label: `95${i}` }),
    ),
  );
  await app.enable();
  app.run(RAIL_POLL_MS);
  await app.poll();
  if (!app.state()._trains.has(railTrainKey(feed, 'V0')))
    throw new Error('no train drawn');
  const objects = [...app.layer.getDetectableObjects({})];
  return {
    // Its pooled objects and the trains' marker positions they hold.
    objects: [...objects, ...objects.map((object) => object.position)],
    off: () => app.layer.disable(app.viewer),
  };
}

const layers = { vessels, firms, bikeshare, rail };
const made = await layers[name]();
const refs = made.objects.map((object) => new WeakRef(object));
made.objects = null;
await made.off();
for (let i = 0; i < 6; i++) {
  globalThis.gc();
  await turn();
}
process.stdout.write(
  `${JSON.stringify({
    made: refs.length,
    alive: refs.filter((ref) => ref.deref() !== undefined).length,
  })}\n`,
);
// Done: nothing a fixture left keeps the process.
process.exit(0);

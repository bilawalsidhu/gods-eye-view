import assert from 'node:assert/strict';
import test from 'node:test';
import { getEventListeners } from 'node:events';
import * as Cesium from 'cesium';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { createStreetLevelLayer } from './index.js';
import { createMapillaryProvider } from './providers/mapillary/index.js';
import { createMapillarySource } from './providers/mapillary/source.js';
import { createKartaViewProvider } from './providers/kartaview/index.js';
import {
  fakeCesiumViewer,
  fakeMapillarySource,
  fakePhotoViewer,
  fakeStreetLevelProvider as fakeProvider,
  streetPorts,
} from '../../testSupport/streetLevelFakes.mjs';
import { setLocale } from '../../i18n/index.js';
import { configureExternalMedia } from '../../privacy/externalMedia.js';
import { fakeExternalMediaHost } from '../../testSupport/fakeExternalMediaHost.mjs';
import { CITY_ROWS } from '../../testSupport/cityMarkerScene.mjs';
import { until } from '../../testSupport/until.mjs';
// Loaded up front: it brings Vue, which reads `document` once when it loads,
// and several tests here stand a bare fake document in for the page.
import { createGevActionRunner } from '../../voice/gevActions.js';

/**
 * A layer over `source` and `photoViewer`, initialised on a stand-in viewer
 * and (unless `enable` is false) enabled.
 */
async function startLayer(
  t,
  {
    source = fakeMapillarySource(),
    photoViewer = fakePhotoViewer({
      pose: { position: { lon: -121.49, lat: 38.58 } },
    }),
    providers = [createMapillaryProvider({ source, photoViewer })],
    view = false,
    enable = true,
  } = {},
) {
  const saved = globalThis.document;
  // The click handler listens for Esc on the document.
  globalThis.document = new EventTarget();
  // Skip Cesium's one-time terrain table download for draped lines.
  t.mock.method(
    Cesium.GroundPolylinePrimitive,
    'initializeTerrainHeights',
    async () => {},
  );
  const viewer = fakeCesiumViewer({ view });
  const layer = createStreetLevelLayer({ providers });
  layer.init(viewer);
  if (enable) layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  await settle();
  return { layer, viewer, source, photoViewer };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** A photo viewer reporting a pose for every image it opens. */
const posingViewer = () =>
  fakePhotoViewer({ pose: { position: { lon: -121.49, lat: 38.58 } } });

test("Mapillary's credit is in the Data attribution list while it is on, never on the map", async (t) => {
  const { layer, viewer } = await startLayer(t);
  const listed = () => viewer.credits.filter((credit) => !credit.showOnScreen);
  assert.equal(viewer.credits.length, 1, 'credited while on');
  assert.equal(listed().length, 1, 'in the list, not on the map');
  assert.match(listed()[0].html, /CC BY-SA 4\.0/);
  layer.setParams({ mapillary: false });
  assert.deepEqual(viewer.credits, [], 'goes with the switch');
  layer.setParams({ mapillary: true });
  assert.equal(listed().length, 1);
  layer.disable();
  assert.deepEqual(viewer.credits, [], 'goes with the layer');
});

test('Mapillary opens on a map click but stays a coverage provider: no OPEN button, hints, ceiling or wide voice radius change', async (t) => {
  const { layer } = await startLayer(t, { view: true });
  const [mapillary] = layer.getUIState().providers;
  assert.equal(mapillary.id, 'mapillary');
  // Everything a no-coverage provider changes reads this flag: the coverage
  // ceiling (uiState.coverageTooHigh), the zoom-in hints (index.js), the OPEN
  // button (presentNearest) and the voice open radius (gevActions.js).
  assert.equal(mapillary.groundClick, false);
  const { presentStreetLevel } =
    await import('../../ui/streetLevelPresentation.js');
  const shown = presentStreetLevel({
    ...layer.getUIState(),
    groundClickReady: true,
  });
  assert.equal(shown.nearest.visible, false, 'no OPEN MAPILLARY button');
  const { coverageTooHigh } = await import('./uiState.js');
  assert.equal(
    coverageTooHigh([
      { ...mapillary, on: true, tooHigh: true, count: 0, loading: false },
    ]),
    true,
    'its lines still count for the ceiling',
  );
});

test('coverage asks for no tiles before the key status is known, and none without a key', async (t) => {
  for (const configured of [false, true]) {
    const status = deferred();
    const source = fakeMapillarySource({ getStatus: () => status.promise });
    const { layer } = await startLayer(t, { source, view: true });
    assert.equal(source.calls.tiles.length, 0, 'nothing before the status');
    status.resolve({ configured });
    await settle();
    if (configured) assert.ok(source.calls.tiles.length > 0, 'then coverage');
    else {
      assert.equal(
        source.calls.tiles.length,
        0,
        'a key-less install never asks',
      );
      assert.deepEqual(
        [layer.getStats().loadingLabel, layer.getStats().error],
        ['KEY REQUIRED', 'KEY REQUIRED'],
      );
      assert.equal(layer.getUIState().keyRequired, true);
      assert.equal(layer.getUIState().keyRejected, false);
    }
    layer.destroy();
  }
});

test('a key status that failed is asked again on the next switch-on', async (t) => {
  let up = false;
  let asked = 0;
  const source = fakeMapillarySource({
    hasToken: () => false,
    getStatus: async () => {
      asked++;
      if (!up) throw new TypeError('fetch failed');
      return { configured: true };
    },
  });
  const { layer, viewer } = await startLayer(t, { source, view: true });
  assert.equal(asked, 1, 'one check for init and the first switch-on');
  assert.equal(layer.getUIState().keyRequired, true);
  up = true; // the server is reachable again
  layer.disable();
  layer.enable(viewer);
  await settle();
  assert.equal(asked, 2);
  assert.equal(layer.getUIState().keyRequired, false);
  assert.ok(source.calls.tiles.length > 0, 'coverage loads');
  // A known key is not asked again.
  layer.disable();
  layer.enable(viewer);
  await settle();
  assert.equal(asked, 2);
});

test('a key status that never answers gives up, so the next switch-on asks again', async (t) => {
  // The check's timeout, fired when the test says.
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const controller = new AbortController();
    timeouts.push({ ms, fire: () => controller.abort(new Error('timed out')) });
    return controller.signal;
  });
  let asked = 0;
  const source = fakeMapillarySource({
    hasToken: () => false,
    getStatus: ({ signal } = {}) =>
      new Promise((_, reject) => {
        asked++;
        signal?.addEventListener('abort', () => reject(signal.reason));
      }),
  });
  const { layer, viewer } = await startLayer(t, { source, view: true });
  assert.equal(asked, 1);
  assert.equal(timeouts[0].ms, 10_000, 'the check can be cut short');
  assert.equal(layer.getUIState().coverage.loading, true, 'LOADING meanwhile');
  timeouts[0].fire();
  await settle();
  assert.equal(layer.getUIState().coverage.loading, false);
  assert.equal(layer.getUIState().keyRequired, true, 'no token: KEY REQUIRED');
  layer.disable();
  layer.enable(viewer);
  assert.equal(asked, 2, 'asked again, not stuck on the first');
});

test('a rejected key gates the layer as KEY REJECTED until it goes off', async (t) => {
  const rejected = Object.assign(new Error('Mapillary rejected the token'), {
    keyRejected: true,
  });
  const source = fakeMapillarySource({
    getTile: async () => {
      throw rejected;
    },
  });
  const { layer, viewer } = await startLayer(t, { source, view: true });
  await settle();
  const stats = layer.getStats();
  assert.equal(stats.keyRequired, true);
  assert.equal(stats.loadingLabel, 'KEY REJECTED');
  assert.match(stats.error, /rejected MAPILLARY_CLIENT_TOKEN/);
  const ui = layer.getUIState();
  assert.deepEqual([ui.keyRequired, ui.keyRejected], [true, true]);
  layer.disable();
  layer.enable(viewer);
  assert.equal(layer.getUIState().keyRejected, false, 'asked again once on');
});

test('switching Mapillary off clears coverage and closes the image it shows', async (t) => {
  const { layer, photoViewer } = await startLayer(t);
  layer.attachViewerHost({});
  assert.equal(await layer.openImage('mapillary', 'img1'), true);
  assert.deepEqual(photoViewer.calls.open, ['img1']);
  assert.equal(layer.getUIState().street.open, true);
  layer.setParams({ mapillary: false });
  assert.equal(photoViewer.calls.unmount, 1, 'its viewer is released');
  assert.equal(layer.getUIState().street.open, false);
  assert.equal(layer.getUIState().providers[0].on, false);
});

test('a sequence that fails to load reports it apart from the photo, and the error goes with it', async (t) => {
  const source = fakeMapillarySource({
    getSequenceImages: async () => {
      throw new Error('Sequence images unavailable');
    },
  });
  // The photo's pose names its sequence, which opening selects.
  const photoViewer = fakePhotoViewer({
    pose: { position: { lon: -121.49, lat: 38.58 }, sequenceId: 'seq-1' },
  });
  const { layer } = await startLayer(t, { source, photoViewer });
  layer.attachViewerHost({});
  assert.equal(await layer.openImage('mapillary', 'img1'), true);
  await settle();
  let ui = layer.getUIState();
  assert.equal(ui.sequence.error, 'Sequence images unavailable');
  assert.equal(ui.street.error, null, 'the photo itself is fine');
  layer.closeViewer();
  ui = layer.getUIState();
  assert.equal(ui.sequence.error, null, 'withdrawn with the sequence');
});

test('closing the photo, switching the layer off or destroying it stops the framing flight', async (t) => {
  const { layer, viewer } = await startLayer(t, {
    photoViewer: posingViewer(),
  });
  layer.attachViewerHost({});
  assert.equal(await layer.openImage('mapillary', 'img1'), true);
  assert.equal(viewer.flights.started, 1, 'the photo is framed');
  layer.closeViewer();
  assert.equal(viewer.flights.cancelled, 1, 'closed');

  await layer.openImage('mapillary', 'img2');
  layer.disable();
  assert.equal(viewer.flights.cancelled, 2, 'layer off');

  layer.enable(viewer);
  await layer.openImage('mapillary', 'img3');
  layer.destroy();
  assert.equal(viewer.flights.cancelled, 3, 'destroyed');
});

test('setParams takes "any date" (0 days) and the switch over the current values (share-link defaults)', async (t) => {
  const { layer } = await startLayer(t);
  assert.deepEqual(layer.getParams(), {
    mapillary: true,
    pano: 'all',
    sinceDays: 0,
  });
  layer.setParams({ pano: 'flat', sinceDays: 365 });
  assert.equal(layer.getParams().sinceDays, 365);
  layer.setParams({ sinceDays: 0 });
  assert.deepEqual(layer.getParams(), {
    mapillary: true,
    pano: 'flat',
    sinceDays: 0,
  });
  layer.setParams({ mapillary: false });
  assert.equal(layer.getParams().mapillary, false);
});

test('setParams ignores unknown keys and malformed values', async (t) => {
  const { layer } = await startLayer(t);
  layer.setParams({ pano: 'pano', sinceDays: 730 });
  layer.setParams({ mapillary: '0', kartaview: true, pano: 'weird', x: 1 });
  layer.setParams({ sinceDays: -3 });
  layer.setParams(null);
  assert.deepEqual(layer.getParams(), {
    mapillary: true,
    pano: 'pano',
    sinceDays: 730,
  });
});

test('switching Mapillary on while the layer is off draws nothing', async (t) => {
  const { layer, viewer, source, photoViewer } = await startLayer(t, {
    view: true,
    enable: false,
  });
  layer.attachViewerHost({});
  layer.setParams({ mapillary: false });
  layer.setParams({ mapillary: true });
  await settle();
  assert.equal(source.calls.tiles.length, 0, 'no coverage drawn');
  assert.deepEqual(viewer.credits, [], 'no credit shown');
  assert.equal(photoViewer.calls.mount, 0, 'no viewer stood up');
  assert.equal(layer.getUIState().providers[0].on, true, 'the switch is kept');
  // Enabling the layer is what draws it.
  layer.enable(viewer);
  await settle();
  assert.ok(source.calls.tiles.length > 0);
  assert.equal(viewer.credits.length, 1);
});

test('an empty provider composition enables and tears down without acquiring imagery', async (t) => {
  const { layer, viewer } = await startLayer(t, { providers: [] });
  assert.deepEqual(layer.providerIds, []);
  assert.deepEqual(layer.getUIState().providers, []);
  assert.equal(layer.getUIState().keyRequired, false);
  assert.match(
    layer.getUIState().coverage.hint,
    /No street-level imagery providers/,
  );
  layer.disable();
  layer.enable(viewer);
  assert.deepEqual(layer.getUIState().providers, []);
});

// ── Several providers: one source at a time, Google 3D, nearest lookups ──

/**
 * A stand-in Cesium viewer the layer can be enabled on: a canvas for the
 * click handler, camera events, a primitive list and a credit display.
 */
function fakeViewer() {
  const credits = [];
  /** Cesium's flight bookkeeping: a new flight cancels the current one. */
  let flight = null;
  const flights = { started: 0, cancelled: 0 };
  const stopFlight = () => {
    const current = flight;
    flight = null;
    current?.cancel?.();
    return Boolean(current);
  };
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    // Keep Cesium's handler on the canvas; there is no real document here.
    disableRootEvents: true,
    onwheel: null,
  });
  const viewer = {
    credits,
    flights,
    scene: {
      canvas,
    },
    camera: {
      changed: new Cesium.Event(),
      moveStart: new Cesium.Event(),
      moveEnd: new Cesium.Event(),
      flyToBoundingSphere(sphere, options = {}) {
        stopFlight();
        flight = options;
        flights.started++;
      },
      cancelFlight() {
        if (stopFlight()) flights.cancelled++;
      },
    },
    creditDisplay: {
      // The renderer's own CesiumJS credit aside.
      addStaticCredit: (credit) =>
        credit.html.includes('CesiumJS') || credits.push(credit),
      removeStaticCredit: (credit) => {
        // Cesium ignores a credit it does not hold.
        const at = credits.indexOf(credit);
        if (at !== -1) credits.splice(at, 1);
      },
    },
  };
  return bindFakeCesiumCamera(viewer, streetPorts(viewer));
}

/** A layer over `providers`, initialised and enabled on a stand-in viewer. */
async function enabledLayer(
  t,
  providers = [fakeProvider()],
  { services, setup } = {},
) {
  const saved = globalThis.document;
  // A pose moves the position marker, whose glyph is drawn on a canvas.
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  setup?.(viewer);
  const layer = createStreetLevelLayer({
    providers,
    ...(services ? { services } : {}),
  });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  await settle();
  return { layer, viewer };
}

function posingProvider(options) {
  const provider = fakeProvider(options);
  const create = provider.create;
  provider.create = (context) => {
    const instance = create(context);
    let emit = null;
    instance.viewer.onPose = (listener) => {
      emit = listener;
      return () => {
        emit = null;
      };
    };
    instance.viewer.open = async (imageId) => {
      provider.calls.open.push(imageId);
      emit?.({
        providerId: 'mapillary',
        imageId,
        position: { lon: -121.49, lat: 38.58 },
        bearing: 90,
      });
    };
    return instance;
  };
  return provider;
}

/** nearestImage lookups that answer when the test says, with their signals. */
function slowLookups() {
  const lookups = [];
  const nearestImage = (point, { signal } = {}) => {
    const answer = deferred();
    lookups.push({ point, signal, answer });
    return answer.promise;
  };
  return { lookups, nearestImage };
}

/** A map stack controller that can be switched between stacks. */
function fakeMapStack(initial) {
  let active = initial;
  const listeners = new Set();
  return {
    getActiveId: () => active,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    switchTo(id) {
      active = id;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}
test('the layer lets go of the map stack when destroyed or re-attached', () => {
  const layer = createStreetLevelLayer({ providers: [fakeProvider()] });
  const first = fakeMapStack('photoreal');
  layer.attachMapStackController(first);
  assert.equal(first.listenerCount(), 1);
  const second = fakeMapStack('photoreal');
  layer.attachMapStackController(second);
  assert.equal(first.listenerCount(), 0);
  assert.equal(second.listenerCount(), 1);
  layer.destroy();
  assert.equal(second.listenerCount(), 0);
});

test('openNearest without the panel reports it instead of loading forever', async (t) => {
  const provider = fakeProvider({ nearestImage: async () => 'img1' });
  const { layer } = await enabledLayer(t, [provider]);
  assert.equal(await layer.openNearest({ lat: 38.58, lon: -121.49 }), false);
  const { street } = layer.getUIState();
  assert.equal(street.loading, false);
  assert.match(street.error, /Open Context to view street-level imagery/);
  assert.equal(provider.calls.mount, 0);
});

test('openNearest opens nothing once the layer went off during the lookup', async (t) => {
  const answer = deferred();
  const provider = fakeProvider({ nearestImage: () => answer.promise });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  const opening = layer.openNearest({ lat: 38.58, lon: -121.49 });
  layer.disable();
  answer.resolve('img1');
  assert.equal(await opening, false);
  assert.equal(provider.calls.mount, 0, 'no viewer was stood up');
  const { street } = layer.getUIState();
  assert.equal(street.open, false);
  assert.equal(street.loading, false);
  assert.equal(street.error, null);
});

test('openNearest skips a provider switched off during its lookup', async (t) => {
  const answer = deferred();
  const provider = fakeProvider({ nearestImage: () => answer.promise });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  const opening = layer.openNearest({ lat: 38.58, lon: -121.49 });
  layer.setProviderEnabled('mapillary', false);
  answer.resolve('img1');
  assert.equal(await opening, false);
  assert.deepEqual(provider.calls.open, []);
  assert.equal(layer.getUIState().street.loading, false);
});

test('a provider withdraws only the error it reported', async (t) => {
  const provider = fakeProvider();
  const { layer } = await enabledLayer(t, [provider]);
  const { actions } = provider.context();
  actions.reportError('Sequence images unavailable');
  assert.equal(layer.getUIState().street.error, 'Sequence images unavailable');
  actions.reportError(null);
  assert.equal(layer.getUIState().street.error, null, 'withdrawn');

  // The viewer's own error is not the provider's to clear.
  layer.attachViewerHost(null);
  actions.reportError('Sequence images unavailable');
  await layer.openImage('mapillary', 'img1');
  actions.reportError(null);
  assert.match(
    layer.getUIState().street.error,
    /Open Context to view street-level imagery/,
  );
});
test('a line lookup stops playback whether or not it finds a photo', async (t) => {
  const { lookups, nearestImage } = slowLookups();
  const provider = posingProvider({ nearestImage });
  const create = provider.create;
  const playback = [];
  provider.create = (context) => {
    const instance = create(context);
    instance.viewer.stopPlayback = () =>
      playback.push([...provider.calls.open]);
    return instance;
  };
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  assert.equal(await layer.openImage('mapillary', 'playing'), true);
  const point = { lat: 38.58, lon: -121.49 };
  const options = { replace: false, sequenceId: 'sequence', frame: false };
  const miss = layer.openNearest(point, options);
  lookups[0].answer.resolve(null);
  assert.equal(await miss, false);
  assert.deepEqual(playback, [['playing']]);

  const found = layer.openNearest(point, options);
  lookups[1].answer.resolve('picked');
  assert.equal(await found, true);
  assert.deepEqual(playback, [['playing'], ['playing']]);
  assert.equal(layer.settledPhotoId(), 'mapillary:picked');
});

test('a line click on the sky opens nothing and stops playback, keeping the photo', async (t) => {
  const provider = posingProvider({});
  const create = provider.create;
  let stops = 0;
  provider.create = (context) => {
    const instance = create(context);
    instance.viewer.stopPlayback = () => stops++;
    return instance;
  };
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  assert.equal(await layer.openImage('mapillary', 'playing'), true);
  provider.context().actions.cancelNearest();
  assert.equal(stops, 1);
  assert.equal(
    layer.settledPhotoId(),
    'mapillary:playing',
    'the photo stays open',
  );
});

test('an older nearest lookup that answers late cannot replace a newer one', async (t) => {
  const { lookups, nearestImage } = slowLookups();
  const provider = fakeProvider({ nearestImage });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  const older = layer.openNearest({ lat: 38.58, lon: -121.49 });
  const newer = layer.openNearest({ lat: 38.59, lon: -121.48 });
  lookups[1].answer.resolve('newer');
  assert.equal(await newer, true);
  lookups[0].answer.resolve('older');
  assert.equal(await older, false);
  assert.deepEqual(provider.calls.open, ['newer']);
  assert.equal(lookups[0].signal?.aborted, true, 'its request was aborted');
  assert.equal(lookups[1].signal?.aborted, false);
});

test('an image picked during a nearest lookup wins over its late answer', async (t) => {
  const { lookups, nearestImage } = slowLookups();
  const provider = fakeProvider({ nearestImage });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  const lookup = layer.openNearest({ lat: 38.58, lon: -121.49 });
  // A cone click goes through the provider's openImage action.
  assert.equal(await provider.context().actions.openImage('picked'), true);
  lookups[0].answer.resolve('nearest');
  assert.equal(await lookup, false);
  assert.deepEqual(provider.calls.open, ['picked']);
  assert.equal(lookups[0].signal?.aborted, true);
});

test('closing the viewer or switching the layer off retires a nearest lookup', async (t) => {
  const { lookups, nearestImage } = slowLookups();
  const provider = fakeProvider({ nearestImage });
  const { layer, viewer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});

  const closed = layer.openNearest({ lat: 38.58, lon: -121.49 });
  layer.closeViewer();
  // The aborted fetch rejects, as fetch does; that is not the user's error.
  lookups[0].answer.reject(new DOMException('aborted', 'AbortError'));
  assert.equal(await closed, false);
  let { street } = layer.getUIState();
  assert.deepEqual(
    [street.open, street.loading, street.error],
    [false, false, null],
  );
  assert.equal(lookups[0].signal?.aborted, true, 'closing aborts the request');

  const disabled = layer.openNearest({ lat: 38.58, lon: -121.49 });
  layer.disable();
  layer.enable(viewer);
  lookups[1].answer.resolve('img1');
  assert.equal(await disabled, false, 'nor does it open once back on');
  assert.deepEqual(provider.calls.open, []);
  ({ street } = layer.getUIState());
  assert.deepEqual(
    [street.open, street.loading, street.error],
    [false, false, null],
  );
  assert.equal(lookups[1].signal?.aborted, true, 'layer off aborts it too');
});

function initialisedLayer(t, providers) {
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  const layer = createStreetLevelLayer({ providers });
  layer.init(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  return { layer, viewer };
}

test('switching a provider on while the layer is off activates nothing (M01)', async (t) => {
  const provider = fakeProvider();
  const prewarmed = [];
  const create = provider.create;
  provider.create = (context) => {
    const instance = create(context);
    instance.viewer.prewarm = async (host) => prewarmed.push(host);
    return instance;
  };
  const { layer, viewer } = initialisedLayer(t, [provider]);
  layer.attachViewerHost({});
  layer.setProviderEnabled('mapillary', false);
  layer.setProviderEnabled('mapillary', true);
  layer.setParams({ mapillary: false });
  layer.setParams({ mapillary: true });
  // Nothing above is async; a turn lets any stray follow-up run.
  await settle();
  assert.equal(provider.calls.activate, 0, 'no coverage drawn');
  assert.deepEqual(prewarmed, [], 'no viewer stood up');
  assert.equal(layer.getUIState().providers[0].on, true, 'the switch is kept');
  // Enabling the layer is what activates it, once.
  layer.enable(viewer);
  assert.equal(provider.calls.activate, 1);
  assert.equal(viewer.credits.length, 1);
});

/** The real Google provider over the Street View fakes, beside a Mapillary stand-in. */
async function withStreetView(
  t,
  { mapStack = 'photoreal', nearest, mapillaryKeyless = false } = {},
) {
  const { createGoogleProvider } = await import('./providers/google/index.js');
  const { fakeHost, fakeMapsLoader, fakeStreetViewLibrary } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  const fake = fakeStreetViewLibrary({
    panoramas: {
      'pano-a': { lat: 38.5816, lng: -121.4944, imageDate: '2024-05' },
    },
    nearest: nearest ?? (() => 'pano-a'),
  });
  const mapillaryLookups = [];
  const mapillary = fakeProvider({
    nearestImage: async (point) => {
      mapillaryLookups.push(point);
      return null;
    },
  });
  mapillary.requiresKeyId = 'mapillary';
  if (mapillaryKeyless) {
    mapillary.stats.keyRequired = true;
    const create = mapillary.create;
    mapillary.create = (context) => ({
      ...create(context),
      status: async () => ({ configured: false }),
    });
  }
  const loader = fakeMapsLoader(fake.library);
  const google = createGoogleProvider({
    getApiKey: () => 'browser-key',
    loader,
  });
  const { layer, viewer } = await enabledLayer(t, [mapillary, google]);
  const stack = fakeMapStack(mapStack);
  layer.attachMapStackController(stack);
  layer.attachViewerHost(fakeHost(), {
    prepare: () => true,
    isVisible: () => true,
  });
  return { layer, viewer, stack, fake, loader, mapillaryLookups };
}

test("Street View's Google credit is on the map while it is lit, and goes with it", async (t) => {
  const { layer, viewer } = await withStreetView(t);
  const onMap = () => viewer.credits.filter((credit) => credit.showOnScreen);
  assert.deepEqual(onMap(), [], 'Mapillary lit: nothing on the map');
  layer.setProviderEnabled('google', true);
  await settle();
  assert.equal(onMap().length, 1);
  assert.match(onMap()[0].html, /Google/);
  layer.setProviderEnabled('google', false);
  await settle();
  assert.deepEqual(onMap(), []);
});

test('Street View starts off, and the layer row names the key of the providers that are on', async (t) => {
  const { layer } = await withStreetView(t);
  const google = () =>
    layer.getUIState().providers.find((p) => p.id === 'google');
  assert.equal(google().on, false);
  assert.equal(layer.requiresKeyId, 'mapillary');
  layer.setProviderEnabled('google', true);
  assert.equal(layer.requiresKeyId, 'google-maps', 'Street View alone');
});

test('the layer starts with one source lit: the first that defaults on', async (t) => {
  const { layer } = await enabledLayer(t, [
    fakeProvider(),
    fakeProvider({ id: 'panoramax', pickPrefix: 'pmx:' }),
  ]);
  assert.deepEqual(
    layer
      .getUIState()
      .providers.filter((p) => p.on)
      .map((p) => p.id),
    ['mapillary'],
  );
});

test('leaving Google 3D during a Street View lookup ends it without an error or a stuck spinner', async (t) => {
  const { layer, stack, fake } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  let answer;
  fake.library.StreetViewService.prototype.getPanorama = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const opening = layer.openNearest({ lat: 38.5816, lon: -121.4944 });
  await settle();
  assert.equal(layer.getUIState().street.loading, true);
  stack.switchTo('bing');
  answer({ data: { location: { pano: 'pano-a' }, imageDate: '2024-05' } });
  assert.equal(await opening, false);
  const { street } = layer.getUIState();
  assert.equal(street.loading, false, 'OPEN STREET VIEW is usable again');
  assert.equal(street.error, null);
  assert.equal(street.open, false);
});

test('a source swap during a lookup reports no false "no imagery"', async (t) => {
  let answer;
  const mapillary = fakeProvider({
    nearestImage: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const other = fakeProvider({ id: 'panoramax', pickPrefix: 'pmx:' });
  const { layer } = await enabledLayer(t, [mapillary, other]);
  const opening = layer.openNearest({ lat: 1, lon: 2 });
  layer.setProviderEnabled('panoramax', true);
  answer('img-1');
  assert.equal(await opening, false);
  assert.equal(layer.getUIState().street.error, null);
  assert.equal(layer.getUIState().street.loading, false);
});

test('Street View lit off Google 3D says why the panel is empty', async (t) => {
  const { layer, stack } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  stack.switchTo('esri-imagery');
  assert.match(
    layer.getUIState().coverage.hint,
    /Google Street View needs the Google 3D map/,
  );
  layer.setProviderEnabled('mapillary', true);
  assert.doesNotMatch(layer.getUIState().coverage.hint, /Google 3D/);
});

test('one imagery source at a time: lighting one darkens the other, either way', async (t) => {
  const { layer } = await withStreetView(t);
  const lit = () =>
    layer
      .getUIState()
      .providers.filter((p) => p.on)
      .map((p) => p.id);
  assert.deepEqual(lit(), ['mapillary'], 'Mapillary by default: it is free');
  layer.setProviderEnabled('google', true);
  assert.deepEqual(lit(), ['google']);
  assert.equal(layer.getParams().mapillary, false);
  layer.setProviderEnabled('mapillary', true);
  assert.deepEqual(lit(), ['mapillary']);
  assert.equal(layer.getParams().google, false);
  // Params that light one switch to it; reapplying them changes nothing.
  layer.setParams({ google: true });
  assert.deepEqual(lit(), ['google']);
  layer.setParams({ google: true });
  assert.deepEqual(lit(), ['google']);
  // Params lighting both keep the one already on, however often applied.
  for (let i = 0; i < 2; i++) {
    layer.setParams({ mapillary: true, providerSwitches: 'google-1' });
    assert.deepEqual(lit(), ['google']);
  }
  layer.setParams({ mapillary: true, google: false });
  assert.deepEqual(lit(), ['mapillary']);
  // Filter-only params leave the source alone.
  layer.setParams({ pano: 'pano' });
  assert.deepEqual(lit(), ['mapillary']);
  // Darkening the only lit one leaves none: the panel turns the layer off.
  layer.setProviderEnabled('mapillary', false);
  assert.deepEqual(lit(), []);
});

test('Street View appears only on the Google 3D map: chip, credit, source and images', async (t) => {
  const { layer, viewer, stack } = await withStreetView(t, {
    mapStack: 'esri-imagery',
  });
  layer.setProviderEnabled('google', true);
  await settle();
  const ui = () => layer.getUIState();
  const listed = () => ui().providers.map((p) => p.id);
  const credited = () =>
    viewer.credits.some((credit) => /Street View imagery/.test(credit.html));
  assert.deepEqual(listed(), ['mapillary'], 'no Street View chip');
  assert.equal(credited(), false, 'no Google credit on another map');
  assert.equal(layer.source, 'Mapillary');
  assert.equal(layer.getStats().source, 'Mapillary');
  assert.equal(await layer.openImage('google', 'pano-a'), false);
  assert.match(ui().street.error, /needs the Google 3D map/);
  assert.equal(layer.getParams().google, true, 'the choice is kept');

  stack.switchTo('photoreal');
  assert.deepEqual(listed(), ['mapillary', 'google']);
  assert.equal(credited(), true);
  assert.equal(layer.source, 'Mapillary · Google Street View');
  assert.equal(await layer.openImage('google', 'pano-a'), true);
  assert.equal(ui().street.providerId, 'google');

  stack.switchTo('bing');
  await settle();
  assert.equal(ui().street.open, false, 'closed with the map');
  assert.equal(credited(), false);
  assert.deepEqual(listed(), ['mapillary']);
});

test('a withdrawal of Google closes its open panorama and the row asks again', async (t) => {
  const host = fakeExternalMediaHost({ allowed: ['google'] });
  t.after(configureExternalMedia(host.policy));
  const { layer, fake } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  await settle();
  assert.equal(await layer.openImage('google', 'pano-a'), true);
  const google = () =>
    layer.getUIState().providers.find((p) => p.id === 'google');
  assert.equal(google().consentRequired, false);

  host.change('google', false);
  await settle();
  assert.equal(layer.getUIState().street.open, false, 'the panorama closed');
  assert.equal(google().consentRequired, true, 'the row shows the notice');
  assert.equal(fake.built.at(-1).visible, false);
});

test('under Google 3D the ground is measured again once its tiles load, without a move', async (t) => {
  const saved = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => {
    globalThis.document = saved;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const viewer = fakeViewer();
  // 4 km up the ellipsoid, 2 km over a city whose tiles are still loading.
  let ground;
  viewer.camera.positionCartographic = {
    longitude: 0,
    latitude: 0,
    height: 4000,
  };
  viewer.scene.globe = { show: false };
  viewer.scene.sampleHeightSupported = true;
  viewer.scene.sampleHeight = () => ground;
  const layer = createStreetLevelLayer({ providers: [fakeProvider()] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => layer.destroy());
  assert.equal(layer.getUIState().groundClickReady, false);

  ground = 2000;
  t.mock.timers.tick(1000);
  assert.equal(layer.getUIState().groundClickReady, true);
});

test('an unknown ground is measured only a few times, and not after the layer is off', (t) => {
  const saved = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => {
    globalThis.document = saved;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const viewer = fakeViewer();
  let samples = 0;
  viewer.camera.positionCartographic = {
    longitude: 0,
    latitude: 0,
    height: 4000,
  };
  viewer.scene.globe = { show: false };
  viewer.scene.sampleHeightSupported = true;
  viewer.scene.sampleHeight = () => {
    samples++;
    return undefined;
  };
  const layer = createStreetLevelLayer({ providers: [fakeProvider()] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => layer.destroy());
  t.mock.timers.tick(60_000);
  const measured = samples;
  assert.ok(measured > 1 && measured <= 12, `measured ${measured} times`);

  viewer.camera.moveEnd.raiseEvent();
  layer.disable();
  const atDisable = samples;
  t.mock.timers.tick(60_000);
  assert.equal(samples, atDisable, 'no measuring once the layer is off');
});

test('the UI state says when a click (or the button) can open Street View here', async (t) => {
  const { layer } = await withStreetView(t);
  assert.equal(typeof layer.getUIState().groundClickReady, 'boolean');
});

test('a lookup for the click-to-open providers asks only them and reports "that point"', async (t) => {
  const { layer, mapillaryLookups } = await withStreetView(t, {
    nearest: () => null,
  });
  layer.setProviderEnabled('google', true);
  await settle();
  const opened = await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false },
  );
  assert.equal(opened, false);
  assert.deepEqual(mapillaryLookups, [], 'Mapillary was not asked');
  assert.equal(
    layer.getUIState().street.error,
    'No street-level imagery within 50 m of that point',
  );
});

test('the nearest-image refusal is written in the language of the page', async (t) => {
  const { layer } = await withStreetView(t, { nearest: () => null });
  layer.setProviderEnabled('google', true);
  await settle();
  setLocale('es');
  try {
    await layer.openNearest(
      { lat: 38.58, lon: -121.49 },
      { providerIds: ['google'], frame: false },
    );
    const error = layer.getUIState().street.error;
    assert.notEqual(error, 'No street-level imagery within 50 m of that point');
    assert.match(error, /50/, 'keeps the radius');
  } finally {
    setLocale('en');
  }
});

test('an image opened from a ground click leaves the camera where it is', async (t) => {
  const { layer, viewer } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  await settle();
  await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false },
  );
  assert.equal(layer.getUIState().street.imageId, 'pano-a');
  assert.equal(viewer.flights.started, 0, 'no framing flight');
});

test('off Google 3D not even Google\u2019s script is loaded for Street View', async (t) => {
  const { layer, loader } = await withStreetView(t, {
    mapStack: 'esri-imagery',
  });
  layer.setProviderEnabled('google', true);
  layer.attachViewerHost({ ownerDocument: { createElement: () => ({}) } });
  await settle();
  assert.deepEqual(loader.imports, [], 'no prewarm, no lookup');
});

test('the button’s “centre of the view” is the ground under the middle of the screen', async (t) => {
  const { createStreetLevelLayer: create } = await import('./index.js');
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point) => {
      lookups.push(point);
      return null;
    },
  });
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  const centre = Cesium.Cartesian3.fromDegrees(-121.4937, 38.5799, 0);
  Object.assign(viewer.scene, {
    pickPositionSupported: true,
    pickPosition: (at) => (at.x === 500 && at.y === 300 ? centre : undefined),
  });
  viewer.scene.canvas.clientWidth = 1000;
  viewer.scene.canvas.clientHeight = 600;
  const layer = create({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  await layer.openNearest(undefined, { aim: 'screen-centre' });
  assert.equal(lookups.length, 1);
  assert.ok(Math.abs(lookups[0].lat - 38.5799) < 1e-9);
  assert.ok(Math.abs(lookups[0].lon - -121.4937) < 1e-9);
});

test('a pick that fails at the screen centre counts as a miss, and the ellipsoid answers', async (t) => {
  const { createStreetLevelLayer: create } = await import('./index.js');
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point) => {
      lookups.push(point);
      return null;
    },
  });
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  Object.assign(viewer.scene, {
    pickPositionSupported: true,
    pickPosition: () => {
      throw new Error('no depth');
    },
  });
  viewer.camera.pickEllipsoid = () =>
    Cesium.Cartesian3.fromDegrees(-121.4937, 38.5799, 0);
  viewer.scene.canvas.clientWidth = 1000;
  viewer.scene.canvas.clientHeight = 600;
  const layer = create({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  await layer.openNearest(undefined, { aim: 'screen-centre' });
  assert.equal(lookups.length, 1);
  assert.ok(Math.abs(lookups[0].lat - 38.5799) < 1e-9);
});

test('OPEN after a link armed opens at its point only while the view centre is still near it', async (t) => {
  const { createStreetLevelLayer: create } = await import('./index.js');
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point, options) => {
      lookups.push({ point, radiusM: options?.radiusM ?? null });
      return null;
    },
  });
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  const centre = Cesium.Cartesian3.fromDegrees(-121.4937, 38.5799, 0);
  Object.assign(viewer.scene, {
    pickPositionSupported: true,
    pickPosition: (at) => (at.x === 500 && at.y === 300 ? centre : undefined),
  });
  viewer.scene.canvas.clientWidth = 1000;
  viewer.scene.canvas.clientHeight = 600;
  const layer = create({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  // About 120 m from the view centre: the link's spot is still in view.
  layer.armNearest({ lat: 38.5808, lon: -121.494 }, { radiusM: 250 });
  await layer.openNearest(undefined, { aim: 'screen-centre' });
  assert.deepEqual(lookups.at(-1), {
    point: { lat: 38.5808, lon: -121.494 },
    radiusM: 250,
  });
  // The user flew to Paris after the link armed in Sacramento: OPEN looks
  // under the view centre, and the link's radius goes with its point.
  layer.armNearest({ lat: 48.8584, lon: 2.2945 }, { radiusM: 250 });
  await layer.openNearest(undefined, { aim: 'screen-centre' });
  const press = lookups.at(-1);
  assert.ok(Math.abs(press.point.lat - 38.5799) < 1e-9, 'the view centre');
  assert.ok(Math.abs(press.point.lon - -121.4937) < 1e-9);
  assert.equal(press.radiusM, null, 'the default radius');
  assert.equal(layer.getUIState().street.armed, null, 'dropped');
});

test('the button aimed at the sky opens nothing, and says to aim at a street', async (t) => {
  const { createStreetLevelLayer: create } = await import('./index.js');
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point) => {
      lookups.push(point);
      return null;
    },
  });
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  // Every ground pick misses: the middle of the screen is sky.
  Object.assign(viewer.scene, {
    pickPositionSupported: true,
    pickPosition: () => undefined,
  });
  viewer.camera.pickEllipsoid = () => undefined;
  viewer.scene.canvas.clientWidth = 1000;
  viewer.scene.canvas.clientHeight = 600;
  const layer = create({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => {
    layer.destroy();
    globalThis.document = saved;
  });
  assert.equal(
    await layer.openNearest(undefined, { aim: 'screen-centre' }),
    false,
  );
  assert.deepEqual(lookups, [], 'no lookup at the view centre instead');
  const { street } = layer.getUIState();
  assert.match(street.error, /Aim the middle of the view at a street/);
  assert.equal(street.loading, false);
});

test('with no Mapillary token, the layer points at Street View, on Google 3D only', async (t) => {
  const { layer, stack } = await withStreetView(t, { mapillaryKeyless: true });
  await settle();
  const stats = layer.getStats();
  assert.equal(stats.keyRequired, true);
  assert.deepEqual(stats.keyAlternatives, [
    { id: 'google', label: 'GOOGLE STREET VIEW', requiresKeyId: 'google-maps' },
  ]);
  assert.deepEqual(layer.getUIState().keyAlternatives, stats.keyAlternatives);
  stack.switchTo('esri-imagery');
  assert.deepEqual(layer.getStats().keyAlternatives, [], 'not off Google 3D');
  // Lit, Street View draws: the layer is no longer key-gated.
  stack.switchTo('photoreal');
  layer.setProviderEnabled('google', true);
  assert.equal(layer.getStats().keyRequired, false);
});

test('a failed lookup’s error goes when another source is lit; a provider can open an image without framing', async (t) => {
  const failing = fakeProvider({
    nearestImage: async () => {
      throw new Error('KartaView did not answer in time — try again');
    },
  });
  const other = fakeProvider({ id: 'other', pickPrefix: 'oth:' });
  const { layer, viewer } = await enabledLayer(t, [failing, other]);
  layer.attachViewerHost({});
  await layer.openNearest({ lat: 1, lon: 1 });
  assert.match(layer.getUIState().street.error, /did not answer/);
  layer.setProviderEnabled('other', true);
  await settle();
  assert.equal(layer.getUIState().street.error, null);
  // A provider's own open (KartaView's ‹ ›) can leave the camera alone.
  await other.context().actions.openImage('img-1', { frame: false });
  assert.deepEqual(other.calls.open, ['img-1']);
  assert.equal(viewer.flights.started, 0);
});

test('a provider’s own open can leave the camera where it is; a default open frames', async (t) => {
  const provider = posingProvider();
  const { layer, viewer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  await provider.context().actions.openImage('img-1', { frame: false });
  assert.deepEqual(provider.calls.open, ['img-1']);
  assert.equal(viewer.flights.started, 0, 'frame: false keeps the camera');
  await provider.context().actions.openImage('img-2');
  assert.equal(viewer.flights.started, 1, 'a default open frames the image');
});

test('a provider’s openNearest (a line click) asks only that provider and leaves the camera', async (t) => {
  const lit = posingProvider({ nearestImage: async () => 'lit-near' });
  const other = fakeProvider({
    id: 'other',
    pickPrefix: 'oth:',
    nearestImage: async () => 'other-near',
  });
  const { layer, viewer } = await enabledLayer(t, [lit, other]);
  layer.attachViewerHost({});
  const point = { lat: 38.58, lon: -121.49 };
  // The other source is off: its click asks nobody else.
  await other.context().actions.openNearest(point);
  await settle();
  assert.deepEqual(lit.calls.open, [], 'the lit source was not asked');
  assert.deepEqual(other.calls.open, []);
  await lit.context().actions.openNearest(point);
  assert.deepEqual(lit.calls.open, ['lit-near']);
  assert.equal(viewer.flights.started, 0, 'the user picked the spot');
});

test('Context reads the drawn lines near a point, and a line opens the photo nearest it', async (t) => {
  const asked = [];
  const lit = posingProvider({
    nearestImage: async (point) => {
      asked.push(point);
      return 'near-photo';
    },
  });
  const create = lit.create;
  lit.create = (context) => ({
    ...create(context),
    coverageNear: (point, radiusKm) =>
      radiusKm >= 1
        ? [
            {
              sequenceId: 's1',
              lat: 38.581,
              lon: -121.494,
              km: 0.1,
              capturedAt: 0,
              isPano: true,
            },
            {
              sequenceId: 's2',
              lat: 38.585,
              lon: -121.494,
              km: 0.5,
              capturedAt: 0,
              isPano: false,
            },
          ]
        : [],
  });
  const { layer } = await enabledLayer(t, [lit]);
  layer.attachViewerHost({});
  const here = { lat: 38.58, lon: -121.494 };
  const records = layer.getRecordsNear(here, 2);
  assert.deepEqual(
    records.map((record) => [record.id, record.lat, record.provider]),
    [
      ['near:mapillary:38.581000,-121.494000:s1', 38.581, 'Mapillary'],
      ['near:mapillary:38.585000,-121.494000:s2', 38.585, 'Mapillary'],
    ],
    'one record per drawn line in Nearby',
  );
  assert.deepEqual(
    layer.getRecordsNear(here, 0.5),
    [],
    'nothing past the radius',
  );
  const beforeOpen = layer.getStats().recordsRevision;
  assert.equal(await layer.openPhoto(records[0].id), true);
  assert.notEqual(layer.getStats().recordsRevision, beforeOpen);
  const beforeDraw = layer.getStats().recordsRevision;
  lit.stats.drawnVersion = 1;
  assert.notEqual(layer.getStats().recordsRevision, beforeDraw);
  assert.deepEqual(
    asked,
    [{ lat: 38.581, lon: -121.494 }],
    'the source is asked at the line',
  );
  assert.deepEqual(lit.calls.open, ['near-photo']);
  assert.equal(
    layer.getRecordsNear(here, 2)[0].id,
    'mapillary:near-photo',
    'the opened photo leads, before the lines',
  );
  layer.disable();
  assert.deepEqual(
    layer.getRecordsNear(here, 2),
    [],
    'nothing while the layer is off',
  );
});

test('KartaView through the core: its lines counted as streets', async (t) => {
  const kartaView = createKartaViewProvider({
    source: {
      getTile: async () => ({ lines: [] }),
      nearestPhotos: async () => [],
      getPhoto: async () => {
        throw new Error('KartaView has no such photo');
      },
      getSequencePhotos: async () => ({ photos: [], hasMore: false }),
      probeImage: async () => true,
    },
  });
  const { layer } = await enabledLayer(t, [kartaView]);
  layer.setProviderEnabled('kartaview', true);
  await settle();
  const ui = layer.getUIState();
  assert.equal(ui.coverage.label?.noun, 'streets');
});

test('switching source by params (the chip path) stops a running lookup and clears its spinner and error', async (t) => {
  const slow = slowLookups();
  const looking = fakeProvider({ nearestImage: slow.nearestImage });
  const other = fakeProvider({ id: 'other', pickPrefix: 'oth:' });
  const { layer } = await enabledLayer(t, [looking, other]);
  layer.attachViewerHost({});
  const opening = layer.openNearest({ lat: 1, lon: 1 });
  await settle();
  assert.equal(layer.getUIState().street.loading, true);
  layer.setParams({ mapillary: false, other: true });
  assert.equal(slow.lookups[0].signal.aborted, true, 'the lookup is stopped');
  assert.equal(
    layer.getUIState().street.loading,
    false,
    'no spinner left behind',
  );
  // The stopped lookup answers late: nothing opens, nothing is reported.
  slow.lookups[0].answer.resolve('img1');
  assert.equal(await opening, false);
  assert.deepEqual(looking.calls.open, []);
  assert.equal(layer.getUIState().street.error, null);
});

test('switching source by params clears a failed lookup’s error; reapplying the same switches does not', async (t) => {
  const failing = fakeProvider({
    nearestImage: async () => {
      throw new Error('KartaView did not answer in time — try again');
    },
  });
  const { layer: second } = await enabledLayer(t, [
    failing,
    fakeProvider({ id: 'other', pickPrefix: 'oth:' }),
  ]);
  second.attachViewerHost({});
  await second.openNearest({ lat: 1, lon: 1 });
  assert.match(second.getUIState().street.error, /did not answer/);
  second.setParams({ mapillary: false, other: true });
  assert.equal(second.getUIState().street.error, null);
  // Reapplying the same switches (a restore) leaves state alone.
  await second.openNearest({ lat: 1, lon: 1 });
  const kept = second.getUIState().street.error;
  assert.match(kept, /No street-level imagery/);
  second.setParams({ mapillary: false, other: true });
  assert.equal(second.getUIState().street.error, kept);
});

test('openNearest searches wider on request, never past the cap, and says how far it looked', async (t) => {
  const { layer, fake } = await withStreetView(t, { nearest: () => null });
  layer.setProviderEnabled('google', true);
  await settle();
  await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false, radiusM: 250 },
  );
  assert.equal(fake.lookups.at(-1).radius, 250);
  assert.equal(
    layer.getUIState().street.error,
    'No street-level imagery within 250 m of that point',
  );
  await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false, radiusM: 5000 },
  );
  assert.equal(fake.lookups.at(-1).radius, 250, 'capped');
  await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false },
  );
  assert.equal(fake.lookups.at(-1).radius, 50, 'a click keeps the default');
});

test('a caller’s signal retires a nearest lookup: nothing opens after it fires', async (t) => {
  let answer = null;
  const { layer, fake } = await withStreetView(t, {
    nearest: () => 'pano-a',
  });
  const lib = fake.library;
  const service = lib.StreetViewService.prototype.getPanorama;
  lib.StreetViewService.prototype.getPanorama = function (request) {
    return new Promise((resolve, reject) => {
      answer = () => service.call(this, request).then(resolve, reject);
    });
  };
  layer.setProviderEnabled('google', true);
  await settle();
  const controller = new AbortController();
  const pending = layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false, signal: controller.signal },
  );
  await settle();
  controller.abort();
  answer?.();
  assert.equal(await pending, false);
  const street = layer.getUIState().street;
  assert.equal(street.open, false, 'the retired lookup opened nothing');
  assert.equal(street.loading, false, 'no stuck spinner');
  assert.equal(street.error, null, 'and reports no missing imagery');
  const refused = await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false, signal: controller.signal },
  );
  assert.equal(refused, false, 'an already-aborted signal asks nothing');
});

test('providerStatus reports name, key state and billing on any map', async (t) => {
  const { layer } = await withStreetView(t, { mapStack: 'osm' });
  const google = layer.providerStatus('google');
  assert.equal(google.name, 'Google Street View');
  assert.equal(google.billed, true, 'every Street View load is billed');
  assert.equal(google.available, false, 'not on this map');
  assert.equal(google.keyRequired, false);
  assert.equal(layer.providerStatus('mapillary').billed, false);
  assert.equal(layer.providerStatus('nope'), null);
  assert.equal(layer.requiredMapStack('google'), 'photoreal');
  assert.equal(layer.requiredMapStack('mapillary'), null);
});

test('an armed lookup asks nothing until the OPEN press, then opens at its point and radius once', async (t) => {
  const { layer, fake, mapillaryLookups } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  await settle();
  const before = fake.lookups.length;
  layer.armNearest(
    { lat: 38.57986, lon: -121.49372 },
    { providerIds: ['google'], radiusM: 250 },
  );
  await settle();
  // The click gate: arming is free. No provider was asked, nothing opened.
  assert.equal(
    fake.lookups.length,
    before,
    'no Google lookup before the press',
  );
  assert.deepEqual(mapillaryLookups, [], 'no Mapillary lookup either');
  assert.equal(layer.getUIState().street.open, false);
  assert.equal(layer.getUIState().street.loading, false);
  assert.deepEqual(layer.getUIState().street.armed, {
    point: { lat: 38.57986, lon: -121.49372 },
    providerIds: ['google'],
    radiusM: 250,
  });
  // The OPEN button: no point, aimed at the screen centre.
  const opened = await layer.openNearest(undefined, {
    providerIds: ['google'],
    frame: false,
    aim: 'screen-centre',
  });
  assert.equal(opened, true);
  assert.equal(
    fake.lookups.length,
    before + 1,
    'exactly one lookup for the press',
  );
  const request = fake.lookups.at(-1);
  assert.deepEqual(
    request.location,
    { lat: 38.57986, lng: -121.49372 },
    'the armed point, not the screen centre',
  );
  assert.equal(request.radius, 250);
  assert.equal(layer.getUIState().street.armed, null, 'used once');
  layer.armNearest({ lat: 1, lon: 2 }, { providerIds: ['google'] });
  layer.closeViewer();
  assert.equal(layer.getUIState().street.armed, null, 'closing clears it');
  layer.armNearest({ lat: 1, lon: 2 }, { providerIds: ['google'] });
  await layer.openNearest(
    { lat: 38.58, lon: -121.49 },
    { providerIds: ['google'], frame: false },
  );
  assert.deepEqual(
    fake.lookups.at(-1).location,
    { lat: 38.58, lng: -121.49 },
    'an explicit point wins',
  );
  assert.equal(layer.getUIState().street.armed, null);
  // Only the OPEN press consumes the armed point: "street view here" after a
  // pan is a new request at the view centre, and it drops the armed one.
  layer.closeViewer();
  layer.armNearest(
    { lat: 10, lon: 20 },
    { providerIds: ['google'], radiusM: 250 },
  );
  await layer.openNearest(null, { providerIds: ['google'], frame: false });
  const centre = fake.lookups.at(-1);
  assert.notDeepEqual(
    centre.location,
    { lat: 10, lng: 20 },
    'the view centre, not the armed point',
  );
  assert.equal(centre.radius, 50, 'and the default radius');
  assert.equal(layer.getUIState().street.armed, null, 'dropped');
  // Opening any image, or switching the layer off, clears it too.
  layer.armNearest({ lat: 10, lon: 20 }, { providerIds: ['google'] });
  await layer.openImage('google', 'pano-a');
  assert.equal(layer.getUIState().street.armed, null, 'cleared by an open');
  layer.armNearest({ lat: 10, lon: 20 }, { providerIds: ['google'] });
  layer.disable();
  assert.equal(layer.getUIState().street.armed, null, 'cleared by disable');
});

test('a caller’s signal: an aborted one asks nothing, and a provider that ignores the abort still opens nothing', async (t) => {
  const { layer, fake } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  await settle();
  const before = fake.lookups.length;
  const done = new AbortController();
  done.abort();
  assert.equal(
    await layer.openNearest(
      { lat: 38.58, lon: -121.49 },
      { providerIds: ['google'], frame: false, signal: done.signal },
    ),
    false,
  );
  assert.equal(
    fake.lookups.length,
    before,
    'an already-aborted signal asks nothing',
  );
});

test('a provider that ignores the abort and answers late still opens nothing', async (t) => {
  let seen = null;
  let release = null;
  const slow = fakeProvider({
    nearestImage: async (_point, { signal } = {}) => {
      seen = signal;
      await new Promise((resolve) => {
        release = resolve;
      });
      return 'late-image';
    },
  });
  const { layer: ignoring } = await enabledLayer(t, [slow]);
  const { fakeHost } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  ignoring.attachViewerHost(fakeHost());
  const controller = new AbortController();
  const pending = ignoring.openNearest(
    { lat: 1, lon: 2 },
    { frame: false, signal: controller.signal },
  );
  await settle();
  controller.abort();
  assert.equal(seen?.aborted, true, 'the provider sees the abort');
  release();
  assert.equal(await pending, false);
  const street = ignoring.getUIState().street;
  assert.equal(street.open, false, 'the late answer opened nothing');
  assert.equal(street.loading, false, 'no stuck spinner');
  assert.equal(street.error, null);
});

test('providerStatus reports a keyless source on any map', async (t) => {
  const keyless = await withStreetView(t, {
    mapStack: 'osm',
    mapillaryKeyless: true,
  });
  await settle();
  const mapillary = keyless.layer.providerStatus('mapillary');
  assert.equal(mapillary.configured, false);
  assert.equal(mapillary.keyRequired, true);
  assert.equal(mapillary.keyRejected, false);
});

test('providerStatus reports the key state as unknown until the status call answers', async (t) => {
  // A freshly loaded sl= link meets its source in this state: unknown is not
  // "needs its key", or the link would fail on a cold load.
  const pending = fakeProvider();
  pending.requiresKeyId = 'mapillary';
  const create = pending.create;
  pending.create = (context) => ({
    ...create(context),
    status: () => new Promise(() => {}),
  });
  const { layer } = await enabledLayer(t, [pending]);
  const status = layer.providerStatus(pending.id);
  assert.equal(status.configured, null);
  assert.equal(status.keyRequired, false);
});

test('providerStatus reports a refused key on any map', async (t) => {
  const refused = await withStreetView(t, { mapStack: 'osm' });
  refused.loader.refuseKey();
  await settle();
  const google = refused.layer.providerStatus('google');
  assert.equal(
    google.keyRequired,
    true,
    'a refused key gates like a missing one',
  );
  assert.equal(google.keyRejected, true);
  assert.equal(google.available, false, 'still not on this map');
});

test('an armed lookup dies with its source: switched off, or its map gone', async (t) => {
  const { layer, stack } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  await settle();
  layer.armNearest(
    { lat: 1, lon: 2 },
    { providerIds: ['google'], radiusM: 250 },
  );
  layer.setProviderEnabled('google', false);
  assert.equal(
    layer.getUIState().street.armed,
    null,
    'switching the source off clears it',
  );
  layer.setProviderEnabled('google', true);
  layer.armNearest(
    { lat: 1, lon: 2 },
    { providerIds: ['google'], radiusM: 250 },
  );
  // Lighting Mapillary instead (one source at a time) turns Google off too.
  layer.setProviderEnabled('mapillary', true);
  assert.equal(
    layer.getUIState().street.armed,
    null,
    'another source lit clears it',
  );
  layer.setProviderEnabled('google', true);
  layer.armNearest(
    { lat: 1, lon: 2 },
    { providerIds: ['google'], radiusM: 250 },
  );
  // A map-stack notify that keeps Google 3D (a silent re-settle) keeps it.
  stack.switchTo('photoreal');
  assert.notEqual(
    layer.getUIState().street.armed,
    null,
    'a notify on the same map keeps it',
  );
  stack.switchTo('osm');
  assert.equal(
    layer.getUIState().street.armed,
    null,
    'leaving Google 3D clears it',
  );
  // Arming notifies, so a panel can show the state.
  let notified = 0;
  const unsubscribe = layer.subscribe(() => notified++);
  stack.switchTo('photoreal');
  await settle();
  const before = notified;
  layer.armNearest({ lat: 1, lon: 2 }, { providerIds: ['google'] });
  await settle();
  assert.ok(notified > before, 'subscribers hear about the armed lookup');
  unsubscribe();
});

test('a lookup armed with no point opens under the middle of the screen on the press', async (t) => {
  const { createStreetLevelLayer: create } = await import('./index.js');
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point, options) => {
      lookups.push({ ...point, radiusM: options?.radiusM ?? null });
      return null;
    },
  });
  const saved = globalThis.document;
  const drawing = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: () => ({ getContext: () => drawing }),
  });
  const viewer = fakeViewer();
  const centre = Cesium.Cartesian3.fromDegrees(-121.4937, 38.5799, 0);
  Object.assign(viewer.scene, {
    pickPositionSupported: true,
    pickPosition: (at) => (at.x === 500 && at.y === 300 ? centre : undefined),
  });
  viewer.scene.canvas.clientWidth = 1000;
  viewer.scene.canvas.clientHeight = 600;
  // Registered before the layer exists, so a throwing create() still
  // restores the document; destroy() runs first, while the stub is in place.
  let layer = null;
  t.after(() => {
    layer?.destroy();
    globalThis.document = saved;
  });
  layer = create({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  layer.armNearest(null, { providerIds: [provider.id], radiusM: 250 });
  assert.equal(
    layer.getUIState().street.armed.point,
    null,
    'no point stored, not 0,0',
  );
  await layer.openNearest(undefined, { aim: 'screen-centre' });
  assert.equal(lookups.length, 1);
  assert.ok(
    Math.abs(lookups[0].lat - 38.5799) < 1e-9,
    'the screen centre, not Null Island',
  );
  assert.ok(Math.abs(lookups[0].lon - -121.4937) < 1e-9);
  assert.equal(lookups[0].radiusM, 250, 'with the armed radius');
});

test('the action over the real layer: a billed link arms without a lookup, and one press makes exactly one at the point', async (t) => {
  const { layer, fake, viewer } = await withStreetView(t);
  // The runner wires pointer tracking to the clock and camera.
  viewer.clock ??= { onTick: { addEventListener: () => () => {} } };
  viewer.camera.moveEnd ??= { addEventListener() {} };
  const dataManager = {
    layers: new Map([['street-level', { module: layer }]]),
    isEnabled: () => true,
    getLayerParams: () => layer.getParams(),
    setLayerParams: (_id, params) => {
      layer.setParams(params);
      return true;
    },
    getAll: () => [{ id: 'street-level', name: 'Street Level', enabled: true }],
  };
  const styleManager = {
    mapStackController: { getActiveId: () => 'photoreal' },
    setMapStack: async () => ({ ok: true, activeStack: 'photoreal' }),
  };
  const runner = createGevActionRunner({ viewer, styleManager, dataManager });
  const before = fake.lookups.length;
  const armed = await runner('show_street_level', {
    latitude: 38.57986,
    longitude: -121.49372,
    provider: 'google',
    fly: false,
    autoOpen: false,
  });
  assert.equal(armed.ok, true, armed.error);
  assert.equal(armed.armed, true);
  assert.equal(armed.providerName, 'Google Street View');
  await settle();
  assert.equal(fake.lookups.length, before, 'arming made no Google request');
  assert.deepEqual(
    layer
      .getUIState()
      .providers.filter((p) => p.on)
      .map((p) => p.id),
    ['google'],
  );
  assert.equal(layer.getUIState().street.open, false);
  // The OPEN button.
  assert.equal(
    await layer.openNearest(undefined, {
      providerIds: ['google'],
      frame: false,
      aim: 'screen-centre',
    }),
    true,
  );
  assert.equal(fake.lookups.length, before + 1, 'one request for the press');
  assert.deepEqual(fake.lookups.at(-1).location, {
    lat: 38.57986,
    lng: -121.49372,
  });
  assert.equal(fake.lookups.at(-1).radius, 250);
  assert.equal(layer.getUIState().street.imageId, 'pano-a');
  // The same call without the gate opens at once, with one request.
  layer.closeViewer();
  const opened = await runner('show_street_level', {
    latitude: 38.57986,
    longitude: -121.49372,
    provider: 'google',
    fly: false,
  });
  assert.equal(opened.ok, true, opened.error);
  assert.equal(opened.imageId, 'pano-a');
  assert.equal(fake.lookups.length, before + 2);
});

test('openNearest keeps honouring the caller after the lookup: an abort while the viewer loads opens nothing', async (t) => {
  let releaseMount = null;
  const provider = fakeProvider({ nearestImage: async () => 'img-1' });
  const create = provider.create;
  provider.create = (context) => {
    const instance = create(context);
    const mount = instance.viewer.mount;
    instance.viewer.mount = async (...args) => {
      await new Promise((resolve) => {
        releaseMount = resolve;
      });
      return mount(...args);
    };
    return instance;
  };
  const { layer } = await enabledLayer(t, [provider]);
  const { fakeHost } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  layer.attachViewerHost(fakeHost());
  const controller = new AbortController();
  const pending = layer.openNearest(
    { lat: 1, lon: 2 },
    { frame: false, signal: controller.signal },
  );
  for (let i = 0; i < 20 && !releaseMount; i++) await settle();
  assert.ok(releaseMount, 'the lookup answered and the viewer is mounting');
  controller.abort();
  releaseMount();
  assert.equal(await pending, false);
  assert.deepEqual(provider.calls.open, [], 'the photo was never opened');
  assert.equal(layer.getUIState().street.open, false);
  assert.equal(layer.getUIState().street.loading, false);
});

for (const rejectsOnAbort of [true, false]) {
  test(`cancelling a lookup over an open photo clears its spinner (provider rejects: ${rejectsOnAbort})`, async (t) => {
    const answer = deferred();
    const provider = fakeProvider({
      nearestImage: (_point, { signal }) => {
        if (rejectsOnAbort)
          signal.addEventListener('abort', () => answer.reject(signal.reason), {
            once: true,
          });
        return answer.promise;
      },
    });
    const { layer } = await enabledLayer(t, [provider]);
    const { fakeHost } =
      await import('../../testSupport/googleStreetViewFakes.mjs');
    layer.attachViewerHost(fakeHost());
    assert.equal(
      await layer.openImage('mapillary', 'existing', { frame: false }),
      true,
    );
    const controller = new AbortController();
    const pending = layer.openNearest(
      { lat: 1, lon: 2 },
      { frame: false, signal: controller.signal },
    );
    assert.equal(layer.getUIState().street.loading, true);
    controller.abort();
    if (!rejectsOnAbort) answer.resolve('late-image');
    assert.equal(await pending, false);
    const street = layer.getUIState().street;
    assert.equal(
      street.loading,
      false,
      'the cancelled lookup owns and clears the spinner',
    );
    assert.equal(street.open, true, 'the existing photo remains open');
    assert.equal(street.error, null);
    assert.deepEqual(
      provider.calls.open,
      ['existing'],
      'no replacement photo opens',
    );
  });
}

for (const rejectsOnAbort of [true, false]) {
  test(`retired lookups release the caller listener (provider rejects: ${rejectsOnAbort})`, async (t) => {
    let answer;
    const provider = fakeProvider({
      nearestImage: (_point, { signal }) => {
        answer = deferred();
        if (rejectsOnAbort)
          signal.addEventListener('abort', () => answer.reject(signal.reason), {
            once: true,
          });
        return answer.promise;
      },
    });
    const { layer } = await enabledLayer(t, [provider]);
    const lifetime = new AbortController();
    for (let i = 0; i < 3; i++) {
      const pending = layer.openNearest(
        { lat: 1, lon: 2 },
        { frame: false, signal: lifetime.signal },
      );
      assert.equal(getEventListeners(lifetime.signal, 'abort').length, 1);
      layer.closeViewer();
      if (!rejectsOnAbort) answer.resolve('late-image');
      assert.equal(await pending, false);
      assert.equal(
        getEventListeners(lifetime.signal, 'abort').length,
        0,
        'closing the lookup releases its listener on the application lifetime',
      );
    }
    assert.equal(lifetime.signal.aborted, false);
  });
}

test('an aborted older lookup leaves its replacement’s spinner alone', async (t) => {
  const answers = [];
  const provider = fakeProvider({
    nearestImage: (_point, { signal } = {}) =>
      new Promise((resolve, reject) => {
        answers.push(resolve);
        signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      }),
  });
  const { layer } = await enabledLayer(t, [provider]);
  const { fakeHost } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  layer.attachViewerHost(fakeHost());
  const older = new AbortController();
  const first = layer.openNearest(
    { lat: 1, lon: 2 },
    { frame: false, signal: older.signal },
  );
  await settle();
  // A newer request replaces it, and its caller withdraws the old one too.
  const second = layer.openNearest({ lat: 3, lon: 4 }, { frame: false });
  older.abort();
  assert.equal(await first, false);
  assert.equal(
    layer.getUIState().street.loading,
    true,
    'the newer lookup is still loading',
  );
  answers.at(-1)(null);
  assert.equal(await second, false);
  assert.equal(layer.getUIState().street.loading, false);
  assert.match(
    layer.getUIState().street.error,
    /No street-level imagery/,
    'the newer lookup reports its own result',
  );
});

test('show_street_level opens a KartaView photo, and a plain link opens it at once since it is not billed', async (t) => {
  const mapillary = fakeProvider();
  let nearest = 'kv-1';
  const kartaview = fakeProvider({
    id: 'kartaview',
    pickPrefix: 'kv:',
    nearestImage: async () => nearest,
  });
  kartaview.name = 'KartaView';
  kartaview.label = 'KARTAVIEW';
  kartaview.defaultOn = false;
  // As the real provider: 360° / flat and SINCE (the setFilter log stays in
  // the fake's closure).
  kartaview.filters = Object.freeze(['pano', 'since']);
  const { layer, viewer } = await enabledLayer(t, [mapillary, kartaview]);
  const { fakeHost } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  layer.attachViewerHost(fakeHost());
  viewer.clock ??= { onTick: { addEventListener: () => () => {} } };
  viewer.camera.moveEnd ??= { addEventListener() {} };
  const dataManager = {
    layers: new Map([['street-level', { module: layer }]]),
    isEnabled: () => true,
    getLayerParams: () => layer.getParams(),
    setLayerParams: (_id, params) => {
      layer.setParams(params);
      return true;
    },
    getAll: () => [{ id: 'street-level', name: 'Street Level', enabled: true }],
  };
  const styleManager = {
    mapStackController: { getActiveId: () => 'osm' },
    setMapStack: async () => ({ ok: false, error: 'no map switch expected' }),
  };
  const runner = createGevActionRunner({ viewer, styleManager, dataManager });
  // The way a plain sl=kartaview link calls it: autoOpen false.
  const result = await runner('show_street_level', {
    latitude: 52.52,
    longitude: 13.405,
    provider: 'kartaview',
    fly: false,
    autoOpen: false,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.armed, undefined, 'not armed: KartaView bills nothing');
  assert.equal(result.provider, 'kartaview');
  assert.equal(result.providerName, 'KartaView');
  assert.deepEqual(
    layer
      .getUIState()
      .providers.filter((p) => p.on)
      .map((p) => p.id),
    ['kartaview'],
  );
  assert.deepEqual(kartaview.calls.open, ['kv-1']);
  assert.equal(layer.providerStatus('kartaview').billed, false);
  assert.equal(layer.requiredMapStack('kartaview'), null);

  // With 360° only on, an empty search names the filter, not just "no imagery".
  layer.closeViewer?.();
  layer.setParams({ pano: 'pano' });
  nearest = null;
  const empty = await runner('show_street_level', {
    latitude: 52.52,
    longitude: 13.405,
    provider: 'kartaview',
    fly: false,
  });
  assert.deepEqual([empty.ok, empty.stage], [false, 'imagery']);
  assert.equal(empty.filter?.pano, 'pano');
  assert.match(empty.error, /with the 360° filter on$/);
  layer.setParams({ pano: 'all' });
  const plain = await runner('show_street_level', {
    latitude: 52.52,
    longitude: 13.405,
    provider: 'kartaview',
    fly: false,
  });
  assert.equal(plain.ok, false);
  assert.equal(plain.filter, undefined, 'no filter, no hint');
  assert.doesNotMatch(plain.error, /filter/);
});

test('show_street_level switches from KartaView to Panoramax and opens its photo at once, unbilled', async (t) => {
  const mapillary = fakeProvider();
  const kartaview = fakeProvider({ id: 'kartaview', pickPrefix: 'kv:' });
  kartaview.name = 'KartaView';
  kartaview.defaultOn = false;
  const panoramax = fakeProvider({
    id: 'panoramax',
    pickPrefix: 'px:',
    nearestImage: async () => 'px-1',
  });
  panoramax.name = 'Panoramax';
  panoramax.label = 'PANORAMAX';
  panoramax.defaultOn = false;
  const { layer, viewer } = await enabledLayer(t, [
    mapillary,
    kartaview,
    panoramax,
  ]);
  const { fakeHost } =
    await import('../../testSupport/googleStreetViewFakes.mjs');
  layer.attachViewerHost(fakeHost());
  viewer.clock ??= { onTick: { addEventListener: () => () => {} } };
  viewer.camera.moveEnd ??= { addEventListener() {} };
  layer.setParams({ mapillary: false, kartaview: true, panoramax: false });
  const dataManager = {
    layers: new Map([['street-level', { module: layer }]]),
    isEnabled: () => true,
    getLayerParams: () => layer.getParams(),
    setLayerParams: (_id, params) => {
      layer.setParams(params);
      return true;
    },
    getAll: () => [{ id: 'street-level', name: 'Street Level', enabled: true }],
  };
  const styleManager = {
    mapStackController: { getActiveId: () => 'osm' },
    setMapStack: async () => ({ ok: false, error: 'no map switch expected' }),
  };
  const runner = createGevActionRunner({ viewer, styleManager, dataManager });
  // The way a plain sl=panoramax link calls it: autoOpen false.
  const result = await runner('show_street_level', {
    latitude: 48.8874,
    longitude: 2.3495,
    provider: 'panoramax',
    fly: false,
    autoOpen: false,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.armed, undefined, 'not armed: Panoramax bills nothing');
  assert.equal(result.providerName, 'Panoramax');
  assert.deepEqual(
    layer
      .getUIState()
      .providers.filter((p) => p.on)
      .map((p) => p.id),
    ['panoramax'],
    'KartaView switched off',
  );
  assert.deepEqual(panoramax.calls.open, ['px-1']);
  assert.deepEqual(kartaview.calls.open, [], 'nothing asked of KartaView');
  assert.equal(layer.providerStatus('panoramax').billed, false);
  assert.equal(layer.requiredMapStack('panoramax'), null);
});

test('the panel says why a lit Street View draws nothing off Google 3D', async (t) => {
  const { presentStreetLevel } =
    await import('../../ui/streetLevelPresentation.js');
  const { layer, stack } = await withStreetView(t);
  layer.setProviderEnabled('google', true);
  stack.switchTo('esri-imagery');
  const view = presentStreetLevel(layer.getUIState());
  assert.match(view.meta, /Google Street View needs the Google 3D map/);
});

test('OPEN aimed at the sky after a link armed opens nothing: never the far link point', async (t) => {
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point) => {
      lookups.push(point);
      return null;
    },
  });
  const { layer } = await enabledLayer(t, [provider], {
    setup: (viewer) => {
      // Every pick misses the ground: the screen centre is sky.
      Object.assign(viewer.scene, {
        pickPositionSupported: true,
        pickPosition: () => undefined,
      });
      viewer.globe = { pick: () => undefined };
      viewer.scene.canvas.clientWidth = 1000;
      viewer.scene.canvas.clientHeight = 600;
    },
  });
  layer.armNearest({ lat: 48.8584, lon: 2.2945 }, { radiusM: 250 });
  assert.equal(
    await layer.openNearest(undefined, { aim: 'screen-centre' }),
    false,
  );
  assert.deepEqual(lookups, [], 'no paid Paris lookup from another city’s sky');
  const street = layer.getUIState().street;
  assert.equal(street.nearestOutcome, 'sky');
  assert.match(street.error, /Aim the middle of the view/);
});

test('a request of its own (armed: false) neither uses nor drops the link’s armed point', async (t) => {
  const lookups = [];
  const provider = fakeProvider({
    nearestImage: async (point, options) => {
      lookups.push({ point, radiusM: options?.radiusM ?? null });
      return null;
    },
  });
  const centre = Cesium.Cartesian3.fromDegrees(-121.4937, 38.5799, 0);
  const { layer } = await enabledLayer(t, [provider], {
    setup: (viewer) => {
      Object.assign(viewer.scene, {
        pickPositionSupported: true,
        pickPosition: (at) =>
          at.x === 500 && at.y === 300 ? centre : undefined,
      });
      viewer.scene.canvas.clientWidth = 1000;
      viewer.scene.canvas.clientHeight = 600;
    },
  });
  // About 120 m away: an OPEN press would take the link's spot.
  layer.armNearest({ lat: 38.5808, lon: -121.494 }, { radiusM: 250 });
  await layer.openNearest(undefined, { aim: 'screen-centre', armed: false });
  const asked = lookups.at(-1);
  assert.ok(Math.abs(asked.point.lat - 38.5799) < 1e-9, 'the screen centre');
  assert.equal(asked.radiusM, null, 'its own radius');
  assert.equal(layer.getUIState().street.nearestOutcome, 'empty');
  assert.deepEqual(
    layer.getUIState().street.armed?.point,
    { lat: 38.5808, lon: -121.494 },
    'still armed for the OPEN press',
  );
});

test('a failing source is not reported as missing imagery', async (t) => {
  const provider = fakeProvider({
    nearestImage: async () => {
      throw new Error('Mapillary graph HTTP 500');
    },
  });
  const { layer } = await enabledLayer(t, [provider]);
  assert.equal(await layer.openNearest({ lat: 1, lon: 2 }), false);
  const street = layer.getUIState().street;
  assert.equal(street.nearestOutcome, null);
  assert.equal(street.error, 'Mapillary graph HTTP 500');
});

/** Mapillary (keyless unless `mapillary` says otherwise) plus KartaView. */
function keylessLayer(t, mapillary = { hasToken: () => false }) {
  const layer = createStreetLevelLayer({
    providers: [
      createMapillaryProvider({
        source: fakeMapillarySource(mapillary),
        photoViewer: fakePhotoViewer(),
      }),
      createKartaViewProvider(),
    ],
  });
  t.after(() => layer.destroy());
  return layer;
}
const litProviders = (layer) =>
  layer
    .getUIState()
    .providers.filter((provider) => provider.on)
    .map((provider) => provider.id);

test('without a Mapillary key the first keyless source is lit instead', (t) => {
  assert.deepEqual(litProviders(keylessLayer(t)), ['kartaview']);
  assert.deepEqual(litProviders(keylessLayer(t, {})), ['mapillary']);
  // A token-adding Graph proxy counts as a key.
  const proxied = keylessLayer(t, {
    hasToken: () => false,
    graphEndpoint: '/api/mapillary/graph',
  });
  assert.deepEqual(litProviders(proxied), ['mapillary']);
});

test('restoring the default "Mapillary on" without its key keeps a keyless source', (t) => {
  const layer = keylessLayer(t);
  layer.setParams({ mapillary: true, providerSwitches: '' });
  assert.deepEqual(litProviders(layer), ['kartaview']);
  // A link that switches KartaView off keeps its word.
  layer.setParams({ mapillary: true, providerSwitches: 'kartaview-0' });
  assert.deepEqual(litProviders(layer), ['mapillary']);
});

test('filter-only updates keep the lit source, even a chosen keyless Mapillary', (t) => {
  const layer = keylessLayer(t);
  layer.setParams({ pano: 'pano' });
  assert.deepEqual(litProviders(layer), ['kartaview']);
  // What the MAPILLARY chip sends, and what stored state restores.
  layer.setParams({ mapillary: true, providerSwitches: 'kartaview-0' });
  for (const params of [{ pano: 'pano' }, { sinceDays: 365 }, {}]) {
    layer.setParams(params);
    assert.deepEqual(
      litProviders(layer),
      ['mapillary'],
      JSON.stringify(params),
    );
  }
});

test('a replacing lookup keeps the viewer open while it looks, so EXPAND stays with the new photo', async (t) => {
  const answers = ['img-1', 'img-2'];
  const provider = posingProvider({
    nearestImage: async () => answers.shift(),
  });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  assert.equal(await layer.openNearest({ lat: 1, lon: 2 }), true);
  const seen = [];
  const unsubscribe = layer.subscribe(() =>
    seen.push(layer.getUIState().street.open),
  );
  t.after(unsubscribe);
  assert.equal(
    await layer.openNearest({ lat: 3, lon: 4 }, { replace: true }),
    true,
  );
  assert.ok(seen.length > 0);
  assert.ok(!seen.includes(false), 'never published closed on the way');
  assert.deepEqual(provider.calls.open, ['img-1', 'img-2']);
});

test('a replacing lookup that finds nothing closes the old photo and keeps its own message', async (t) => {
  const answers = ['img-1', null];
  const provider = posingProvider({
    nearestImage: async () => answers.shift(),
  });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  await layer.openNearest({ lat: 1, lon: 2 });
  assert.equal(
    await layer.openNearest({ lat: 3, lon: 4 }, { replace: true }),
    false,
  );
  const street = layer.getUIState().street;
  assert.equal(street.open, false, 'no photo of another place');
  assert.equal(street.nearestOutcome, 'empty');
  assert.match(street.error, /No street-level imagery within 50 m/);
});

test('a found photo the viewer cannot load keeps its error on the open viewer', async (t) => {
  const provider = posingProvider({ nearestImage: async () => 'img-1' });
  const create = provider.create;
  provider.create = (context) => {
    const instance = create(context);
    instance.viewer.open = async () => {
      throw new Error('Image could not be opened');
    };
    return instance;
  };
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  assert.equal(
    await layer.openNearest({ lat: 1, lon: 2 }, { replace: true }),
    false,
  );
  const street = layer.getUIState().street;
  assert.equal(street.open, true);
  assert.equal(street.error, 'Image could not be opened');
});

test('proceed() is asked after the lookup: false loads nothing and clears the spinner', async (t) => {
  const provider = posingProvider({ nearestImage: async () => 'img-1' });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  let asked = 0;
  const opened = await layer.openNearest(
    { lat: 1, lon: 2 },
    { proceed: () => (asked++, false) },
  );
  assert.equal(opened, false);
  assert.equal(asked, 1);
  assert.deepEqual(provider.calls.open, [], 'the viewer never loads it');
  assert.equal(layer.getUIState().street.loading, false);
  assert.equal(
    await layer.openNearest({ lat: 1, lon: 2 }, { proceed: () => true }),
    true,
  );
});

test('subscribePhotoViewer hands on the photo viewer a provider presents, the later mount’s while two overlap', async (t) => {
  const presenting = (id, pickPrefix) => {
    const provider = fakeProvider({ id, pickPrefix });
    const create = provider.create;
    const listeners = new Set();
    provider.present = (view) => {
      for (const listener of [...listeners]) listener(view);
    };
    provider.create = (context) => {
      const instance = create(context);
      instance.viewer.subscribeView = (listener) => {
        listeners.add(listener);
        listener(null);
        return () => listeners.delete(listener);
      };
      return instance;
    };
    return provider;
  };
  const a = presenting('mapillary', 'mly:');
  const b = presenting('other', 'oth:');
  const { layer } = await enabledLayer(t, [a, b]);
  const shown = [];
  const unsubscribe = layer.subscribePhotoViewer((view) => shown.push(view));
  assert.deepEqual(shown, [null], 'the current one first');
  const supersede = () => {};
  const viewA = { host: 'a', mountKey: 1, actions: { supersede } };
  const viewB = { host: 'b', mountKey: 2, actions: { supersede } };
  a.present(viewA);
  b.present(viewB);
  a.present(null);
  b.present(null);
  assert.deepEqual(shown, [null, viewA, viewB, null]);
  unsubscribe();
  a.present(viewA);
  assert.equal(shown.length, 4, 'unsubscribed');
});

test('another pick withdraws a Mapillary line click’s lookup before it opens', async (t) => {
  const answer = deferred();
  const source = fakeMapillarySource({ nearestImages: () => answer.promise });
  const photoViewer = posingViewer();
  const def = createMapillaryProvider({ source, photoViewer });
  let instance = null;
  const { layer } = await startLayer(t, {
    source,
    photoViewer,
    providers: [
      {
        ...def,
        create(context) {
          instance = def.create(context);
          return instance;
        },
      },
    ],
  });
  layer.attachViewerHost({});
  const point = { lon: -121.49, lat: 38.58 };
  assert.equal(
    instance.handlePick('mly:seq:S', { groundPoint: () => point }),
    true,
  );
  assert.equal(layer.getUIState().street.loading, true, 'looking it up');
  assert.equal(layer.withdrawPhoto(), true);
  answer.resolve([
    {
      id: 'S1',
      sequence: 'S',
      is_pano: false,
      captured_at: 10,
      geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
    },
  ]);
  await settle();
  await settle();
  assert.deepEqual(photoViewer.calls.open, [], 'nothing opens later');
  const { street } = layer.getUIState();
  assert.deepEqual([street.open, street.loading], [false, false]);
});

test('a card holds its lookup through stale steps and reselecting the displayed photo cancels it without another load', async (t) => {
  const answer = deferred();
  const provider = posingProvider({ nearestImage: () => answer.promise });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  await layer.openPhoto('mapillary:A');
  const lookup = layer.openPhoto('near:mapillary:48.000000,2.000000:S');
  assert.equal(
    await provider.context().actions.openImage('step', { request: false }),
    false,
  );
  assert.equal(await layer.openPhoto('mapillary:A'), true);
  answer.resolve('B');
  assert.equal(await lookup, null);
  assert.deepEqual(provider.calls.open, ['A']);
  assert.equal(layer.getUIState().acceptedPhoto.cardPhotoId, 'mapillary:A');
});

test('a line acceptance identifies the row which owns it', async (t) => {
  const provider = posingProvider({ nearestImage: async () => 'B' });
  const { layer } = await enabledLayer(t, [provider]);
  layer.attachViewerHost({});
  const near = 'near:mapillary:48.000000,2.000000:S';
  assert.equal(await layer.openPhoto(near), true);
  const accepted = layer.getUIState().acceptedPhoto;
  assert.equal(accepted.id, 'mapillary:B');
  assert.equal(accepted.cardPhotoId, near);
  assert.ok(accepted.requestId > 0);
});

test('a remembered photo cannot open on a disabled provider, and a cancelled card load has no error', async (t) => {
  const pending = deferred();
  const first = posingProvider({ nearestImage: () => pending.promise });
  const second = fakeProvider({ id: 'other', pickPrefix: 'oth:' });
  const { layer } = await enabledLayer(t, [first, second]);
  layer.attachViewerHost({});
  await layer.openPhoto('mapillary:A');
  const loading = layer.openPhoto('near:mapillary:48.000000,2.000000:S');
  layer.setProviderEnabled('other', true);
  pending.resolve('B');
  assert.equal(await loading, null);
  assert.equal(await layer.openPhoto('mapillary:A'), false);
  assert.deepEqual(first.calls.open, ['A']);
  assert.equal(layer.getUIState().street.error, null);
});

test('a plain view read keeps remembered photos while city dots show; the coverage read lists the cities', async (t) => {
  const { layer } = await enabledLayer(t);
  const city = { id: 'sl:city:Q90', name: 'Paris', lat: 48.85, lon: 2.35 };
  const photo = { id: 'mapillary:1', lat: 48.85, lon: 2.35 };
  layer.getCities = () => [city];
  layer.getAnalystRecords = () => [photo];
  layer.getRecordsNear = () => [photo];
  assert.deepEqual(layer.getViewRecords(10), [photo]);
  assert.deepEqual(
    layer.getViewRecords(10, {
      center: { lat: 48.85, lon: 2.35 },
      rect: { west: 2, east: 3, south: 48, north: 49 },
    }),
    [city],
  );
});

test('a filter change drops a city whose only imagery the new filter hides', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('/cities.json')
      ? Response.json({ meta: {}, rows: CITY_ROWS })
      : new Response(null, { status: 404 }),
  );
  const kartaview = fakeProvider({ id: 'kartaview', pickPrefix: 'kv:' });
  const create = kartaview.create;
  kartaview.create = (providerContext) => ({
    ...create(providerContext),
    // Lyon has only flat photos; Paris has panoramas too.
    hasImageryNear: async (city) =>
      city.name === 'Paris' ||
      (city.name === 'Lyon' && providerContext.getFilter().pano !== 'pano'),
  });
  // From orbit no coverage line draws: the city dots stand in.
  Object.assign(kartaview.stats, { tooHigh: true, count: 0, loading: false });
  const { layer } = await enabledLayer(t, [kartaview], {
    setup: (viewer) => {
      viewer.camera.positionCartographic = {
        longitude: 0,
        latitude: 0,
        height: 9_000_000,
      };
    },
  });
  layer.setParams({ kartaview: true });
  const names = () => (layer.getCities() ?? []).map((city) => city.name).sort();
  await until(() => names().length >= 2);
  assert.deepEqual(names(), ['Lyon', 'Paris']);
  layer.setParams({ pano: 'pano' });
  await until(() => names().length === 1);
  assert.deepEqual(names(), ['Paris']);
});

/** The real Mapillary source over a fetch that no test lets answer. */
const realMapillarySource = (options = {}) =>
  createMapillarySource({
    fetchImpl: async () => new Response('{}'),
    ...options,
  });

function layerOver(t, source) {
  const layer = createStreetLevelLayer({
    providers: [
      createMapillaryProvider({ source, photoViewer: fakePhotoViewer() }),
      createKartaViewProvider(),
    ],
  });
  t.after(() => layer.destroy());
  return layer;
}

test('a server without a Mapillary token starts Street Level on the first keyless source', (t) => {
  // Not told, or told "not configured": either way no token is known.
  for (const source of [
    realMapillarySource(),
    realMapillarySource({ configured: false }),
  ])
    assert.deepEqual(litProviders(layerOver(t, source)), ['kartaview']);
  // A restored "Mapillary on" keeps a keyless source too.
  const layer = layerOver(t, realMapillarySource({ configured: false }));
  layer.setParams({ mapillary: true, providerSwitches: '' });
  assert.deepEqual(litProviders(layer), ['kartaview']);
});

test('a server that holds a Mapillary token starts Street Level on Mapillary', (t) => {
  const layer = layerOver(t, realMapillarySource({ configured: true }));
  assert.deepEqual(litProviders(layer), ['mapillary']);
  layer.setParams({ mapillary: true, providerSwitches: '' });
  assert.deepEqual(litProviders(layer), ['mapillary']);
});

test('a Graph proxy the embedder configured counts as a key without a status answer', (t) => {
  const layer = layerOver(
    t,
    realMapillarySource({ graphEndpoint: 'https://graph.example/proxy' }),
  );
  assert.deepEqual(litProviders(layer), ['mapillary']);
});

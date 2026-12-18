import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import '../testSupport/stubMgrs.mjs';
import { installVueDom } from '../testSupport/vueDom.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { ShareLinkManager } from '../sharelink.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { applicationPinia } from '../ui/vueRuntime.js';

const { createApplicationControls } = await import('./controls.js');

let uninstallDom;
before(() => {
  uninstallDom = installVueDom();
});
after(() => uninstallDom());

test('the application controls start and stop with the host weather service', () => {
  let shellServices;
  const weather = {
    getConditions(lat, lon) {
      assert.equal(this, weather);
      return { lat, lon };
    },
  };
  class Controls {
    constructor(_viewer, { services }) {
      shellServices = services;
    }
    hasShareState = true;
    orbitController = { stop() {} };
    hud = { destroy() {} };
    dispose() {}
  }
  const cleanups = [];
  createApplicationControls({
    scene: {
      viewer: bindFakeCesiumCamera({
        isDestroyed: () => false,
        camera: { setView() {} },
      }),
      mapStackController: {},
      operations: {
        surface: { controlServices: {} },
        searchAndFlyTo() {},
        requests: { regional: {}, weather },
      },
    },
    loaderStatus: {},
    Controls,
    catalog: { get: (id) => ({ id }) },
    defer: (cleanup) => cleanups.push(cleanup),
  });
  for (const cleanup of cleanups.reverse()) cleanup();
  assert.deepEqual(shellServices.fetchSpotWeather(48.5, -123.1), {
    lat: 48.5,
    lon: -123.1,
  });
});

test("the host's entity lookup reaches the shell beside its place search", () => {
  let options;
  class Controls {
    constructor(_viewer, given) {
      options = given;
    }
    hasShareState = true;
    orbitController = { stop() {} };
    hud = { destroy() {} };
    dispose() {}
  }
  const entityLookup = async () => [];
  const placeSearch = { geocode: async () => null };
  const cleanups = [];
  createApplicationControls({
    scene: {
      viewer: bindFakeCesiumCamera({
        isDestroyed: () => false,
        camera: { setView() {} },
      }),
      mapStackController: {},
      operations: {
        surface: { controlServices: {} },
        searchAndFlyTo() {},
        requests: { regional: {}, weather: {} },
      },
    },
    loaderStatus: {},
    Controls,
    catalog: { get: (id) => ({ id }) },
    placeSearch,
    entityLookup,
    defer: (cleanup) => cleanups.push(cleanup),
  });
  for (const cleanup of cleanups.reverse()) cleanup();
  assert.equal(options.entityLookup, entityLookup);
  assert.equal(options.placeSearch, placeSearch);
});

/**
 * Start the controls on a page opened at `hash`, its share link a real one,
 * on a scene whose start was or was not in saver mode (`globeSaver`).
 */
function startOnLink(hash, globeSaver) {
  history.replaceState(null, '', `/${hash}`);
  const restored = [];
  let links = null;
  let opened = null;
  class Controls {
    constructor(viewer) {
      links = new ShareLinkManager(viewer, {
        onRestore: (state) => restored.push(state),
        isNavigationCurrent: () => false,
      });
      opened = links.parseInitialHash();
    }
    get shareLinkManager() {
      return links;
    }
    get _initialShareState() {
      return opened;
    }
    hasShareState = true;
    orbitController = { stop() {} };
    hud = { destroy() {} };
    dispose() {
      links.destroy();
    }
  }
  const known = new Set(['photoreal', 'esri-imagery', 'osm']);
  const cleanups = [];
  createApplicationControls({
    scene: {
      viewer: bindFakeCesiumCamera({
        isDestroyed: () => false,
        camera: { setView() {} },
      }),
      mapStackController: {
        getStack: (id) => (known.has(id) ? { id } : null),
      },
      operations: {
        surface: { controlServices: {} },
        searchAndFlyTo() {},
        requests: { regional: {}, weather: {} },
      },
      globeSaver,
    },
    loaderStatus: {},
    Controls,
    catalog: { get: (id) => ({ id }) },
    defer: (cleanup) => cleanups.push(cleanup),
  });
  return {
    /** The map the delayed start restore hands on; undefined when held. */
    async restoredMap() {
      await links.applyState(opened, { navigationToken: 1 });
      return restored.at(-1).mapStack;
    },
    stop() {
      for (const cleanup of cleanups.reverse()) cleanup();
      history.replaceState(null, '', '/');
    },
  };
}

test('saver mode keeps a start link from loading Google 3D and restores any other map', async () => {
  const deferred = { deferred: true, available: true };
  for (const [hash, map] of [
    ['#lat=10&lon=20', undefined],
    ['#lat=10&lon=20&map=photoreal', undefined],
    ['#lat=10&lon=20&map=retired-map', undefined],
    ['#lat=10&lon=20&map=osm', 'osm'],
  ]) {
    const started = startOnLink(hash, deferred);
    try {
      assert.equal(await started.restoredMap(), map, hash);
    } finally {
      started.stop();
    }
  }
  // A start that loaded Google 3D restores the link's map as before.
  const loaded = startOnLink('#lat=10&lon=20&map=photoreal', {
    deferred: false,
    available: true,
  });
  try {
    assert.equal(await loaded.restoredMap(), 'photoreal');
  } finally {
    loaded.stop();
  }
});

test('the Start without Google 3D row comes with the controls where Google 3D has credentials', () => {
  const store = useDisplayStore(applicationPinia());
  const keyed = startOnLink('', { deferred: false, available: true });
  try {
    assert.deepEqual(store.globeSaver, { on: false });
  } finally {
    keyed.stop();
  }
  assert.equal(store.globeSaver, null, 'gone with the controls');
  const keyless = startOnLink('', { deferred: false, available: false });
  try {
    assert.equal(store.globeSaver, null);
  } finally {
    keyless.stop();
  }
});

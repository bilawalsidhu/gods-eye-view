import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import '../testSupport/stubMgrs.mjs';
import { installVueDom } from '../testSupport/vueDom.mjs';
import {
  bindFakeCesiumCamera,
  fakeCameraPort,
} from '../testSupport/fakeCameraPort.mjs';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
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

test('the shell keeps cleared start layers off only while Smart Layers is switched off', (t) => {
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
  const values = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => values.get(key) ?? null, setItem() {} },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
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
    startLayers: ['flights'],
    defer: (cleanup) => cleanups.push(cleanup),
  });
  for (const cleanup of cleanups.reverse()) cleanup();
  assert.deepEqual(options.startLayers, ['flights']);
  assert.equal(options.keepClearedStartLayers(), false);
  values.set('gev:smart-layers:v1', '0');
  assert.equal(options.keepClearedStartLayers(), true);
});

test('a host that leaves Smart Layers out keeps the cleared start layers off', (t) => {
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
  const values = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => values.get(key) ?? null, setItem() {} },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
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
    startLayers: ['flights'],
    smartLayers: false,
    defer: (cleanup) => cleanups.push(cleanup),
  });
  for (const cleanup of cleanups.reverse()) cleanup();
  assert.equal(options.keepClearedStartLayers(), true);
  values.set('gev:smart-layers:v1', '1');
  assert.equal(options.keepClearedStartLayers(), true);
});

test('createApplicationControls scales Milky Way writes by the Anime fade', (t) => {
  const storage = memoryStorage();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
  const renderer = createStubRenderer();
  const boot = renderer.globe.sky.get();
  const { port } = fakeCameraPort();
  const viewer = { isDestroyed: () => false };
  const unbind = bindRenderer(viewer, {
    ...renderer,
    camera: { ...renderer.camera, ...port, setView() {} },
  });
  const cleanups = [];
  class Controls {
    stages = { anime: { uniforms: { intensity: 1 } } };
    hasShareState = false;
    orbitController = { stop() {} };
    hud = { destroy() {} };
    dispose() {}
  }
  const { styleManager } = createApplicationControls({
    scene: {
      viewer,
      renderer,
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
    defer: (cleanup) => cleanups.push(cleanup),
  });
  t.after(() => {
    for (const cleanup of cleanups.reverse()) cleanup();
    unbind();
    renderer.destroy();
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });

  const store = useDisplayStore(applicationPinia());
  store.act('setSkyMilkyWay', 80);
  assert.equal(renderer.globe.sky.get().milkyWay, 0);
  assert.equal(store.sky.milkyWay, 80);

  styleManager.stages.anime.uniforms.intensity = 0.5;
  store.act('setSkyMilkyWay', 60);
  assert.ok(Math.abs(renderer.globe.sky.get().milkyWay - 0.3) < 1e-9);
  assert.equal(store.sky.milkyWay, 60);

  store.act('resetSky');
  assert.ok(
    Math.abs(renderer.globe.sky.get().milkyWay - boot.milkyWay * 0.5) < 1e-9,
  );
  assert.equal(store.sky.milkyWay, Math.round(boot.milkyWay * 100));
});

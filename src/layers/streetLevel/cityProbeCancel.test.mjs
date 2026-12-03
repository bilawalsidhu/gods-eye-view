import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import { createCityMarkers } from './cityMarkers.js';

const ROWS = Array.from({ length: 40 }, (_, i) => [
  `City${i}`,
  -40 + i * 2,
  -100 + i * 5,
  5_000_000 - i * 1000,
  `C${i}`,
  `Q${1000 + i}`,
]);
const cells = indexCities(ROWS);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

async function checkSwitchOff(t, switchOff) {
  const calls = [];
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: { pose: () => ({ height: 9_000_000 }), on: () => () => {} },
    draw: { points: () => ({ show: false, set() {}, dispose() {} }) },
  });
  const probe = (city, { signal }) => {
    let release;
    const promise = new Promise((resolve, reject) => {
      release = resolve;
      signal?.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    });
    calls.push({ city: city.name, signal, release });
    return promise;
  };
  const state = {
    enabled: true,
    viewer: null,
    services: {},
    providers: new Map([
      [
        'k',
        {
          on: true,
          def: { id: 'kartaview' },
          instance: { hasImageryNear: probe },
        },
      ],
    ]),
  };
  const markers = createCityMarkers({
    state,
    loadCityPack: async () => ({ rows: ROWS, cells }),
    flyTo: () => {},
  });
  state.viewer = viewer;
  markers.attach(viewer);
  t.after(() => {
    markers.destroy();
    unbind();
  });
  await flush();
  assert.equal(calls.length, 3, 'three workers probing');
  switchOff(state, markers);
  const atSwitchOff = calls.length;
  for (const call of calls.slice()) call.release(false);
  await flush();
  assert.equal(
    calls.length,
    atSwitchOff,
    `no new provider probe after switch-off (got ${calls.length - atSwitchOff} more)`,
  );
  assert.equal(
    calls[0].signal.aborted,
    true,
    'pending probes are aborted on switch-off',
  );
}

test('switching the layer off stops the keyless city probes', (t) =>
  checkSwitchOff(t, (state, markers) => {
    state.enabled = false;
    markers.detach();
  }));

test('switching a provider off stops its outstanding city probes', (t) =>
  checkSwitchOff(t, (state, markers) => {
    state.providers.get('k').on = false;
    markers.update();
  }));

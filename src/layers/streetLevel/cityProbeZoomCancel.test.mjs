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

test('zooming to street level cancels background city probes', async (t) => {
  const calls = [];
  const viewer = {};
  let height = 9_000_000;
  const unbind = bindRenderer(viewer, {
    camera: { pose: () => ({ height }), on: () => () => {} },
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
        'p',
        {
          on: true,
          def: { id: 'panoramax' },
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
  assert.equal(calls.length, 3);
  height = 500; // street level
  markers.update();
  const atZoom = calls.length;
  for (const call of calls.slice()) call.release(false);
  await flush();
  assert.equal(
    calls[0].signal.aborted,
    true,
    'pending probes aborted on zoom-in',
  );
  assert.equal(
    calls.length,
    atZoom,
    `no new city probe while zoomed in (got ${calls.length - atZoom} more)`,
  );
});

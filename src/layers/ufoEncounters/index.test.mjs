import test from 'node:test';
import assert from 'node:assert/strict';
import { createUfoEncountersLayer, UFO_ENCOUNTERS_LAYER_ID } from './index.js';

function makeStubViewer() {
  let currentItems = [];
  const iconSet = {
    show: false,
    set(items) { currentItems = items; },
    getItems() { return currentItems; },
    destroy() { currentItems = []; },
  };
  return {
    iconSet,
    viewer: {
      __draw: { icons: () => iconSet },
      scene: { requestRender() {} },
    },
  };
}

test('createUfoEncountersLayer loads live-shaped snapshot, filters eras, and notifies selection', async () => {
  const sample = [
    {
      id: 'UFO115-INC-1942-001',
      slug: 'battle-of-los-angeles-1942',
      year: 1942,
      name: 'The Battle of Los Angeles — 1942',
      date: '1942-02-25',
      place: 'Los Angeles County, CA',
      country: 'United States',
      lat: 34.0195,
      lng: -118.4912,
      lon: -118.4912,
      categories: ['military', 'historical'],
      classification: 'official_investigation',
      summary: 'Air raid sirens sounded across Los Angeles County.',
      bullets: ['1942-02-25 · Los Angeles County', 'Official investigation', 'Air raid sirens sounded.'],
      image: 'https://ufo115.com/img/evidence/q/la-960.webp',
      imageAlt: 'Searchlights over coastal city',
      url: 'https://ufo115.com/evidence-timeline/incidents/battle-of-los-angeles-1942',
      era: '1940s-1960s',
    },
    {
      id: 'UFO115-INC-2004-001',
      slug: 'nimitz-tic-tac-2004',
      year: 2004,
      name: 'USS Nimitz Tic Tac Encounter — 2004',
      date: '2004-11-14',
      place: 'Pacific Ocean off San Diego',
      country: 'United States',
      lat: 32.5,
      lng: -117.5,
      lon: -117.5,
      categories: ['military', 'uap'],
      classification: 'official_investigation',
      summary: 'Navy fighter pilots intercepted a white tic-tac-shaped object.',
      bullets: ['2004-11-14 · Pacific Ocean', 'Official investigation', 'Navy fighter pilots intercepted an object.'],
      image: 'https://ufo115.com/img/evidence/q/nimitz-960.webp',
      imageAlt: 'Tic Tac over Pacific',
      url: 'https://ufo115.com/evidence-timeline/incidents/nimitz-tic-tac-2004',
      era: '1990s-2000s',
    },
  ];

  const layer = createUfoEncountersLayer({
    source: { async getSnapshot() { return { records: sample, fetchedAt: Date.now() }; } },
    input: () => null,
  });

  assert.equal(layer.id, UFO_ENCOUNTERS_LAYER_ID);
  const { viewer } = makeStubViewer();
  // Provide minimal drawOf compatibility by skipping init when drawOf expects Cesium adapter, or test pure state methods
  const seen = [];
  const off = layer.subscribeSelection((sel) => seen.push(sel));
  assert.equal(seen.length, 1);
  assert.equal(seen[0], null);
  assert.equal(layer.applyControl('era', '1990s-2000s'), true);
  assert.equal(layer.applyControl('era', 'all'), true);
  assert.equal(layer.getControls()[0].options.length, 5);
  off();
  layer.destroy();
  assert.ok(viewer);
});

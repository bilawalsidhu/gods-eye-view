import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from './model.js';
import { createQueries } from './queries.js';
import { createCards } from './cards.js';

test('FIRMS suppresses ambient fire text labels and cards above 3,000 km while keeping selected fire cards', () => {
  let heightM = 20_000_000;
  const fireA = { lat: 31.2, lon: 10.4, frp: 343, acqDate: '2026-12-01', acqTime: '0800' };
  const fireB = { lat: 32.1, lon: 14.8, frp: 315, acqDate: '2026-12-01', acqTime: '0800' };
  const layerState = {
    _enabled: true,
    _firesByFrp: [fireA, fireB],
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [
      { fire: fireA, position: { x: 1, y: 2, z: 3 } },
      { fire: fireB, position: { x: 4, y: 5, z: 6 } },
    ],
    _labelLodDistance: 20_000_000,
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1280, clientHeight: 720 } },
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const viewport = { cameraHeight: () => heightM };
  const rendering = {
    scenePorts: () => ({
      query: {
        project: () => ({ x: 400, y: 300 }),
        isOccluded: () => false,
      },
    }),
  };
  let published = [];
  const overlayHost = {
    setEntries(_id, entries) {
      published = entries;
    },
  };

  const { methods } = createQueries({
    layerState,
    components: { model, viewport, rendering },
    config: { overlayHost },
  });
  const cards = createCards({
    layerState,
    components: { model, viewport, rendering },
    config: { overlayHost },
  });

  // Above 3,000 km (Globe): ambient fire brackets, text labels, and cards stay quiet.
  const orbitalObjs = methods.getDetectableObjects();
  assert.equal(orbitalObjs.length, 0);
  cards.rebuildAmbientLabels();
  assert.equal(published.length, 0);

  // Selected fire detail card and protected detectable still show at orbital scale.
  layerState._selectedFire = fireA;
  assert.equal(methods.getDetectableObjects().length, 1);
  cards.rebuildAmbientLabels();
  assert.equal(published.length, 1);

  // Descending into hysteresis band (3,000 km > 2,850 km exit) holds orbital quiet.
  layerState._selectedFire = null;
  heightM = 3_000_000;
  assert.equal(methods.getDetectableObjects().length, 0);

  // Below 2,850 km exit threshold (Continental/Regional): ambient fire labels return.
  heightM = 1_500_000;
  const regionalObjs = methods.getDetectableObjects();
  assert.equal(regionalObjs.length, 2);
  assert.equal(regionalObjs[0].skipLabel, false);
  assert.equal(regionalObjs[1].skipLabel, false);
});

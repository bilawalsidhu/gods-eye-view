// src/layers/satellites/nearestPositions.test.mjs — the satellites nearest a
// position: bounded to the nearest few, nearest first, hidden classes,
// dense extras and asked-for exclusions left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewFrameOf } from '../../geo/viewFrame.js';
import { poseAt } from '../../testSupport/cameraPoses.mjs';
import {
  applySpotlight,
  clearSpotlight,
  isSpotlightMatch,
  isSpotlightReconciledMatch,
} from '../../data/spotlight.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { distance } from '../../geo/vector.js';
import { createControls } from './controls.js';

function controlsWith(satellites, { classes, dense = [] } = {}) {
  const state = {
    _points: new Map(),
    _catalog: new Map(),
    _denseIds: dense,
    _params: classes ? { classes } : {},
  };
  for (const sat of satellites) {
    state._points.set(sat.id, {
      pos: fromDegrees(sat.lon, sat.lat, sat.alt),
    });
    state._catalog.set(sat.id, {
      name: `${sat.name} `,
      satelliteClass: sat.cls,
      group: sat.group,
    });
  }
  return createControls({
    state,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {
      rendering: { _pointPosition: (id) => state._points.get(id)?.pos ?? null },
    },
  }).methods;
}

test('a frame spotlight reads the height of the drawn satellite', (t) => {
  t.after(() => clearSpotlight());
  const controls = createControls({
    state: { _catalog: new Map([[1, { name: 'SAT' }]]) },
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {},
  });
  const pos = fromDegrees(20, 25, 550000);
  const layers = ['satellites'];
  const frame = viewFrameOf(poseAt(10, 20, 550000, 0, -30));
  applySpotlight({ layers, region: { frame } });
  assert.ok(Math.abs(controls._spotlightRecord(1, pos).altitudeM - 550000) < 1);
  applySpotlight({ layers, region: { center: { lat: 25, lon: 20 }, radiusKm: 100 } });
  assert.equal('altitudeM' in controls._spotlightRecord(1, pos), false);
});

test('a frame spotlight brackets the satellites whose dots it matches', (t) => {
  t.after(() => clearSpotlight());
  const state = {
    _points: new Map(),
    _catalog: new Map(),
    _denseIds: [],
    _detectionObjects: new Map(),
    _dockedCompanions: new Set(),
    _params: {},
  };
  for (const [id, lat] of [[1, 12], [2, 40], [3, -5]]) {
    state._points.set(id, { pos: fromDegrees(20, lat, 550000) });
    state._catalog.set(id, { name: `SAT ${id}`, satelliteClass: 'imaging' });
  }
  const controls = createControls({
    state,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {
      cockpit: { _cockpitHeld: () => false },
      rendering: {
        _pointsShown: () => true,
        _pointPosition: (id) => state._points.get(id)?.pos ?? null,
      },
    },
  });
  const layers = ['satellites'];
  const frame = viewFrameOf(poseAt(10, 20, 550000, 0, -30));
  applySpotlight({ layers, region: { frame } });
  const marks = controls.methods.getDetectableObjects();
  const matched = marks
    .filter((mark) => isSpotlightReconciledMatch('satellites', mark.sourceId, mark))
    .map((mark) => mark.sourceId);
  const dots = [...state._points.keys()].filter((id) =>
    isSpotlightMatch('satellites', id, controls._spotlightRecord(id)),
  );
  assert.deepEqual(dots, [1, 2]);
  assert.deepEqual(matched, dots);
  applySpotlight({ layers, region: { center: { lat: 12, lon: 20 }, radiusKm: 100 } });
  assert.ok(Number.isNaN(controls.methods.getDetectableObjects()[0].altitudeM));
});

const SATELLITES = [
  { id: 1, name: 'NEAR', lat: 30.5, lon: -97, alt: 500_000, cls: 'imaging' },
  { id: 2, name: 'MID', lat: 33, lon: -97, alt: 500_000, cls: 'stations' },
  { id: 3, name: 'FAR', lat: -40, lon: 80, alt: 500_000, cls: 'imaging' },
  { id: 4, name: 'DEB', lat: 30.1, lon: -97, alt: 500_000, cls: 'debris' },
  { id: 5, name: 'TELECOM', lat: 30.2, lon: -97, alt: 500_000, cls: 'telecom' },
  { id: 6, name: 'SELF', lat: 30, lon: -97, alt: 420_000, cls: 'stations' },
  { id: 7, name: 'EXTRA', lat: 30.3, lon: -97, alt: 500_000, cls: 'imaging', group: 'dense' },
];

const CENTRE = fromDegrees(-97, 30, 420_000);

test('the nearest shown satellites come first, bounded, with their distance', () => {
  const methods = controlsWith(SATELLITES, {
    classes: { stations: true, imaging: true, debris: true, telecom: false },
    dense: [7],
  });
  const nearest = methods.getNearestPositions(CENTRE, 3, {
    excludeIds: [6],
    excludeClasses: ['debris'],
  });
  assert.deepEqual(
    nearest.map((entry) => entry.label),
    ['NEAR', 'MID', 'FAR'],
    'no self, debris, hidden telecom or dense extra',
  );
  for (let i = 1; i < nearest.length; i += 1)
    assert.ok(nearest[i].distanceM >= nearest[i - 1].distanceM);
  const exact = distance(CENTRE, nearest[0].position);
  assert.ok(Math.abs(nearest[0].distanceM - exact) < 1e-6);
  assert.ok(Math.abs(nearest[0].latitude - 30.5) < 1e-6);
  assert.equal(nearest[0].satelliteClass, 'imaging');
  assert.equal(methods.getNearestPositions(CENTRE, 1, { excludeIds: [6] })[0].label, 'DEB');
  assert.deepEqual(methods.getNearestPositions(null, 3), []);
  assert.deepEqual(methods.getNearestPositions(CENTRE, 0), []);
  assert.deepEqual(methods.getNearestPositions(CENTRE, 0.5), []);
  assert.equal(methods.getNearestPositions(CENTRE, 2.5).length, 2);
});

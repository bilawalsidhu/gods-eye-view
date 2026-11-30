// In Cockpit, the AIR band (contacts that keep their aircraft silhouette)
// follows the 3D mode, and leaving Cockpit re-presents every icon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTracking as createFlightTracking } from '../layers/flights/tracking.js';
import { createTracking as createMilitaryTracking } from '../layers/military/tracking.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fromDegrees } from '../geo/ellipsoid.js';

/** A point `km` north of the eye, at the same altitude. */
const north = (km) => fromDegrees(-97.7, 30.2 + (km * 1000) / 110_850, 10_000);

// createTracking destructures these at construction.
const SERVICES = {
  context: {},
  aircraftPresentation: {},
  trails: {},
  geoid: {},
  groundFloor: {},
  focus: {},
  militaryRegistry: {},
  readout: {},
  camera: {},
  picking: {},
};

function harness(createTracking, mode) {
  const viewer = {};
  bindRenderer(viewer, {
    camera: { pose: () => ({ position: north(0), height: 10_000 }) },
  });
  const presented = [];
  const positions = new Map([
    ['c100', north(100)],
    ['c200', north(200)],
    ['c420', north(420)],
  ]);
  const flightState = {
    _viewer: viewer,
    _cockpitContactMode: false,
    _cockpitNearContacts: new Set(),
    _models3dMode: mode,
    _trackedIcao: null,
    _icons: {
      ids: () => [...positions.keys()],
      position: (id) => positions.get(id),
    },
    _trail: null,
    _scratchCockpitPos: {},
    _lastFleetTickMs: 5,
  };
  const parts = {
    icons: {
      _displayMs: () => 0,
      _applyIconPresentation: (id) => presented.push(id),
    },
    rendering: { _setModelsShown() {} },
  };
  const tracking = createTracking({
    flightState,
    services: SERVICES,
    parts,
    layer: {},
    resolveAsset: (u) => u,
  });
  return { tracking, flightState, presented };
}

for (const [name, createTracking] of [
  ['flights', createFlightTracking],
  ['military', createMilitaryTracking],
]) {
  test(`${name}: the Cockpit AIR band follows the 3D mode, and leaving Cockpit restores every icon`, () => {
    for (const [mode, near] of [
      ['proximity', ['c100']],
      ['all', ['c100', 'c200']],
    ]) {
      const { tracking, flightState, presented } = harness(
        createTracking,
        mode,
      );
      tracking._setCockpitContactMode(true);
      assert.deepEqual(
        [...flightState._cockpitNearContacts].sort(),
        near,
        mode,
      );
      presented.length = 0;
      tracking._setCockpitContactMode(false);
      assert.equal(flightState._cockpitNearContacts.size, 0, mode);
      assert.deepEqual(presented.sort(), ['c100', 'c200', 'c420'], mode);
    }
  });
}

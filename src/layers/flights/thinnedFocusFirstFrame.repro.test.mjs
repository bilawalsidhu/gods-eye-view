import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import * as focus from '../../data/focusDeemphasis.js';
import { createFlightState } from './state.js';
import { createIcons } from './icons.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';

function setup() {
  const svc = {
    focus: {
      ...focus,
      advanceSpriteFocus: (meta, frame) =>
        focus.advanceSpriteFocus(meta, {
          ...frame,
          screenPosition: { x: 5, y: 5 },
          cameraDistance: 2000,
        }),
    },
    groundSnap: { createGroundSnap: () => ({ clear() {}, forget() {} }) },
  };
  const flightState = createFlightState({ services: svc });
  flightState._icons = createContactIcons();
  const parts = {
    motion: {
      _displayTimeAt: (ms) => Cesium.JulianDate.fromDate(new Date(ms)),
      _fixEpochMs: (fix) => Cesium.JulianDate.toDate(fix.time).getTime(),
    },
    rendering: { _modelOwnsVisual: () => false },
  };
  const icons = createIcons({ flightState, services: svc, parts });
  return { flightState, icons, set: flightState._icons };
}

test('first frame focus reset', () => {
  const { icons, set } = setup();
  const p = Cesium.Cartesian3.fromDegrees(0, 30, 1000);
  set.put(
    {
      id: 'N',
      pos: { x: p.x, y: p.y, z: p.z },
      motion: { kind: 'hold', courseDeg: 0 },
      course: 0,
      size: [20, 20],
      scale: 1,
      show: true,
      focus: 1,
      meta: { layer: 'flights', id: 'N' },
    },
    { expiresAt: Infinity },
  );
  const target = {
    screenRect: { left: 0, top: 0, right: 10, bottom: 10 },
    cameraDistance: 1000,
  };
  const { attackMs } = focus.DEFAULT_FOCUS_DEEMPHASIS_PARAMS;
  icons._focusIcons(0, 0, target); // first frame: transition starts, factor still 1
  assert.equal(set.focus('N'), 1);
  set.setThinned('N', true);
  icons._focusIcons(0, 16, target);
  icons._focusIcons(0, 32, null); // deselect while hidden
  set.setThinned('N', false);
  icons._focusIcons(0, attackMs * 3, target); // next overlapping selection
  assert.equal(set.focus('N'), 1);
});

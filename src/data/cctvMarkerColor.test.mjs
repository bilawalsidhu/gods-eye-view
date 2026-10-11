import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_CAMERA_COLOR,
  CAMERA_ICON,
  IDLE_CAMERA_COLOR,
  ROAD_AGENCY_ACTIVE_CAMERA_COLOR,
  ROAD_AGENCY_CAMERA_ICON,
  ROAD_AGENCY_IDLE_CAMERA_COLOR,
  ROAD_AGENCY_SOURCE_KINDS,
  cameraIconFor,
  cameraMarkerColor,
  isRoadAgencyCamera,
} from '../layers/cctv/policy.js';
import fs from 'node:fs';

const svg = (icon) => atob(icon.split(',')[1]);

test('road-agency cameras get the traffic-cone orange marker', () => {
  const dot = { sourceKind: 'txdot-its' };
  assert.equal(isRoadAgencyCamera(dot), true);
  assert.equal(isRoadAgencyCamera({ sourceKind: 'Colorado-COtrip' }), true);
  assert.equal(cameraIconFor(dot), ROAD_AGENCY_CAMERA_ICON);
  assert.match(svg(ROAD_AGENCY_CAMERA_ICON), /stroke="#ff6700"/);
  assert.doesNotMatch(svg(ROAD_AGENCY_CAMERA_ICON), /#75e7ff/);
  assert.equal(cameraMarkerColor(dot), ROAD_AGENCY_IDLE_CAMERA_COLOR);
  assert.equal(cameraMarkerColor(dot, true), ROAD_AGENCY_ACTIVE_CAMERA_COLOR);
  // The glyph is already orange: the idle tint must not shift its hue.
  assert.deepEqual(
    [
      ROAD_AGENCY_IDLE_CAMERA_COLOR.red,
      ROAD_AGENCY_IDLE_CAMERA_COLOR.green,
      ROAD_AGENCY_IDLE_CAMERA_COLOR.blue,
    ],
    [1, 1, 1],
  );
});

test('every other camera keeps the default marker', () => {
  for (const camera of [
    { sourceKind: 'municipal-webcam' },
    { sourceKind: 'seed' },
    { sourceKind: 'configured' },
    {},
    null,
  ]) {
    assert.equal(isRoadAgencyCamera(camera), false);
    assert.equal(cameraIconFor(camera), CAMERA_ICON);
    assert.equal(cameraMarkerColor(camera), IDLE_CAMERA_COLOR);
    assert.equal(cameraMarkerColor(camera, true), ACTIVE_CAMERA_COLOR);
  }
  assert.match(svg(CAMERA_ICON), /stroke="#75e7ff"/);
});

test('every source kind the server packs emit is classified on purpose', () => {
  const emitted = new Set(
    [
      ...fs
        .readFileSync(
          new URL('../../server/providers/cctv/sources.js', import.meta.url),
          'utf8',
        )
        .matchAll(/sourceKind: '([a-z0-9-]+)'/g),
    ].map((match) => match[1]),
  );
  assert.ok(emitted.size >= 16);
  // A new pack must be added to one list or the other, not left to chance.
  assert.deepEqual(
    [...emitted].filter((kind) => !ROAD_AGENCY_SOURCE_KINDS.has(kind)),
    ['municipal-webcam'],
  );
  for (const kind of ROAD_AGENCY_SOURCE_KINDS)
    assert.ok(emitted.has(kind), `${kind} is no longer emitted`);
});

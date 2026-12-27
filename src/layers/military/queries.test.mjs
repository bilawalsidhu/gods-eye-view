import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createQueries } from './queries.js';
import { createMotion } from './motion.js';
import { createRendering } from './rendering.js';
import { createIcons } from './icons.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { createModelRecord } from '../../data/modelRecord.js';
import { assertOneShape } from '../../testSupport/detectionShape.mjs';
import { assertLightReaders } from '../../testSupport/lightReaders.mjs';

function modelRecord({ ready, show, at }) {
  const record = createModelRecord({});
  record.ready = ready;
  record.show = show;
  record.matrix = Float64Array.from(Cesium.Matrix4.fromTranslation(at));
  record.position = { x: at.x, y: at.y, z: at.z };
  record.placed = true;
  return record;
}

test('military getTrackedDrawnPosition reads fleet model while tracked model loads', () => {
  const info = {
    callsign: 'RCH01',
    registration: '01-0190',
    altitude: 9000,
    onGround: false,
  };
  const flightState = {
    feed: {},
    _icons: createContactIcons(),
    _models: new Map(),
    _specCache: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    _scratchTrackedDrawn: { x: 0, y: 0, z: 0 },
    _trackedVisualPos: { x: 0, y: 0, z: 0 },
    _cachedDRPosition: { x: 0, y: 0, z: 0 },
    _trackedIcao: 'ae1234',
    _trackedModel: null,
    records: { data: new Map([['ae1234', info]]), missingPolls: new Map() },
  };
  const services = {
    aircraftPresentation: {
      isTr3b: () => false,
      tr3bAircraftClass: (_, kind) => kind,
    },
    militaryRegistry: { isMilitaryIcao: () => true },
    camera: {},
    focus: {},
    recession: {},
    groundFloor: { cachedFloorM: () => null },
    geoid: { geoidOffsetM: () => 0 },
    labels: { formatFlightLevel: (altitude) => String(altitude) },
  };
  const parts = {
    testing: {},
    tracking: { _trackedModelRegimeActive: () => true },
    motion: {},
  };
  const context = { flightState, services, parts };
  parts.rendering = createRendering(context);
  parts.icons = createIcons(context);
  parts.motion = createMotion(context);
  const queries = createQueries(context).methods;
  const displayPos = Cesium.Cartesian3.fromDegrees(-118, 34, 9000);
  parts.motion._trackedDisplayPosition = () => displayPos;

  const fleetPos = Cesium.Cartesian3.fromDegrees(-117.98, 34.01, 9040);
  const loadingTrackedPos = Cesium.Cartesian3.fromDegrees(-117.2, 34.5, 9500);
  const readyTrackedPos = Cesium.Cartesian3.fromDegrees(-117.96, 34.02, 9050);
  flightState._models.set(
    'ae1234',
    modelRecord({ ready: true, show: true, at: fleetPos }),
  );

  // Absent tracked model while fleet model renders.
  const out = { x: 0, y: 0, z: 0 };
  const fromFleetAbsent = queries.getTrackedDrawnPosition(out, {
    drawnFor: 'ae1234',
  });
  assert.ok(fromFleetAbsent);
  assert.ok(Cesium.Cartesian3.distance(fromFleetAbsent, fleetPos) < 100);

  // Loading/hidden tracked model while fleet model renders.
  flightState._trackedModel = modelRecord({
    ready: false,
    show: false,
    at: loadingTrackedPos,
  });
  const fromFleetLoading = queries.getTrackedDrawnPosition(out, {
    drawnFor: 'ae1234',
  });
  assert.ok(fromFleetLoading);
  assert.ok(Cesium.Cartesian3.distance(fromFleetLoading, fleetPos) < 100);
  assert.ok(
    Cesium.Cartesian3.distance(fromFleetLoading, loadingTrackedPos) > 10_000,
  );

  // Rendered tracked model takes over cleanly.
  flightState._trackedModel = modelRecord({
    ready: true,
    show: true,
    at: readyTrackedPos,
  });
  const fromTracked = queries.getTrackedDrawnPosition(out, {
    drawnFor: 'ae1234',
  });
  assert.ok(fromTracked);
  assert.ok(Cesium.Cartesian3.distance(fromTracked, readyTrackedPos) < 100);
});

test("a military contact's detection object keeps one shape whatever a pass finds", () => {
  const info = { callsign: 'RCH01', registration: '01-0190', altitudeFt: 9000 };
  const icons = createContactIcons();
  const flightState = {
    feed: {},
    _icons: icons,
    _models: new Map(),
    _specCache: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    _trackedIcao: null,
    _trackedModel: null,
    records: { data: new Map([['ae1234', info]]), missingPolls: new Map() },
  };
  const context = {
    flightState,
    services: {
      aircraftPresentation: {
        isTr3b: () => false,
        tr3bAircraftClass: (_, kind) => kind,
        tr3bTypeLabel: (_, type) => type,
      },
      militaryRegistry: { isMilitaryIcao: () => true },
      camera: {},
      focus: {},
      recession: {},
      groundFloor: { cachedFloorM: () => null },
      geoid: { geoidOffsetM: () => 0 },
      labels: { formatFlightLevel: (altitude) => String(altitude) },
    },
    parts: {
      testing: {},
      tracking: { _trackedModelRegimeActive: () => true },
      motion: {},
    },
  };
  context.parts.rendering = createRendering(context);
  context.parts.icons = createIcons(context);
  context.parts.motion = createMotion(context);
  const queries = createQueries(context).methods;
  const at = Cesium.Cartesian3.fromDegrees(-118, 34, 2700);
  icons.put({
    id: 'ae1234',
    pos: { x: at.x, y: at.y, z: at.z },
    show: true,
    motion: { kind: 'hold', courseDeg: 0 },
  });
  const read = () => queries.getDetectableObjects()[0];
  assertOneShape(read(), () => {
    // A squawked emergency, a new height, on the ground, renamed.
    Object.assign(info, {
      squawk: '7700',
      altitudeFt: 12000,
      onGround: true,
      callsign: 'OTHER1',
    });
    read();
    info.squawk = '1200';
    return read();
  });
});

test('its light readers give the records its list does', () => {
  const data = new Map([
    ['ae0001', { callsign: 'CALM1', rawLat: 1, rawLon: 2, squawk: '1200' }],
    ['ae0002', { callsign: 'LOST1' }],
    [
      'ae0003',
      {
        callsign: 'SOS1',
        rawLat: 3,
        rawLon: 4,
        squawk: '7700',
        emergency: { kind: 'general', severity: 'emergency', squawk: '7700' },
      },
    ],
  ]);
  const flightState = {
    feed: {},
    _icons: { show: true },
    records: { data },
  };
  const { methods } = createQueries({
    flightState,
    services: {
      aircraftPresentation: { tr3bAircraftClass: (_, kind) => kind },
      militaryRegistry: {},
      camera: {},
      focus: {},
      recession: {},
      labels: {},
    },
    parts: { testing: {} },
  });
  const { placed, warning } = assertLightReaders(methods);
  assert.equal(placed.length, 2);
  assert.equal(warning.length, 1);
  flightState._icons.show = false;
  assert.deepEqual(assertLightReaders(methods).placed, []);
});

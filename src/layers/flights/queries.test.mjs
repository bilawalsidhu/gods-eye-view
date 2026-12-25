import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { fetchPublicFile } from '../../testSupport/fleetGlb.mjs';
import {
  loadFleetModelSet,
  resetFleetModelSet,
} from '../../data/fleetModels.js';
import { aircraftViewRef } from '../../data/aircraftViews.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { createQueries } from './queries.js';
import { createMotion } from './motion.js';
import { createRendering } from './rendering.js';
import { createIcons } from './icons.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { createModelRecord } from '../../data/modelRecord.js';
import { assertOneShape } from '../../testSupport/detectionShape.mjs';

/** A model record in a given load and show state, placed at `at` unturned. */
function modelRecord({ ready, show, at = null }) {
  const record = createModelRecord({});
  record.ready = ready;
  record.show = show;
  if (at) placeAt(record, at);
  return record;
}

/** Place a record at `at` with no turn, as a test of where it reads. */
function placeAt(record, at) {
  record.matrix = Float64Array.from(Cesium.Matrix4.fromTranslation(at));
  record.position = { x: at.x, y: at.y, z: at.z };
  record.placed = true;
}

function fixture({ isMilitaryIcao = () => false, isTr3b = () => false } = {}) {
  const info = {
    callsign: ' TEST123 ',
    registration: ' N123 ',
    altitude: 1000,
  };
  const icons = createContactIcons();
  const flightState = {
    feed: {},
    _icons: icons,
    _models: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    records: { data: new Map([['abc123', info]]), missingPolls: new Map() },
  };
  let formats = 0;
  const services = {
    aircraftPresentation: {
      isTr3b,
      tr3bAircraftClass: (_, kind) => kind,
      tr3bTypeLabel: (id, name) => (isTr3b(id) ? 'TR-3B' : name),
    },
    militaryRegistry: { isMilitaryIcao },
    camera: {},
    focus: {},
    recession: {},
    labels: {
      formatFlightLevel: (altitude) => {
        formats++;
        return String(altitude);
      },
    },
  };
  const parts = {
    testing: {},
    tracking: { _trackedModelRegimeActive: () => true },
    motion: { _trackedVisualCached: () => null },
  };
  parts.rendering = createRendering({ flightState, services, parts });
  parts.icons = createIcons({ flightState, services, parts });
  const queries = createQueries({ flightState, services, parts }).methods;
  /** Hold the contact's icon at `position`. */
  const place = (position) =>
    icons.update(
      'abc123',
      {
        pos: { x: position.x, y: position.y, z: position.z },
        motion: { kind: 'hold', courseDeg: 0 },
      },
      { expiresAt: Infinity },
    );
  icons.put({ id: 'abc123', pos: { x: 0, y: 0, z: 0 }, show: true });
  place(new Cesium.Cartesian3(1, 2, 3));
  return {
    flightState,
    info,
    parts,
    queries,
    formats: () => formats,
    place,
    show: (shown) => icons.setShown('abc123', shown),
    drawn: () => parts.icons._iconPosition('abc123', { x: 0, y: 0, z: 0 }),
  };
}

test('analyst records carry the reported height, null while it is invented', () => {
  const f = fixture();
  const record = () => f.queries.mapAnalystRecord('abc123', f.info);
  f.info.renderAltitudeM = 300;
  assert.equal(record().measuredHeightM, 300);
  f.info.renderAltitudeInvented = true;
  assert.equal(record().measuredHeightM, null);
});

test('an analyst record names the looked-up type, or what a converted contact renders as', () => {
  let converted = false;
  const f = fixture({ isTr3b: () => converted });
  const record = () => f.queries.mapAnalystRecord('abc123', f.info);
  f.info.typeName = null;
  assert.equal(record().typeName, null);
  f.info.typeName = 'Airbus A320';
  assert.equal(record().typeName, 'Airbus A320');
  converted = true;
  assert.equal(record().typeName, 'TR-3B');
});

test('Cockpit airline query admits known passenger callsigns without route enrichment', () => {
  let military = false;
  let reclassified = false;
  const f = fixture({
    isMilitaryIcao: () => military,
    isTr3b: () => reclassified,
  });
  const nearby = () =>
    f.queries.getNearby(f.drawn(), 1000, 5, { passengerOnly: true });
  f.info.callsign = 'DAL120';
  assert.deepEqual(
    nearby().map(({ callsign }) => callsign),
    ['DAL120'],
  );
  military = true;
  assert.deepEqual(nearby(), []);
  military = false;
  reclassified = true;
  assert.deepEqual(nearby(), []);
  reclassified = false;
  f.info.callsign = 'TEST123';
  assert.deepEqual(nearby(), []);
});

test('Cockpit airline query admits passenger carriers from every region and leaves cargo out', () => {
  const f = fixture();
  const nearby = () =>
    f.queries.getNearby(f.drawn(), 1000, 5, { passengerOnly: true });
  for (const callsign of [
    'RYR4KP',
    'WZZ1234',
    'QTR8',
    'CCA981',
    'CES5101',
    'CSN3101',
    'KAL017',
    'ETH500',
    'LAN800',
    'AMX400',
    'AXM123',
    'CEB511',
    'EXS42',
    'FFT1234',
    'TGW301',
    'VOI800',
    'CMP101',
    'ABY123',
  ]) {
    f.info.callsign = callsign;
    assert.deepEqual(
      nearby().map((row) => row.callsign),
      [callsign],
    );
  }
  for (const callsign of ['FDX1234', 'UPS2871', 'GTI8401', 'CLX771']) {
    f.info.callsign = callsign;
    assert.deepEqual(nearby(), []);
  }
});

test('candidate text follows in-place enrichment without freezing identity or positions', () => {
  const f = fixture();
  const [first] = f.queries.getDetectableObjects();
  assert.equal(first.id, 'TEST123');
  assert.equal(first.sourceId, 'abc123');
  f.place(new Cesium.Cartesian3(4, 5, 6));
  assert.equal(f.queries.getDetectableObjects()[0], first);
  assert.deepEqual({ ...first.position }, f.drawn());
  assert.deepEqual({ ...first.position }, { x: 4, y: 5, z: 6 });
  assert.equal(f.formats(), 1);
  f.info.callsign = ' NEW456 ';
  assert.equal(f.queries.getDetectableObjects()[0].id, 'NEW456');
  f.info.callsign = '   ';
  assert.equal(f.queries.getDetectableObjects()[0].id, 'N123');
  f.info.registration = ' N456 ';
  f.info.altitude = 2000;
  assert.equal(f.queries.getDetectableObjects()[0].id, 'N456');
  assert.equal(first.metric, '2000');
  assert.equal(f.formats(), 2);
  f.flightState.records.data.set('abc123', { ...f.info });
  assert.equal(f.queries.getDetectableObjects()[0], first);
  f.flightState.records.data.delete('abc123');
  assert.equal(f.queries.getDetectableObjects()[0].id, 'abc123');
  assert.equal(first.sourceId, 'abc123');
});

test("an aircraft's detection object keeps one shape whatever a pass finds", () => {
  const f = fixture();
  const read = () => f.queries.getDetectableObjects()[0];
  assertOneShape(read(), () => {
    // A squawked emergency, a new height, on the ground, renamed.
    Object.assign(f.info, {
      squawk: '7700',
      altitude: 3000,
      onGround: true,
      callsign: ' OTHER1 ',
      stale: true,
    });
    read();
    f.info.squawk = '1200';
    return read();
  });
});

test('the detection list is the same array, cut to what a pass found', () => {
  const f = fixture();
  const list = f.queries.getDetectableObjects();
  assert.equal(list.length, 1);
  f.show(false);
  assert.equal(f.queries.getDetectableObjects(), list);
  assert.equal(list.length, 0);
  assert.equal(list[0], undefined, 'nothing left past its length');
  f.show(true);
  assert.equal(f.queries.getDetectableObjects().length, 1);
});

test('a callout names a contact by callsign, registration, else type; a grounded hex-only contact keeps its box without a label', () => {
  const f = fixture();
  const read = () => f.queries.getDetectableObjects()[0];
  f.info.callsign = '';
  f.info.registration = '';
  f.info.typeCode = 'B738';
  assert.equal(read().id, 'B738');
  assert.equal(read().skipLabel, false);
  f.info.typeCode = null;
  f.info.onGround = false;
  assert.equal(read().id, 'abc123', 'airborne: the address, as before');
  assert.equal(read().skipLabel, false);
  f.info.onGround = true;
  const grounded = read();
  assert.ok(grounded, 'still detectable: its box draws');
  assert.equal(grounded.skipLabel, true, 'no hex label on the apron');
  f.info.callsign = 'UAL1';
  assert.equal(read().id, 'UAL1');
  assert.equal(read().skipLabel, false);
});

test('unchanged candidate text is normalized once across paints', (t) => {
  const f = fixture();
  const trim = String.prototype.trim;
  let calls = 0;
  t.mock.method(String.prototype, 'trim', function () {
    if (String(this) === ' TEST123 ') calls++;
    return trim.call(this);
  });
  for (let i = 0; i < 20; i++) f.queries.getDetectableObjects();
  assert.equal(calls, 1);
});

test('candidate collection resolves models once and keeps handoffs live', (t) => {
  const f = fixture();
  const get = t.mock.method(f.flightState._models, 'get');
  const [candidate] = f.queries.getDetectableObjects();
  assert.equal(get.mock.callCount(), 1);
  const record = modelRecord({
    ready: false,
    show: true,
    at: new Cesium.Cartesian3(10, 20, 30),
  });
  f.parts.rendering._modelSpec = () => ({
    visualCenterNative: Cesium.Cartesian3.ZERO,
    scale: 1,
  });
  f.flightState._models.set('abc123', record);
  f.show(false);
  assert.deepEqual(f.queries.getDetectableObjects(), []);
  record.ready = true;
  assert.equal(f.queries.getDetectableObjects()[0], candidate);
  assert.deepEqual({ ...candidate.position }, { x: 10, y: 20, z: 30 });
  placeAt(record, new Cesium.Cartesian3(40, 50, 60));
  f.queries.getDetectableObjects();
  assert.deepEqual({ ...candidate.position }, { x: 40, y: 50, z: 60 });
  record.show = false;
  assert.deepEqual(f.queries.getDetectableObjects(), []);
  f.show(true);
  assert.deepEqual(
    { ...f.queries.getDetectableObjects()[0].position },
    f.drawn(),
  );
  assert.equal(get.mock.callCount(), 6);
  record.show = true;
  assert.equal(f.parts.rendering._modelOwnsVisual('abc123'), true);
  assert.equal(get.mock.callCount(), 7);
});

test('tracked ownership and live anchors remain independent of fleet models', () => {
  const f = fixture();
  f.flightState._trackedIcao = 'abc123';
  f.flightState._trackedModel = modelRecord({ ready: true, show: true });
  f.parts.rendering._modelSpec = () => ({});
  let anchor = new Cesium.Cartesian3(10, 20, 30);
  f.parts.motion._trackedVisualCached = () => anchor;
  const [candidate] = f.queries.getDetectableObjects();
  assert.equal(candidate.position, anchor);
  assert.equal(candidate.skipLabel, true);
  assert.equal(f.parts.rendering._modelOwnsVisual('abc123', null), true);
  anchor = new Cesium.Cartesian3(40, 50, 60);
  assert.equal(f.queries.getDetectableObjects()[0].position, anchor);
  for (const tracked of [
    null,
    modelRecord({ ready: false, show: true }),
    modelRecord({ ready: true, show: false }),
  ]) {
    f.flightState._trackedModel = tracked;
    assert.equal(
      f.parts.rendering._modelOwnsVisual(
        'abc123',
        modelRecord({ ready: true, show: true }),
      ),
      false,
    );
  }
  f.flightState._trackedModel = modelRecord({ ready: true, show: true });
  f.parts.tracking._trackedModelRegimeActive = () => false;
  assert.equal(f.parts.rendering._modelOwnsVisual('abc123', null), false);
});

test('repeated collection with nothing moved hands back the same array, objects and vectors', () => {
  const f = fixture();
  const first = f.queries.getDetectableObjects();
  const [candidate] = first;
  const position = candidate.position;
  for (let i = 0; i < 5; i++) {
    const again = f.queries.getDetectableObjects();
    assert.equal(again, first, 'one result array, refilled');
    assert.equal(again.length, 1);
    assert.equal(again[0], candidate, 'one object per contact');
    assert.equal(
      again[0].position,
      position,
      'its position vector rewritten in place',
    );
  }
  assert.deepEqual({ ...position }, { x: 1, y: 2, z: 3 });
  // Moving rewrites the same vector; it does not hand out a new one.
  f.place(new Cesium.Cartesian3(7, 8, 9));
  assert.equal(f.queries.getDetectableObjects()[0].position, position);
  assert.deepEqual({ ...position }, { x: 7, y: 8, z: 9 });
  // The id list is read as kept, not copied per call.
  let copies = 0;
  const ids = f.flightState._icons.ids;
  f.flightState._icons.ids = () => {
    copies++;
    return ids();
  };
  for (let i = 0; i < 5; i++) f.queries.getDetectableObjects();
  assert.equal(copies, 0);
  // Hidden, the same (now empty) array comes back.
  f.flightState._icons.show = false;
  assert.equal(f.queries.getDetectableObjects(), first);
  assert.equal(first.length, 0);
});

test('hasContact declines while the contact icons are hidden, whatever they still hold', () => {
  const { flightState, queries } = fixture();
  flightState._icons = { show: true, count: 1, has: (id) => id === 'abc123' };
  assert.equal(queries.hasContact('abc123'), true);
  flightState._icons.show = false;
  assert.equal(queries.hasContact('abc123'), null);
});

test('a grounded aircraft reads 0 m, not the approach height kept from the air', () => {
  const f = fixture();
  // OpenSky sends no barometric altitude on the ground, so the record keeps
  // the last airborne one (225 ft); the Cockpit reads 0 ft there.
  const grounded = f.queries.mapAnalystRecord('abc123', {
    altitude: 68.58,
    onGround: true,
  });
  assert.equal(grounded.altitudeM, 0);
  assert.equal(grounded.onGround, true);
  const airborne = f.queries.mapAnalystRecord('abc123', {
    altitude: 68.58,
    onGround: false,
  });
  assert.equal(airborne.altitudeM, 68.58);
  assert.equal(airborne.onGround, false);
});

test('aircraft brackets follow the visible sprite and then the model at its drawn scale', (t) => {
  const f = fixture();
  const position = { x: 1, y: 2, z: 3 };
  const pose = {
    position: { ...position, z: 1004 },
    height: 1001,
    fovy: Math.PI / 2,
    direction: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
  };
  f.flightState._viewer = {};
  t.after(
    bindRenderer(f.flightState._viewer, {
      camera: { pose: () => pose },
      canvas: { clientHeight: 2000 },
    }),
  );
  f.parts.icons._aboveHorizon = () => true;
  const icons = f.flightState._icons;
  icons.update('abc123', { size: [20, 20], scale: 1.5, trueSizeM: 0 });
  const bulk = () => f.queries.getDetectableObjects()[0];
  const one = () => f.queries.getDetectableObjectById('abc123');
  assert.equal(
    bulk().bracketHalfWidth,
    16,
    '30 px symbolic quad includes transparent padding',
  );
  icons.update('abc123', { trueSizeM: 120 });
  assert.equal(
    one().bracketHalfWidth,
    57,
    'a large true-size sprite clears the old 44 px cap',
  );
  const record = modelRecord({ ready: true, show: true, at: position });
  f.flightState._models.set('abc123', record);
  f.parts.rendering._modelSpec = () => ({
    length: 32,
    beam: 18,
    scale: 1,
    verticalHalfExtentM: 5,
    visualCenterNative: [0, 0, 0],
  });
  f.show(false);
  // Just over one metre per CSS pixel. The hidden sprite would still claim 57 px.
  assert.equal(bulk().bracketHalfWidth, 11);
  assert.equal(one().bracketHalfHeight, 18);
  pose.position.z = 103.1;
  assert.equal(bulk().bracketHalfWidth, 92);
  assert.equal(one().bracketHalfHeight, 162);
});

test('a broadside aircraft view fits the baked airframe within its transparent sprite', async (t) => {
  t.after(resetFleetModelSet);
  await loadFleetModelSet({ fetchImpl: fetchPublicFile });
  const f = fixture();
  f.place(new Cesium.Cartesian3(6_378_137, 0, 0));
  f.parts.icons._aboveHorizon = () => true;
  f.flightState._viewer = {};
  t.after(
    bindRenderer(f.flightState._viewer, {
      camera: {
        pose: () => ({
          position: { x: 6_378_137, y: 1001, z: 0 },
          height: 1000,
          fovy: Math.PI / 2,
          direction: { x: 0, y: -1, z: 0 },
          up: { x: 1, y: 0, z: 0 },
          right: { x: 0, y: 0, z: 1 },
        }),
      },
      canvas: { clientHeight: 2000 },
    }),
  );
  f.flightState._icons.update('abc123', {
    image: aircraftViewRef('airliner'),
    trueSizeM: 120,
  });
  const object = f.queries.getDetectableObjects()[0];
  // A320 sheet: 37.57 m long, 7.56 m above its origin, in a ~41 m cell.
  assert.equal(object.bracketHalfWidth, 57);
  assert.equal(object.bracketHalfHeight, 25);
});

test('getTrackedDrawnPosition tracks scrub ticks and honours drawnFor', () => {
  const f = fixture();
  f.flightState._scratchTrackedDrawn = { x: 0, y: 0, z: 0 };
  f.flightState._trackedIcao = 'abc123';
  f.info.onGround = false;
  let currentPos = Cesium.Cartesian3.fromDegrees(10, 30, 9000);
  let visualPos = null;
  let modelOwns = false;
  f.parts.motion._trackedDisplayPosition = (icao24) =>
    icao24 === 'abc123' ? currentPos : null;
  f.parts.motion._trackedVisualCached = () => visualPos;
  f.parts.rendering._modelOwnsVisual = () => modelOwns;

  // Mismatched drawnFor returns null.
  assert.equal(
    f.queries.getTrackedDrawnPosition({}, { drawnFor: 'other99' }),
    null,
  );

  // Across multiple scrub positions, result & ground match with zero lag.
  const out = { x: 0, y: 0, z: 0 };
  const drawn = { drawnFor: 'ABC123', ground: {} };
  for (const [lon, lat, alt] of [
    [10, 30, 9000],
    [10.5, 30.2, 9200],
    [11.0, 30.4, 9400],
  ]) {
    currentPos = Cesium.Cartesian3.fromDegrees(lon, lat, alt);
    const got = f.queries.getTrackedDrawnPosition(out, drawn);
    assert.equal(got, out, 'writes into caller scratch');
    assert.equal(got.x, currentPos.x);
    assert.equal(got.y, currentPos.y);
    assert.equal(got.z, currentPos.z);
    assert.ok(Math.abs(drawn.ground.lat - lat) < 1e-6);
    assert.ok(Math.abs(drawn.ground.lon - lon) < 1e-6);
    assert.ok(Math.abs(drawn.ground.altitudeM - alt) < 1e-3);
    assert.equal(drawn.onGround, false);
  }

  // When a 3D model owns the visual, getTrackedDrawnPosition returns its visual centre.
  modelOwns = true;
  visualPos = Cesium.Cartesian3.fromDegrees(11.1, 30.5, 9450);
  const gotVisual = f.queries.getTrackedDrawnPosition(out, {
    drawnFor: 'abc123',
  });
  assert.equal(gotVisual.x, visualPos.x);
  assert.equal(gotVisual.y, visualPos.y);
  assert.equal(gotVisual.z, visualPos.z);
});

test('getTrackedDrawnPosition reads visible fleet model while tracked model loads', () => {
  const f = fixture();
  f.flightState._scratchTrackedDrawn = { x: 0, y: 0, z: 0 };
  f.flightState._trackedVisualPos = { x: 0, y: 0, z: 0 };
  f.flightState._cachedDRPosition = { x: 0, y: 0, z: 0 };
  f.flightState._specCache = new Map();
  f.flightState._trackedIcao = 'abc123';
  f.info.onGround = false;
  f.parts.motion = createMotion({
    flightState: f.flightState,
    services: {
      aircraftPresentation: { isTr3b: () => false },
      groundFloor: { cachedFloorM: () => null },
      geoid: { geoidOffsetM: () => 0 },
      focus: {},
      camera: {},
      trails: {},
      sprites: {},
      render: {},
      labels: {},
      recession: {},
    },
    parts: f.parts,
  });
  const displayPos = Cesium.Cartesian3.fromDegrees(10, 30, 9000);
  f.parts.motion._trackedDisplayPosition = () => displayPos;

  const fleetPos = Cesium.Cartesian3.fromDegrees(10.02, 30.01, 9050);
  const loadingTrackedPos = Cesium.Cartesian3.fromDegrees(10.5, 30.5, 9500);
  const readyTrackedPos = Cesium.Cartesian3.fromDegrees(10.04, 30.02, 9060);
  const fleet = modelRecord({ ready: true, show: true, at: fleetPos });
  f.flightState._models.set('abc123', fleet);

  // Absent tracked model while fleet model renders: reads fleet model, never throws.
  f.flightState._trackedModel = null;
  const out = { x: 0, y: 0, z: 0 };
  const fromFleetAbsent = f.queries.getTrackedDrawnPosition(out, {
    drawnFor: 'abc123',
  });
  assert.ok(fromFleetAbsent);
  assert.ok(
    Cesium.Cartesian3.distance(fromFleetAbsent, fleetPos) < 100,
    'reads visible fleet model when tracked model is null',
  );

  // Loading/hidden tracked model while fleet model renders: still reads fleet model.
  const loadingTracked = modelRecord({
    ready: false,
    show: false,
    at: loadingTrackedPos,
  });
  f.flightState._trackedModel = loadingTracked;
  const fromFleetLoading = f.queries.getTrackedDrawnPosition(out, {
    drawnFor: 'abc123',
  });
  assert.ok(fromFleetLoading);
  assert.ok(
    Cesium.Cartesian3.distance(fromFleetLoading, fleetPos) < 100,
    'ignores hidden/loading tracked model matrix',
  );
  assert.ok(
    Cesium.Cartesian3.distance(fromFleetLoading, loadingTrackedPos) > 10_000,
  );

  // Once the tracked model renders, it takes over from the fleet model.
  const readyTracked = modelRecord({
    ready: true,
    show: true,
    at: readyTrackedPos,
  });
  f.flightState._trackedModel = readyTracked;
  const fromTracked = f.queries.getTrackedDrawnPosition(out, {
    drawnFor: 'abc123',
  });
  assert.ok(fromTracked);
  assert.ok(
    Cesium.Cartesian3.distance(fromTracked, readyTrackedPos) < 100,
    'switches to tracked model once it renders',
  );
});

test('lookups within one detection pass read the camera once; a new pass or none reads it again', (t) => {
  const f = fixture();
  let reads = 0;
  const pose = {
    position: { x: 1, y: 2, z: 1004 },
    height: 1001,
    fovy: Math.PI / 2,
    direction: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
  };
  f.flightState._viewer = {};
  t.after(
    bindRenderer(f.flightState._viewer, {
      camera: {
        pose: () => {
          reads++;
          return pose;
        },
      },
      canvas: { clientHeight: 2000 },
    }),
  );
  f.parts.icons._aboveHorizon = () => true;
  const one = (pass) => f.queries.getDetectableObjectById('abc123', pass);
  assert.ok(one(7), 'the aircraft is found');
  // What one lookup reads (the pose, and the horizon from it).
  const perPass = reads;
  assert.ok(perPass > 0);
  one(7);
  f.flightState._trackedIcao = 'abc123';
  assert.ok(
    f.queries.getTrackedDetectableObject(7),
    'the tracked aircraft too',
  );
  assert.equal(reads, perPass, 'nothing more within the pass');
  f.flightState._trackedIcao = null;
  one(8);
  assert.equal(reads, 2 * perPass, 'a new pass reads again');
  one();
  one();
  assert.equal(reads, 4 * perPass, 'with no pass, every lookup reads');
});

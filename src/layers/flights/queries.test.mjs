import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createQueries } from './queries.js';
import { createRendering } from './rendering.js';
import { createIcons } from './icons.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { createModelRecord } from '../../data/modelRecord.js';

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
      tr3bTypeLabel: (_icao24, value) => value,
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
  const owner = createQueries({ flightState, services, parts });
  const queries = owner.methods;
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
    describe: owner._describeFlight,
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

test('the civil descriptor leaves an unreported altitude null, not the render height', () => {
  const f = fixture();
  f.place(Cesium.Cartesian3.fromDegrees(-77, 39, 10000));
  f.flightState._scratchCarto = new Cesium.Cartographic();
  f.parts.motion._deadReckon = () => null;
  f.flightState.records.missingPolls = new Map();
  assert.equal(f.describe('abc123').altitudeM, 1000);
  f.info.altitude = null;
  assert.equal(f.describe('abc123').altitudeM, null);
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

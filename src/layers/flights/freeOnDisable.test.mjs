// A turned-off Flights layer holds no contacts, and the next enable draws them
// again from a poll, even one of the same snapshot. What a lookup answered
// stays with the airframe, since a lookup is asked once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCivilFlightLayer } from './index.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { createStubRenderer } from '../../render/stub/index.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { turns } from '../../testSupport/until.mjs';

const ID = 'abc123';
// No callsign, so no route to look up for it.
const OTHER = 'def456';

/** Any property is a no-op function unless given. */
const stub = (own = {}) =>
  new Proxy(own, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });

function services(forgotten) {
  return {
    ...Object.fromEntries(
      [
        'picking',
        'sprites',
        'labels',
        'meshFloor',
        'context',
        'render',
        'recession',
        'readout',
        'camera',
        'trails',
      ].map((name) => [name, stub()]),
    ),
    aircraftPresentation: stub({
      isTr3b: () => false,
      tr3bAircraftClass: (_, klass) => klass,
      tr3bTypeLabel: (_, label) => label,
      tr3bConvertedIds: new Set(),
    }),
    focus: stub({
      focusPassIsNeeded: () => false,
      nearFarScalarValueAtDistance: () => 1,
    }),
    militaryRegistry: stub({
      isMilitaryIcao: () => false,
      isMilitaryLayerActive: () => false,
      onMilitaryLayerActiveChange: () => () => {},
    }),
    groundSnap: { createGroundSnap: () => stub() },
    geoid: { ensureGeoidReady: async () => {}, geoidHeight: () => 0 },
    groundFloor: stub({
      cachedGroundFloor: () => null,
      stickyFloorCell: (lat, lon) => ({ lat, lon }),
      coarseFloorCoord: (lat, lon) => ({ lat, lon }),
      neighborFloorM: () => null,
      floorAltitudeM: (altitude) => altitude,
      corridorFloorCells: () => [],
      allocateCorridorCells: () => [],
    }),
    // A host placement is told when each contact is forgotten.
    placement: stub({ forget: (id) => forgotten.push(id) }),
  };
}

// Returns the restore, to run after the layer's own teardown.
function stubBrowser() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const originals = [globalThis.document, globalThis.window];
  globalThis.document = {
    ...listeners,
    body: { classList: { contains: () => false } },
  };
  globalThis.window = { ...listeners };
  return () => ([globalThis.document, globalThis.window] = originals);
}

test('disable frees every contact; the next enable draws them again', async (t) => {
  const restoreBrowser = stubBrowser();
  const observedAtMs = Date.now();
  const asked = [];
  const waiting = new Map();
  const askedFor = (kind) => asked.filter((k) => k === kind).length;
  // The queue spaces its requests out.
  const answer = async (kind, data) => {
    for (let i = 0; i < 200 && !waiting.has(kind); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(waiting.has(kind), `a ${kind} lookup is out`);
    waiting.get(kind)({ found: true, ...data });
    waiting.delete(kind);
    await turns();
  };
  let polls = 0;
  const source = {
    label: 'Fixture aircraft',
    async getSnapshot() {
      polls += 1;
      // The same snapshot every time, as a server's cache answers.
      const aircraft = {
        latitude: 1,
        baroAltitudeM: 9000,
        onGround: false,
        speedMps: 200,
        courseDeg: 90,
        positionTimeMs: observedAtMs,
      };
      return {
        records: [
          {
            ...aircraft,
            id: ID,
            reference: 'by-reference',
            longitude: 2,
            callsign: 'TST123',
          },
          { ...aircraft, id: OTHER, reference: OTHER, longitude: 3 },
        ],
        observedAtMs,
        complete: true,
        source: 'Fixture aircraft',
        coverage: 'test',
      };
    },
    getEnrichment(query) {
      asked.push(query.kind);
      return new Promise((resolve) => waiting.set(query.kind, resolve));
    },
  };
  const forgotten = [];
  const viewer = {};
  const renderer = createStubRenderer();
  bindRenderer(viewer, renderer);
  const input = fakeInput(viewer);
  const layer = createCivilFlightLayer({
    source,
    services: services(forgotten),
  });
  t.after(() => {
    layer.destroy(viewer);
    input.destroy();
    restoreBrowser();
  });
  const drawn = () => layer.getAllPositions().map((contact) => contact.id);
  const contact = (id) => layer.getAllPositions().find((c) => c.id === id);
  const turnOn = async () => {
    layer.enable(viewer);
    await layer.update(viewer);
  };
  const route = { airline: 'Test Air' };

  layer.init(viewer);
  await turnOn();
  assert.equal(drawn().length, 2);
  assert.equal(layer.findByQuery('TST123')?.icao24, ID);

  // A route still out when the layer goes off may be asked again later.
  layer.requestRoute(ID);
  await turns();
  layer.disable(viewer);
  await answer('route', route);

  assert.deepEqual(drawn(), [], 'no icon is kept');
  assert.equal(layer.findByQuery('TST123'), null, 'no record is kept');
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getStats().lastUpdate, null);
  assert.deepEqual(forgotten.sort(), [ID, OTHER], 'placement is told');
  assert.equal(
    (await layer.resolveTrackingRestoreTarget(ID)).status,
    'source-unavailable',
    'the last poll answers for no one',
  );

  await turnOn();
  assert.equal(drawn().length, 2, 'the same snapshot draws again');
  assert.equal(polls, 2);

  layer.requestRoute(ID);
  await answer('route', route);
  assert.equal(askedFor('route'), 2);
  assert.equal(contact(ID).airline, 'Test Air');

  // What a lookup answered comes back with the aircraft, not asked again.
  assert.equal(layer.referenceOf(ID), 'by-reference');
  layer.disable(viewer);
  assert.equal(layer.referenceOf(ID), ID, 'its record goes too');
  await turnOn();
  assert.equal(contact(ID).airline, 'Test Air');
  assert.equal(askedFor('route'), 2);

  // The same for a type, here one that answers after the layer is off.
  layer.trackById(OTHER);
  await turns();
  layer.disable(viewer);
  await answer('type', { typeCode: 'B738', typeName: 'Boeing 737-800' });
  const typeAsks = askedFor('type');
  await turnOn();
  assert.equal(contact(OTHER).typeName, 'Boeing 737-800');
  assert.equal(askedFor('type'), typeAsks);
});

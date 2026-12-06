import test from 'node:test';
import assert from 'node:assert/strict';
import { navigateBridge } from './cockpitTrackingController.js';
import { updateRadar } from './cockpitInstruments.js';

/** A bridge riding C after A and B, where B has left the feed. */
function bridge({ present = ['A', 'C'], stale = [] } = {}) {
  const selected = [];
  const selectable = (id) => present.includes(id) && !stale.includes(id);
  const layer = {
    bridgeSelectable: selectable,
    selectBridgeVessel: (id) => {
      if (!selectable(id)) return false;
      selected.push(id);
      return true;
    },
    hasContact: (id) => present.includes(id),
    vesselName: (id) => `Vessel ${id}`,
    getRadarContacts: () => [],
  };
  const view = {
    active: true,
    destroyed: false,
    subjectKind: 'vessel',
    subjectId: 'C',
    bridgeVisits: ['A', 'B'],
    bridgeNextId: null,
    radarRangeNm: 6,
    services: { aisLiveVesselsLayer: layer },
    lastSubjectInfo: null,
    radar: undefined,
    publishRadar(radar) {
      this.radar = radar;
    },
    updateRadar,
    // Selection is where this test stops: the camera move is not under test.
    readVesselInfo: () => null,
  };
  return { view, selected, present, stale };
}

test('bridge Previous skips a visited vessel that has left the feed', () => {
  const { view, selected } = bridge();
  navigateBridge.call(view, -1);
  assert.deepEqual(selected, ['A']);
  assert.deepEqual(view.bridgeVisits, ['A', 'B']);
});

test('bridge Previous is offered only while a visited vessel remains', () => {
  const info = { latitude: 0, longitude: 0, track: 0 };
  const { view, present } = bridge();
  updateRadar.call(view, info);
  assert.equal(view.radar.navigation.previous, 'Vessel A');
  present.splice(0, present.length, 'C');
  updateRadar.call(view, info);
  assert.equal(view.radar.navigation.previous, null);
});

test('bridge Previous keeps a vessel stale for one poll and reaches it after it refreshes', () => {
  const info = { latitude: 0, longitude: 0, track: 0 };
  const { view, selected, stale } = bridge({ present: ['A', 'B', 'C'] });
  stale.push('A', 'B');
  updateRadar.call(view, info);
  assert.equal(view.radar.navigation.previous, null);
  assert.equal(navigateBridge.call(view, -1), false);
  assert.deepEqual(view.bridgeVisits, ['A', 'B']);
  stale.splice(0);
  updateRadar.call(view, info);
  assert.equal(view.radar.navigation.previous, 'Vessel B');
  navigateBridge.call(view, -1);
  assert.deepEqual(selected, ['B']);
});

test('bridge navigation starts the new vessel as entry does', () => {
  const { view } = bridge();
  Object.assign(view, {
    readVesselInfo: () => ({ id: 'A', name: 'A', track: 90 }),
    surfaceWaitStartedMs: 0,
    surfaceAcquiring: true,
    surfaceFallback: true,
    contextNavigationDeadlineMs: 99,
    vesselFix: {},
    vesselWaterline: 1,
    cockpitAnchorValid: true,
    signalItems: [],
    resetLook() {},
    updateHud() {},
    dispatchCockpitModeChanged() {},
    pushCockpitSignal() {},
  });
  assert.equal(navigateBridge.call(view, -1), true);
  assert.equal(view.subjectId, 'A');
  assert.equal(view.heading, 90);
  assert.ok(view.surfaceWaitStartedMs > 0);
  assert.equal(view.surfaceAcquiring, false);
  assert.equal(view.surfaceFallback, false);
  assert.equal(view.contextNavigationDeadlineMs, 0);
  assert.equal(view.vesselFix, null);
  assert.equal(view.vesselWaterline, null);
  assert.equal(view.cockpitAnchorValid, false);
});

test('stepping back past a stale vessel drops it, so it never returns out of order', () => {
  const { view, stale } = bridge({ present: ['A', 'B', 'C'] });
  stale.push('B');
  Object.assign(view, {
    readVesselInfo: () => ({ id: 'A', name: 'A', track: 0 }),
    signalItems: [],
    resetLook() {},
    updateHud() {},
    dispatchCockpitModeChanged() {},
    pushCockpitSignal() {},
  });
  assert.equal(navigateBridge.call(view, -1), true);
  assert.equal(view.subjectId, 'A');
  assert.deepEqual(view.bridgeVisits, [], 'B, passed over, is gone too');
});

test('a visited vessel that briefly leaves the feed keeps its place, so Next does not offer it again', () => {
  // Distances from the ridden ship C, in metres; B is nearer than unvisited D.
  const fleet = new Map([
    ['A', 30_000],
    ['B', 5_000],
    ['D', 8_000],
  ]);
  const layer = {
    getRadarContacts: () => [],
    bridgeNeighbours: (_lat, _lon, { excludeIds }) => {
      const order = [...fleet.entries()]
        .filter(([id]) => !excludeIds.includes(id))
        .sort((a, b) => a[1] - b[1]);
      const next = order[0]
        ? { id: order[0][0], name: order[0][0], distanceM: order[0][1] }
        : null;
      return { next, beyond: [] };
    },
    bridgeSelectable: (id) => fleet.has(id),
    hasContact: (id) => fleet.has(id),
    vesselName: (id) => id,
  };
  const published = [];
  const owner = {
    services: { aisLiveVesselsLayer: layer },
    radarRangeNm: 6,
    heading: 0,
    bridgeVisits: ['A', 'B'],
    publishRadar: (view) => published.push(view),
  };
  const info = { latitude: 50, longitude: 0, course: 0 };
  updateRadar.call(owner, info);
  assert.equal(owner.bridgeNextId, 'D', 'control: Next skips visited A and B');
  // B drops out of the feed for one refresh, then returns.
  fleet.delete('B');
  updateRadar.call(owner, info);
  fleet.set('B', 5_000);
  updateRadar.call(owner, info);
  assert.deepEqual(owner.bridgeVisits, ['A', 'B'], 'B stays in the visit path');
  assert.equal(owner.bridgeNextId, 'D', 'Next re-offers visited vessel B');
});

test('bridge Next visits every vessel before repeating one', () => {
  const vessels = new Map();
  for (let i = 0; i < 22; i += 1)
    vessels.set(`V${i}`, {
      id: `V${i}`,
      name: `V${i}`,
      latitude: 0,
      longitude: i * 0.01,
    });
  vessels.set('FAR', { id: 'FAR', name: 'FAR', latitude: 0, longitude: 5 });
  let selected = 'V0';
  const layer = {
    bridgeSelectable: (id) => vessels.has(id),
    selectBridgeVessel: (id) =>
      vessels.has(id) ? ((selected = id), true) : false,
    hasContact: (id) => vessels.has(id),
    vesselName: (id) => id,
    getRadarContacts: () => [],
    setCockpitSubject() {},
    bridgeNeighbours(
      lat,
      lon,
      { excludeIds = [], beyondM = null, beyondLimit = 0 } = {},
    ) {
      const ranked = [...vessels.values()]
        .filter((v) => v.id !== view.subjectId)
        .map((v) => ({
          ...v,
          distanceM: Math.hypot(v.latitude - lat, v.longitude - lon) * 111_000,
        }))
        .sort((a, b) => a.distanceM - b.distanceM);
      return {
        next: ranked.find((v) => !excludeIds.includes(v.id)) ?? null,
        beyond: Number.isFinite(beyondM)
          ? ranked.filter((v) => v.distanceM > beyondM).slice(0, beyondLimit)
          : [],
      };
    },
  };
  const info = () => ({ ...vessels.get(selected), track: 0 });
  const view = {
    active: true,
    destroyed: false,
    subjectKind: 'vessel',
    subjectId: 'V0',
    bridgeVisits: [],
    bridgeNextId: null,
    radarRangeNm: 6,
    heading: 0,
    services: { aisLiveVesselsLayer: layer },
    signalItems: [],
    signalSignatures: new Map(),
    publishRadar(radar) {
      this.radar = radar;
    },
    publishPresenceView() {},
    updateRadar,
    readVesselInfo: info,
    resetLook() {},
    updateHud() {},
    dispatchCockpitModeChanged() {},
    pushCockpitSignal() {},
  };
  const walk = ['V0'];
  for (let i = 0; i < 22; i += 1) {
    updateRadar.call(view, info());
    if (!navigateBridge.call(view, 1)) break;
    walk.push(view.subjectId);
  }
  assert.equal(
    new Set(walk).size,
    walk.length,
    `a vessel repeats: ${walk.join(' ')}`,
  );
  assert.deepEqual(
    [...walk].sort(),
    [...vessels.keys()].sort(),
    walk.join(' '),
  );
});

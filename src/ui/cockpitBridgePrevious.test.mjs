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
  assert.deepEqual(view.bridgeVisits, ['A']);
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

test('the radar prunes visited vessels that left the feed', () => {
  const info = { latitude: 0, longitude: 0, track: 0 };
  const { view } = bridge();
  updateRadar.call(view, info);
  assert.deepEqual(view.bridgeVisits, ['A'], 'B left the feed');
  assert.equal(view.bridgePreviousId, 'A');
});

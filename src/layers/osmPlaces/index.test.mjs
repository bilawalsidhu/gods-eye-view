// OSM Places holds the last voice search's results: queryable while shown,
// labelled through the overlay host, and nothing when switched off.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOsmPlacesLayer } from './index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import {
  fakeGroundFloor,
  settleFloors,
} from '../../testSupport/fakeGroundFloor.mjs';

function fakeOverlayHost() {
  const calls = [];
  return {
    calls,
    setEntries: (...args) => calls.push(['setEntries', ...args]),
    clearSource: (...args) => calls.push(['clearSource', ...args]),
    setVisible: (...args) => calls.push(['setVisible', ...args]),
  };
}

const RECORDS = [
  {
    id: 'node/1',
    lat: 27.7,
    lon: 85.3,
    name: 'Bir Hospital',
    kind: 'hospital',
  },
  { id: 'node/2', lat: 27.71, lon: 85.31, name: null, kind: 'hospital' },
];

test('results are queryable only while the layer is on, and labels follow names', () => {
  const host = fakeOverlayHost();
  const layer = createOsmPlacesLayer({ overlayHost: host });
  layer.setResults(RECORDS, {
    kind: 'hospital',
    label: 'hospitals',
    area: 'Kathmandu',
  });
  assert.deepEqual(layer.getAnalystRecords(), [], 'off: nothing to count');
  assert.equal(layer.getStats().count, 2);
  assert.equal(layer.getStats().statusMessage, 'hospitals · Kathmandu');
  layer.enable();
  const records = layer.getAnalystRecords();
  assert.equal(records.length, 2);
  records[0].name = 'changed';
  assert.equal(
    layer.getAnalystRecords()[0].name,
    'Bir Hospital',
    'callers get copies',
  );
  assert.deepEqual(layer.getResultsMeta(), {
    kind: 'hospital',
    label: 'hospitals',
    area: 'Kathmandu',
    count: 2,
  });
  layer.disable();
  assert.ok(
    host.calls.some(
      ([name, id]) => name === 'clearSource' && id === 'osm-places',
    ),
  );
});

test('an empty layer tells the operator how to fill it', () => {
  const layer = createOsmPlacesLayer({ overlayHost: fakeOverlayHost() });
  assert.match(layer.getStats().statusMessage, /needs an Overpass server/);
  assert.throws(() => createOsmPlacesLayer(), TypeError);
});

test('destroy and re-init expose a fresh empty session', () => {
  const host = fakeOverlayHost();
  const layer = createOsmPlacesLayer({ overlayHost: host });
  layer.setResults(RECORDS, {
    kind: 'hospital',
    label: 'hospitals',
    area: 'Kathmandu',
  });
  assert.ok(layer.getStats().lastUpdate);
  layer.destroy();
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  layer.init(viewer);
  layer.enable();
  assert.equal(layer.getResultsMeta(), null);
  assert.deepEqual(layer.getAnalystRecords(), []);
  assert.deepEqual(layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
    statusMessage: 'Voice place search (needs an Overpass server)',
  });
  const [points] = draw.sets.values();
  assert.equal(points.items.size, 0, 'a fresh session draws nothing');
  layer.setResults(RECORDS, {});
  assert.equal(points.items.size, 2);
  layer.destroy();
  assert.equal(points.disposed, true, 'destroy lets the points go');
});

test('without an operator Overpass the layer shows as unavailable', async () => {
  const viewer = {};
  bindFakeDraw(viewer);
  const off = createOsmPlacesLayer({
    overlayHost: fakeOverlayHost(),
    overpassConfigured: async () => false,
  });
  assert.equal(
    off.getSourceAvailability().available,
    true,
    'unknown until asked',
  );
  off.init(viewer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(off.getSourceAvailability().available, false);
  const unknown = createOsmPlacesLayer({
    overlayHost: fakeOverlayHost(),
    overpassConfigured: async () => null,
  });
  unknown.init(viewer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    unknown.getSourceAvailability().available,
    true,
    'an unknown answer keeps it listed',
  );
});

test('without a ground floor, places clamp and are depth-tested past close range, so they never show through the globe', () => {
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const layer = createOsmPlacesLayer({
    overlayHost: fakeOverlayHost(),
    overpassConfigured: async () => true,
  });
  layer.init(viewer);
  layer.enable();
  layer.setResults(RECORDS, {
    kind: 'hospital',
    label: 'hospitals',
    area: 'Kathmandu',
  });
  const [points] = draw.sets.values();
  assert.equal(points.show, true, 'shown while the layer is on');
  const [point] = points.items.values();
  assert.equal(point.height, 'clampGround');
  const distance = point.disableDepthTest;
  assert.ok(
    Number.isFinite(distance) && distance <= 5000,
    `depth test off only within ${distance} m`,
  );
});

test('the layer has no row to switch on: only a search draws on it', () => {
  const layer = createOsmPlacesLayer({ overlayHost: fakeOverlayHost() });
  assert.equal(layer.showInTogglePanel, false);
});

/** The layer on a fake draw port, with `groundFloor`, showing RECORDS. */
function onFloor(groundFloor) {
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const host = fakeOverlayHost();
  const layer = createOsmPlacesLayer({
    overlayHost: host,
    overpassConfigured: async () => true,
    groundFloor,
  });
  layer.init(viewer);
  layer.enable();
  layer.setResults(RECORDS, {
    kind: 'hospital',
    label: 'hospitals',
    area: 'Kathmandu',
  });
  const [points] = draw.sets.values();
  return { layer, points, host };
}

test('on the ground floor, each place is given its own floor, drawn over everything', async () => {
  const floor = fakeGroundFloor();
  const { layer, points, host } = onFloor(floor);
  assert.equal(points.items.size, 2);
  for (const record of RECORDS) {
    const point = points.items.get(`osm-place:${record.id}`);
    // Clamped with its floor: the renderer stands it there while the eye
    // is far, and clamps it only up close.
    assert.equal(point.height, 'clampGround', record.id);
    assert.equal(point.floor, floor.heightAt(record.lat), record.id);
    assert.deepEqual(point.pos, {
      lon: record.lon,
      lat: record.lat,
      height: floor.heightAt(record.lat),
    });
    assert.equal(point.disableDepthTest, Number.POSITIVE_INFINITY);
    // Same look as before.
    assert.equal(point.pixelSize, 9);
    assert.equal(point.color, '#7fe3ff');
  }
  assert.equal(points.spec.horizonCull, true, 'hidden past the horizon');
  // The name stands at its point.
  const [, entries] = host.calls
    .findLast(([name]) => name === 'setEntries')
    .slice(1);
  assert.equal(entries.length, 1, 'one named place');
  const { toLonLatH } = await import('../../geo/index.js');
  assert.ok(
    Math.abs(toLonLatH(entries[0].position()).height - floor.heightAt(27.7)) <
      1e-3,
  );
  assert.equal(floor.resolves.length, 0, 'warm floors are not asked for');
  layer.destroy();
});

test('a place waits for its floor, never at sea level, and stands on it once read', async () => {
  const floor = fakeGroundFloor({ warm: false });
  const { layer, points, host } = onFloor(floor);
  assert.equal(points.items.size, 0, 'none before its floor');
  const named = () =>
    host.calls.findLast(([name]) => name === 'setEntries')[2].length;
  assert.equal(named(), 0, 'no name before its point');
  await settleFloors();
  assert.deepEqual(
    floor.resolves.flat(),
    RECORDS.map(({ lat, lon }) => ({ lat, lon })),
  );
  floor.release();
  await settleFloors();
  assert.equal(points.items.size, 2, 'drawn once the floor is read');
  assert.equal(named(), 1, 'its name with it');
  for (const point of points.items.values()) {
    assert.equal(point.height, 'clampGround');
    assert.equal(point.floor, floor.heightAt(point.pos.lat));
    assert.equal(point.pos.height, floor.heightAt(point.pos.lat));
  }
  layer.destroy();
});

test('a floor read that brings no floor is not asked again in a loop, and its places clamp to the drawn ground', async () => {
  const floor = fakeGroundFloor({ warm: false, fails: true });
  const { layer, points, host } = onFloor(floor);
  await settleFloors();
  assert.equal(points.items.size, 0, 'none before the first read');
  floor.release();
  await settleFloors();
  floor.release();
  await settleFloors();
  assert.equal(
    floor.resolves.length,
    2,
    'asked once more by the clamped redraw, then no more',
  );
  assert.equal(points.items.size, 2);
  for (const point of points.items.values()) {
    assert.equal(point.height, 'clampGround');
    assert.equal(point.floor, undefined);
    assert.equal(point.pos.height, 0);
  }
  assert.equal(
    host.calls.findLast(([name]) => name === 'setEntries')[2].length,
    1,
    'its name with it',
  );
  layer.destroy();
});

test('the places of the last numbered list carry its numbers, first in line for a label', () => {
  const host = fakeOverlayHost();
  const viewer = {};
  bindFakeDraw(viewer);
  const layer = createOsmPlacesLayer({ overlayHost: host });
  layer.init(viewer);
  layer.enable();
  const many = Array.from({ length: 60 }, (_, index) => ({
    id: `way/${index}`,
    lat: 38.7 + index / 1000,
    lon: -9.1,
    name: index === 59 ? null : `Hospital ${index}`,
    kind: 'hospital',
  }));
  const labels = () =>
    host.calls.filter(([name]) => name === 'setEntries').at(-1)[2];
  const draws = () =>
    host.calls.filter(([name]) => name === 'setEntries').length;
  layer.setResults(many, { kind: 'hospital', label: 'hospitals', area: 'x' });
  assert.equal(labels()[0].title, 'Hospital 0', 'no list, no numbers');
  // The list's order, an unnamed place past the label limit included.
  layer.setNumbered(['way/59', 'way/3', null, 'way/404']);
  assert.deepEqual(
    labels()
      .slice(0, 3)
      .map(({ id, title }) => [id, title]),
    [
      ['way/59', '1'],
      ['way/3', '2'],
      ['way/0', 'Hospital 0'],
    ],
  );
  assert.equal(labels()[0].emphasis, 'spotlight', 'a filled badge');
  assert.equal(labels()[2].emphasis, undefined);
  assert.equal(labels().length, 48);
  const priorities = labels().map(({ priority }) => priority);
  assert.deepEqual(
    priorities,
    [...priorities].sort((a, b) => b - a),
    'numbers win a crowded spot',
  );
  const before = draws();
  layer.setNumbered(['way/59', 'way/3', null, 'way/404']);
  assert.equal(draws(), before, 'the same list draws nothing again');
  layer.setNumbered([]);
  assert.equal(labels()[0].title, 'Hospital 0');
  layer.setNumbered(['way/3']);
  layer.setResults(many, { kind: 'hospital', label: 'hospitals', area: 'x' });
  assert.equal(
    labels()[0].title,
    'Hospital 0',
    'a new search starts unnumbered',
  );
});

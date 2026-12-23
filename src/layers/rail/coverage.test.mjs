// Rail's covered feeds on the globe: above the height trains load at, every
// feed the layer can poll has a marker, so the globe says where trains are,
// and a click on one flies straight down over its feed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { _resetSelectionForTest } from '../../data/clickSelect.js';
import {
  coverageFlyHeightM,
  coverageMarkerId,
} from '../../data/coverageMarkers.js';
import { ACTIVATION_ENTER_ALTITUDE_M } from '../../data/transitPolicy.js';
import { railLayerHarness } from '../../testSupport/railLayerHarness.mjs';

const ORBITAL_M = 7_500_000;

function harness(t, options) {
  _resetSelectionForTest();
  t.after(() => _resetSelectionForTest());
  return railLayerHarness(t, options);
}

const coverageOf = (app) => app.drawn('points', ':coverage');

function railCatalog() {
  return [
    {
      id: 'mbta-rail',
      name: 'MBTA',
      center: { lat: 42.36, lon: -71.06 },
      loadRadiusKm: 60,
      positions: 'gps',
    },
    {
      id: 'far-rail',
      name: 'Far',
      center: { lat: 40.42, lon: -3.7 },
      loadRadiusKm: 600,
      positions: 'gps',
    },
  ];
}

test('every feed has a marker, hidden in range of a feed or with the layer off', async (t) => {
  const catalog = railCatalog();
  const app = harness(t, { altitude: ORBITAL_M, catalog });
  const set = coverageOf(app);
  assert.ok(set, 'made with the layer');
  assert.equal(set.show, false, 'hidden while the layer is off');
  await app.enable();
  assert.equal(set.show, true, 'the globe shows where trains are');
  assert.deepEqual(
    [...set.items.keys()].sort(),
    catalog.map((feed) => coverageMarkerId('rail', feed.id)).sort(),
    'one marker per catalog feed',
  );
  assert.deepEqual(app.requested, [], 'no feed is polled from orbit');
  await app.moveCamera({ altitude: 20_000 });
  assert.equal(set.show, false, 'trains take over in range of a feed');
  await app.moveCamera({ altitude: ORBITAL_M });
  assert.equal(set.show, true);
  app.layer.disable(app.viewer);
  assert.equal(set.show, false, 'gone with the layer');
});

test('a marker belongs to the layer and its click flies straight down over its feed', async (t) => {
  const app = harness(t, { altitude: ORBITAL_M });
  await app.enable();
  const set = coverageOf(app);
  const [markerId] = set.items.keys();
  const feedId = markerId.slice('rail:feed:'.length);
  const feed = app.state()._catalog.find((each) => each.id === feedId);
  assert.equal(app.pickOwners.get('rail')(markerId), true);
  assert.equal(
    app.pickOwners.get('rail')(coverageMarkerId('transit', feedId)),
    false,
    "another layer's marker for the same feed id is not Rail's",
  );
  assert.equal(
    app.pickOwners.get('rail')(coverageMarkerId('rail', 'nowhere')),
    false,
  );
  assert.equal(
    app.layer.recordIdForPick(markerId),
    null,
    'a marker opens no card',
  );
  assert.equal(app.layer.recordIdForPick('mbta-rail:T1'), 'mbta-rail:T1');
  const navigated = [];
  app.layer.attachShellServices({
    runNavigation: (navigate) => {
      navigated.push('explicit');
      return navigate();
    },
  });
  app.click({ set: set.spec.id, id: markerId, surface: false });
  assert.deepEqual(navigated, ['explicit'], 'an explicit camera action');
  assert.equal(app.flights.length, 1);
  const { destination, options } = app.flights[0];
  assert.deepEqual(destination, {
    lon: feed.center.lon,
    lat: feed.center.lat,
    height: coverageFlyHeightM(feed.loadRadiusKm),
  });
  assert.equal(options.orientation.pitch, -Math.PI / 2);
  assert.ok(destination.height < ACTIVATION_ENTER_ALTITUDE_M);
});

test('below the gate the markers stay down to 40 km until a feed is in range, and a click on one still flies', async (t) => {
  const app = harness(t, { altitude: ORBITAL_M, catalog: railCatalog() });
  await app.enable();
  const set = coverageOf(app);
  await app.moveCamera({ lat: 48.85, lon: 2.35, altitude: 100_000 });
  assert.equal(set.show, true);
  assert.deepEqual(app.requested, []);

  app.click({
    set: set.spec.id,
    id: coverageMarkerId('rail', 'mbta-rail'),
    surface: false,
  });
  assert.equal(app.flights.length, 1);
  assert.deepEqual(app.flights[0].destination, {
    lon: -71.06,
    lat: 42.36,
    height: coverageFlyHeightM(60),
  });

  await app.moveCamera({ lat: 42.36, lon: -71.06, altitude: 100_000 });
  assert.equal(set.show, false);
  await app.moveCamera({ lat: 43.06, lon: -71.06, altitude: 100_000 });
  assert.equal(set.show, false, 'at 78 km the active feed is still held');
  await app.moveCamera({ lat: 44.4, lon: -71.06, altitude: 100_000 });
  assert.equal(set.show, true);

  await app.moveCamera({ lat: 44.4, lon: -71.06, altitude: 39_000 });
  assert.equal(set.show, false, 'under 40 km a dot would stand over the horizon');
  await app.moveCamera({ lat: 44.4, lon: -71.06, altitude: 40_000 });
  assert.equal(set.show, true);
});

test('in range of a feed a marker click does nothing: the markers are hidden', async (t) => {
  const app = harness(t, { altitude: ORBITAL_M });
  await app.enable();
  const set = coverageOf(app);
  const [markerId] = set.items.keys();
  await app.moveCamera({ altitude: 20_000 });
  app.click({ set: set.spec.id, id: markerId, surface: false });
  assert.equal(app.flights.length, 0);
});

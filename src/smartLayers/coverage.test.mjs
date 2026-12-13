import assert from 'node:assert/strict';
import test from 'node:test';
import { transitFeedsInRange } from '../data/transitFeeds.js';
import {
  DEFAULT_DATACENTER_LAND_EXTENTS,
  covers,
  lookAtPoint,
} from './coverage.js';

test('transit covers Boston, not London, and slack keeps it on 30 km past the edge', () => {
  const boston = { lat: 42.36, lon: -71.06 };
  assert.equal(covers('transit', boston), true);
  assert.equal(covers('transit', { lat: 51.507, lon: -0.128 }), false);

  // Pick a point just beyond the outermost Boston-area feed radius (~25-30 km past edge).
  const bostonFeeds = transitFeedsInRange(boston.lat, boston.lon, 0);
  assert.ok(bostonFeeds.length > 0);
  // Step eastward into the Atlantic until zero feeds cover without slack, then verify slack (+40 km) holds.
  let edge = null;
  for (let lon = -71.0; lon <= -68.0; lon += 0.05) {
    const point = { lat: 42.36, lon };
    if (
      !covers('transit', point, { on: false }) &&
      covers('transit', point, { on: true })
    ) {
      edge = point;
      break;
    }
  }
  assert.ok(edge, 'expected a slack zone outside the Boston transit feed edge');
  // 25-30 km further east from edge: confirm a point ~30 km past the last feed edge still holds with on:true.
  const justOffEdge = { lat: 42.36, lon: edge.lon + 0.2 };
  assert.equal(covers('transit', justOffEdge, { on: false }), false);
  assert.equal(covers('transit', justOffEdge, { on: true }), true);
});

test('bikeshare covers Manhattan and not the mid-Atlantic', () => {
  assert.equal(covers('bikeshare', { lat: 40.758, lon: -73.985 }), true);
  assert.equal(covers('bikeshare', { lat: 30.0, lon: -40.0 }), false);
});

test('rail covers US Northeast and European national corridors, not mid-Atlantic, with slack at edge', () => {
  assert.equal(covers('rail', { lat: 42.36, lon: -71.06 }), true);
  assert.equal(covers('rail', { lat: 40.75, lon: -73.98 }), true);
  assert.equal(covers('rail', { lat: 40.42, lon: -3.7 }), true); // Madrid (Renfe Cercanias)
  assert.equal(covers('rail', { lat: 59.91, lon: 10.75 }), true); // Oslo (Entur)
  assert.equal(covers('rail', { lat: 53.35, lon: -6.26 }), true); // Dublin (Irish Rail)
  assert.equal(covers('rail', { lat: 30.0, lon: -40.0 }), false);
  // Step east from Boston into the Atlantic until just outside rail coverage; +40 km slack holds it on.
  let edge = null;
  for (let lon = -71.0; lon <= -68.0; lon += 0.05) {
    const point = { lat: 42.36, lon };
    if (
      !covers('rail', point, { on: false }) &&
      covers('rail', point, { on: true })
    ) {
      edge = point;
      break;
    }
  }
  assert.ok(edge, 'expected a slack zone outside the Boston rail feed edge');
});

test('weather-radar covers Kansas and not Paris, with host overrides', () => {
  assert.equal(covers('weather-radar', { lat: 39.0, lon: -98.0 }), true);
  assert.equal(covers('weather-radar', { lat: 48.856, lon: 2.352 }), false);
  // Host override replaces the built-in extent.
  assert.equal(
    covers(
      'weather-radar',
      { lat: 48.856, lon: 2.352 },
      {
        overrides: {
          'weather-radar': [{ west: -5, south: 42, east: 10, north: 52 }],
        },
      },
    ),
    true,
  );
});

test('weather-lightning covers GOES GLM Americas/Pacific/Atlantic (160°E–15°W, 57°S–57°N) across dateline', () => {
  // Americas + Hawaii + Fiji (across antimeridian) + eastern Atlantic inside GLM.
  assert.equal(covers('weather-lightning', { lat: 42.36, lon: -71.06 }), true);
  assert.equal(covers('weather-lightning', { lat: 21.31, lon: -157.86 }), true);
  assert.equal(covers('weather-lightning', { lat: -18.14, lon: 178.44 }), true);
  assert.equal(covers('weather-lightning', { lat: 16.0, lon: -24.0 }), true);
  // Europe, Australia, Japan, and high-latitude Alaska outside GLM.
  assert.equal(
    covers('weather-lightning', { lat: 51.507, lon: -0.128 }),
    false,
  );
  assert.equal(covers('weather-lightning', { lat: 48.856, lon: 2.352 }), false);
  assert.equal(
    covers('weather-lightning', { lat: -33.86, lon: 151.21 }),
    false,
  );
  assert.equal(covers('weather-lightning', { lat: 35.68, lon: 139.69 }), false);
  assert.equal(
    covers('weather-lightning', { lat: 64.84, lon: -147.72 }),
    false,
  );
  // Hysteresis slack holds 0.5° past the eastern and dateline-west edges when already on.
  assert.equal(
    covers('weather-lightning', { lat: 10.0, lon: -14.5 }, { on: false }),
    false,
  );
  assert.equal(
    covers('weather-lightning', { lat: 10.0, lon: -14.5 }, { on: true }),
    true,
  );
  assert.equal(
    covers('weather-lightning', { lat: 10.0, lon: 159.5 }, { on: false }),
    false,
  );
  assert.equal(
    covers('weather-lightning', { lat: 10.0, lon: 159.5 }, { on: true }),
    true,
  );
});

test('fire-perimeters covers California, Alaska and Hawaii, not Alberta', () => {
  assert.equal(covers('fire-perimeters', { lat: 37.77, lon: -122.42 }), true);
  assert.equal(covers('fire-perimeters', { lat: 64.84, lon: -147.72 }), true);
  assert.equal(covers('fire-perimeters', { lat: 21.31, lon: -157.86 }), true);
  assert.equal(covers('fire-perimeters', { lat: 53.54, lon: -113.49 }), false);
});

test('lookAtPoint uses viewRectangle centre when compact and falls back to pose', () => {
  assert.deepEqual(
    lookAtPoint({
      viewRectangle: () => ({ west: -72, south: 41, east: -70, north: 43 }),
      pose: () => ({ lat: 0, lon: 0, height: 1000 }),
    }),
    { lat: 42, lon: -71 },
  );
  // Wide view rectangle (> 60 deg) falls back to pose.
  assert.deepEqual(
    lookAtPoint({
      viewRectangle: () => ({ west: -120, south: 10, east: 20, north: 60 }),
      pose: () => ({ lat: 37.5, lon: -122.0, height: 12_000_000 }),
    }),
    { lat: 37.5, lon: -122.0 },
  );
  // Missing viewRectangle falls back to pose.
  assert.deepEqual(
    lookAtPoint({
      viewRectangle: () => null,
      pose: () => ({ lat: 42.36, lon: -71.06, height: 5000 }),
    }),
    { lat: 42.36, lon: -71.06 },
  );
});

test('local-datacenters is covered over land, Iceland included, and never over open ocean', () => {
  const covered = (lat, lon, on = false) =>
    covers('local-datacenters', { lat, lon }, { on });
  for (const [name, lat, lon] of [
    ['Ashburn', 39.04, -77.49],
    ['Austin', 30.27, -97.74],
    ['Reykjavik', 64.13, -21.9],
    ['Frankfurt', 50.11, 8.68],
    ['Singapore', 1.35, 103.82],
    ['Sydney', -33.87, 151.21],
    ['Sao Paulo', -23.55, -46.63],
    ['Johannesburg', -26.2, 28.05],
  ]) {
    assert.equal(covered(lat, lon), true, name);
  }
  for (const [name, lat, lon] of [
    ['mid-Atlantic', 35, -40],
    ['mid-Pacific', -10, -140],
    ['southern Indian Ocean', -40, 80],
    ['Southern Ocean', -65, 0],
  ]) {
    assert.equal(covered(lat, lon), false, name);
    assert.equal(covered(lat, lon, true), false, `${name}, already on`);
  }
  // Fires keep their own envelope: Iceland is outside it.
  assert.equal(covers('local-firms', { lat: 64.13, lon: -21.9 }), false);
  assert.equal(DEFAULT_DATACENTER_LAND_EXTENTS.length, 6);
  // An owned layer holds 2 degrees past an edge and through an unknown view.
  assert.equal(covered(35, -51), false);
  assert.equal(covered(35, -51, true), true);
  assert.equal(covers('local-datacenters', null), false);
  assert.equal(covers('local-datacenters', null, { on: true }), true);
});

test('Street Traffic skips remote ocean stops and keeps populated coasts and islands', async () => {
  for (const [lat, lon] of [
    [-28, -24],
    [0, -145],
    [-38, -140],
    [35, -40],
    [36, -145],
    [-32, 88],
  ]) {
    assert.equal(covers('traffic', { lat, lon }), false);
    assert.equal(covers('traffic', { lat, lon }, { on: true }), false);
  }
  const { places } = (
    await import('../data/local_data/natural_earth/populated_places.json', {
      with: { type: 'json' },
    })
  ).default;
  for (const [name, lat, lon] of places) {
    if (lat < -60) continue;
    assert.ok(covers('traffic', { lat, lon }), name);
  }
  for (const [lat, lon] of [
    [21.3, -157.86],
    [-20.16, 57.5],
    [-17.55, -149.56],
    [1.87, -157.4],
    [-25.07, -130.1],
    [32.65, -16.91],
    [60.17, 24.94],
  ]) {
    assert.ok(covers('traffic', { lat, lon }));
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { passBands } from './passBand.js';

// A northbound track along the prime meridian, a point every degree.
const track = Array.from({ length: 41 }, (_, index) => ({
  lat: index - 20,
  lon: 0,
}));
const centre = { lat: 0, lon: 1.35 };
const KM_PER_DEG = 111.195;

test('a radar’s band runs beside the track on the side it looks to, only near the place', () => {
  const [ring, ...rest] = passBands(
    track,
    { inner_km: 100, outer_km: 200, side: 'right' },
    centre,
  );
  assert.equal(rest.length, 0);
  assert.deepEqual(ring[0], ring.at(-1), 'closed');
  const lons = ring.map((point) => point.lon);
  // Right of a northbound track is east, between 100 and 200 km out.
  assert.ok(
    Math.min(...lons) > 100 / KM_PER_DEG - 0.05,
    `${Math.min(...lons)}`,
  );
  assert.ok(
    Math.max(...lons) < 200 / KM_PER_DEG + 0.05,
    `${Math.max(...lons)}`,
  );
  // Within the field, the place's reach and 300 km of the place: not the
  // whole 4,400 km of track.
  const lats = ring.map((point) => point.lat);
  assert.ok(Math.max(...lats) < 5 && Math.min(...lats) > -5, `${lats}`);
  const left = passBands(
    track,
    { inner_km: 100, outer_km: 200, side: 'left' },
    centre,
  );
  assert.ok(left[0].every((point) => point.lon < 0));
});

test('a field on both sides draws two bands; a swath one band across the track', () => {
  const both = passBands(
    track,
    { inner_km: 100, outer_km: 200, side: null },
    centre,
  );
  assert.equal(both.length, 2);
  const [swath] = passBands(
    track,
    { inner_km: 0, outer_km: 145, side: null },
    centre,
  );
  const lons = swath.map((point) => point.lon);
  assert.ok(Math.min(...lons) < -1 && Math.max(...lons) > 1);
});

test('no band far from the place, for a broken field, or over ±180°', () => {
  const field = { inner_km: 100, outer_km: 200, side: 'right' };
  assert.deepEqual(passBands(track, field, { lat: 0, lon: 60 }), []);
  assert.deepEqual(passBands(track, { ...field, outer_km: 50 }, centre), []);
  assert.deepEqual(passBands([], field, centre), []);
  assert.deepEqual(passBands(track, field, null), []);
  // A swath centred on a track along 179.5° E straddles 180°.
  const dateline = track.map((point) => ({ ...point, lon: 179.5 }));
  assert.deepEqual(
    passBands(
      dateline,
      { inner_km: 0, outer_km: 145, side: null },
      { lat: 0, lon: 179.9 },
    ),
    [],
    'the map would draw it the long way round',
  );
  // A band wholly past 180° is drawn, its longitudes wrapped.
  const [east] = passBands(dateline, field, { lat: 0, lon: -179 });
  assert.ok(east.every((point) => point.lon > -179.7 && point.lon < -178.6));
  // A track whose longitudes run on past 180° is drawn where it is.
  const past = track.map((point) => ({ ...point, lon: 200 }));
  const [ring] = passBands(past, field, { lat: 0, lon: -158.5 });
  assert.ok(ring.every((point) => point.lon > -160 && point.lon < -157));
});

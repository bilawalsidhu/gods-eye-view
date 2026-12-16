import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROXIMATE_STRAITS,
  circleFromExtent,
  findApproximateStrait,
} from './approximateStraits.js';
import { findNaturalRegion } from './naturalEarthRegions.js';
import { greatCircleKm } from '../geoDistance.js';

test('straits the marine pack lacks resolve to a curated centre and radius', () => {
  for (const [query, name] of [
    ['Strait of Hormuz', 'Strait of Hormuz'],
    ['the Strait of Hormuz', 'Strait of Hormuz'],
    ['Hormuz Strait', 'Strait of Hormuz'],
    ['Straits of Hormuz', 'Strait of Hormuz'],
    ['Strait of Dover', 'Strait of Dover'],
    ['Dover Strait', 'Strait of Dover'],
    ['Kerch Strait', 'Kerch Strait'],
    ['Strait of Messina', 'Strait of Messina'],
    ['Strait of Otranto', 'Strait of Otranto'],
    ['Lombok Strait', 'Lombok Strait'],
    ['Sunda Strait', 'Sunda Strait'],
    ['Luzon Strait', 'Luzon Strait'],
    ['Drake Passage', 'Drake Passage'],
  ]) {
    const strait = findApproximateStrait(query);
    assert.equal(strait?.name, name, query);
    assert.ok(strait.radiusKm > 0, query);
    assert.ok(Number.isFinite(strait.center.lat), query);
  }
  const hormuz = findApproximateStrait('Strait of Hormuz');
  assert.ok(
    greatCircleKm(hormuz.center, { lat: 26.57, lon: 56.25 }) < hormuz.radiusKm,
  );
  for (const query of ['Hormuz', 'Strait of Ormuz'])
    assert.equal(findApproximateStrait(query)?.name, 'Strait of Hormuz', query);
  // A bare name that is also a town or an island stays that place.
  // "Pas-de-Calais" is also the French department.
  for (const query of [
    'Dover',
    'Messina',
    'Kerch',
    'Sunda',
    'Lombok',
    'Pas-de-Calais',
    'Pas de Calais',
  ])
    assert.equal(findApproximateStrait(query), null, query);
  assert.equal(findApproximateStrait(''), null);
  assert.equal(findApproximateStrait('Texas'), null);
});

test('no curated strait shadows a polygon the marine pack has', async () => {
  for (const strait of APPROXIMATE_STRAITS)
    assert.equal(await findNaturalRegion(strait.name), null, strait.name);
});

test('a geocoder extent becomes a circle that holds the whole box', () => {
  const box = {
    low: { latitude: 26, longitude: 55.8 },
    high: { latitude: 27, longitude: 56.8 },
  };
  const circle = circleFromExtent(box);
  assert.deepEqual(circle.center, { lat: 26.5, lon: 56.3 });
  for (const corner of [
    { lat: 26, lon: 55.8 },
    { lat: 27, lon: 56.8 },
    { lat: 26, lon: 56.8 },
    { lat: 27, lon: 55.8 },
  ])
    assert.ok(greatCircleKm(circle.center, corner) <= circle.radiusKm + 1e-9);
  assert.ok(circle.radiusKm > 70 && circle.radiusKm < 80, `${circle.radiusKm}`);

  // Across 180°, the short way round.
  const dateline = circleFromExtent({
    low: { latitude: -1, longitude: 179 },
    high: { latitude: 1, longitude: -179 },
  });
  assert.ok(Math.abs(Math.abs(dateline.center.lon) - 180) < 1e-9);
  assert.ok(dateline.radiusKm < 200);

  // A long thin box (a river's) is mostly not the feature: no circle.
  assert.equal(
    circleFromExtent({
      low: { latitude: 51.4, longitude: -2.03 },
      high: { latitude: 51.75, longitude: 0.9 },
    }),
    null,
    'the Thames extent is about 5:1',
  );

  assert.equal(circleFromExtent(null), null, 'no extent, no circle');
  assert.equal(
    circleFromExtent({ low: { latitude: 1, longitude: 2 }, high: null }),
    null,
  );
  assert.equal(
    circleFromExtent({
      low: { latitude: 1, longitude: 2 },
      high: { latitude: 1, longitude: 2 },
    }),
    null,
    'a point is not an extent',
  );
  assert.equal(
    circleFromExtent({
      low: { latitude: -60, longitude: 120 },
      high: { latitude: 60, longitude: -70 },
    }),
    null,
    'an ocean-sized box is too coarse for a circle',
  );
});

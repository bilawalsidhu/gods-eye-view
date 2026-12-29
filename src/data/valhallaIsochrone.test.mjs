// src/data/valhallaIsochrone.test.mjs — the area within a travel time: what
// Valhalla is asked, its answer as one ring, and the box it sends where there
// is no road.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isochroneRequest, projectIsochrone } from './valhallaIsochrone.js';

const HERE = [10, 53.55];
/** A closed ring of `corners` round `center`, `degrees` out, a little rough. */
const round = (corners, degrees, [lon, lat] = HERE) => {
  const ring = Array.from({ length: corners }, (_, i) => {
    const turn = (i / corners) * 2 * Math.PI;
    const far = degrees * (1 + 0.05 * Math.sin(i * 1.7));
    return [lon + far * Math.cos(turn), lat + far * Math.sin(turn)];
  });
  return [...ring, ring[0]];
};
const answer = (...rings) => ({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { contour: 15 },
      geometry:
        rings.length === 1
          ? { type: 'Polygon', coordinates: rings }
          : {
              type: 'MultiPolygon',
              coordinates: rings.map((ring) => [ring]),
            },
    },
  ],
});
const asked = { profile: 'foot', point: HERE, minutes: 15 };

test('the request asks for one filled contour, and a drive for what it avoids', () => {
  assert.deepEqual(isochroneRequest(asked), {
    locations: [{ lat: 53.55, lon: 10 }],
    costing: 'pedestrian',
    contours: [{ time: 15 }],
    polygons: true,
  });
  const drive = { ...asked, profile: 'car', avoid: ['ferries'] };
  assert.equal(isochroneRequest(drive).costing, 'auto');
  assert.equal(isochroneRequest(drive).costing_options.auto.use_ferry, 0);
  assert.equal(
    'costing_options' in isochroneRequest({ ...asked, avoid: ['ferries'] }),
    false,
  );
});

test('an answer is one closed ring around the place', () => {
  const area = projectIsochrone(answer(round(40, 0.02)), asked);
  assert.equal(area.ok, true);
  assert.equal(area.minutes, 15);
  assert.equal(area.profile, 'foot');
  assert.deepEqual(area.ring[0], area.ring.at(-1));
  assert.equal(area.ring.length, 41);
});

test('an outline of thousands of corners is simplified', () => {
  const area = projectIsochrone(answer(round(5000, 0.5)), asked);
  assert.ok(area.ring.length <= 601, String(area.ring.length));
  assert.ok(area.ring.length > 20, String(area.ring.length));
  assert.deepEqual(area.ring[0], area.ring.at(-1));
});

test('of several parts the longest outline is taken', () => {
  const area = projectIsochrone(answer(round(8, 0.01), round(60, 0.03)), asked);
  assert.equal(area.ring.length, 61);
});

test('with no road near the place there is no area', () => {
  // The small box Valhalla sends for a point in open sea.
  assert.equal(projectIsochrone(answer(round(6, 0.0009)), asked), null);
  // An area that starts at a road far from the place.
  assert.equal(
    projectIsochrone(answer(round(40, 0.02, [10.2, 53.55])), asked),
    null,
  );
  for (const none of [null, {}, { features: [] }, answer([[1, 2]])])
    assert.equal(projectIsochrone(none, asked), null);
});

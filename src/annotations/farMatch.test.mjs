// A named place found only far from the view is reported, with its full
// place text and distance, and resolves when far places are allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_SOURCE_METHODS } from '../sources/featureSource.js';
import { createAnnotationResolver } from './resolver.js';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';

function viewerAt(lat, lon, height = 3000) {
  return bindFakeCesiumCamera({
    camera: {
      positionCartographic: {
        latitude: (lat * Math.PI) / 180,
        longitude: (lon * Math.PI) / 180,
        height,
      },
    },
  });
}

/** A resolver with place search only and no outline source. */
function harness(places, textHits = []) {
  const featureSource = {};
  for (const method of FEATURE_SOURCE_METHODS)
    featureSource[method] = async () => ({ code: 'OVERPASS_NOT_CONFIGURED' });
  const geocodes = [];
  const placeSearch = {
    async geocode(query) {
      geocodes.push(query);
      return { place: places[query] || null, answered: true };
    },
    async textSearch() {
      return textHits;
    },
  };
  const { resolveAnnotationTarget } = createAnnotationResolver({
    featureSource,
    // The remaining ladder (tiles, guarded Nominatim) has nothing either.
    outlineRungs: { resolve: (_ctx, { base }) => base() },
  });
  const resolve = (target, viewer, extra = {}) =>
    resolveAnnotationTarget({
      placeSearch,
      viewer,
      target,
      footprint: true,
      deferFootprint: true,
      ...extra,
    });
  return { resolve, geocodes };
}

const AUSTIN = viewerAt(30.2672, -97.7431);

const US_CAPITOL = {
  lat: 38.8899,
  lng: -77.0091,
  name: 'United States Capitol',
  label: 'United States Capitol, Washington, DC, United States',
  types: ['tourism'],
};

test('a far match is refused near the view and reported with its place and distance', async () => {
  const { resolve } = harness({ 'the Capitol': US_CAPITOL });
  const reported = [];
  const near = await resolve('the Capitol', AUSTIN, {
    footprint: false,
    onFarMatch: (match) => reported.push(match),
  });
  assert.equal(near, null);
  assert.equal(reported.length, 1);
  assert.equal(
    reported[0].name,
    'United States Capitol, Washington, DC, United States',
  );
  assert.ok(
    reported[0].distanceKm > 2000 && reported[0].distanceKm < 2200,
    `${reported[0].distanceKm} km`,
  );

  reported.length = 0;
  const far = await resolve('the Capitol', AUSTIN, {
    footprint: false,
    allowDistant: true,
    onFarMatch: (match) => reported.push(match),
  });
  assert.equal(far?.lat, US_CAPITOL.lat);
  assert.deepEqual(reported, []);
});

test('a Places match beyond the trust bound, with no geocode, is reported far', async () => {
  // A monument name: Places is asked first, and its only match is in Paris.
  const { resolve } = harness({}, [
    {
      latitude: 48.8584,
      longitude: 2.2945,
      name: 'Eiffel Tower',
      types: ['tourist_attraction'],
    },
  ]);
  const reported = [];
  const near = await resolve('the Eiffel Tower monument', AUSTIN, {
    footprint: false,
    entityKind: 'point_feature',
    onFarMatch: (match) => reported.push(match),
  });
  assert.equal(near, null);
  assert.equal(reported.length, 1);
  assert.match(reported[0].name, /Eiffel Tower/);
  assert.ok(reported[0].distanceKm > 8000, `${reported[0].distanceKm} km`);
});

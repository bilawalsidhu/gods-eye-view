// Named places resolve and areas still draw when no outline source is
// configured: place search answers names, and an area with nothing to trace
// becomes an approximate circle around the place rather than a failure.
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

const CAPITOL = {
  lat: 30.2747,
  lng: -97.7404,
  name: 'Texas State Capitol',
  label: 'Texas State Capitol, Austin, Texas',
  types: ['tourism'],
};

/** A resolver with place search only: every outline lookup is unavailable. */
function harness(places) {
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
      return [];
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

test('a grounds ask the geocoder has no match for anchors on the place itself', async () => {
  const { resolve, geocodes } = harness({ 'Texas State Capitol': CAPITOL });
  const resolved = await resolve('Texas State Capitol grounds', AUSTIN, {
    entityKind: 'district',
    intent: 'around_the_thing',
  });
  assert.ok(resolved, 'anchored');
  assert.equal(resolved.lat, CAPITOL.lat);
  assert.equal(resolved.lon, CAPITOL.lng);
  assert.deepEqual(geocodes, [
    'Texas State Capitol grounds',
    'Texas State Capitol',
  ]);
  // Nothing can trace the grounds: an approximate circle, not a bare point.
  const outline = await resolved.resolveOutline();
  assert.equal(outline?.synthesized, true);
  assert.ok(outline.ring.length > 8);
});

test('compound grounds draw an approximate circle with no outline source', async () => {
  const { resolve } = harness({ 'Texas State Capitol': CAPITOL });
  const resolved = await resolve('Texas State Capitol', AUSTIN, {
    entityKind: 'compound',
  });
  const outline = await resolved.resolveOutline();
  assert.equal(outline?.synthesized, true);
  assert.equal(outline.footprintKind, 'area');
});

test('a building with no outline source stays a marked point', async () => {
  const { resolve } = harness({ 'Texas State Capitol': CAPITOL });
  const resolved = await resolve('Texas State Capitol', AUSTIN, {
    entityKind: 'building',
  });
  assert.equal(resolved.lat, CAPITOL.lat);
  const outline = await resolved.resolveOutline();
  assert.equal(outline?.ring, undefined, 'no traced shape is invented');
});

test('a far named place is refused near the view and resolves when allowed', async () => {
  const eiffel = {
    lat: 48.8584,
    lng: 2.2945,
    name: 'Eiffel Tower',
    label: 'Eiffel Tower, Paris',
    types: ['tourism'],
  };
  const { resolve } = harness({ 'Eiffel Tower': eiffel });
  assert.equal(
    await resolve('Eiffel Tower', AUSTIN, { footprint: false }),
    null,
  );
  const far = await resolve('Eiffel Tower', AUSTIN, {
    footprint: false,
    allowDistant: true,
  });
  assert.equal(far?.lat, eiffel.lat);
});

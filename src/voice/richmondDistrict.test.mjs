// "Richmond" over San Francisco resolves to the bundled Richmond District without a level.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FEATURE_SOURCE_METHODS } from '../sources/featureSource.js';
import { createAnnotationResolver } from '../annotations/resolver.js';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { createVoiceAreas } from './areaActions.js';

function viewerAt(lat, lon, height) {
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
function areasAt(viewer) {
  const featureSource = {};
  for (const m of FEATURE_SOURCE_METHODS) featureSource[m] = async () => null;
  const placeSearch = {
    async geocode() {
      return { place: null };
    },
    async textSearch() {
      return [];
    },
  };
  const annotationResolver = createAnnotationResolver({ featureSource });
  return createVoiceAreas({
    viewer,
    placeSearch,
    annotationResolver,
    findRegion: async () => null,
    findAdminCandidates: async () => [],
  });
}
test('Richmond over SF resolves to Richmond District without a level', async () => {
  const areas = areasAt(viewerAt(37.78, -122.48, 3000));
  const r = await areas.resolveAreaAction({ query: 'Richmond', draw: false });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.name, 'Richmond District');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPanoramaxProvider } from './index.js';
import { createPanoramaxSource } from './source.js';
import { stacItem } from '../../../../testSupport/panoramaxFixtures.mjs';

const ORIGIN = { lon: 2.3495, lat: 48.8874 };

test('a server error on the clicked sequence’s box search still falls back to a nearby photo of another sequence', async () => {
  const other = stacItem({ id: 'other-0', sequenceId: 'other', ...ORIGIN });
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.searchParams.get('collections') === 'clicked') {
      if (u.searchParams.has('bbox'))
        return new Response('oops', { status: 500 });
      return new Response(
        JSON.stringify({ type: 'FeatureCollection', features: [] }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ type: 'FeatureCollection', features: [other] }),
      { status: 200 },
    );
  };
  const definition = createPanoramaxProvider({
    source: createPanoramaxSource({ fetchImpl }),
    viewerOptions: {
      load: async (url) => ({ src: url }),
      createRenderer: () => {
        throw new Error('no WebGL');
      },
    },
  });
  const instance = definition.create({
    services: {},
    getFilter: () => ({ pano: 'all', sinceMs: null }),
    isActive: () => true,
    notify() {},
    actions: {
      openImage: async () => true,
      openNearest() {},
      reportError() {},
    },
  });
  assert.equal(
    await instance.nearestImage(ORIGIN, { sequenceId: 'clicked' }),
    'other-0',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPanoramaxProvider } from './index.js';
import { createPanoramaxSource } from './source.js';

const ORIGIN = { lon: 2.3495, lat: 48.8874 };
test('a failed clicked-sequence search does not turn into a conclusive no-imagery result', async () => {
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.searchParams.get('collections') === 'clicked')
      return new Response('oops', { status: 500 });
    return new Response(
      JSON.stringify({ type: 'FeatureCollection', features: [] }),
      { status: 200 },
    );
  };
  const instance = createPanoramaxProvider({
    source: createPanoramaxSource({ fetchImpl }),
    viewerOptions: {
      load: async (url) => ({ src: url }),
      createRenderer: () => {
        throw new Error('no WebGL');
      },
    },
  }).create({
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
  await assert.rejects(
    instance.nearestImage(ORIGIN, { sequenceId: 'clicked' }),
    'an empty narrower fallback keeps the failure retryable',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPanoramaxProvider } from './index.js';
import { createPanoramaxSource } from './source.js';

const ORIGIN = { lon: 2.3495, lat: 48.8874 };
function setup(order) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    const clicked = u.searchParams.get('collections') === 'clicked';
    calls.push(clicked ? 'clicked' : 'free');
    if (clicked) {
      const box = u.searchParams.has('bbox');
      const delayed = order === '500-first' ? box : !box;
      if (delayed) await new Promise((r) => setTimeout(r, 30));
      if (!box) return new Response('oops', { status: 500 });
      return new Response('slow down', {
        status: 429,
        headers: { 'Retry-After': '120' },
      });
    }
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
  return { instance, calls };
}
for (const order of ['500-first', '429-first']) {
  test(`a 429 on the clicked sequence stops the fallback (${order})`, async () => {
    const { instance, calls } = setup(order);
    await assert.rejects(
      instance.nearestImage(ORIGIN, { sequenceId: 'clicked' }),
      { status: 429 },
    );
    assert.equal(
      calls.filter((c) => c === 'free').length,
      0,
      'no unrestricted search after a 429',
    );
  });
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPanoramaxProvider } from './index.js';
import { createPanoramaxSource } from './source.js';
import { stacItem } from '../../../../testSupport/panoramaxFixtures.mjs';
import { probeCities } from '../../cityMarkers.js';

function provider(source) {
  const definition = createPanoramaxProvider({
    source,
    viewerOptions: {
      load: async (url) => ({ src: url }),
      createRenderer: () => {
        throw new Error('no WebGL in Node');
      },
    },
  });
  return definition.create({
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
}

test('a refused box search with an empty directional search leaves the city unresolved and stops the probes', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('bbox=')
      ? new Response('busy', { status: 429, headers: { 'Retry-After': '600' } })
      : new Response(
          JSON.stringify({ type: 'FeatureCollection', features: [] }),
          { status: 200 },
        );
  const panoramax = provider(createPanoramaxSource({ fetchImpl }));
  const cities = [
    { id: 'Q90', name: 'Paris', lat: 48.8566, lon: 2.3522 },
    { id: 'Q456', name: 'Lyon', lat: 45.764, lon: 4.8357 },
  ];
  const answers = [];
  await assert.rejects(
    probeCities(cities, panoramax, {
      onAnswer: (city, has) => answers.push([city.id, has]),
    }),
    (error) => error.status === 429 && error.retryAfterSec === 300,
    'the refusal reaches the city worker with the provider’s five-minute maximum wait',
  );
  assert.deepEqual(answers, [], 'no city is recorded as having no imagery');
});

test('a partial refusal keeps confirmed cities and stops asking new ones', async () => {
  const cities = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    lat: 1,
    lon: i,
  }));
  const visits = [];
  const answers = [];
  const source = createPanoramaxSource({
    fetchImpl: async (url) => {
      const params = new URL(url).searchParams;
      if (params.has('bbox'))
        return new Response(null, {
          status: 429,
          headers: { 'Retry-After': '90' },
        });
      visits.push(params.get('place_position'));
      return Response.json({ features: [{ id: 'photo' }] });
    },
  });
  await assert.rejects(
    probeCities(cities, provider(source), {
      onAnswer: (city, has) => answers.push([city.id, has]),
    }),
    { status: 429, retryAfterSec: 90 },
  );
  assert.equal(visits.length, 1, 'queued cities never contact the busy API');
  assert.deepEqual(answers, [['0', true]], 'the in-flight picture is kept');
});

test('a clicked sequence cannot bypass a refusal with a picture outside the radius', async () => {
  const requests = [];
  const source = createPanoramaxSource({
    fetchImpl: async (url) => {
      const params = new URL(url).searchParams;
      requests.push(params.get('collections'));
      if (!params.has('bbox'))
        return new Response(null, {
          status: 429,
          headers: { 'Retry-After': '90' },
        });
      // Inside the 50 m search box, more than 50 m from its centre.
      const corner = stacItem({
        id: 'corner',
        sequenceId: 'clicked',
        lat: 0.00043,
        lon: 0.00043,
      });
      return Response.json({ features: [corner] });
    },
  });
  await assert.rejects(
    provider(source).nearestImage(
      { lat: 0, lon: 0 },
      { sequenceId: 'clicked' },
    ),
    { status: 429, retryAfterSec: 90 },
  );
  assert.deepEqual(requests, ['clicked', 'clicked']);
});

test('concurrent refusals hold queued and new searches until the longest wait expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const requests = [];
  const waiting = [];
  const source = createPanoramaxSource({
    fetchImpl: async (url) => {
      requests.push(url);
      if (requests.length <= 2)
        return new Promise((resolve) => waiting.push(resolve));
      return Response.json({ features: [{ id: 'after' }] });
    },
  });
  const cities = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    lat: 1,
    lon: i,
  }));
  const probing = probeCities(cities, provider(source));
  await new Promise(setImmediate);
  assert.equal(requests.length, 2);
  waiting[0](
    new Response(null, { status: 429, headers: { 'Retry-After': '10' } }),
  );
  await new Promise(setImmediate);
  waiting[1](
    new Response(null, { status: 503, headers: { 'Retry-After': '300' } }),
  );
  await assert.rejects(probing, { status: 429, retryAfterSec: 300 });
  assert.equal(requests.length, 2);
  t.mock.timers.tick(121_000);
  await assert.rejects(source.getItem('after'), {
    status: 503,
    retryAfterSec: 179,
  });
  assert.equal(requests.length, 2);
  t.mock.timers.tick(179_000);
  assert.equal((await source.getItem('after')).id, 'after');
  assert.equal(requests.length, 3);
});

test('cancelling a city probe after a refusal leaves the search hold in force', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const observed = Promise.withResolvers();
  let calls = 0;
  const source = createPanoramaxSource({
    fetchImpl: async (url, { signal }) => {
      calls++;
      if (calls === 1)
        return new Response(null, {
          status: 429,
          headers: { 'Retry-After': '240' },
        });
      if (calls === 2)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          }),
        );
      return Response.json({ features: [] });
    },
  });
  const controller = new AbortController();
  const checking = provider(source).hasImageryNear(
    { lat: 1, lon: 2 },
    {
      signal: controller.signal,
      onSearchError: observed.resolve,
    },
  );
  await observed.promise;
  controller.abort();
  await assert.rejects(checking, { name: 'AbortError' });
  await assert.rejects(source.getItem('next'), {
    status: 429,
    retryAfterSec: 240,
  });
  assert.equal(calls, 2);
});

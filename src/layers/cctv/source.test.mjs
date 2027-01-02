import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvSource, createCctvLayer } from './index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const camera = {
  id: 'pack/camera ?x',
  name: 'Camera & road',
  city: 'Austin',
  lat: 30.267,
  lon: -97.744,
  headingDeg: 45,
  fovDeg: 60,
  pitchDeg: -12,
};

test('camera catalog and health use fixed source routes and caller cancellation', async () => {
  const calls = [];
  const source = createCctvSource({
    fetchImpl: async (path, options) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          path.endsWith('/sources') ? { sources: [] } : { cameras: [] },
        ),
      );
    },
  });
  const controller = new AbortController();
  await source.getCatalog({ signal: controller.signal });
  await source.getHealth({ signal: controller.signal });
  assert.deepEqual(
    calls.map((call) => call.path),
    ['/api/cctv/sources', '/api/cctv/health'],
  );
  for (const { options } of calls) {
    assert.equal(options.signal, controller.signal);
    assert.equal(options.cache, 'no-store');
  }
});

test('camera sources reject malformed snapshots and failures', async () => {
  for (const method of ['getCatalog', 'getHealth']) {
    const malformed = createCctvSource({
      fetchImpl: async () => new Response('{}'),
    });
    await assert.rejects(malformed[method](), /Malformed camera/);
    const denied = createCctvSource({
      fetchImpl: async () => new Response('', { status: 403 }),
    });
    await assert.rejects(denied[method](), /HTTP 403/);
  }
});

test('cancellation while reading a camera response body prevents publication', async () => {
  const controller = new AbortController();
  const source = createCctvSource({
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        controller.abort();
        return { sources: [] };
      },
    }),
  });
  await assert.rejects(source.getCatalog({ signal: controller.signal }), {
    name: 'AbortError',
  });
});

test('frame and media URLs preserve registered camera identity and encoded metadata', () => {
  const source = createCctvSource();
  const frame = new URL(source.getFrameUrl(camera), 'https://example.test');
  const media = new URL(source.getMediaUrl(camera), 'https://example.test');
  assert.equal(
    frame.pathname,
    '/api/cctv/frame/' + encodeURIComponent(camera.id),
  );
  assert.equal(
    media.pathname,
    '/api/cctv/media/' + encodeURIComponent(camera.id),
  );
  assert.equal(frame.searchParams.get('label'), camera.name);
  assert.equal(frame.searchParams.get('city'), camera.city);
  assert.equal(frame.searchParams.has('lat'), false);
  assert.equal(frame.searchParams.has('lon'), false);
  assert.equal(frame.searchParams.get('heading'), '45');
  assert.equal(frame.searchParams.get('pitch'), '-12');
  assert.deepEqual([...media.searchParams.keys()], ['ts']);
});

test('link-only cameras do not request frames or create media URLs', async () => {
  const source = createCctvSource({ fetchImpl: () => assert.fail('unexpected fetch') });
  const camera = { id: 'external-camera', feedType: 'link' };
  assert.equal(source.getFrameUrl(camera), '');
  assert.equal(source.getMediaUrl(camera), '');
  await assert.rejects(source.getFrame(camera), /only on the provider site/);
});

test('media URLs carry the live-stream grant from the latest catalog', async () => {
  let grant = '00000000-0000-4000-8000-000000000001';
  const source = createCctvSource({
    fetchImpl: async () =>
      new Response(JSON.stringify({ sources: [], hlsGrant: grant })),
  });
  const grantIn = () =>
    new URL(
      source.getMediaUrl(camera),
      'https://example.test',
    ).searchParams.get('grant');
  await source.getCatalog();
  assert.equal(grantIn(), grant);
  // A restarted server issues a new grant; the next catalog read picks it up.
  grant = '00000000-0000-4000-8000-000000000002';
  await source.getCatalog();
  assert.equal(grantIn(), grant);
});

test('camera construction is inert and destruction cancels a pending catalog and its visibility listener', async (t) => {
  const original = globalThis.document;
  const listeners = new Set();
  globalThis.document = {
    addEventListener(type, handler) {
      if (type === 'visibilitychange') listeners.add(handler);
    },
    removeEventListener(type, handler) {
      if (type === 'visibilitychange') listeners.delete(handler);
    },
  };
  t.after(() => {
    globalThis.document = original;
  });
  const noop = () => {};
  const services = {
    overlays: {
      clearOverlaySource: noop,
      hitTestWorldOverlay: noop,
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
    },
    sprites: {},
    activation: {},
    locations: {},
    picking: { unregisterPickOwner: noop },
    terrain: {},
    ground: {},
    mesh: {},
    focus: {},
    render: { releaseContinuousRender: noop },
  };
  let resolveCatalog;
  let signal;
  const source = {
    ...createCctvSource(),
    getCatalog(options) {
      signal = options.signal;
      return new Promise((resolve) => {
        resolveCatalog = resolve;
      });
    },
  };
  const a = createCctvLayer({ services, source });
  const b = createCctvLayer({ services, source });
  assert.equal(listeners.size, 0);
  const viewer = {};
  const { unbind } = bindFakeDraw(viewer);
  t.after(unbind);
  const initializing = a.init(viewer);
  assert.equal(listeners.size, 1);
  assert.equal(signal.aborted, false);
  a.destroy(viewer);
  assert.equal(listeners.size, 0);
  assert.equal(signal.aborted, true);
  resolveCatalog({ sources: [] });
  await assert.rejects(initializing, { name: 'AbortError' });
  assert.equal(a.getStats().count, 0);
  assert.equal(b.getStats().count, 0);
});

test('frames are read through the registered frame endpoint', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
  const requested = [];
  const source = createCctvSource({
    fetchImpl: async (url, init) => {
      requested.push({ url, cache: init.cache });
      return new Response(png, {
        headers: { 'Content-Type': 'Image/PNG; charset=binary' },
      });
    },
  });
  const frame = await source.getFrame(camera);
  assert.equal(frame.contentType, 'image/png');
  assert.deepEqual([...frame.bytes], [...png]);
  assert.equal(
    requested[0].url.split('?')[0],
    '/api/cctv/frame/pack%2Fcamera%20%3Fx',
  );
  assert.equal(requested[0].cache, 'no-store');
  assert.doesNotMatch(requested[0].url, /liveOnly=/);
  await source.getFrame(camera, { liveOnly: true });
  assert.equal(
    new URL(requested[1].url, 'https://test.invalid').searchParams.get(
      'liveOnly',
    ),
    '1',
  );
  const failing = createCctvSource({
    fetchImpl: async () => new Response(null, { status: 502 }),
  });
  await assert.rejects(failing.getFrame(camera), /Camera frame HTTP 502/);
});

test('frame provenance admits the proxy kinds and leaves missing or unknown headers unknown', async () => {
  for (const kind of [
    'upstream-image',
    'hls-pull',
    'streetview',
    'synthetic',
    'other',
    null,
  ]) {
    const source = createCctvSource({
      fetchImpl: async () =>
        new Response(new Uint8Array([1]), {
          headers: {
            'Content-Type': 'image/png',
            ...(kind ? { 'X-CCTV-Source': kind } : {}),
          },
        }),
    });
    const frame = await source.getFrame(camera);
    assert.equal(frame.sourceKind, kind === 'other' ? null : kind);
  }
});

test('a frame says when the camera took it, or null when the response does not', async () => {
  const taken = Date.UTC(2026, 11, 24, 6, 30);
  for (const [header, capturedAt] of [
    [String(taken), taken],
    ['yesterday', null],
    [null, null],
  ]) {
    const source = createCctvSource({
      fetchImpl: async () =>
        new Response(new Uint8Array([1]), {
          headers: {
            'Content-Type': 'image/png',
            ...(header ? { 'X-CCTV-Frame-Time': header } : {}),
          },
        }),
    });
    assert.equal((await source.getFrame(camera)).capturedAt, capturedAt);
  }
});

test('a level camera asks for pitch 0, and one without a pitch for the -10° default', () => {
  const source = createCctvSource();
  const pitch = (pitchDeg) =>
    new URL(
      source.getFrameUrl({ ...camera, pitchDeg }),
      'https://example.test',
    ).searchParams.get('pitch');
  assert.equal(pitch(0), '0');
  assert.equal(pitch(undefined), '-10');
});

test('refreshMediaUrl re-reads the catalog and returns a URL with the new grant', async () => {
  let grant = 'one';
  const source = createCctvSource({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ sources: [], hlsGrant: grant }),
    }),
  });
  await source.getCatalog();
  assert.match(source.getMediaUrl({ id: 'c' }), /grant=one/);
  grant = 'two';
  assert.match(await source.refreshMediaUrl({ id: 'c' }), /grant=two/);
  assert.match(source.getMediaUrl({ id: 'c' }), /grant=two/);
});

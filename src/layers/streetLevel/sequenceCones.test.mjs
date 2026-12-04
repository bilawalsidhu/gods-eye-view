import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { resolveFilter } from './filter.js';
import { createSequenceCones, thinImages } from './sequenceCones.js';
import { createMarker } from './marker.js';
import { createCesiumDraw } from '../../render/cesium/draw.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { streetPorts } from '../../testSupport/streetLevelFakes.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A viewer 20,000 km over `view` (mutable), bound to a fake draw port and
 * the camera and frame ports, with its pre-render listeners.
 */
function coneViewer({
  draw = fakeDrawPort(),
  sampleHeight,
  sampleHeightNow,
} = {}) {
  const view = { lon: -121.49, lat: 38.58, height: 20_000_000 };
  const preRender = new Set();
  const viewer = {
    camera: {
      get positionWC() {
        return Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height);
      },
    },
    scene: {
      preRender: {
        addEventListener(listener) {
          preRender.add(listener);
          return () => preRender.delete(listener);
        },
      },
    },
  };
  const ports = streetPorts(viewer, { camera: true, draw });
  // The batch height query the cones read the ground with, when given.
  if (sampleHeight) ports.query.sampleHeight = sampleHeight;
  if (sampleHeightNow) ports.query.sampleHeightNow = sampleHeightNow;
  bindRenderer(viewer, ports);
  return { viewer, view, preRender, draw };
}

/** A source whose sequence lookups the test answers, one call at a time. */
function deferredSource() {
  const calls = [];
  return {
    calls,
    getSequenceImages(sequenceId, { signal } = {}) {
      return new Promise((resolve, reject) => {
        calls.push({ sequenceId, signal, resolve, reject });
      });
    },
    /** The latest lookup for a sequence. */
    last(sequenceId) {
      return calls.filter((call) => call.sequenceId === sequenceId).at(-1);
    },
  };
}

/** Graph image records for a sequence, a few metres apart. */
function records(sequenceId, count = 2) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${sequenceId}-${i}`,
    geometry: { coordinates: [-121.49 + i * 0.001, 38.58] },
    compass_angle: 90,
    captured_at: 1_700_000_000_000 + i,
  }));
}

function setup({ draw: port, sampleHeight, sampleHeightNow } = {}) {
  const source = deferredSource();
  /** Every highlight asked of the coverage: a sequence id, or null for none. */
  const highlights = [];
  const { viewer, view, preRender, draw } = coneViewer({
    ...(port ? { draw: port } : {}),
    sampleHeight,
    sampleHeightNow,
  });
  const state = {
    services: {},
    viewer,
    filter: { pano: 'all', sinceDays: 0 },
    context: {
      getFilter: () => resolveFilter(state.filter),
      notify() {},
    },
    sequence: {
      selectedId: null,
      images: [],
      set: null,
      sprite: null,
      loading: false,
      error: null,
      abort: null,
    },
  };
  const sequences = createSequenceCones({
    state,
    async loadImages(sequenceId, { signal }) {
      const list = await source.getSequenceImages(sequenceId, { signal });
      return thinImages(
        list.map((record) => ({
          id: String(record.id),
          lon: record.geometry.coordinates[0],
          lat: record.geometry.coordinates[1],
          compassAngle: Number(record.compass_angle) || 0,
          capturedAt: Number(record.captured_at) || 0,
          isPano: record.is_pano === true,
        })),
      );
    },
    colors: { coverage: '#05cb63' },
    pickPrefix: 'mly:img:',
    spriteId: 'street-level:test-cones',
    renderKey: 'test-sequence',
    onHighlight: (id) => highlights.push(id),
  });
  sequences.ensureCollections(viewer);
  /** The drawn cones, in the order sent. */
  const cones = () => [
    ...(draw.find('street-level:test-cones:')?.items.values() ?? []),
  ];
  const drawn = () => cones().map((cone) => cone.id.split(':').at(-1));
  return {
    state,
    viewer,
    source,
    sequences,
    highlights,
    drawn,
    cones,
    draw,
    view,
    preRender,
  };
}

test('a failed sequence load leaves no stale cones and can be retried', async () => {
  const { state, source, sequences, highlights, drawn } = setup();
  sequences.select('A');
  source.last('A').resolve(records('A'));
  await settle();
  assert.deepEqual(drawn(), ['A-0', 'A-1']);

  sequences.select('B');
  assert.deepEqual(drawn(), [], "A's cones go while B loads");
  source.last('B').reject(new Error('Sequence images unavailable'));
  await settle();
  assert.deepEqual(drawn(), [], 'nothing of A is left to click');
  assert.equal(state.sequence.loading, false);
  assert.equal(state.sequence.selectedId, null, 'B is not left highlighted');
  assert.equal(highlights.at(-1), null);
  assert.equal(state.sequence.error, 'Sequence images unavailable');

  // Clicking B again asks again, without the old error.
  sequences.select('B');
  assert.equal(source.calls.filter((c) => c.sequenceId === 'B').length, 2);
  assert.equal(state.sequence.error, null, 'not shown while B loads again');
  source.last('B').resolve(records('B'));
  await settle();
  assert.deepEqual(drawn(), ['B-0', 'B-1']);
  assert.equal(state.sequence.selectedId, 'B');
  assert.equal(state.sequence.error, null, 'cleared once B loads');
});

test('a late answer for a superseded sequence draws nothing', async () => {
  const { state, source, sequences, drawn } = setup();
  sequences.select('A');
  sequences.select('B');
  assert.equal(source.last('A').signal.aborted, true, 'A was cancelled');
  source.last('B').resolve(records('B'));
  await settle();
  source.last('A').resolve(records('A'));
  await settle();
  assert.deepEqual(drawn(), ['B-0', 'B-1']);
  assert.equal(state.sequence.selectedId, 'B');
  assert.equal(state.sequence.loading, false);
});

test('a second click on a loading sequence does not start another lookup', async () => {
  const { source, sequences } = setup();
  sequences.select('A');
  sequences.select('A');
  assert.equal(source.calls.length, 1);
  assert.equal(source.calls[0].signal.aborted, false);
});

test('clearSelection cancels the lookup and drops the highlight', async () => {
  const { state, source, sequences, highlights, drawn } = setup();
  sequences.select('A');
  sequences.clearSelection();
  assert.equal(source.last('A').signal.aborted, true);
  assert.deepEqual(highlights, ['A', null]);
  assert.equal(state.sequence.selectedId, null);
  assert.equal(state.sequence.loading, false);
  assert.equal(state.sequence.error, null, 'an error about it goes too');
  source.last('A').resolve(records('A'));
  await settle();
  assert.deepEqual(drawn(), [], 'the late answer draws nothing');
});

test('cones are clamped to the ground and turned to their compass angle', async () => {
  const { source, sequences, cones } = setup();
  sequences.select('A');
  source.last('A').resolve(records('A', 2));
  await settle();
  const items = cones();
  assert.equal(items.length, 2);
  for (const cone of items) {
    assert.equal(cone.height, 'clampGround');
    assert.equal(cone.rotationMode, 'course');
    assert.equal(cone.course, 90);
    assert.equal(cone.disableDepthTest, Number.POSITIVE_INFINITY);
    assert.deepEqual(cone.scaleByDistance, {
      near: 200,
      nearValue: 1.1,
      far: 6000,
      farValue: 0.35,
    });
  }
  assert.deepEqual(
    items.map((cone) => cone.id),
    ['mly:img:A-0', 'mly:img:A-1'],
    'each picks as its image',
  );
});

test('cones sit at ground heights read once, not clamped, a miss interpolated along the sequence', async () => {
  const asked = [];
  const { source, sequences, cones, state } = setup({
    async sampleHeight(points, options) {
      asked.push({ points, options });
      // The middle image has no ground loaded under it.
      return points.map((_, i) =>
        i === 1 ? { height: 0, source: 'ellipsoid' } : { height: 20 + i },
      );
    },
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 3));
  await settle();
  await settle();
  assert.equal(asked.length, 1, 'one batch for the whole sequence');
  assert.equal(asked[0].points.length, 3);
  assert.equal(asked[0].options.mostDetailed, true);
  const items = cones();
  assert.deepEqual(
    items.map((cone) => cone.height),
    ['absolute', 'absolute', 'absolute'],
    'no cone is clamped: a clamped icon re-reads the 3D tiles it sits on',
  );
  assert.deepEqual(
    items.map((cone) => Math.round(cone.pos.height * 1e6) / 1e6),
    [20, 21, 22],
    'the miss is interpolated between its neighbours',
  );
  // A filter change redraws at the heights already read.
  sequences.rerender();
  assert.equal(asked.length, 1);
  assert.deepEqual(
    cones().map((cone) => Math.round(cone.pos.height * 1e6) / 1e6),
    [20, 21, 22],
  );
  sequences.clearSelection();
  assert.equal(state.sequence.ground, null);
});

test('a redraw of the same sequence keeps its cones, and reads again only for new images', async () => {
  const asked = [];
  const { source, sequences, drawn, cones } = setup({
    async sampleHeight(points) {
      asked.push(points.length);
      return points.map(() => ({ height: 7 }));
    },
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 2));
  await settle();
  await settle();
  assert.deepEqual(asked, [2]);
  // A neighbour tile joins: the same sequence, forced, with one image more.
  sequences.select('A', { force: true });
  assert.deepEqual(drawn(), ['A-0', 'A-1'], 'no blank while it loads');
  source.last('A').resolve(records('A', 3));
  await settle();
  await settle();
  assert.deepEqual(asked, [2, 3], 'a new image: the sequence is read again');
  assert.deepEqual(drawn(), ['A-0', 'A-1', 'A-2']);
  assert.ok(cones().every((cone) => cone.height === 'absolute'));
  // The same images again (a re-centre within read tiles): nothing read.
  sequences.select('A', { force: true });
  source.last('A').resolve(records('A', 3));
  await settle();
  await settle();
  assert.deepEqual(asked, [2, 3]);
  assert.deepEqual(drawn(), ['A-0', 'A-1', 'A-2']);
});

test('a long sequence reads 48 ground heights and interpolates the rest by distance', async () => {
  const asked = [];
  const { source, sequences, cones } = setup({
    async sampleHeight(points) {
      asked.push(points.length);
      // Ground climbing 1 m per 0.001° of longitude east of -121.49.
      return points.map(({ lon }) => ({ height: (lon + 121.49) * 1000 }));
    },
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 200));
  await settle();
  await settle();
  assert.deepEqual(asked, [48]);
  const heights = cones().map((cone) => cone.pos.height);
  assert.equal(heights.length, 200);
  heights.forEach((height, i) =>
    assert.ok(Math.abs(height - i) < 1e-6, `cone ${i} at ${height} m`),
  );
});

test('cones draw at once on the tiles loaded now, then move once onto the finest', async () => {
  let finest;
  const nowAsked = [];
  const { source, sequences, cones } = setup({
    sampleHeightNow(point) {
      nowAsked.push(point);
      return 10;
    },
    sampleHeight: (points) =>
      new Promise((resolve) => {
        finest = () => resolve(points.map(() => ({ height: 12 })));
      }),
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 30));
  await settle();
  assert.equal(nowAsked.length, 12, 'a dozen reads at once, not one per cone');
  assert.equal(cones().length, 30, 'drawn before the finest tiles load');
  assert.ok(cones().every((cone) => cone.pos.height === 10));
  finest();
  await settle();
  await settle();
  assert.ok(cones().every((cone) => cone.pos.height === 12));
  assert.ok(cones().every((cone) => cone.height === 'absolute'));
});

test('cones clamp when no ground height answers', async () => {
  const { source, sequences, cones } = setup({
    async sampleHeight(points) {
      return points.map(() => null);
    },
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 2));
  await settle();
  await settle();
  assert.deepEqual(
    cones().map((cone) => cone.height),
    ['clampGround', 'clampGround'],
  );
});

test('a sequence superseded while its ground is read draws nothing', async () => {
  let answer;
  const { source, sequences, drawn } = setup({
    sampleHeight: (points) =>
      new Promise((resolve) => {
        answer = () => resolve(points.map(() => ({ height: 5 })));
      }),
  });
  sequences.select('A');
  source.last('A').resolve(records('A', 2));
  await settle();
  sequences.select('B');
  answer();
  await settle();
  await settle();
  assert.deepEqual(drawn(), [], "A's cones never draw over B");
});

test('cones behind the globe are hidden, and show again from the other side', async () => {
  const { source, sequences, cones, view, preRender } = setup();
  sequences.select('A');
  // One image under the camera, one near its antipode.
  source.last('A').resolve([
    ...records('A', 1),
    {
      id: 'A-far',
      geometry: { coordinates: [58.51, -38.58] },
      captured_at: 1_800_000_000_000,
    },
  ]);
  await settle();
  let [near, far] = cones();
  assert.equal(near.show, true, 'the near side stays visible');
  assert.equal(far.show, false, 'the far side does not show through');
  // Fly round to the other hemisphere: the two swap.
  view.lon = 58.51;
  view.lat = -38.58;
  for (const listener of [...preRender]) listener();
  [near, far] = cones();
  assert.equal(near.show, false);
  assert.equal(far.show, true);
  sequences.clearSelection();
  assert.equal(cones().length, 0);
  assert.equal(preRender.size, 0, 'the cull listener is gone');
});

test('hiding and destroying the cones show and dispose their set', async () => {
  const { source, sequences, draw, state } = setup();
  sequences.select('A');
  source.last('A').resolve(records('A'));
  await settle();
  const set = draw.find('street-level:test-cones:');
  sequences.setVisible(false);
  assert.equal(set.show, false);
  sequences.setVisible(true);
  assert.equal(set.show, true);
  sequences.destroy();
  assert.equal(set.disposed, true);
  assert.equal(state.sequence.set, null);
});

test('the cones stay drawn over the photo marker, whichever is drawn first', async () => {
  const added = [];
  const scene = {
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    primitives: {
      add: (primitive) => (added.push(primitive), primitive),
      remove: (primitive) => {
        const at = added.indexOf(primitive);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      get length() {
        return added.length;
      },
      get: (i) => added[i],
    },
    requestRender() {},
  };
  const { port } = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
  });
  const { state, viewer, source, sequences } = setup({ draw: port });
  // As the layer starts: the marker's set first, then each provider's cones.
  const marker = createMarker({
    state: Object.assign(state, {
      marker: { set: null, sprite: null, placed: null, look: null },
    }),
  });
  marker.ensure(viewer);
  sequences.ensureCollections(viewer);
  // A sequence selected before any photo opens: its cones draw first.
  sequences.select('A');
  source.last('A').resolve(records('A'));
  await settle();
  marker.set({ lon: -121.49, lat: 38.58 }, 90);
  const order = added.map((host) => host.get(0)?.id?.id ?? null);
  assert.deepEqual(order, ['sl:pos', 'mly:img:A-0'], 'bottom to top');
  sequences.destroy();
  marker.destroy();
});

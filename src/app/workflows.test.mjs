import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationOverlay, drawnScope, runScopes } from './workflows.js';

function fakeBoard({ duplicateOf = null } = {}) {
  const marks = new Map();
  const removed = [];
  let next = 0;
  return {
    marks,
    removed,
    calls: [],
    async annotate(specs, options) {
      this.calls.push({ specs, options });
      return {
        ok: true,
        results: specs.map((spec) => {
          if (duplicateOf)
            return { ok: true, id: duplicateOf, duplicate: true };
          const id = `m${(next += 1)}`;
          marks.set(id, spec);
          return { ok: true, id };
        }),
      };
    },
    remove(id) {
      removed.push(id);
      return marks.delete(id);
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a marker becomes a lasting pin that does not fly the camera, and removing it removes that pin', async () => {
  const board = fakeBoard();
  const remove = annotationOverlay(board)({
    kind: 'marker',
    position: { lat: 30.27, lon: -97.74 },
    label: 'Cam 4',
  });
  await settle();
  assert.deepEqual(board.calls[0].specs[0], {
    type: 'pin',
    latitude: 30.27,
    longitude: -97.74,
    label: 'Cam 4',
    color: 'cyan',
  });
  assert.equal(board.calls[0].options.persist, true);
  assert.equal(board.calls[0].options.flyTo, false);
  remove();
  await settle();
  assert.deepEqual(board.removed, ['m1']);
});

test('an outline becomes a drawn-style area ring in lon, lat order', async () => {
  const board = fakeBoard();
  annotationOverlay(board)({
    kind: 'outline',
    positions: [
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
      { lat: 5, lon: 6 },
    ],
  });
  await settle();
  assert.deepEqual(board.calls[0].specs[0].ring, [
    [2, 1],
    [4, 3],
    [6, 5],
  ]);
});

test("a pin the board matched to someone else's mark is not removed with the run", async () => {
  const board = fakeBoard({ duplicateOf: 'users-pin' });
  const remove = annotationOverlay(board)({
    kind: 'marker',
    position: { lat: 0, lon: 0 },
    label: 'Here',
  });
  await settle();
  remove();
  await settle();
  assert.deepEqual(board.removed, []);
});

test('removing before the board answers aborts the drawing; an unknown kind draws nothing', async () => {
  const board = fakeBoard();
  const apply = annotationOverlay(board);
  assert.equal(apply({ kind: 'heatmap' }), null);
  const remove = apply({ kind: 'marker', position: { lat: 0, lon: 0 } });
  remove();
  assert.equal(board.calls[0].options.signal.aborted, true);
});

const area = (extra = {}) => ({
  id: 'a1',
  type: 'area',
  manual: true,
  ring: [
    [20, 10],
    [20, 12],
    [24, 12],
  ],
  ...extra,
});

test('the newest shown hand-drawn shape is the drawn scope, by its name or its kind', () => {
  const line = {
    id: 'l1',
    type: 'route',
    manual: true,
    path: [
      [0, 0],
      [1, 1],
    ],
    name: 'Fence',
  };
  assert.deepEqual(drawnScope([area(), line]), {
    kind: 'aoi',
    geometry: 'line',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 1 },
    ],
    name: 'Fence',
  });
  const scope = drawnScope([
    area({ name: 'Depot' }),
    { ...line, hidden: true },
  ]);
  assert.equal(scope.geometry, 'polygon');
  assert.equal(scope.name, 'Depot');
  assert.deepEqual(scope.positions, [
    { lat: 10, lon: 20 },
    { lat: 12, lon: 20 },
    { lat: 12, lon: 24 },
  ]);
  assert.equal(
    drawnScope([area({ manual: false })]),
    null,
    'voice marks are not drawn shapes',
  );
  assert.equal(drawnScope([]), null);
});

test('scopes: the selected item with a position, then the drawn shape, then the view', () => {
  const scopes = runScopes({
    card: {
      title: 'Congress at 6th',
      identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
    },
    view: { rect: { west: -98, south: 30, east: -97, north: 31 } },
    marks: [area({ name: 'Depot' })],
  });
  assert.deepEqual(
    scopes.map((s) => [s.key, s.label]),
    [
      ['selected', 'Selected: Congress at 6th'],
      ['drawn', 'Drawn: Depot'],
      ['view', 'This view'],
    ],
  );
  assert.deepEqual(scopes[0].scope, {
    kind: 'entity',
    layer: 'cctv',
    id: 'austin-1',
    position: { lat: 30.27, lon: -97.74 },
    name: 'Congress at 6th',
  });
  assert.equal(scopes[2].scope.kind, 'scene');
  assert.deepEqual(
    runScopes({
      card: { title: 'A story', identity: { layerId: 'news', id: 'n1' } },
    }),
    [],
    'an item with no position, no shape and no view: nowhere to run',
  );
});

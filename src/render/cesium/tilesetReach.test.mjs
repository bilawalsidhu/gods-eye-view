/**
 * Whether a 3D tileset may lie within reach of a point (`tilesetWithin`),
 * and the query's `surfaceWithin` over the scene's tilesets.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { tilesetWithin } from './tilesetReach.js';
import { createCesiumQuery, surfaceWithin } from './query.js';

const sphere = (x, radius) => ({
  boundingVolume: new Cesium.BoundingSphere(
    new Cesium.Cartesian3(x, 0, 0),
    radius,
  ),
});
const box = (x, half) => ({
  boundingVolume: new Cesium.OrientedBoundingBox(
    new Cesium.Cartesian3(x, 0, 0),
    Cesium.Matrix3.fromUniformScale(half),
  ),
});
const tile = (volume, children = []) => ({ _boundingVolume: volume, children });

/** A shown tileset with `root`, drawing `drawn`. */
function tilesetOf(root, drawn = []) {
  const tileset = Object.create(Cesium.Cesium3DTileset.prototype);
  const own = {
    show: true,
    root,
    modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
    _selectedTiles: drawn,
  };
  for (const [key, value] of Object.entries(own))
    Object.defineProperty(tileset, key, { value, writable: true });
  return tileset;
}
const at = (x) => new Cesium.Cartesian3(x, 0, 0);

test('a tile is within reach by its volume’s distance, whatever holds it', () => {
  // A root around everything; a box out to 110 and a sphere out to 310.
  const tileset = tilesetOf(
    tile(sphere(0, 10_000), [tile(box(100, 10)), tile(sphere(300, 10))]),
  );
  assert.equal(tilesetWithin(tileset, at(150), 39), false);
  assert.equal(tilesetWithin(tileset, at(150), 41), true, 'the box');
  assert.equal(tilesetWithin(tileset, at(350), 39), false);
  assert.equal(tilesetWithin(tileset, at(350), 41), true, 'the sphere');
  assert.equal(tilesetWithin(tileset, at(100), 0), true, 'inside one');
});

test('a tile in reach whose children are not known may hold surface', () => {
  const far = tile(sphere(5_000, 10));
  const open = tilesetOf(tile(sphere(0, 1_000), [far]));
  assert.equal(tilesetWithin(open, at(0), 10), false);
  const closed = tilesetOf(tile(sphere(0, 1_000)));
  assert.equal(tilesetWithin(closed, at(0), 10), true);
});

test('a volume out of reach is not opened', () => {
  const root = tile(sphere(0, 10));
  Object.defineProperty(root, 'children', {
    get: () => assert.fail('opened'),
  });
  assert.equal(tilesetWithin(tilesetOf(root), at(1_000), 10), false);
});

test('a drawn coarse tile counts, though its children stand clear', () => {
  const coarse = tile(sphere(0, 100), [tile(sphere(90, 5))]);
  assert.equal(tilesetWithin(tilesetOf(coarse), at(0), 10), false);
  assert.equal(tilesetWithin(tilesetOf(coarse, [coarse]), at(0), 10), true);
});

test('a loaded tile counts itself where it can be drawn: with its children, or while one is not loaded', () => {
  const { ADD, REPLACE } = Cesium.Cesium3DTileRefine;
  const within = (own, child) =>
    tilesetWithin(
      tilesetOf({
        ...tile(sphere(0, 100), [{ ...tile(sphere(90, 5)), ...child }]),
        ...own,
      }),
      at(0),
      10,
    );
  const loaded = { contentReady: true };
  assert.equal(within({ ...loaded, refine: REPLACE }, loaded), false);
  assert.equal(within({ ...loaded, refine: REPLACE }, {}), true);
  assert.equal(within({ ...loaded, refine: ADD }, loaded), true);
  // Its child only leads on, to a tile that is loaded or not.
  const leads = (last) => ({
    ...loaded,
    hasTilesetContent: true,
    children: [{ ...tile(sphere(90, 5)), ...last }],
  });
  assert.equal(
    within({ ...loaded, refine: REPLACE }, leads(loaded)),
    false,
    'loaded further down',
  );
  assert.equal(within({ ...loaded, refine: REPLACE }, leads({})), true);
  // Nothing of its own to draw.
  for (const none of [
    { contentReady: false },
    { ...loaded, hasEmptyContent: true },
    { ...loaded, hasTilesetContent: true },
  ])
    assert.equal(within({ refine: ADD, ...none }, {}), false);
});

test('what is not known may be within reach', () => {
  const clear = () => tile(sphere(5_000, 10));
  assert.equal(tilesetWithin(tilesetOf(clear()), at(0), 10), false);
  assert.equal(tilesetWithin(tilesetOf(undefined), at(0), 10), true, 'root');
  assert.equal(
    tilesetWithin(tilesetOf(tile(undefined)), at(0), 10),
    true,
    'a volume',
  );
  const moved = tilesetOf(clear());
  moved.modelMatrix = Cesium.Matrix4.fromTranslation(at(1));
  assert.equal(tilesetWithin(moved, at(0), 10), true, 'moved');
  assert.equal(
    tilesetWithin(tilesetOf(clear()), at(NaN), 10),
    true,
    'no point',
  );
});

/** A scene holding `tilesets`, one of them in a collection of its own. */
function queryOver(tilesets, { globe = false, sets = new Map() } = {}) {
  const inner = new Cesium.PrimitiveCollection({ destroyPrimitives: false });
  inner.add(tilesets.at(-1));
  const held = [...tilesets.slice(0, -1), inner];
  const scene = {
    globe: { show: globe },
    primitives: { length: held.length, get: (i) => held[i] },
    camera: {},
  };
  const query = createCesiumQuery({
    scene,
    draw: { sets, version: () => 0 },
    capabilities: new Set(['sampleHeight']),
  });
  return { scene, query };
}

test('surface is within reach when any shown tileset may be', () => {
  const near = tilesetOf(tile(sphere(100, 10)));
  const far = tilesetOf(tile(sphere(5_000, 10)));
  const { query } = queryOver([far, near]);
  assert.equal(surfaceWithin(query, at(0), 80), false);
  assert.equal(surfaceWithin(query, at(0), 95), true);
  near.show = false;
  assert.equal(surfaceWithin(query, at(0), 95), false, 'hidden');
});

test('the globe, a ground set, terrain and exaggeration may always be within reach', () => {
  const far = () => [tilesetOf(tile(sphere(5_000, 10)))];
  const shown = queryOver(far(), { globe: true }).query;
  assert.equal(surfaceWithin(shown, at(0), 10), true);
  assert.equal(surfaceWithin(shown, at(0), 10, { against: 'tiles' }), false);
  assert.equal(surfaceWithin(shown, at(0), 10, { against: 'terrain' }), true);
  const ground = new Map([
    ['g', { spec: { id: 'g', includeInHeightQueries: true }, host: {} }],
  ]);
  assert.equal(
    surfaceWithin(queryOver(far(), { sets: ground }).query, at(0), 10),
    true,
  );
  const tall = queryOver(far());
  tall.scene.verticalExaggeration = 2;
  assert.equal(surfaceWithin(tall.query, at(0), 10), true);
  assert.equal(surfaceWithin({}, at(0), 10), true, 'another port');
});

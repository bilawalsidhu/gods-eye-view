// The icon-to-model handoff the Vessels, Transit and Rail layers share
// (fleetModelInstances.js): models only under the DISPLAY 3D toggle and the
// altitude ceiling, at most `cap` of the nearest, each vehicle's icon the
// visual until its model is loaded, ready and placed, drawn through the
// renderer's model sets from the bytes loaded up front, and a tinted model
// painted with its route colour.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Cesium from 'cesium';
import {
  createFleetModelLayer,
  fleetAxisScale,
  fleetColor,
  fleetModelTilt,
  FLEET_HEADING_OFFSET_DEG,
} from './fleetModelInstances.js';
import {
  loadFleetModelSet,
  transitModelSpec,
  vesselModelSpec,
} from './fleetModels.js';
import { fetchPublicFile } from '../testSupport/fleetGlb.mjs';
import { FLEET_MODEL_POLICY } from '../layers/flights/policy.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { eastNorthUp } from '../geo/frames.js';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { add, distance, scale } from '../geo/vector.js';

const realInfo = console.info;
console.info = () => {};
const set = await loadFleetModelSet({ fetchImpl: fetchPublicFile });
console.info = realInfo;

// The layers' own policy (3 km add, about 3.6 km keep), with small caps.
const POLICY = Object.freeze({
  ...FLEET_MODEL_POLICY,
  cap: 2,
  capAll: 4,
  intervalMs: 80,
});

const CENTRE = fromDegrees(-122.4, 37.8, 0);

/** A scene host with a fake draw port and a camera `height` m above CENTRE, looking down. */
function fakeViewer(
  height = 1_000,
  { capabilities = null, clientHeight = 0 } = {},
) {
  const viewer = clientHeight ? { canvas: { clientHeight } } : {};
  const position = fromDegrees(-122.4, 37.8, height);
  const enu = eastNorthUp(position);
  const { draw } = bindFakeDraw(viewer, {
    ...(capabilities ? { capabilities: new Set(capabilities) } : {}),
    camera: {
      pose: () => ({
        lon: -122.4,
        lat: 37.8,
        height,
        position,
        direction: scale(enu.z, -1),
        up: enu.y,
        right: enu.x,
        fovy: Math.PI / 3,
        aspectRatio: 1.5,
      }),
    },
  });
  return { viewer, draw };
}

/** A vehicle `metres` east of the camera's foot. */
function itemAt(metres, spec, extra = {}) {
  const position = add(CENTRE, scale(eastNorthUp(CENTRE).x, metres));
  return { position, headingDeg: 90, spec, tint: null, pickId: null, ...extra };
}

/** The layer's model set in the fake draw port. */
const modelSet = (draw) => draw.find('fleet-models:');

test('models are drawn from the up-front set, never fetched by URL', () => {
  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
    resolveAsset: (url) => `/base${url}`,
  });
  const spec = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  layer.frame(new Map([['s', itemAt(10, spec, { pickId: 's' })]]), 0);
  const item = modelSet(draw).items.get('s');
  assert.ok(item.gltf instanceof Uint8Array, 'the loaded GLB bytes');
  assert.equal(item.gltf, set.bytes.get(spec.model));
  assert.equal(item.url, `/base${spec.url}`, 'the url names it');
  assert.equal(item.environmentMap, false);
  layer.destroy();
});

test('the icon stays the visual until the model is ready; only the nearest are drawn', () => {
  const { viewer, draw } = fakeViewer();
  const display = { models3d: true, models3dMode: 'proximity' };
  const layer = createFleetModelLayer({
    viewer,
    display: () => display,
    policy: POLICY,
  });
  const spec = transitModelSpec(set, { mode: 'tram' });
  const items = new Map([
    ['near', itemAt(100, spec, { pickId: 'near' })],
    ['mid', itemAt(1_000, spec, { pickId: 'mid' })],
    ['far', itemAt(4_000, spec, { pickId: 'far' })],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.equal(models.items.size, POLICY.cap, 'the cap holds');
  assert.deepEqual(
    [...models.items.keys()].sort(),
    ['mid', 'near'],
    'the nearest are modelled',
  );
  const near = models.items.get('near');
  assert.equal(near.scale, spec.scale, 'drawn life size');
  assert.equal(near.minPixelSize ?? 0, 0, 'at its true size: no pixel floor');
  assert.equal(near.meta, 'near', 'picked as its vehicle');
  assert.equal(near.show, false, 'hidden until ready');

  layer.frame(items, 100);
  for (const item of items.values())
    assert.equal(item.modelOwnsVisual, false, 'not ready: the icon draws');
  assert.ok(
    layer.settling > 0,
    'the layer asks for frames while models settle',
  );

  draw.ready(models.spec.id, 'near');
  draw.ready(models.spec.id, 'mid');
  layer.frame(items, 200);
  assert.equal(items.get('near').modelOwnsVisual, true);
  assert.equal(items.get('mid').modelOwnsVisual, true);
  assert.equal(items.get('far').modelOwnsVisual, false);
  assert.equal(layer.settling, 0);
  assert.equal(models.items.get('near').show, true);

  // A placed model stands on its item's point, nose along its heading.
  const placed = models.items.get('near');
  assert.ok(distance(placed.pos, items.get('near').position) < 1e-6);
  assert.ok(
    Math.abs(
      placed.orientation.heading -
        ((90 + FLEET_HEADING_OFFSET_DEG) * Math.PI) / 180,
    ) < 1e-12,
  );

  // 3D off: every model goes and every icon comes back.
  display.models3d = false;
  layer.frame(items, 300);
  assert.equal(layer.size, 0);
  assert.equal(models.items.size, 0, 'released from the set');
  for (const item of items.values()) assert.equal(item.modelOwnsVisual, false);
  layer.destroy();
  assert.equal(models.disposed, true);
});

test('vehicles draw as models within 3 km in either mode, and keep them to about 3.6 km', () => {
  // The camera 1 km up: a vehicle `metres` east is sqrt(1 km² + metres²) away.
  const at = (km) => Math.sqrt(km * km - 1) * 1_000;
  for (const mode of ['proximity', 'all']) {
    const { viewer, draw } = fakeViewer();
    const layer = createFleetModelLayer({
      viewer,
      display: () => ({ models3d: true, models3dMode: mode }),
      policy: POLICY,
    });
    const spec = transitModelSpec(set, { mode: 'tram' });
    const items = new Map([
      ['in', itemAt(at(2.9), spec, { pickId: 'in' })],
      ['out', itemAt(at(3.1), spec, { pickId: 'out' })],
    ]);
    layer.frame(items, 0);
    const models = modelSet(draw);
    assert.deepEqual(
      [...models.items.keys()],
      ['in'],
      `${mode}: 2.9 km, not 3.1 km`,
    );
    items.set('in', itemAt(at(3.5), spec, { pickId: 'in' }));
    layer.frame(items, 100);
    assert.ok(models.items.has('in'), `${mode}: kept at 3.5 km`);
    items.set('in', itemAt(at(3.7), spec, { pickId: 'in' }));
    layer.frame(items, 200);
    assert.equal(models.items.size, 0, `${mode}: released at 3.7 km`);
    layer.destroy();
  }
});

test('models stay off above the altitude ceiling', () => {
  const { viewer, draw } = fakeViewer(POLICY.altitudeCeilingM + 1);
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
  });
  assert.equal(layer.active(), false);
  layer.frame(new Map([['a', itemAt(0, transitModelSpec(set, {}))]]), 0);
  assert.equal(modelSet(draw).items.size, 0);
  layer.destroy();
});

test('a tinted model is painted with its route colour; an untinted one is not', () => {
  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
  });
  const tram = transitModelSpec(set, { mode: 'tram' });
  const ship = vesselModelSpec(set, { type: '70', length: 180 });
  assert.equal(tram.tinted, true);
  assert.equal(ship.tinted, false);
  const items = new Map([
    ['tram', itemAt(10, tram, { pickId: 'tram', tint: '#ff0000' })],
    ['ship', itemAt(20, ship, { pickId: 'ship', tint: '#ff0000' })],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.equal(models.items.get('tram').maskColor, '#ff0000');
  assert.equal(models.items.get('ship').maskColor, undefined);
  // A new route colour is written in place.
  items.get('tram').tint = [0, 0, 1, 1];
  layer.frame(items, 10);
  assert.deepEqual(models.items.get('tram').maskColor, [0, 0, 1, 1]);
  assert.deepEqual(fleetColor({ red: 1, green: 0, blue: 0 }), [1, 0, 0, 1]);
  layer.destroy();
});

test('an elevated vehicle is raised by its type elevation', () => {
  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
  });
  const monorail = transitModelSpec(set, { mode: 'monorail' });
  assert.equal(monorail.elevationM, set.types.transit.elevation.monorail);
  const item = itemAt(10, monorail, { pickId: 'm' });
  layer.frame(new Map([['m', item]]), 0);
  const placed = modelSet(draw).items.get('m');
  const lifted = toLonLatH(placed.pos).height;
  const ground = toLonLatH(item.position).height;
  assert.ok(Math.abs(lifted - ground - monorail.elevationM) < 1e-3);
  layer.destroy();
});

test('a vessel stretched to its reported beam keeps its length scale on the model', () => {
  const spec = vesselModelSpec(set, { type: '70', length: 200, beam: 60 });
  assert.ok(spec.scaleXYZ[1] > spec.scaleXYZ[0], 'a wide hull for its length');
  // Along the model's glTF axes: x its length, y its height, z its beam.
  const [x, y, z] = fleetAxisScale(spec);
  assert.equal(x, 1);
  assert.ok(Math.abs(y - spec.scaleXYZ[2] / spec.scaleXYZ[0]) < 1e-12);
  assert.ok(Math.abs(z - spec.scaleXYZ[1] / spec.scaleXYZ[0]) < 1e-12);
  assert.equal(
    fleetAxisScale(transitModelSpec(set, { mode: 'tram' })),
    undefined,
    'a model at its own proportions is not stretched',
  );
  assert.equal(FLEET_HEADING_OFFSET_DEG, 180, 'fleet models are built nose -X');

  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
  });
  layer.frame(new Map([['s', itemAt(10, spec, { pickId: 's' })]]), 0);
  const item = modelSet(draw).items.get('s');
  assert.equal(item.scale, spec.scale, 'its length scale');
  assert.deepEqual(item.axisScale, [x, y, z], 'stretched to its beam');
  layer.destroy();
});

test('Vessels, Transit and Rail draw fleet models under the shared 3D toggle', () => {
  for (const file of [
    'src/layers/vessels/rendering.js',
    'src/layers/transit/rendering.js',
    'src/layers/rail/rendering.js',
  ]) {
    const source = fs.readFileSync(
      new URL(`../../${file}`, import.meta.url),
      'utf8',
    );
    assert.match(
      source,
      /createFleetModelLayer\(/,
      `${file}: draws fleet models`,
    );
    assert.match(
      source,
      /loadFleetModelSet\(/,
      `${file}: loads the set up front`,
    );
    assert.match(
      source,
      /modelOwnsVisual/,
      `${file}: hands its icon to the model`,
    );
  }
  for (const file of [
    'src/app/layers/aisLiveVessels.js',
    'src/app/layers/transit.js',
    'src/app/layers/rail.js',
  ]) {
    const source = fs.readFileSync(
      new URL(`../../${file}`, import.meta.url),
      'utf8',
    );
    assert.match(
      source,
      /fleet: fleetModelServices\(/,
      `${file}: given the fleet service`,
    );
  }
  const catalog = fs.readFileSync(
    new URL('../app/constructCatalog.js', import.meta.url),
    'utf8',
  );
  assert.equal(
    catalog.match(/displayParams: \(\) => flights\.getParams\(\)/g)?.length,
    4,
    'Local ADS-B, Vessels, Transit and Rail follow the Flights 3D toggle',
  );
});

/** A layer whose models are all ready as soon as they are written. */
function readyLayer({ display, waterline = false, seaSurface = null } = {}) {
  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => display,
    policy: POLICY,
    waterline,
    seaSurface,
  });
  const frame = (items, nowMs) => {
    layer.frame(items, nowMs);
    const models = modelSet(draw);
    for (const id of models.items.keys()) draw.ready(models.spec.id, id);
    layer.frame(items, nowMs + 1);
    return models;
  };
  return { layer, draw, frame };
}

test('a model stands on the floor its icon is lifted above', () => {
  const { layer, frame } = readyLayer({ display: { models3d: true } });
  const tram = transitModelSpec(set, { mode: 'tram' });
  const item = itemAt(10, tram, { pickId: 't', groundLiftM: 1.5 });
  const models = frame(new Map([['t', item]]), 0);
  const drop =
    toLonLatH(item.position).height -
    toLonLatH(models.items.get('t').pos).height;
  assert.ok(Math.abs(drop - 1.5) < 1e-3, `dropped ${drop} m`);
  layer.destroy();
});

test('a model that did not change is not written, nor built anew to find that out', () => {
  const { layer, frame } = readyLayer({ display: { models3d: true } });
  const tram = transitModelSpec(set, { mode: 'tram' });
  // Reads of what only the draw item takes (its scales): a model whose item
  // is built again reads them.
  let shapeReads = 0;
  const spec = new Proxy(tram, {
    get(target, key) {
      if (key === 'scale' || key === 'scaleXYZ') shapeReads += 1;
      return target[key];
    },
  });
  const tint = [1, 0, 0, 1];
  const item = itemAt(10, spec, { pickId: 't', tint });
  const items = new Map([['t', item]]);
  const models = frame(items, 0);
  const writes = models.writes;
  shapeReads = 0;
  for (let at = 2; at < 6; at++) layer.frame(items, at);
  assert.equal(models.writes, writes, 'nothing written');
  assert.equal(shapeReads, 0, 'no draw item built');

  // A move, a turn and a route colour the layer changes in its own array
  // are each written.
  item.position = add(item.position, { x: 1, y: 0, z: 0 });
  layer.frame(items, 6);
  assert.equal(models.writes, writes + 1, 'a move is written');
  item.headingDeg += 10;
  layer.frame(items, 7);
  assert.equal(models.writes, writes + 2, 'a turn is written');
  tint[2] = 1;
  layer.frame(items, 8);
  assert.equal(models.writes, writes + 3, 'a colour changed in place');
  assert.deepEqual(models.items.get('t').maskColor, [1, 0, 1, 1]);
  layer.frame(items, 9);
  assert.equal(models.writes, writes + 3, 'and then nothing');
  layer.destroy();
});

test('under NVG/FLIR models draw unlit white, and lit again on exit, without loading again', () => {
  const display = { models3d: true, irBoost: false };
  const { layer, frame } = readyLayer({ display });
  const tram = transitModelSpec(set, { mode: 'tram' });
  const items = new Map([
    ['t', itemAt(10, tram, { pickId: 't', tint: '#ff0000' })],
  ]);
  let models = frame(items, 0);
  let item = models.items.get('t');
  assert.equal(item.shading, 'pbr');
  assert.equal(item.maskColor, '#ff0000');
  display.irBoost = true;
  layer.frame(items, 100);
  item = models.items.get('t');
  assert.equal(item.shading, 'unlit');
  assert.deepEqual(item.tint, [1, 1, 1, 1]);
  assert.deepEqual(item.colorBlend, { mode: 'mix', amount: 1 });
  assert.equal(item.maskColor, undefined, 'no route colour under NVG/FLIR');
  assert.equal(item.show, true, 'still the visual: restyled in place');
  display.irBoost = false;
  layer.frame(items, 200);
  item = models.items.get('t');
  assert.equal(item.shading, 'pbr');
  assert.equal(item.maskColor, '#ff0000');
  layer.destroy();
});

test('a waterline layer clips each model at its origin, keeping the part above', () => {
  const { layer, frame } = readyLayer({
    display: { models3d: true },
    waterline: true,
  });
  const ship = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const models = frame(new Map([['s', itemAt(10, ship, { pickId: 's' })]]), 0);
  assert.equal(models.items.get('s').clip, 'belowOrigin');
  layer.destroy();

  const plain = readyLayer({ display: { models3d: true } });
  const others = plain.frame(
    new Map([['t', itemAt(10, transitModelSpec(set, { mode: 'tram' }))]]),
    0,
  );
  assert.equal(others.items.get('t').clip, undefined, 'others unclipped');
  plain.layer.destroy();
});

test('a failed model loads again after a while; the icon stays meanwhile', () => {
  const { viewer, draw } = fakeViewer();
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
  });
  const tram = transitModelSpec(set, { mode: 'tram' });
  const items = new Map([['t', itemAt(10, tram, { pickId: 't' })]]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  draw.loadFailed(models.spec.id, 't');
  layer.frame(items, 100);
  assert.equal(items.get('t').modelOwnsVisual, false);
  assert.equal(layer.settling, 0, 'a failed model is not waited on');
  layer.destroy();
});

test('without a draw port that draws models, vehicles stay icons', () => {
  const viewer = {};
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true }),
    policy: POLICY,
    draw: { models: undefined },
  });
  const items = new Map([
    ['t', itemAt(10, transitModelSpec(set, { mode: 'tram' }))],
  ]);
  assert.equal(layer.active(), false);
  assert.equal(layer.frame(items, 0), false);
  assert.equal(items.get('t').modelOwnsVisual, false);
  layer.destroy();
});
test('a vehicle drawn as its model keeps its card and its detection entry', () => {
  const read = (file) =>
    fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  assert.match(
    read('src/layers/transit/selection.js'),
    /marker\?\.show !== false \|\| entry\.modelOwnsVisual === true/,
  );
  assert.match(
    read('src/layers/rail/selection.js'),
    /entry\.marker\?\.show !== false \|\| entry\.modelOwnsVisual === true/,
  );
  assert.match(
    read('src/layers/transit/queries.js'),
    /marker\.show === false && entry\.modelOwnsVisual !== true/,
  );
  assert.match(
    read('src/layers/vessels/queries.js'),
    /if \(!visual\.visible\) return null;/,
  );
  assert.match(
    read('src/layers/transit/rendering.js'),
    /entry\.mode === 'unknown'/,
    'a vehicle of unknown mode keeps its icon',
  );
});

test("a tilt lays a vessel's deck on the sea surface's slope as the draw contract turns it", () => {
  const RAD = Math.PI / 180;
  const origin = Cesium.Cartesian3.fromDegrees(-122.5, 37.8, 0);
  const toLocal = Cesium.Matrix4.inverseTransformation(
    Cesium.Transforms.eastNorthUpToFixedFrame(origin),
    new Cesium.Matrix4(),
  );
  for (const heading of [0, 37, 90, 145, 200, 300])
    for (const slope of [
      { east: 0.1, north: 0 },
      { east: 0, north: 0.1 },
      { east: -0.07, north: 0.05 },
      { east: 0.5, north: 0.5 },
      { east: -1, north: 0.8 },
    ]) {
      const tilt = fleetModelTilt(heading, slope);
      // As the Cesium draw port turns a model (drawModels.js matrixOf).
      const frame = Cesium.Transforms.headingPitchRollToFixedFrame(
        origin,
        new Cesium.HeadingPitchRoll(
          (heading + FLEET_HEADING_OFFSET_DEG) * RAD,
          tilt.pitch,
          tilt.roll,
        ),
      );
      const deckUp = Cesium.Matrix4.multiplyByPointAsVector(
        toLocal,
        Cesium.Matrix4.multiplyByPointAsVector(
          frame,
          Cesium.Cartesian3.UNIT_Z,
          new Cesium.Cartesian3(),
        ),
        new Cesium.Cartesian3(),
      );
      const surfaceUp = Cesium.Cartesian3.normalize(
        new Cesium.Cartesian3(-slope.east, -slope.north, 1),
        new Cesium.Cartesian3(),
      );
      const degrees = Cesium.Cartesian3.angleBetween(deckUp, surfaceUp) / RAD;
      assert.ok(
        degrees < 1e-6,
        `heading ${heading}, ${JSON.stringify(slope)}: ${degrees}°`,
      );
    }
  assert.deepEqual(fleetModelTilt(90, null), { pitch: 0, roll: 0 });
  assert.deepEqual(fleetModelTilt(90, { east: NaN, north: 0 }), {
    pitch: 0,
    roll: 0,
  });
});

test('models float on a sea surface: raised by its height, tilted by its slope', () => {
  let wave = { heightM: 1.25, slope: { east: 0.05, north: -0.02 } };
  const asked = [];
  let surfaceFrames = 0;
  const { layer, frame } = readyLayer({
    display: { models3d: true },
    waterline: true,
    seaSurface: () => {
      surfaceFrames += 1;
      return (lon, lat) => {
        asked.push([lon, lat]);
        return wave;
      };
    },
  });
  const ship = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const item = itemAt(10, ship, { pickId: 's', headingDeg: 40 });
  const items = new Map([['s', item]]);
  const models = frame(items, 0);
  const placed = models.items.get('s');
  const rise = toLonLatH(placed.pos).height - toLonLatH(item.position).height;
  assert.ok(Math.abs(rise - (ship.elevationM || 0) - 1.25) < 1e-3, `${rise}`);
  const tilt = fleetModelTilt(40, wave.slope);
  assert.equal(placed.orientation.pitch, tilt.pitch);
  assert.equal(placed.orientation.roll, tilt.roll);
  assert.ok(placed.orientation.pitch !== 0 && placed.orientation.roll !== 0);
  const at = toLonLatH(item.position);
  assert.ok(Math.abs(asked.at(-1)[0] - at.lon) < 1e-9);
  assert.ok(Math.abs(asked.at(-1)[1] - at.lat) < 1e-9);
  assert.ok(surfaceFrames >= 2, 'asked once a frame');

  // A still surface writes nothing more; a moving one is written.
  const writes = models.writes;
  layer.frame(items, 2);
  assert.equal(models.writes, writes);
  wave = { heightM: 0.5, slope: { east: -0.03, north: 0.01 } };
  layer.frame(items, 3);
  assert.equal(models.writes, writes + 1);

  // Where the sea is flat the model stands level on its point.
  wave = null;
  layer.frame(items, 4);
  const level = models.items.get('s');
  assert.equal(level.orientation.pitch, 0);
  assert.equal(level.orientation.roll, 0);
  const flat = toLonLatH(level.pos).height - toLonLatH(item.position).height;
  assert.ok(Math.abs(flat - (ship.elevationM || 0)) < 1e-3, `${flat}`);
  layer.destroy();
});

test('a platform stands on the seabed, unmoved by the sea surface; a buoy floats', () => {
  const wave = { heightM: 2, slope: { east: 0.1, north: -0.05 } };
  const { layer, frame } = readyLayer({
    display: { models3d: true },
    waterline: true,
    seaSurface: () => () => wave,
  });
  const platform = vesselModelSpec(set, { type: 'Offshore Platform' });
  const buoy = vesselModelSpec(set, { type: 'Fixed structure off shore' });
  assert.equal(platform.model, 'offshore_platform');
  assert.equal(buoy.model, 'buoy_special');
  const rig = itemAt(10, platform, { pickId: 'p', headingDeg: 0 });
  const mark = itemAt(30, buoy, { pickId: 'b', headingDeg: 0 });
  const models = frame(
    new Map([
      ['p', rig],
      ['b', mark],
    ]),
    0,
  );
  const rise = (id, item) =>
    toLonLatH(models.items.get(id).pos).height -
    toLonLatH(item.position).height;

  const stood = models.items.get('p');
  assert.ok(Math.abs(rise('p', rig) - (platform.elevationM || 0)) < 1e-3);
  assert.equal(stood.orientation.pitch, 0);
  assert.equal(stood.orientation.roll, 0);

  const floated = models.items.get('b');
  assert.ok(Math.abs(rise('b', mark) - (buoy.elevationM || 0) - 2) < 1e-3);
  const tilt = fleetModelTilt(0, wave.slope);
  assert.equal(floated.orientation.pitch, tilt.pitch);
  assert.equal(floated.orientation.roll, tilt.roll);
  assert.ok(floated.orientation.pitch !== 0 || floated.orientation.roll !== 0);
  layer.destroy();
});

test('without a sea surface models stand level, as before', () => {
  const { layer, frame } = readyLayer({
    display: { models3d: true },
    waterline: true,
  });
  const ship = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const item = itemAt(10, ship, { pickId: 's' });
  const placed = frame(new Map([['s', item]]), 0).items.get('s');
  assert.equal(placed.orientation.pitch, 0);
  assert.equal(placed.orientation.roll, 0);
  const rise = toLonLatH(placed.pos).height - toLonLatH(item.position).height;
  assert.ok(Math.abs(rise - (ship.elevationM || 0)) < 1e-3);
  layer.destroy();
});

test('with iconTrueSize, fleet eligibility scales by apparent pixel size: large tankers admit far out, small boats wait until close', () => {
  // Camera 6 km up, 1000 px tall, 60° fovy => mpp ~ 6.93 m/px directly underneath.
  // A 335 m true-size tanker spans ~48.3 px (>= addPx 22) at 6 km and is admitted!
  // A 16 m true-size boat spans ~2.3 px (< prewarmPx 12) at 6 km and stays an icon!
  const { viewer, draw } = fakeViewer(6_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, altitudeCeilingM: 30_000 },
  });
  const tankerSpec = vesselModelSpec(set, {
    type: '80',
    length: 300,
    beam: 50,
  });
  const boatSpec = vesselModelSpec(set, { type: '37', length: 14, beam: 4 });
  const items = new Map([
    [
      'tanker',
      itemAt(0, tankerSpec, { pickId: 'tanker', trueSizeM: 335, symPx: 22 }),
    ],
    [
      'boat',
      itemAt(20, boatSpec, { pickId: 'boat', trueSizeM: 16, symPx: 14 }),
    ],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.deepEqual(
    [...models.items.keys()],
    ['tanker'],
    '300 m tanker admitted at 6 km; 14 m boat stays a readable sprite',
  );
  // At deep zoom (48.3 px >= symPx + 8 = 30 px): minPixelSize is strictly 0 (1.0x).
  assert.equal(models.items.get('tanker').minPixelSize, 0);
  layer.destroy();
});

test('with iconTrueSize, prewarm admits hidden models ahead of addPx, handoff matches sprite size, and deep zoom sends minPixelSize 0', () => {
  // Camera 15 km up => mpp ~ 17.32 m/px.
  // 280 m tanker spans ~16.2 px: inside [prewarmPx=12, addPx=22) -> prewarmed hidden!
  const { viewer, draw } = fakeViewer(15_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, altitudeCeilingM: 30_000, intervalMs: 0 },
  });
  const tankerSpec = vesselModelSpec(set, {
    type: '80',
    length: 250,
    beam: 42,
  });
  const items = new Map([
    [
      'tanker',
      itemAt(0, tankerSpec, { pickId: 'tanker', trueSizeM: 280, symPx: 22 }),
    ],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.ok(models.items.has('tanker'), 'pre-warmed hidden ahead of addPx');
  assert.equal(models.items.get('tanker').show, false);
  draw.ready(models.spec.id, 'tanker');
  layer.frame(items, 10);
  assert.equal(
    models.items.get('tanker').show,
    false,
    'ready pre-warmed model stays hidden until addPx',
  );
  assert.equal(items.get('tanker').modelOwnsVisual, false);
  layer.destroy();

  // Inside handoff band (camera 10.5 km => mpp ~ 12.12 m/px, truePx ~ 23.1 px in [22, 30)):
  // model receives positive minPixelSize matching smooth-maxed sprite!
  const mid = fakeViewer(10_500, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const midLayer = createFleetModelLayer({
    viewer: mid.viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, altitudeCeilingM: 30_000, intervalMs: 0 },
  });
  const midItems = new Map([
    [
      'tanker',
      itemAt(0, tankerSpec, { pickId: 'tanker', trueSizeM: 280, symPx: 22 }),
    ],
  ]);
  midLayer.frame(midItems, 0);
  const midModels = modelSet(mid.draw);
  assert.ok(
    midModels.items.get('tanker').minPixelSize > 0,
    'matches smooth-maxed sprite size inside handoff band',
  );
  midLayer.destroy();
});

test('with iconTrueSize, transit and rail use angular eligibility with 260 ms dissolve and strict 1.0x scale', () => {
  // Camera 500 m up => mpp ~ 0.577 m/px.
  // A 12 m bus spans ~20.8 px (>= addPx 20) -> admitted with minPixelSize 0 and 260 ms dissolve!
  // A 12 m bus at 2 km spans ~5.2 px (< prewarmPx 12) -> stays a 20 px badge!
  const { viewer, draw } = fakeViewer(500, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, cap: 4, intervalMs: 0 },
  });
  const busSpec = transitModelSpec(set, { mode: 'bus' });
  const items = new Map([
    [
      'near-bus',
      itemAt(0, busSpec, {
        pickId: 'near-bus',
        trueSizeM: busSpec.length,
        symPx: 20,
        addPx: 20,
        keepPx: 16,
        prewarmPx: 12,
        matchSpriteScale: false,
        dissolveMs: 260,
      }),
    ],
    [
      'far-bus',
      itemAt(2_000, busSpec, {
        pickId: 'far-bus',
        trueSizeM: busSpec.length,
        symPx: 20,
        addPx: 20,
        keepPx: 16,
        prewarmPx: 12,
        matchSpriteScale: false,
        dissolveMs: 260,
      }),
    ],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.deepEqual([...models.items.keys()], ['near-bus']);
  assert.equal(models.items.get('near-bus').minPixelSize, 0);
  draw.ready(models.spec.id, 'near-bus');
  layer.frame(items, 10);
  assert.equal(items.get('near-bus').iconDissolve?.durationMs, 260);
  layer.destroy();
});

test('with iconTrueSize, fleet models trigger enter and exit icon dissolves while keeping the 3D model alive during zoom-out', async () => {
  const { viewer, draw } = fakeViewer(1_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, intervalMs: 0 },
  });
  const shipSpec = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const items = new Map([
    ['s', itemAt(0, shipSpec, { pickId: 's', trueSizeM: 223, symPx: 22 })],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  draw.ready(models.spec.id, 's');
  // Ready frame starts enter dissolve ('out': sprite fades 1 -> 0 over opaque 3D model)
  layer.frame(items, 10);
  assert.equal(items.get('s').modelOwnsVisual, true);
  assert.equal(items.get('s').iconDissolve?.direction, 'out');
  assert.ok(
    layer.settling > 0,
    'keeps frames moving while enter dissolve runs',
  );

  // Let enter dissolve finish so 3D model owns visual completely (sprite opacity = 0).
  await new Promise((r) => setTimeout(r, 200));
  layer.frame(items, 210);
  assert.equal(items.get('s').iconDissolve, undefined);

  // Move far away so angular size drops below prewarmPx => starts exit dissolve ('in')
  // while keeping the 3D model alive in the set!
  items.set(
    's',
    itemAt(40_000, shipSpec, { pickId: 's', trueSizeM: 223, symPx: 22 }),
  );
  layer.frame(items, 220);
  assert.ok(models.items.has('s'), '3D model stays alive during exit dissolve');
  assert.equal(items.get('s').iconDissolve?.direction, 'in');
  assert.equal(items.get('s').modelOwnsVisual, true);
  assert.ok(layer.settling > 0, 'keeps frames moving while exit dissolve runs');

  // After dissolve duration (180 ms), model is cleanly released.
  await new Promise((r) => setTimeout(r, 200));
  layer.frame(items, 250);
  assert.equal(
    models.items.has('s'),
    false,
    'released once exit dissolve completes',
  );
  assert.equal(items.get('s').modelOwnsVisual, false);
  assert.equal(items.get('s').iconDissolve, undefined);
  layer.destroy();
});

test('with iconTrueSize, distance-based items without trueSizeM still admit models alongside true-size vessels', () => {
  const { viewer, draw } = fakeViewer(1_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, cap: 4 },
  });
  const tramSpec = transitModelSpec(set, { mode: 'tram' });
  const tankerSpec = vesselModelSpec(set, {
    type: '80',
    length: 300,
    beam: 50,
  });
  const items = new Map([
    ['tram-in', itemAt(100, tramSpec, { pickId: 'tram-in' })],
    ['tram-out', itemAt(3_500, tramSpec, { pickId: 'tram-out' })],
    [
      'tanker',
      itemAt(0, tankerSpec, { pickId: 'tanker', trueSizeM: 335, symPx: 22 }),
    ],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  assert.deepEqual(
    [...models.items.keys()].sort(),
    ['tanker', 'tram-in'],
    'tram without trueSizeM admits normally alongside true-size tanker',
  );
  layer.destroy();
});

test('with iconTrueSize, reversing an exit dissolve mid-fade preserves sprite opacity continuously', async () => {
  const { viewer, draw } = fakeViewer(1_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, intervalMs: 0 },
  });
  const shipSpec = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const items = new Map([
    ['s', itemAt(0, shipSpec, { pickId: 's', trueSizeM: 223, symPx: 22 })],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  draw.ready(models.spec.id, 's');
  layer.frame(items, 10);
  await new Promise((r) => setTimeout(r, 200));
  layer.frame(items, 210);
  assert.equal(items.get('s').iconDissolve, undefined);

  items.set(
    's',
    itemAt(40_000, shipSpec, { pickId: 's', trueSizeM: 223, symPx: 22 }),
  );
  layer.frame(items, 220);
  assert.equal(items.get('s').iconDissolve?.direction, 'in');
  await new Promise((r) => setTimeout(r, 90));

  items.set(
    's',
    itemAt(0, shipSpec, { pickId: 's', trueSizeM: 223, symPx: 22 }),
  );
  layer.frame(items, 310);
  const rev = items.get('s').iconDissolve;
  assert.equal(
    rev?.direction,
    'out',
    'reversed back to smooth fade-out instead of vanishing',
  );
  assert.ok(
    rev.startedAtMs < Date.now() - 20,
    'startedAtMs back-dated to preserve partial opacity instead of jumping to 1.0',
  );
  layer.destroy();
});

test('prewarm promotion never exceeds the active model cap while an exiting model dissolves out', async () => {
  const { viewer, draw } = fakeViewer(1_000, {
    capabilities: ['iconTrueSize'],
    clientHeight: 1000,
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, cap: 1, intervalMs: 0 },
  });
  const shipSpec = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  // Camera straight down from 1,000 m (mpp ≈ 1.155 m/px at 1000 px height / 60° FOV):
  // Ship A (trueSizeM 223 → ~193 px) is inside addPx; ship B (trueSizeM 18 → ~15.6 px)
  // is right under the camera (inView=true) in the prewarm band [12, 22).
  const items = new Map([
    ['a', itemAt(0, shipSpec, { pickId: 'a', trueSizeM: 223, symPx: 22 })],
    ['b', itemAt(10, shipSpec, { pickId: 'b', trueSizeM: 18, symPx: 22 })],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  draw.ready(models.spec.id, 'a');
  draw.ready(models.spec.id, 'b');
  layer.frame(items, 10);
  assert.equal(models.items.get('a')?.show, true, 'active ship A shows');
  assert.equal(
    models.items.get('b')?.show,
    false,
    'prewarmed ship B stays hidden',
  );

  // Let A finish its enter dissolve so its sprite is at alpha 0 and exiting takes a full 180 ms.
  await new Promise((r) => setTimeout(r, 200));
  layer.frame(items, 210);

  // Move A out of range (triggers 180 ms exit dissolve) and bring B inside addPx simultaneously.
  items.set(
    'a',
    itemAt(40_000, shipSpec, { pickId: 'a', trueSizeM: 223, symPx: 22 }),
  );
  items.set(
    'b',
    itemAt(10, shipSpec, { pickId: 'b', trueSizeM: 223, symPx: 22 }),
  );
  layer.frame(items, 220);
  const shownCount = [...models.items.values()].filter((m) => m.show).length;
  assert.ok(
    shownCount <= 1,
    `at most cap=1 models shown during exit dissolve (got ${shownCount})`,
  );
  assert.equal(models.items.get('a')?.show, true, 'A finishes exit dissolve');
  assert.equal(
    models.items.get('b')?.show,
    false,
    'B waits hidden until A releases its slot',
  );

  // Once A finishes dissolving out, B promotes cleanly into the freed slot.
  await new Promise((r) => setTimeout(r, 200));
  layer.frame(items, 420);
  layer.frame(items, 430);
  assert.equal(models.items.has('a'), false, 'A released after exit dissolve');
  assert.equal(models.items.get('b')?.show, true, 'B promoted once slot freed');
  layer.destroy();
});

test('negative-geoid low-altitude orbit keeps 3D ship models visible instead of dropping back to 2D', () => {
  // Port Everglades / US Atlantic: sea level sits ~28 m below the WGS84 ellipsoid.
  // An orbiting eye 10 m above the water (-18 m ellipsoid) looking at a ship 150 m
  // away (-28 m ellipsoid) must keep the 3D model shown, matching GPU icon culling.
  const lat = 26.09;
  const lon = -80.11;
  const shipPos = fromDegrees(lon, lat, -28);
  const eyePos = fromDegrees(lon, lat - 150 / 111_000, -18);
  const enu = eastNorthUp(eyePos);
  const viewer = { canvas: { clientHeight: 1000, height: 1000 } };
  const { draw } = bindFakeDraw(viewer, {
    capabilities: new Set(['iconTrueSize']),
    camera: {
      pose: () => ({
        lon,
        lat: lat - 150 / 111_000,
        height: -18,
        position: eyePos,
        direction: enu.y,
        up: enu.z,
        right: enu.x,
        fovy: Math.PI / 3,
        aspectRatio: 1.5,
      }),
    },
  });
  const layer = createFleetModelLayer({
    viewer,
    display: () => ({ models3d: true, models3dMode: 'proximity' }),
    policy: { ...POLICY, intervalMs: 0 },
  });
  const shipSpec = vesselModelSpec(set, { type: '70', length: 200, beam: 32 });
  const items = new Map([
    [
      'fl-ship',
      {
        position: shipPos,
        headingDeg: 90,
        spec: shipSpec,
        tint: null,
        pickId: 'fl-ship',
        trueSizeM: 228,
        symPx: 22,
      },
    ],
  ]);
  layer.frame(items, 0);
  const models = modelSet(draw);
  draw.ready(models.spec.id, 'fl-ship');
  layer.frame(items, 10);
  assert.equal(models.items.get('fl-ship')?.show, true);
  assert.equal(items.get('fl-ship').modelOwnsVisual, true);
  layer.destroy();
});

test('handoff minPixelSize scales by drawing-buffer pixelRatio and respects symScaleCurve', () => {
  const shipSpec = vesselModelSpec(set, { type: '70', length: 100, beam: 16 });
  // Camera at 3,500 m => mpp ≈ 4.04 m/px, trueSizeM 114 m => truePx ≈ 28.2 px (inside [addPx, symPx + 8)).
  const runWith = (pixelRatio) => {
    const viewer = {
      canvas: { clientHeight: 1000, height: 1000 * pixelRatio },
    };
    const position = fromDegrees(-122.4, 37.8, 3_500);
    const enu = eastNorthUp(position);
    const { draw } = bindFakeDraw(viewer, {
      capabilities: new Set(['iconTrueSize']),
      camera: {
        pose: () => ({
          lon: -122.4,
          lat: 37.8,
          height: 3_500,
          position,
          direction: scale(enu.z, -1),
          up: enu.y,
          right: enu.x,
          fovy: Math.PI / 3,
          aspectRatio: 1.5,
        }),
      },
    });
    const layer = createFleetModelLayer({
      viewer,
      display: () => ({ models3d: true, models3dMode: 'proximity' }),
      policy: { ...POLICY, intervalMs: 0 },
    });
    const items = new Map([
      [
        's',
        itemAt(0, shipSpec, {
          pickId: 's',
          trueSizeM: 114,
          symPx: 26,
          symScaleCurve: {
            near: 1000,
            nearValue: 1.0,
            far: 8_000_000,
            farValue: 0.55,
          },
        }),
      ],
    ]);
    layer.frame(items, 0);
    const models = modelSet(draw);
    draw.ready(models.spec.id, 's');
    layer.frame(items, 10);
    const minPx = models.items.get('s')?.minPixelSize ?? 0;
    layer.destroy();
    return minPx;
  };
  const at1x = runWith(1);
  const at2x = runWith(2);
  assert.ok(at1x > 0, `expected handoff minPixelSize > 0 at 1x, got ${at1x}`);
  assert.ok(
    Math.abs(at2x - at1x * 2) <= 0.5,
    `expected 2x drawing-buffer minPixelSize (${at2x}) ≈ 2× 1x (${at1x})`,
  );
});

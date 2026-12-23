// On a renderer that draws view sheets, a transit vehicle with a course is
// drawn as the view of its model (the one it is drawn as up close; a train
// one of its cars) in its mode colour, turned along its course on the
// ground; one without a course, of no known mode, or before the fleet set has
// loaded keeps its glyph. Zoomed in, the icon grows to the vehicle's true
// size, 3D models on or off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendering } from './rendering.js';
import { poseAt } from '../../testSupport/cameraPoses.mjs';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { recordFrameTest, viewFrameOf } from '../../geo/viewFrame.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fleetModelFakes } from '../../testSupport/fleetModelFakes.mjs';
import {
  TRANSIT_VIEWS,
  transitViewQuadDiameterM,
} from '../../data/transitViews.js';
import { TRANSIT_MODE_COLORS } from './policy.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';

const noop = () => {};

function vehicles(t, capabilities) {
  const viewer = {
    scene: { canvas: { clientWidth: 1280, clientHeight: 800 } },
  };
  const { draw, unbind } = bindFakeDraw(viewer, { capabilities });
  t.after(unbind);
  const state = {
    _viewer: viewer,
    _stylePreset: 'normal',
    _selectedKey: null,
    _vehicles: new Map(),
    _visible: new Set(),
    _moving: new Set(),
    _heightDirty: new Set(),
    now: () => Date.now(),
  };
  const rendering = createRendering({
    state,
    services: {
      render: {
        governorRequestRender: noop,
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
      },
      ground: { GROUND_FLOOR_LIFT_M: 0 },
      sprites: { spriteDrawOrder },
    },
    parts: { height: { nearGround: () => false }, trails: { update: noop } },
  });
  rendering.createMarkers(viewer);
  const add = (key, extra) => {
    const entry = { key, toCart: { x: 6378137, y: 0, z: 0 }, ...extra };
    state._vehicles.set(key, entry);
    rendering.addMarker(key, entry);
    entry.marker.show = true;
    rendering.markDirty(entry);
    return entry;
  };
  const item = (key) => {
    rendering.flushMarkers();
    for (const set of draw.sets.values())
      if (!set.disposed && set.items.has(key)) return set.items.get(key);
    return null;
  };
  return { draw, add, item, rendering };
}

test('a bus, ferry, tram or train with a course draws its model’s view along it, in its mode colour', async (t) => {
  await fleetModelFakes();
  const { draw, add, item } = vehicles(t, new Set(['viewSheets']));
  assert.deepEqual(
    draw.viewSheets.map(([id]) => id),
    [TRANSIT_VIEWS.id],
  );
  add('bus', { mode: 'bus', courseDeg: 45 });
  add('ferry', { mode: 'ferry', routeType: 4, courseDeg: 300 });
  add('tram', { mode: 'tram', routeType: 0, courseDeg: 10 });
  const bus = item('bus');
  assert.equal(bus.image.views, TRANSIT_VIEWS.id);
  assert.equal(bus.image.first, TRANSIT_VIEWS.subjects.city_bus);
  assert.equal(
    typeof bus.image.fallback,
    'string',
    'its glyph to fall back on',
  );
  assert.equal(bus.rotationMode, 'course');
  assert.equal(bus.course, 45);
  assert.deepEqual(bus.color, TRANSIT_MODE_COLORS.bus);
  // The route type picks the model, as it does up close.
  assert.equal(item('ferry').image.first, TRANSIT_VIEWS.subjects.fast_ferry);
  // Anything on rails draws its view too: a train one of its cars.
  assert.equal(item('tram').image.first, TRANSIT_VIEWS.subjects.tram);
  assert.equal(item('tram').rotationMode, 'course');
  add('metro', { mode: 'subway', routeType: 1, courseDeg: 80 });
  add('train', { mode: 'rail', routeType: 2, courseDeg: 200 });
  assert.equal(item('metro').image.views, TRANSIT_VIEWS.id);
  assert.equal(item('metro').image.first, TRANSIT_VIEWS.subjects.metro);
  assert.equal(item('train').image.first, TRANSIT_VIEWS.subjects.commuter_emu);
  assert.equal(item('train').course, 200);
});

test('with 3D models off a bus and a train grow to true size; a train to one car’s, not its set’s', async (t) => {
  await fleetModelFakes();
  const { add, item } = vehicles(t, new Set(['viewSheets', 'iconTrueSize']));
  add('bus', { mode: 'bus', courseDeg: 45 });
  add('train', { mode: 'rail', routeType: 2, courseDeg: 200 });
  add('still', { mode: 'bus', courseDeg: null });
  const bus = item('bus').trueSizeM;
  // A 12 m bus in its view's square: a little more than its length.
  assert.ok(bus > 12 && bus < 18, `bus ${bus}`);
  assert.equal(bus, transitViewQuadDiameterM('city_bus', 12));
  // A four-car commuter set is 98 m long; its view is one 24 m car.
  const train = item('train').trueSizeM;
  assert.ok(train > 24 && train < 32, `train ${train}`);
  assert.equal(train, transitViewQuadDiameterM('commuter_emu', 98.1));
  // No course, no view: the round glyph keeps its icon size.
  assert.equal(item('still').trueSizeM, undefined);
});

test('without the true-size capability the icons keep their size', async (t) => {
  await fleetModelFakes();
  const { add, item } = vehicles(t, new Set(['viewSheets']));
  add('bus', { mode: 'bus', courseDeg: 45 });
  assert.equal(item('bus').trueSizeM, undefined);
});

test('no course, no known mode: the glyph, turned on screen', async (t) => {
  await fleetModelFakes();
  const { add, item } = vehicles(t, new Set(['viewSheets']));
  add('still', { mode: 'bus', courseDeg: null });
  add('unknown', { mode: 'unknown', courseDeg: 90 });
  for (const key of ['still', 'unknown']) {
    const it = item(key);
    assert.equal(typeof it.image, 'string', key);
    assert.equal(it.rotationMode, 'screen', key);
  }
});

test('without view sheets a vehicle keeps its glyph', async (t) => {
  await fleetModelFakes();
  const { draw, add, item } = vehicles(t, new Set());
  assert.deepEqual(draw.viewSheets, []);
  add('bus', { mode: 'bus', courseDeg: 45 });
  assert.equal(typeof item('bus').image, 'string');
  assert.equal(item('bus').rotationMode, 'screen');
});

test('a new route type repaints the vehicle as its model’s view', async (t) => {
  await fleetModelFakes();
  const { add, item, rendering } = vehicles(t, new Set(['viewSheets']));
  const entry = add('bus', { mode: 'bus', routeType: 3, courseDeg: 45 });
  assert.equal(item('bus').image.first, TRANSIT_VIEWS.subjects.city_bus);
  entry.routeType = 710;
  rendering.applySpriteStyle(entry);
  assert.equal(item('bus').image.first, TRANSIT_VIEWS.subjects.double_decker);
});

test('a vehicle is in view where it is drawn, or has got to while it is hidden, not at its report', (t) => {
  const { add } = vehicles(t);
  const entry = add('bus', { mode: 'bus', toCart: fromDegrees(4, 52, 10) });
  const reported = { key: 'bus', lat: 52.02, lon: 4 };
  const over = (lat) => recordFrameTest(viewFrameOf(poseAt(lat, 4, 600)));
  assert.equal(over(52)('transit', reported), true);
  assert.equal(over(52.02)('transit', reported), false);
  // Out of view its marker is hidden where it left; its playback goes on.
  entry.marker.show = false;
  entry.sample = { lat: 52.04, lon: 4 };
  assert.equal(over(52.04)('transit', reported), true);
  assert.equal(over(52.02)('transit', reported), false);
  assert.equal(over(52)('transit', reported), false);
  // Not placed yet: its report stands in.
  entry.sample = { lat: NaN, lon: NaN };
  assert.equal(over(52.02)('transit', reported), true);
});

// On a renderer that draws view sheets, a transit vehicle with a course is
// drawn as the view of its model (the one it is drawn as up close) in its
// mode colour, turned along its course on the ground; one without a course,
// of no known mode, or before the fleet set has loaded keeps its glyph.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendering } from './rendering.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fleetModelFakes } from '../../testSupport/fleetModelFakes.mjs';
import { TRANSIT_VIEWS } from '../../data/transitViews.js';
import { TRANSIT_MODE_COLORS } from './policy.js';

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

test('a bus or ferry with a course draws its model’s view along it, in its mode colour; a tram keeps its glyph', async (t) => {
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
  // A tram is a hairline at icon size: it keeps its glyph until its model.
  assert.equal(typeof item('tram').image, 'string');
  assert.equal(item('tram').rotationMode, 'screen');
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

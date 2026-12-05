// On a renderer that draws view sheets, a train with a course is drawn as the
// view of one car of the model it is drawn as up close (by category and
// mode), in its category colour, turned along its course on the ground, in
// place of its round badge; one without a course keeps the badge. Zoomed in,
// the view grows to that one car's true size, 3D models on or off: only the
// model shows the whole train.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RAIL_SCALE_BY_DISTANCE, railTrainKey } from './policy.js';
import {
  BOSTON,
  railLayerHarness as harness,
  railTrain as train,
} from '../../testSupport/railLayerHarness.mjs';
import { fleetModelFakes } from '../../testSupport/fleetModelFakes.mjs';
import {
  TRANSIT_VIEWS,
  transitViewQuadDiameterM,
} from '../../data/transitViews.js';
import { TIMETABLE_POSITION_ALPHA } from '../../data/transitPolicy.js';

/** Trains near Boston, the layer on, on a renderer with `capabilities`. */
async function trains(t, capabilities, rows) {
  await fleetModelFakes();
  const app = harness(t, { at: BOSTON, capabilities });
  app.feeds.set('mbta-rail', () => rows);
  await app.enable();
  await app.poll();
  return app;
}

const item = (app, id) =>
  app.drawn('icons')?.items.get(railTrainKey('mbta-rail', id));

const near = (id, extra) =>
  train(id, BOSTON.lat + 0.001, BOSTON.lon + 0.001, extra);

test('a train with a course draws one car’s view along it, in its category colour, not its badge', async (t) => {
  const app = await trains(t, new Set(['viewSheets']), [
    near('T1', { bearing: 120, category: 'regional', mode: 'rail' }),
    near('I1', { bearing: 30, category: 'international', mode: 'rail' }),
    near('S1', { bearing: null }),
  ]);
  assert.deepEqual(
    app.draw.viewSheets.map(([id]) => id),
    [TRANSIT_VIEWS.id],
  );
  const regional = item(app, 'T1');
  assert.equal(regional.image.views, 'transit-views');
  // A regional train is a regional unit up close; far away, one of its cars.
  assert.equal(regional.image.first, TRANSIT_VIEWS.subjects.regional_dmu);
  assert.equal(
    typeof regional.image.fallback,
    'string',
    'a glyph to fall back on',
  );
  assert.equal(regional.rotationMode, 'course');
  assert.equal(regional.course, 120);
  // Tinted in its category colour (#7BE495).
  assert.deepEqual(
    regional.color.map((c) => Math.round(c * 255)),
    [0x7b, 0xe4, 0x95, 255],
  );
  assert.equal(item(app, 'I1').image.first, TRANSIT_VIEWS.subjects.high_speed);
  // No course: a view has a front, so the round badge stays.
  const still = item(app, 'S1');
  assert.equal(still.image.views, undefined);
  assert.equal(still.rotationMode, undefined);
});

test('with 3D models off a train grows to one car’s true size, not its set’s', async (t) => {
  const app = await trains(t, new Set(['viewSheets', 'iconTrueSize']), [
    near('T1', { bearing: 120, category: 'local', mode: 'rail' }),
    near('S1', { bearing: null }),
  ]);
  // A local train is a 98 m four-car commuter set; its view is one 24 m car.
  const trueSizeM = item(app, 'T1').trueSizeM;
  assert.ok(trueSizeM > 24 && trueSizeM < 32, `trueSizeM ${trueSizeM}`);
  assert.equal(trueSizeM, transitViewQuadDiameterM('commuter_emu', 98.1));
  assert.equal(item(app, 'S1').trueSizeM, undefined);
});

test('without view sheets a train keeps its badge', async (t) => {
  const app = await trains(t, null, [near('T1', { bearing: 120 })]);
  assert.deepEqual(app.draw.viewSheets, []);
  assert.equal(item(app, 'T1').image.views, undefined);
  assert.equal(item(app, 'T1').trueSizeM, undefined);
  assert.deepEqual(item(app, 'T1').scaleByDistance, RAIL_SCALE_BY_DISTANCE);
});

test('a train without a category draws as its mode’s train, not a bus, and stays counted', async (t) => {
  const app = await trains(t, new Set(['viewSheets']), [
    near('T1', { bearing: 120, category: null, mode: null }),
    near('M1', { bearing: 30, category: null, mode: 'metro' }),
    near('X1', { bearing: 60, category: 'suburban', mode: 'tram' }),
  ]);
  assert.equal(
    item(app, 'T1').image.first,
    TRANSIT_VIEWS.subjects.commuter_emu,
  );
  assert.equal(item(app, 'M1').image.first, TRANSIT_VIEWS.subjects.metro);
  assert.equal(item(app, 'X1').image.first, TRANSIT_VIEWS.subjects.tram);
  // In the local colour (#F2D04B), counted, and no category chip hides it.
  assert.deepEqual(
    item(app, 'T1').color.map((c) => Math.round(c * 255)),
    [0xf2, 0xd0, 0x4b, 255],
  );
  assert.equal(app.layer.getStats().count, 3);
  app.layer.setParams({
    local: false,
    regional: false,
    national: false,
    international: false,
  });
  assert.equal(app.layer.getStats().count, 3);
});

test('a train a server placed from its timetable keeps a hollow badge, dimmed, never a view or a true size', async (t) => {
  const app = await trains(t, new Set(['viewSheets', 'iconTrueSize']), [
    near('T1', { bearing: 120, category: 'regional', mode: 'rail' }),
    near('P1', {
      bearing: 120,
      category: 'regional',
      mode: 'rail',
      positionSource: 'schedule',
    }),
  ]);
  const live = item(app, 'T1');
  const placed = item(app, 'P1');
  assert.equal(live.image.views, 'transit-views');
  assert.equal(placed.image.views, undefined, 'its badge, not a view');
  assert.equal(placed.trueSizeM, undefined);
  assert.equal(placed.image.key, 'rail:regional:timetable');
  assert.notEqual(placed.image.canvas, null);
  assert.equal(placed.color[3], TIMETABLE_POSITION_ALPHA);
  // Selecting another train dims it further, as it dims every other train.
  app.parts().selection.selectTrain(railTrainKey('mbta-rail', 'T1'));
  await app.settle();
  assert.ok(
    item(app, 'P1').color[3] < TIMETABLE_POSITION_ALPHA,
    'dimmed by the selection too',
  );
});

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
    near('M1', { bearing: 30, category: 'transit', mode: 'metro' }),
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
  assert.equal(item(app, 'M1').image.first, TRANSIT_VIEWS.subjects.metro);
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

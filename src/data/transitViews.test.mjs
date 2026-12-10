import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveTransit } from './fleetModels.js';
import {
  CAR_VIEW_MODELS,
  registerTransitViews,
  setTransitModelHandoff,
  TRANSIT_VIEWS,
  transitViewQuadDiameterM,
  transitViewRef,
} from './transitViews.js';
import manifest from './transitViews.json' with { type: 'json' };

const types = JSON.parse(
  readFileSync(
    new URL('../../public/models/fleet/types.json', import.meta.url),
    'utf8',
  ),
);
const catalog = JSON.parse(
  readFileSync(
    new URL('../../public/models/fleet/catalog.json', import.meta.url),
    'utf8',
  ),
);

test('every model a transit mode, GTFS route type or rail category draws is on the sheet and draws its view at icon size', () => {
  const { transit } = types;
  const vehicles = [
    ...Object.keys(transit.modes).map((mode) => ({ mode })),
    ...Object.keys(transit.route_types).map((routeType) => ({ routeType })),
    ...Object.entries(transit.rail).flatMap(([railCategory, modes]) =>
      Object.keys(modes).map((railMode) => ({ railCategory, railMode })),
    ),
    {},
  ];
  const seen = new Set();
  for (const vehicle of vehicles) {
    const { model } = resolveTransit(types, vehicle);
    seen.add(model);
    const where = `${JSON.stringify(vehicle)} → ${model}`;
    assert.ok(Number.isInteger(TRANSIT_VIEWS.subjects[model]), where);
    const ref = transitViewRef(model, 'glyph');
    assert.equal(ref.views, TRANSIT_VIEWS.id, where);
    assert.equal(ref.first, TRANSIT_VIEWS.subjects[model]);
    assert.equal(ref.fallback, 'glyph');
  }
  // Buses and anything on rails draw views alike.
  for (const model of [
    'city_bus',
    'fast_ferry',
    'tram',
    'light_rail',
    'metro',
    'commuter_emu',
    'regional_dmu',
    'intercity',
    'high_speed',
  ])
    assert.ok(seen.has(model) && transitViewRef(model, 'glyph'), model);
});

test('a train set’s view is one of its cars: its true size is that car’s, whatever the set’s length', () => {
  for (const model of CAR_VIEW_MODELS) {
    const car = manifest.subjects[model];
    // One car (about 13 to 26 m), well short of the set its model draws.
    assert.ok(
      car.lengthM >= 13 && car.lengthM <= 26,
      `${model} ${car.lengthM}`,
    );
    assert.ok(catalog[model].length > 1.9 * car.lengthM, model);
    const quad = transitViewQuadDiameterM(model, catalog[model].length);
    assert.ok(
      quad > car.lengthM && quad < 1.4 * car.lengthM,
      `${model} ${quad}`,
    );
    assert.equal(quad, transitViewQuadDiameterM(model, 10));
  }
  // A tram and a bus are drawn whole: their view scales with their length.
  for (const model of ['tram', 'light_rail', 'city_bus']) {
    assert.ok(!CAR_VIEW_MODELS.has(model), model);
    const { lengthM } = manifest.subjects[model];
    const quad = transitViewQuadDiameterM(model, lengthM);
    assert.ok(quad > lengthM && quad < 1.4 * lengthM, `${model} ${quad}`);
    assert.ok(
      Math.abs(transitViewQuadDiameterM(model, 2 * lengthM) - 2 * quad) < 1e-9,
    );
  }
  assert.equal(transitViewQuadDiameterM('no_such_model', 12), 0);
  assert.equal(transitViewQuadDiameterM(null, 12), 0);
});

test('a model whose view grew to its true size hands over as an aircraft’s does; a train’s, from one car, changes shape', () => {
  const bus = { spec: { model: 'city_bus', length: 12, beam: 2.6 } };
  setTransitModelHandoff(bus, 15, 20);
  assert.equal(bus.trueSizeM, 15);
  assert.equal(bus.symPx, 20);
  assert.equal(bus.matchSpriteScale, true);
  assert.equal(bus.addPx, undefined, 'the shared thresholds');
  assert.equal(bus.dissolveMs, 180);
  const train = { spec: { model: 'metro', length: 115, beam: 3.06 } };
  setTransitModelHandoff(train, 26, 18);
  assert.equal(train.trueSizeM, Math.min(115, 6 * 3.06));
  assert.equal(train.matchSpriteScale, false);
  assert.equal(train.addPx, 24);
  assert.equal(train.dissolveMs, 260);
  // An icon at a fixed size (no course) changes shape too.
  setTransitModelHandoff(bus, 0, 20);
  assert.equal(bus.matchSpriteScale, false);
  assert.equal(bus.trueSizeM, 12);
});

test('a model the sheet lacks keeps its flat icon; equal refs are one object', () => {
  assert.equal(transitViewRef('no_such_model', 'glyph'), null);
  assert.equal(transitViewRef(null, 'glyph'), null);
  assert.equal(
    transitViewRef('city_bus', 'glyph'),
    transitViewRef('city_bus', 'glyph'),
  );
  assert.notEqual(
    transitViewRef('city_bus', 'glyph'),
    transitViewRef('city_bus', 'other glyph'),
  );
  assert.ok(Object.isFrozen(transitViewRef('tram', 'glyph')));
  const uprightRef = transitViewRef('city_bus', 'pip', { upright: true });
  const courseRef = transitViewRef('city_bus', 'pip');
  assert.equal(uprightRef.upright, true);
  assert.equal(courseRef.upright, undefined);
  assert.notEqual(uprightRef, courseRef);
  assert.equal(
    uprightRef,
    transitViewRef('city_bus', 'pip', { upright: true }),
  );
  assert.ok(Object.isFrozen(uprightRef));
});

test('TRANSIT_VIEWS is consistent: a block a subject, every block on the sheet, never seen from below', () => {
  const { sheet, frames, subjects } = TRANSIT_VIEWS;
  assert.equal(frames, 208);
  const firsts = Object.values(subjects).sort((a, b) => a - b);
  firsts.forEach((first, i) => assert.equal(first, i * frames));
  assert.ok(firsts.at(-1) + frames <= sheet.columns * sheet.rows);
  // The last ring is the horizon: a vehicle on the ground is not seen from below.
  assert.equal((sheet.rings.length - 1) * sheet.ringStepDeg, 90);
  assert.ok(Object.isFrozen(TRANSIT_VIEWS));
  assert.ok(Object.isFrozen(subjects));
});

test('the sheet registers once per draw port, only on a renderer that draws views', () => {
  const calls = [];
  const port = { views: (id, sheet) => calls.push([id, sheet.image]) };
  const views = new Set(['viewSheets']);
  assert.equal(registerTransitViews(port, new Set()), false);
  assert.equal(registerTransitViews({}, views), false);
  assert.equal(registerTransitViews(null, views), false);
  assert.equal(
    registerTransitViews(port, views, (url) => `cdn${url}`),
    true,
  );
  assert.equal(registerTransitViews(port, views), true);
  assert.deepEqual(calls, [
    ['transit-views', 'cdn/sprites/transit-views.webp'],
  ]);
});

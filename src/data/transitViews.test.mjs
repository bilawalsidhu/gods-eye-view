import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveTransit } from './fleetModels.js';
import {
  ICON_VIEW_MODELS,
  registerTransitViews,
  TRANSIT_VIEWS,
  transitViewRef,
} from './transitViews.js';

const types = JSON.parse(
  readFileSync(
    new URL('../../public/models/fleet/types.json', import.meta.url),
    'utf8',
  ),
);

test('every model a transit mode, GTFS route type or rail category draws is on the sheet; only short ones draw views at icon size', () => {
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
    if (!ICON_VIEW_MODELS.has(model)) {
      assert.equal(ref, null, `${where}: its flat icon`);
      continue;
    }
    assert.equal(ref.views, TRANSIT_VIEWS.id);
    assert.equal(ref.first, TRANSIT_VIEWS.subjects[model]);
    assert.equal(ref.fallback, 'glyph');
  }
  // Buses draw views; anything on rails keeps its icon.
  for (const model of ['city_bus', 'coach', 'fast_ferry', 'van'])
    assert.ok(ICON_VIEW_MODELS.has(model), model);
  for (const model of ['tram', 'metro', 'commuter_emu', 'high_speed'])
    assert.equal(transitViewRef(model, 'glyph'), null, model);
  for (const model of ICON_VIEW_MODELS) assert.ok(seen.has(model), model);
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

// src/ui/drawnShapeCards.test.mjs — a drawn shape's card in Context: a place
// at the shape's centre with the shape's figures, opened from Draw's details
// button or when a shape is finished, read again when the shape changes and
// closed when it goes.
import './../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, reactive } from 'vue';
import { presentDrawMarks } from '../annotations/drawMarks.js';
import { describePlace, drawnPlaceIdentity } from './placeCard.js';
import { DRAW_MARK_DETAILS_EVENT } from './contextEvents.js';
import { useDrawnShapeCards } from './drawnShapeCards.js';
import { factFigure, factLabel, factValue } from './stores/entityCard.js';

const YARD = {
  id: 'a1',
  type: 'area',
  manual: true,
  name: 'Yard',
  ring: [
    [30, 50],
    [30.02, 50],
    [30.02, 50.01],
    [30, 50.01],
  ],
  areaM2: 268_000,
  perimeterM: 2_100,
  color: 'primary',
};
const ROAD = {
  id: 'l1',
  type: 'route',
  manual: true,
  name: null,
  path: [
    [10, 0],
    [10, 0.01],
  ],
  distanceM: 1_112,
  color: 'amber',
};
const rowsOf = (marks) => presentDrawMarks(marks);

test('a drawn area is a place at its centre that leads with its area, perimeter and points', () => {
  const [row] = rowsOf([YARD]);
  const identity = drawnPlaceIdentity(row);
  assert.equal(identity.id, 'drawn:a1');
  assert.equal(identity.label, 'Yard');
  assert.equal(identity.place.from, 'drawn');
  assert.equal(identity.place.drawn.markId, 'a1');
  const card = describePlace(identity);
  assert.equal(card.kind, 'drawn');
  assert.equal(card.icon, 'pentagon');
  assert.equal(card.title, 'Yard');
  assert.ok(
    Math.abs(card.lat - 50.005) < 1e-9 && Math.abs(card.lon - 30.01) < 1e-9,
  );
  assert.deepEqual(card.headline, ['area', 'perimeter', 'points']);
  const fact = (field) => card.facts.find((entry) => entry.field === field);
  assert.deepEqual(factFigure(fact('area')), { number: '26.8', unit: 'ha' });
  assert.deepEqual(factFigure(fact('perimeter')), {
    number: '2.1',
    unit: 'km',
  });
  assert.equal(factValue(fact('points')), '4');
  assert.equal(factLabel(fact('centre')), 'Centre');
  assert.equal(factValue(fact('centre')), '50.0050, 30.0100');
  assert.equal(factValue(fact('extent')), '1.4 km wide, 1.1 km north to south');
});

test('a drawn line leads with its length; a pin is a place that leads with its centre', () => {
  const [line] = rowsOf([ROAD]);
  const card = describePlace(drawnPlaceIdentity(line));
  assert.equal(card.icon, 'timeline');
  assert.equal(card.title, 'Line', 'an unnamed shape goes by its kind');
  assert.deepEqual(card.headline, ['length', 'points']);
  assert.deepEqual(factFigure(card.facts.find((f) => f.field === 'length')), {
    number: '1.1',
    unit: 'km',
  });
  assert.equal(
    card.facts.some((f) => f.field === 'area'),
    false,
  );
  const [pin] = rowsOf([
    {
      id: 'p',
      type: 'pin',
      manual: true,
      name: 'Camp',
      anchor: { lat: 1, lon: 2 },
    },
  ]);
  const identity = drawnPlaceIdentity(pin);
  assert.equal(identity.id, 'drawn:p');
  const spot = describePlace(identity);
  assert.equal(spot.icon, 'location_on');
  assert.equal(spot.title, 'Camp');
  assert.deepEqual([spot.lat, spot.lon], [1, 2]);
  assert.deepEqual(spot.headline, ['centre']);
  assert.deepEqual(
    spot.facts.map((f) => f.field),
    ['centre'],
    'no size, points or extent',
  );
  const [nowhere] = rowsOf([
    { id: 'q', type: 'pin', manual: true, anchor: { lat: 95, lon: 2 } },
  ]);
  assert.equal(drawnPlaceIdentity(nowhere), null, 'a pin off the globe');
});

function setup(t, { active = true, marks = [] } = {}) {
  const display = reactive({ draw: { active, marks: rowsOf(marks) } });
  const opened = [];
  const reread = [];
  const shownTabs = [];
  let cleared = 0;
  const cards = reactive({
    card: null,
    select(identity, options = {}) {
      opened.push({ id: identity.id, label: identity.label, options });
      this.card = { identity };
      return true;
    },
    reread(identity) {
      if (this.card?.identity?.id !== identity.id) return false;
      reread.push(identity.label);
      this.card = { identity };
      return true;
    },
    clear() {
      cleared += 1;
      this.card = null;
    },
  });
  const pinned = { show: (tab) => shownTabs.push(tab) };
  const areas = reactive({
    openId: null,
    openArea(id) {
      this.openId = id;
    },
  });
  const scope = effectScope();
  const stop = scope.run(() =>
    useDrawnShapeCards({ display, cards, pinned, areas }),
  );
  t.after(() => {
    stop();
    scope.stop();
  });
  const publish = (
    next,
    { drawing = display.draw.active, finished = display.draw.finished } = {},
  ) => {
    display.draw = { active: drawing, marks: rowsOf(next), finished };
  };
  return {
    display,
    cards,
    areas,
    opened,
    reread,
    shownTabs,
    publish,
    cleared: () => cleared,
  };
}

test('a shape just finished opens its page in Areas; shapes already there, restored or drawn for another feature do not', async (t) => {
  const { opened, shownTabs, publish, areas } = setup(t, { marks: [ROAD] });
  await nextTick();
  assert.equal(areas.openId, null, 'the board as it was is not news');
  // Draw is already off when the finished shape is published.
  publish([ROAD, YARD], {
    drawing: false,
    finished: { id: 'a1', seq: 1, openCard: true },
  });
  await nextTick();
  assert.equal(areas.openId, 'drawn:a1');
  assert.deepEqual(opened, [], 'no Inspect card');
  assert.deepEqual(shownTabs, []);
  areas.openId = null;
  const POND = { ...YARD, id: 'a2', name: 'Pond' };
  publish([ROAD, YARD, POND]);
  await nextTick();
  assert.equal(
    areas.openId,
    null,
    'a shape that appears with nothing finished (a restore) opens nothing',
  );
  const MOAT = { ...YARD, id: 'a3', name: 'Moat' };
  publish([ROAD, YARD, POND, MOAT], {
    finished: { id: 'a3', seq: 2, openCard: false },
  });
  await nextTick();
  assert.equal(
    areas.openId,
    null,
    'a shape drawn once for a feature opens nothing',
  );
});

test('details (a click on the shape) opens its page in Areas; a card opened from there follows a rename and closes when the shape goes', async (t) => {
  const { opened, reread, publish, cards, cleared, areas } = setup(t, {
    active: false,
    marks: [ROAD, YARD],
  });
  document.dispatchEvent(
    new CustomEvent(DRAW_MARK_DETAILS_EVENT, { detail: { id: 'a1' } }),
  );
  assert.equal(areas.openId, 'drawn:a1');
  document.dispatchEvent(
    new CustomEvent(DRAW_MARK_DETAILS_EVENT, { detail: { id: 'gone' } }),
  );
  assert.equal(areas.openId, 'drawn:a1', 'an unknown shape opens nothing');
  // The area page's What's inside opens the shape's Inspect card.
  cards.select(drawnPlaceIdentity(rowsOf([YARD])[0]), { explicit: true });
  assert.equal(opened.length, 1);
  publish([ROAD, { ...YARD, name: 'Lot' }]);
  await nextTick();
  assert.deepEqual(reread, ['Lot'], 'read again in place');
  assert.equal(opened.length, 1, 'not a new pick, which would bring Inspect forward');
  publish([ROAD, { ...YARD, name: 'Lot', color: 'red' }]);
  await nextTick();
  assert.deepEqual(reread, ['Lot'], 'a recolour changes no figure');
  publish([ROAD]);
  await nextTick();
  assert.equal(cleared(), 1);
  assert.equal(cards.card, null);
});

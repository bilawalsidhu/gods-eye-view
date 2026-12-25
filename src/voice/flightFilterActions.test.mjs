// filter_flights sets what the Flights layer draws through the layer manager,
// as the row's category chips do, and answers with the count left shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import {
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import {
  DEFAULT_FLIGHT_CATEGORIES,
  matchesFlightFilter,
  normalizeFlightCategories,
  normalizeFlightFilter,
} from '../layers/flights/categories.js';
import { filterFlights } from './flightFilterActions.js';
import { GEV_ACTION_SCHEMAS } from './actionSchemas.js';
import { validateArgs } from '../../scripts/voice-bench/grade.mjs';
import { AIRCRAFT_CATEGORIES } from '../data/aircraftClass.js';
import { setLocale } from '../i18n/index.js';
import { attachVoiceResult } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

installVoiceWindow();
globalThis.document ??= Object.assign(new EventTarget(), { stub: true });

const FLEET = [
  { callsign: 'DAL101', typeCode: 'A320', category: 'airliners' },
  { callsign: 'DAL202', typeCode: 'B738', category: 'airliners' },
  { callsign: 'UAL303', typeCode: 'A320', category: 'airliners' },
  { callsign: 'SKW404', typeCode: 'E75L', category: 'regional' },
  { callsign: 'N135HM', typeCode: 'EC35', category: 'helicopters' },
  { callsign: 'N172SP', typeCode: 'C172', category: 'light' },
];

/**
 * A Flights layer with the real layer's parameters (categories, airlines,
 * types) over a fixed fleet; it counts what it would draw.
 */
function flightsLayer({ refill = () => Promise.resolve(true) } = {}) {
  let categories = { ...DEFAULT_FLIGHT_CATEGORIES };
  let filter = normalizeFlightFilter({});
  const applied = [];
  const origins = [];
  return {
    applied,
    origins,
    id: 'flights',
    name: 'Live Flights',
    source: 'test',
    updateInterval: -1,
    async init() {},
    async enable() {},
    async disable() {},
    async update() {},
    setParams(params, { origin } = {}) {
      applied.push(params);
      origins.push(origin);
      filter = normalizeFlightFilter(params, filter);
      categories = normalizeFlightCategories(params, categories);
      return true;
    },
    getParams() {
      return {
        ...categories,
        airlines: [...filter.airlines],
        types: [...filter.types],
      };
    },
    getStats() {
      return {
        count: FLEET.filter(
          (contact) =>
            categories[contact.category] &&
            matchesFlightFilter(contact, filter),
        ).length,
        lastUpdate: Date.now(),
      };
    },
    flightFilterRefilled: () => refill(),
    getAnalystRecords: () =>
      FLEET.filter(
        (contact) =>
          categories[contact.category] && matchesFlightFilter(contact, filter),
      ).map((contact, index) => ({
        id: `f${index}`,
        lat: 37.6,
        lon: -122.4,
        callsign: contact.callsign,
        typeCode: contact.typeCode,
      })),
  };
}

async function managerWith(layer, { enabled = true } = {}) {
  const dataManager = new DataLayerManager(fakeVoiceViewer());
  dataManager.register(layer);
  if (enabled) await dataManager.setEnabled('flights', true);
  return dataManager;
}

test("the filter_flights schema takes the chips' categories and airline/type codes", () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'filter_flights',
  ).parameters;
  assert.deepEqual(schema.properties.action.enum, ['set', 'clear', 'status']);
  assert.deepEqual(schema.properties.categories.items.enum, [
    ...AIRCRAFT_CATEGORIES,
  ]);
  assert.equal(
    schema.properties.categories.maxItems,
    AIRCRAFT_CATEGORIES.length,
  );
  assert.deepEqual(
    validateArgs(schema, {
      action: 'set',
      categories: ['helicopters'],
      airlines: ['DAL'],
      types: ['A320', 'B38M'],
    }),
    [],
  );
  assert.ok(
    validateArgs(schema, { action: 'set', airlines: ['DELTA'] }).length,
  );
  assert.ok(
    validateArgs(schema, { action: 'set', categories: ['jets'] }).length,
  );
  assert.ok(validateArgs(schema, { action: 'set', categories: [] }).length);
});

test('categories show only the ones named, through the same params the chips set', async () => {
  const layer = flightsLayer();
  const dataManager = await managerWith(layer);
  const result = await filterFlights(dataManager, {
    action: 'set',
    categories: ['helicopters'],
  });
  assert.equal(result.ok, true);
  assert.equal(result.applied, true);
  assert.equal(result.shown, 1);
  assert.deepEqual(result.filter.categories, ['helicopters']);
  assert.equal(result.filtered, true);
  assert.match(result.say, /only helicopters\. 1 flight is shown\./);
  // The chips' own keys: every category, true only for the one shown.
  const params = dataManager.getLayerParams('flights');
  for (const key of AIRCRAFT_CATEGORIES)
    assert.equal(params[key], key === 'helicopters', key);
});

test('set replaces the whole filter: a part it does not name is cleared', async () => {
  const layer = flightsLayer();
  const dataManager = await managerWith(layer);
  const delta = await filterFlights(dataManager, {
    action: 'set',
    airlines: ['dal'],
  });
  assert.equal(delta.shown, 2);
  assert.deepEqual(delta.filter.airlines, ['DAL']);
  assert.match(delta.say, /airline DAL\. 2 flights are shown\./);
  // "Only Delta A320s" names both.
  const deltaA320 = await filterFlights(dataManager, {
    action: 'set',
    airlines: ['DAL'],
    types: ['A320'],
  });
  assert.deepEqual(deltaA320.filter.airlines, ['DAL']);
  assert.deepEqual(deltaA320.filter.types, ['A320']);
  assert.equal(deltaA320.shown, 1);
  // "Just the helicopters" after "only Delta": only helicopters, any airline.
  const helicopters = await filterFlights(dataManager, {
    action: 'set',
    categories: ['helicopters'],
  });
  assert.deepEqual(helicopters.filter, {
    categories: ['helicopters'],
    hiddenCategories: AIRCRAFT_CATEGORIES.filter(
      (key) => key !== 'helicopters',
    ),
    airlines: [],
    types: [],
  });
  assert.equal(helicopters.shown, 1);
  // An airline alone shows every category again.
  const united = await filterFlights(dataManager, {
    action: 'set',
    airlines: ['UAL'],
  });
  assert.deepEqual(united.filter.categories, [...AIRCRAFT_CATEGORIES]);
  assert.equal(united.shown, 1);
  // Asking for what is already set changes nothing, and says so.
  const same = await filterFlights(dataManager, {
    action: 'set',
    airlines: ['UAL'],
  });
  assert.equal(same.applied, false);
  assert.match(same.say, /^That filter was already set\./);
  const status = await filterFlights(dataManager, { action: 'status' });
  assert.equal(status.applied, false);
  assert.equal(status.shown, 1);
});

test('clear shows every flight again and counts once the refill has drawn them', async () => {
  let refilled = false;
  const layer = flightsLayer({
    refill: () =>
      new Promise((resolve) =>
        setImmediate(() => {
          refilled = true;
          resolve(true);
        }),
      ),
  });
  const dataManager = await managerWith(layer);
  await filterFlights(dataManager, {
    action: 'set',
    categories: ['airliners'],
    airlines: ['UAL'],
  });
  const cleared = await filterFlights(dataManager, { action: 'clear' });
  assert.equal(refilled, true, 'answered after the refill');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.filtered, false);
  assert.equal(cleared.shown, FLEET.length);
  assert.match(cleared.say, /every flight\. 6 flights are shown\./);
  assert.deepEqual(layer.applied.at(-1), {
    ...DEFAULT_FLIGHT_CATEGORIES,
    airlines: [],
    types: [],
  });
});

test('a refill that failed or never ran says the count may still rise', async () => {
  const layer = flightsLayer({ refill: () => Promise.resolve(false) });
  const dataManager = await managerWith(layer);
  await filterFlights(dataManager, { action: 'set', airlines: ['DAL'] });
  const cleared = await filterFlights(dataManager, { action: 'clear' });
  assert.equal(cleared.ok, true);
  assert.match(
    cleared.say,
    /^The flights this lets back in have not loaded yet/,
  );
});

test('repeated codes count once; more than twenty different ones are refused', async () => {
  const dataManager = await managerWith(flightsLayer());
  const repeated = await filterFlights(dataManager, {
    action: 'set',
    airlines: Array(25).fill('dal'),
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.applied, true);
  assert.deepEqual(repeated.filter.airlines, ['DAL']);
  const many = Array.from(
    { length: 21 },
    (_, index) => `A${String.fromCharCode(65 + index)}A`,
  );
  const refused = await filterFlights(dataManager, {
    action: 'set',
    airlines: many,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'BAD_VALUE');
  assert.deepEqual(
    dataManager.getLayerParams('flights').airlines,
    ['DAL'],
    'the filter is unchanged',
  );
});

test('a layer that is off, or a malformed request, is refused and changes nothing', async () => {
  const layer = flightsLayer();
  const off = await managerWith(layer, { enabled: false });
  const refused = await filterFlights(off, {
    action: 'set',
    airlines: ['DAL'],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'LAYER_OFF');
  const dataManager = await managerWith(flightsLayer());
  for (const args of [
    { action: 'set' },
    { action: 'set', categories: [] },
    { action: 'set', categories: ['jets'] },
    { action: 'set', airlines: ['DELTA'] },
    { action: 'set', types: ['A3200'] },
    { action: 'hide' },
  ]) {
    const result = await filterFlights(dataManager, args);
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.code, 'BAD_VALUE', JSON.stringify(args));
  }
  assert.equal(
    (await filterFlights(dataManager, { action: 'status' })).filtered,
    false,
  );
});

test('the voice runner turns Flights on first, then filters, and returns the voice result', async () => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const layer = flightsLayer();
  const dataManager = await managerWith(layer, { enabled: false });
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager,
  });
  const result = await runner('filter_flights', {
    action: 'set',
    airlines: ['DAL'],
  });
  assert.equal(dataManager.isEnabled('flights'), true);
  assert.equal(result.ok, true);
  assert.equal(result.action, 'filter_flights');
  assert.equal(result.shown, 2);
  assert.equal(layer.origins.at(-1), 'voice');
  // Status and clear never turn the layer on.
  await dataManager.setEnabled('flights', false);
  for (const action of ['status', 'clear']) {
    const result = await runner('filter_flights', { action });
    assert.equal(result.ok, false, action);
    assert.equal(result.code, 'LAYER_OFF', action);
    assert.equal(dataManager.isEnabled('flights'), false, action);
  }
  // A programmatic caller changes the layer as itself.
  await dataManager.setEnabled('flights', true);
  await runner(
    'filter_flights',
    { action: 'set', airlines: ['UAL'] },
    { origin: 'programmatic' },
  );
  assert.equal(layer.origins.at(-1), 'programmatic');
  runner.dispose();
});

test('an aircraft count or what is in view, with a filter set, says the filter', async () => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = await managerWith(flightsLayer());
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager,
    styleManager: { activeStyle: 'normal' },
  });
  const query = { layers: ['flights'], scope: { kind: 'anywhere' } };
  const unfiltered = await runner('analyst_query', query);
  assert.equal(unfiltered.ok, true, unfiltered.error);
  assert.equal(unfiltered.flightsFilter, undefined);
  await runner('filter_flights', {
    action: 'set',
    categories: ['helicopters'],
  });
  const counted = await runner('analyst_query', query);
  assert.equal(counted.ok, true, counted.error);
  assert.deepEqual(counted.flightsFilter.categories, ['helicopters']);
  assert.match(counted.flightsFilterNote, /^Flights shows only helicopters/);
  assert.match(counted.display.caveat, /only helicopters/);
  // Read first, and in the summary and the spoken line.
  assert.equal(Object.keys(counted)[0], 'flightsFilterNote');
  assert.match(
    counted.flightsFilterNote,
    /so other flights are not counted\.$/,
  );
  if (typeof counted.summary === 'string')
    assert.match(counted.summary, /only helicopters/);
  const { attachVoiceResult } = await import('./speech.js');
  assert.match(
    attachVoiceResult('analyst_query', counted).say,
    /Flights shows only helicopters, so other flights are not counted\.$/,
  );
  const context = await runner('get_entity_context', {});
  assert.match(context.flightsFilterNote ?? '', /only helicopters/);
  assert.equal(Object.keys(context)[0], 'flightsFilterNote');
  runner.dispose();
});

test("with a filter set, the answer's other caveats stay notes of their own on the card", async (t) => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = await managerWith(flightsLayer());
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager,
    styleManager: { activeStyle: 'normal' },
  });
  t.after(() => runner.dispose());
  // No flight of the fleet has a destination: each is left out as unknown.
  const query = {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'routeDestination', op: 'eq', value: 'JFK' }],
  };
  await runner('filter_flights', { action: 'set', categories: ['airliners'] });
  const filtered = await runner('analyst_query', query);
  assert.equal(filtered.ok, true, filtered.error);
  assert.equal(
    filtered.display.caveat,
    'Flights shows only airliners, so other flights are not counted.; routeDestination is unknown for 3 records that match the rest of the query, so they are not counted',
  );
  const cardNotes = () =>
    voiceCardView(
      [
        {
          type: 'action-call',
          callId: 'c1',
          name: 'analyst_query',
          arguments: {},
        },
        {
          type: 'action-result',
          callId: 'c1',
          name: 'analyst_query',
          result: attachVoiceResult('analyst_query', filtered, {}),
        },
      ].reduce(reduceVoiceCard, initialVoiceCardState()),
    ).result.notes;
  t.after(() => setLocale('en'));
  await setLocale('de');
  // The unknown-destination caveat in the card's language, no field name.
  assert.deepEqual(cardNotes().slice(0, 2), [
    'Flights shows only airliners, so other flights are not counted.',
    'Ziel unbekannt bei 3 passenden Flügen, nicht gezählt',
  ]);
  await setLocale('ru');
  assert.doesNotMatch(cardNotes().join(' '), /routeDestination/);
});

import { createWorldClock } from '../../time/worldClock.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirQualityLayer } from './index.js';
import { createAirQualitySpotModelSource } from './spotModel.js';
import { interpretHourly } from './interpretation.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { onAqiPeriods } from '../../testSupport/airQualityViewer.mjs';
import { fieldReading } from '../../ui/fieldReading.js';
import { presentLayerRow } from '../../ui/layerRowState.js';

const NOW = 1_700_000_000_000;
const CAPE_TOWN = { lat: -33.92, lon: 18.42, name: 'Cape Town' };
const PARIS = { lat: 48.85, lon: 2.35 };
const MODEL = {
  status: 'ready',
  retrievedAt: new Date(NOW).toISOString(),
  coordinates: { latitude: 48.9, longitude: 2.4 },
  reading: {
    usAqi: 61,
    pm25: 17.6,
    pm10: 27.7,
    o3: 1,
    no2: 49.5,
    validAt: new Date(NOW - 30 * 60_000).toISOString(),
  },
};
const plain = (text) => text.replace(/\s/gu, ' ');
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A model source whose route answers `reply()`, counting its asks. */
function modelWith(reply = () => Response.json(MODEL)) {
  const urls = [];
  const source = createAirQualitySpotModelSource({
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      assert.equal(init.redirect, 'error');
      return reply();
    },
  });
  return { source, urls };
}

const definition = (extra = {}) => ({
  id: 'national',
  title: 'national',
  label: 'Air quality · national',
  network: 'NATIONAL',
  coverage: 'national coverage',
  observation: true,
  direct: true,
  parameters: ['PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO'],
  ...extra,
});

const pm25 = (place, value) => ({
  id: `national:cape:PM2.5`,
  provider: 'national',
  stationId: 'cape',
  name: place.name,
  zone: 'Region',
  lat: place.lat,
  lon: place.lon,
  parameter: 'PM2.5',
  scale: 'PM2.5',
  units: 'µg/m³',
  value,
  label: `${value}`,
  kind: 'observation',
  averagingMinutes: 60,
  observedMs: NOW - 10 * 60_000,
  color: '#8cb4ce',
});

/**
 * A layer whose one network answers `snapshot(request)`, with `modelSource`;
 * `coverage()` is the source's coverage, `view.rect` the camera's view and
 * `handlers` the camera's event handlers.
 */
function layerWith({
  snapshot,
  modelSource,
  network = definition(),
  clock,
  registerCredit,
  coverage = () => null,
}) {
  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const view = { rect: { west: 10, south: -40, east: 35, north: -20 } };
  const handlers = new Map();
  bindFakeDraw(viewer, {
    camera: {
      on: (event, fn) => {
        handlers.set(event, fn);
        return () => handlers.delete(event);
      },
      viewRectangle: () => view.rect,
    },
    query: {
      pickEllipsoid: () => fromDegrees(CAPE_TOWN.lon, CAPE_TOWN.lat),
      isOccluded: () => false,
    },
  });
  const invalidations = [];
  const layer = createAirQualityLayer({
    source: {
      definitions: [network],
      getCoverage: () => coverage(),
      getSnapshot: snapshot,
    },
    modelSource,
    clock,
    registerCredit,
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  layer.init(viewer, { panel: { invalidate: () => invalidations.push(1) } });
  return { layer, invalidations, view, handlers };
}

const stations = (rows) => async (request) =>
  request.mode === 'aqi'
    ? onAqiPeriods(rows)
    : rows
        .filter((row) => row.parameter === request.parameter)
        .map(interpretHourly);

const noKey = async () => {
  throw Object.assign(new Error('Provider API key required'), {
    code: 'no_key',
  });
};

test('the spot model keeps one answer per 0.1° cell and one ask in flight', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  let settled = 0;
  const onSettle = () => settled++;
  assert.deepEqual(source.readAt(48.851, 2.351, onSettle), {
    status: 'pending',
  });
  // The same cell while asked: no second ask.
  assert.deepEqual(source.readAt(48.86, 2.36, onSettle), { status: 'pending' });
  assert.equal(urls.length, 1);
  assert.equal(urls[0], '/api/air-quality/model?latitude=48.9&longitude=2.4');
  await flush();
  assert.equal(settled, 1, 'told once when the answer lands');
  const ready = source.readAt(48.85, 2.35);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.reading.usAqi, 61);
  assert.equal(ready.reading.observedMs, NOW - 30 * 60_000);
  assert.equal(urls.length, 1, 'answered from the cell');
  // A few minutes on, the cell is asked again.
  t.mock.timers.setTime(NOW + 6 * 60_000);
  source.readAt(48.85, 2.35);
  assert.equal(urls.length, 2);
});

test('the spot model reports a failed ask, and asks again a minute later', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith(
    () => new Response('{"error":"x"}', { status: 502 }),
  );
  source.readAt(1, 1);
  await flush();
  assert.deepEqual(source.readAt(1, 1), { status: 'failed' });
  assert.equal(urls.length, 1);
  t.mock.timers.setTime(NOW + 61_000);
  assert.deepEqual(source.readAt(1, 1), { status: 'pending' });
  assert.equal(urls.length, 2);
});

test('getValueAt reads the model where no station is near, as a model estimate', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const { layer, invalidations } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
  });
  layer.enable();
  await layer.update();
  await flush();
  invalidations.length = 0;
  // Asked first: pending, not "no reading".
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    pending: true,
  });
  await flush();
  assert.ok(invalidations.length > 0, 'the card is told to read again');
  const paris = layer.getValueAt(PARIS.lat, PARIS.lon);
  assert.equal(paris.value, 'US AQI 61 · Moderate');
  assert.equal(paris.level, 'Moderate');
  assert.equal(paris.color, '#ffff00');
  assert.equal(paris.detail, 'Model estimate · Open-Meteo (CAMS)');
  assert.equal(paris.model, true);
  assert.equal(paris.credit, 'open-meteo');
  assert.equal(paris.at, NOW - 30 * 60_000);
  // A pollutant view shows the pollutant the model has, in its unit.
  layer.setParams({ view: 'NO2' });
  await flush();
  assert.equal(
    plain(layer.getValueAt(PARIS.lat, PARIS.lon).value),
    'NO2 50 µg/m³ · Moderate',
  );
  assert.equal(layer.getValueAt(PARIS.lat, PARIS.lon).offLegend, undefined);
  // One the model does not have falls back to the US AQI.
  layer.setParams({ view: 'SO2' });
  await flush();
  assert.equal(
    layer.getValueAt(PARIS.lat, PARIS.lon).value,
    'US AQI 61 · Moderate',
  );
  assert.equal(layer.getValueAt(PARIS.lat, PARIS.lon).offLegend, true);
  assert.equal(urls.length, 1);
  layer.destroy();
});

test('getValueAt keeps a station within the radius first, never asking the model', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
  });
  layer.enable();
  await layer.update();
  await flush();
  const cape = layer.getValueAt(-33.9, 18.4);
  assert.equal(cape.value, 'US AQI 56 · Moderate');
  assert.equal(plain(cape.detail), 'Cape Town · 3 km');
  assert.equal(cape.model, undefined);
  assert.equal(urls.length, 0);
  layer.destroy();
});

test('getValueAt says a key is needed when there is none and the model failed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source } = modelWith(() => Promise.reject(new TypeError('offline')));
  const { layer } = layerWith({
    snapshot: noKey,
    modelSource: source,
    network: definition({ requiresKeyId: 'openaq' }),
  });
  layer.enable();
  await layer.update();
  await flush();
  assert.equal(layer.getStats().keyRequired, true);
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    pending: true,
  });
  await flush();
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    reason: 'Needs an OpenAQ key',
  });
  layer.destroy();
});

test('getValueAt with no key still reads the model when it answers', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source } = modelWith();
  const { layer } = layerWith({
    snapshot: noKey,
    modelSource: source,
    network: definition({ requiresKeyId: 'openaq' }),
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.equal(
    layer.getValueAt(PARIS.lat, PARIS.lon).value,
    'US AQI 61 · Moderate',
  );
  layer.destroy();
});

test('after a view change, a network still without its key lets the model answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const { layer } = layerWith({
    snapshot: noKey,
    modelSource: source,
    network: definition({ requiresKeyId: 'openaq' }),
  });
  layer.enable();
  await layer.update();
  await flush();
  // The new view keeps the "no key" answer without asking the network again.
  layer.setParams({ view: 'PM2.5' });
  await flush();
  layer.setParams({ view: 'aqi' });
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.equal(
    layer.getValueAt(PARIS.lat, PARIS.lon)?.value,
    'US AQI 61 · Moderate',
  );
  assert.equal(urls.length, 1);
  layer.destroy();
});

test('getValueAt says no station is near when stations answered and the model failed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source } = modelWith(() => new Response('', { status: 502 }));
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    reason: 'No station within 50 km',
  });
  layer.destroy();
});

test('a shown model estimate registers the Copernicus CAMS credit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const credits = [];
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: modelWith().source,
    registerCredit: (_viewer, entry) => credits.push(entry),
  });
  t.after(() => layer.destroy());
  layer.enable();
  await layer.update();
  await flush();
  layer.getValueAt(CAPE_TOWN.lat, CAPE_TOWN.lon);
  assert.equal(credits.length, 0);
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  assert.equal(credits.length, 1);
  assert.equal(credits[0].key, 'air-quality-model');
  assert.match(
    credits[0].html,
    /Copernicus Atmosphere Monitoring Service information 2023/,
  );
  assert.match(credits[0].html, /Neither the European Commission nor ECMWF/);
  assert.ok(credits[0].html.includes('https://open-meteo.com/en/licence'));
});

test('getValueAt does not read the current model estimate for a past hour', async (t) => {
  let live = false;
  const clock = {
    ...createWorldClock(),
    follows: () => true,
    isLive: () => live,
    timeFor: () => () => (live ? NOW : NOW - 86400_000),
    wallNow: () => NOW,
  };
  const { source, urls } = modelWith();
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
    clock,
  });
  t.after(() => layer.destroy());
  layer.enable();
  await layer.update();
  await flush();
  const past = layer.getValueAt(PARIS.lat, PARIS.lon);
  assert.ok(!past?.pending && !past?.model);
  assert.equal(urls.length, 0);
  live = true;
  layer.getValueAt(PARIS.lat, PARIS.lon);
  assert.equal(urls.length, 1);
});

test("the spot model waits only the route's Retry-After after a refusal", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  let retryAfter = '10';
  const { source, urls } = modelWith(
    () =>
      new Response('{}', {
        status: 429,
        headers: { 'Retry-After': retryAfter },
      }),
  );
  source.readAt(1, 1);
  await flush();
  t.mock.timers.setTime(NOW + 5000);
  assert.equal(source.readAt(1, 1).status, 'failed');
  assert.equal(urls.length, 1);
  retryAfter = '600';
  t.mock.timers.setTime(NOW + 11000);
  assert.equal(source.readAt(1, 1).status, 'pending');
  assert.equal(urls.length, 2);
  await flush();
  t.mock.timers.setTime(NOW + 11_000 + 61_000);
  assert.equal(source.readAt(1, 1).status, 'failed');
  assert.equal(urls.length, 2);
  t.mock.timers.setTime(NOW + 11_000 + 601_000);
  assert.equal(source.readAt(1, 1).status, 'pending');
  assert.equal(urls.length, 3);
});

test('while the stations load, a point beside a station does not ask the model', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const rows = stations([pm25(CAPE_TOWN, 12)]);
  const { layer } = layerWith({
    snapshot: async (request) => {
      await gate;
      return rows(request);
    },
    modelSource: source,
  });
  layer.enable();
  const loading = layer.update();
  await flush();
  // 3 km from the Cape Town station, while the stations are still loading.
  const whileLoading = layer.getValueAt(-33.9, 18.4);
  await flush();
  release();
  await loading;
  await flush();
  const loaded = layer.getValueAt(-33.9, 18.4);
  assert.equal(urls.length, 0, 'the model was asked while stations loaded');
  assert.equal(whileLoading?.model, undefined);
  assert.match(loaded?.detail ?? '', /Cape Town/);
  layer.destroy();
});

test('a partial station answer with a next pass keeps the model waiting', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  let coverage = { partial: true, retryAt: NOW + 8000 };
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
    network: definition({ viewDriven: true }),
    coverage: () => coverage,
  });
  layer.enable();
  await layer.update();
  await flush();
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    pending: true,
  });
  await flush();
  assert.equal(urls.length, 0, 'the model waits for the next pass');
  coverage = { partial: false };
  await layer.update();
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.equal(urls.length, 1);
  assert.equal(
    layer.getValueAt(PARIS.lat, PARIS.lon)?.value,
    'US AQI 61 · Moderate',
  );
  layer.destroy();
});

test("after a move to another city the model waits for that city's stations", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const rows = stations([pm25(CAPE_TOWN, 12)]);
  let gate = null;
  const { layer, view, handlers } = layerWith({
    snapshot: async (request) => {
      if (gate) await gate;
      return rows(request);
    },
    modelSource: source,
    network: definition({ viewDriven: true }),
  });
  layer.enable();
  await layer.update();
  await flush();
  // The second snapshot, for Paris, is held.
  gate = new Promise(() => {});
  view.rect = { west: 0, south: 46, east: 5, north: 51 };
  handlers.get('moveEnd')?.();
  await flush();
  assert.deepEqual(layer.getValueAt(PARIS.lat, PARIS.lon), {
    value: null,
    pending: true,
  });
  await flush();
  assert.equal(urls.length, 0, 'the model waits for the new area');
  layer.destroy();
});

test("a re-enable after a move while off waits for the new area's stations before asking the model", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const rows = stations([pm25(CAPE_TOWN, 12)]);
  let gate = null;
  const { layer, view, handlers } = layerWith({
    snapshot: async (request) => {
      if (gate) await gate;
      return rows(request);
    },
    modelSource: source,
    network: definition({ viewDriven: true }),
  });
  t.after(() => layer.destroy());
  layer.enable();
  await layer.update();
  await flush();
  layer.disable();
  view.rect = { west: 0, south: 46, east: 5, north: 51 };
  handlers.get('moveEnd')?.();
  await flush();
  gate = new Promise(() => {});
  layer.enable();
  void layer.update();
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.equal(urls.length, 0, 'the model was asked while the new area loads');
});

test('back to live from a past hour waits for the current stations before asking the model', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  let live = false;
  let listener = null;
  const clock = {
    ...createWorldClock(),
    follows: () => true,
    isLive: () => live,
    timeFor: () => () => (live ? NOW : NOW - 86400_000),
    wallNow: () => NOW,
    subscribe: (fn) => {
      listener = fn;
      return () => {};
    },
  };
  const { source, urls } = modelWith();
  const rows = stations([pm25(CAPE_TOWN, 12)]);
  let gate = null;
  const { layer } = layerWith({
    snapshot: async (request) => {
      if (gate) await gate;
      return rows(request);
    },
    modelSource: source,
    clock,
    network: definition({ viewDriven: true }),
  });
  t.after(() => layer.destroy());
  layer.enable();
  await layer.update();
  await flush();
  assert.equal(urls.length, 0);
  gate = new Promise(() => {});
  live = true;
  listener?.();
  await flush();
  layer.getValueAt(PARIS.lat, PARIS.lon);
  await flush();
  assert.equal(
    urls.length,
    0,
    'the model was asked while current stations load',
  );
});

test('during a continuing station search the readout is pending, not empty', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { source, urls } = modelWith();
  const coverage = { partial: true, retryAt: NOW + 8000 };
  const { layer } = layerWith({
    snapshot: stations([pm25(CAPE_TOWN, 12)]),
    modelSource: source,
    network: definition({ viewDriven: true }),
    coverage: () => coverage,
  });
  t.after(() => layer.destroy());
  layer.enable();
  await layer.update();
  await flush();
  const found = layer.getValueAt(PARIS.lat, PARIS.lon);
  const { tone } = presentLayerRow({
    id: 'air-quality',
    stats: layer.getStats(),
  });
  const reading = fieldReading(
    found,
    { id: 'air-quality', tone, toneText: '' },
    { emptyValue: 'No reading here' },
  );
  assert.equal(urls.length, 0);
  assert.equal(
    reading.pending,
    true,
    `readout during search: ${JSON.stringify({ found, tone, reading })}`,
  );
});

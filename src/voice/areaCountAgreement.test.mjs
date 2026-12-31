// A named area is one area for both counts: aircraft_in_area over the live
// feed and analyst_query over the aircraft the flights layer holds. For the
// same aircraft at the same positions, the two counts agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import {
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { composeCatalog, coreTools } from '../tools/index.js';
import { createBundledOutlineService } from '../tools/outlines.js';
import { toFunctionOutput } from '../tools/functions.js';
import { responseInstructionForToolResult } from './realtimeProtocol.js';

installVoiceWindow();
globalThis.document ??= Object.assign(new EventTarget(), { stub: true });

const aircraft = (id, latitude, longitude, onGround = false) => ({
  id,
  latitude,
  longitude,
  onGround,
  baroAltitudeM: onGround ? 0 : 10_000,
});

// One frozen snapshot of the feed.
const SNAPSHOT = [
  aircraft('stockholm', 59.33, 18.07),
  aircraft('kiruna', 67.85, 20.22),
  // On Gotland, an island of Sweden.
  aircraft('visby', 57.63, 18.29, true),
  // Inside a box around Sweden, outside its outline.
  aircraft('copenhagen', 55.62, 12.65),
  aircraft('oslo', 59.91, 10.75, true),
  aircraft('turku', 60.45, 22.27),
  // Outside both.
  aircraft('london', 51.47, -0.45),
];

/** The flights layer holding the snapshot's aircraft where the feed has them. */
function flightsHolding(records) {
  let loaded = false;
  return {
    id: 'flights',
    name: 'Flights',
    source: 'test',
    updateInterval: -1,
    async init() {},
    async enable() {},
    async disable() {
      loaded = false;
    },
    async update() {
      loaded = true;
    },
    getStats: () => ({
      count: loaded ? records.length : 0,
      lastUpdate: loaded ? Date.now() : null,
    }),
    getAnalystRecords: () =>
      records.map((record) => ({
        id: record.id,
        lat: record.latitude,
        lon: record.longitude,
        onGround: record.onGround,
        altitudeM: record.baroAltitudeM,
      })),
  };
}

test('for one feed snapshot, aircraft_in_area and the count of loaded aircraft agree inside the same outline', async () => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = new DataLayerManager(fakeVoiceViewer());
  dataManager.register(flightsHolding(SNAPSHOT));
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({ viewer, dataManager });
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: {
        getSnapshot: async () => ({
          source: 'test',
          freshness: 'live',
          observedAtMs: Date.now(),
          records: SNAPSHOT,
        }),
      },
      // The geocoder's box takes in Copenhagen, Oslo and Turku.
      places: {
        resolve: async () => ({
          name: 'Sweden',
          point: { lat: 62, lon: 15 },
          bounds: { west: 10.6, south: 55.1, east: 24.2, north: 69.1 },
          types: ['country', 'political'],
        }),
      },
      outlines: createBundledOutlineService(),
    },
  });
  for (const { filters, args, inside } of [
    { inside: ['kiruna', 'stockholm', 'visby'] },
    {
      filters: [{ field: 'onGround', op: 'eq', value: false }],
      args: { airborne_only: true },
      inside: ['kiruna', 'stockholm'],
    },
  ]) {
    const loaded = await runner('analyst_query', {
      layers: ['flights'],
      scope: { kind: 'region', name: 'Sweden' },
      ...(filters ? { filters } : {}),
    });
    assert.equal(loaded.ok, true, loaded.error);
    const feed = await catalog.call('aircraft_in_area', {
      area: { place: 'Sweden' },
      ...args,
    });
    // The same outline, by its id.
    assert.equal(feed.data.counted_over.kind, 'place_outline');
    assert.equal(feed.data.counted_over.area_id, loaded.areaId);
    assert.deepEqual(feed.data.rows.map((row) => row.id).sort(), inside);
    assert.equal(feed.data.total, loaded.count);
    assert.equal(loaded.count, inside.length);
    // Both tell the model that the answer has to name that outline, which the
    // say line of the loaded count leaves out.
    assert.match(loaded.say, /over Sweden\.$/);
    assert.match(
      responseInstructionForToolResult(loaded),
      /The count is inside the outline \(borders\) of the place, which the say line leaves out; the user sees that only if/,
    );
    assert.match(
      responseInstructionForToolResult(
        toFunctionOutput('aircraft_in_area', feed),
      ),
      /The count is inside the outline \(borders\) of the place; the user sees that only if/,
    );
  }
  runner.dispose();
});

test('a named area counted by its handle, and a follow-up on it, say how the area was counted', async (t) => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = new DataLayerManager(fakeVoiceViewer());
  dataManager.register(flightsHolding(SNAPSHOT));
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({ viewer, dataManager });
  t.after(() => runner.dispose());
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const airborne = [{ field: 'onGround', op: 'eq', value: false }];
  const count = (args) =>
    runner('analyst_query', { layers: ['flights'], ...args });
  const { areaId } = await runner('resolve_area', { query: 'Sweden' });
  for (const scope of [
    { kind: 'region', name: 'Sweden' },
    { kind: 'area', areaId },
  ]) {
    const counted = await count({ scope });
    const narrowed = await count({ followUp: true, filters: airborne });
    assert.deepEqual([counted.count, narrowed.count], [3, 2]);
    for (const answer of [counted, narrowed]) {
      assert.equal(answer.areaKind, 'place_outline');
      assert.match(
        responseInstructionForToolResult(answer),
        /The count is inside the outline \(borders\) of the place, which/,
      );
    }
  }
  // A follow-up with a scope of its own does not keep the area's.
  const near = await count({
    followUp: true,
    scope: { kind: 'radius', center: { lat: 59.33, lon: 18.07 }, km: 50 },
  });
  assert.equal(near.count, 1);
  assert.equal(near.areaKind, undefined);
});

test('a country named in another language is one area for both counts, with one id', async () => {
  const { createVoiceAreas } = await import('./areaActions.js');
  const annotationResolver =
    await import('../annotations/annotationResolver.js');
  for (const { asked, found, lat, lon, type } of [
    { asked: 'Sverige', found: 'Sweden', lat: 62, lon: 15, type: 'country' },
    {
      asked: 'Deutschland',
      found: 'Germany',
      lat: 51.16,
      lon: 10.45,
      type: 'country',
    },
    {
      asked: 'Kalifornien',
      found: 'California',
      lat: 36.78,
      lon: -119.42,
      type: 'administrative_area_level_1',
    },
    // The packs have this name too, as the state's local one.
    {
      asked: 'Bayern',
      found: 'Bavaria, Germany',
      lat: 48.95,
      lon: 11.4,
      type: 'administrative_area_level_1',
    },
  ]) {
    const viewer = fakeVoiceViewer();
    bindFakeCesiumCamera(viewer);
    const types = [type, 'political'];
    const areas = createVoiceAreas({
      viewer,
      annotationResolver,
      placeSearch: {
        textSearch: async () => ({ places: [] }),
        geocode: async () => ({
          answered: true,
          place: { lat, lng: lon, name: found, label: found, types },
        }),
      },
    });
    const loaded = await areas.resolveRegion(asked);
    const outline = await createBundledOutlineService().resolve(asked, {
      point: { lat, lon },
      types,
      found,
    });
    assert.match(outline.id, /^ne:/);
    assert.equal(loaded.areaId, outline.id, asked);
    assert.deepEqual(loaded.bbox, outline.bbox);
  }
});

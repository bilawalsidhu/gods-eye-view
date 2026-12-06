// A ground transmitter draws the ground station's mast in every aircraft layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadFleetModelSet,
  resetFleetModelSet,
} from '../../data/fleetModels.js';
import { aircraftLayerModelSpec, GROUND_STATION_MODEL } from './modelSpec.js';
import { MilitaryFlightRecords } from '../military/records.js';
import { createRendering as createMilitaryRendering } from '../military/rendering.js';
import { normalizeDump1090Aircraft } from '../../sources/adsbRecords.js';
import { localAdsbClass } from '../localAdsb/enrichment.js';
import { specOf as localAdsbSpecOf } from '../localAdsb/models.js';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

/** Load the real fleet model set from the repository's public folder. */
async function loadSet() {
  resetFleetModelSet();
  return loadFleetModelSet({
    resolveAsset: (url) => url,
    fetchImpl: async (url) => {
      const bytes = fs.readFileSync(path.join(ROOT, 'public', url));
      return {
        ok: true,
        json: async () => JSON.parse(bytes.toString('utf8')),
        arrayBuffer: async () =>
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ),
      };
    },
  });
}

test('Military Flights: a ground transmitter typed C17 draws the mast, not a C17', async () => {
  await loadSet();
  try {
    const mast = aircraftLayerModelSpec(GROUND_STATION_MODEL).model;
    const c17 = aircraftLayerModelSpec({ typeCode: 'C17' }).model;
    assert.ok(mast && c17 && mast !== c17);
    const records = new MilitaryFlightRecords({
      geoidHeight: () => 0,
      cachedGroundFloor: () => null,
      floorAltitudeM: (height) => height,
    });
    const fix = {
      reference: 'x',
      longitude: -77,
      latitude: 39,
      baroAltitudeM: null,
      ellipsoidAltitudeM: null,
      typeCode: 'C17',
      speedMps: 0,
      courseDeg: 0,
      positionTimeMs: 1_700_000_000_000,
    };
    const context = {
      observedAtMs: 1_700_000_001_000,
      floorWarmPoints: [],
      modelOwnsVisual: false,
    };
    const station = records.receive(
      { ...fix, id: 'ae0001', onGround: true, callsign: 'TXLU03' },
      context,
    ).meta;
    const aircraft = records.receive(
      {
        ...fix,
        id: 'ae0002',
        onGround: false,
        baroAltitudeM: 1_000,
        callsign: 'RCH01',
      },
      context,
    ).meta;
    const rendering = createMilitaryRendering({
      flightState: { _specCache: new Map() },
      services: stub({ aircraftPresentation: stub(), focus: stub() }),
      parts: {},
      layer: {},
      resolveAsset: (url) => url,
    });
    assert.equal(station.klass, 'station');
    assert.equal(rendering._modelSpec(station).model, mast);
    // The cache is keyed by what picks the model: the C17 beside it is a C17.
    assert.equal(rendering._modelSpec(aircraft).model, c17);
    assert.equal(rendering._modelSpec(station).model, mast);
  } finally {
    resetFleetModelSet();
  }
});

test('Local ADS-B: a ground transmitter looked up as an A320 draws the mast', async () => {
  await loadSet();
  try {
    const mast = aircraftLayerModelSpec(GROUND_STATION_MODEL).model;
    const a320 = aircraftLayerModelSpec({ typeCode: 'A320' }).model;
    assert.ok(mast && a320 && mast !== a320);
    const [record] = normalizeDump1090Aircraft(
      {
        now: 1_790_127_100,
        aircraft: [
          {
            hex: 'a1b2c3',
            seen: 0,
            type: 'adsb_icao_nt',
            category: 'C0',
            alt_baro: 'ground',
            gs: 0,
          },
        ],
      },
      1_790_127_100_000,
    );
    const marker = (klass) => ({
      record,
      typeCode: 'A320',
      category: record.category,
      klass,
    });
    const { klass } = localAdsbClass(record, { typeCode: 'A320' });
    assert.equal(klass, 'station');
    assert.equal(localAdsbSpecOf(marker(klass)).model, mast);
    assert.equal(localAdsbSpecOf(marker('airliner')).model, a320);
  } finally {
    resetFleetModelSet();
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { createAirQualitySource } from '../../layers/airQuality/providers.js';
import { aqiStations } from '../../layers/airQuality/usAqi.js';

const CAPE = { lat: -33.92, lon: 18.42, name: 'Cape Town' };
const no2 = (provider, place) => ({
  id: `${provider}:${place.name}:NO2`,
  provider,
  stationId: place.name,
  name: place.name,
  lat: place.lat,
  lon: place.lon,
  parameter: 'NO2',
  units: 'µg/m³',
  value: 20,
  kind: 'observation',
  averagingMinutes: 60,
  observedMs: Date.now() - 10 * 60_000,
  monitor: true,
});
const fixed = (readings) => ({ getSnapshot: async () => readings });
const provider = (id, readings, direct) => ({
  id,
  title: id,
  label: id,
  network: id.toUpperCase(),
  parameters: ['PM2.5', 'NO2'],
  direct,
  source: fixed(readings),
});

// get_air_quality must count one site published by two networks once, with
// the index of its pooled pollutants, as the Air quality layer merges it
// (mergeObservations + mergeStationValues, 150 m).
test('one site from a direct network and OpenAQ is one MCP row', async () => {
  const east = { lat: CAPE.lat, lon: CAPE.lon + 0.0216, name: 'East' };
  const copy = { ...CAPE, lat: CAPE.lat + 0.00072 }; // 80 m north
  const [aggregated] = aqiStations([no2('openaq', copy)]);
  // The OpenAQ copy reports a fresh PM2.5 (NowCast) instead of NO2.
  aggregated.values = { pm25: 60 };
  aggregated.valueTimes = { pm25: Date.now() - 10 * 60_000 };
  aggregated.valueAveraging = { pm25: null };
  aggregated.valueMethods = { pm25: 'nowcast' };
  const airQuality = createAirQualitySource({
    providers: [
      provider(
        'national',
        [no2('national', CAPE), no2('national', east)],
        true,
      ),
      provider('openaq', [aggregated], false),
    ],
  });
  const { data } = await composeCatalog({
    tools: coreTools,
    services: { airQuality },
  }).call('get_air_quality', {
    area: { lat: CAPE.lat, lon: CAPE.lon, radius_km: 5 },
    limit: 2,
  });
  // Today: total 3, both returned rows are Cape Town (AQI 9 and 154), East is cut.
  assert.equal(data.total, 2);
  assert.equal(data.truncated, false);
  assert.equal(data.rows[0].us_aqi, 154);
  assert.equal(data.rows[0].leading_pollutant, 'PM2.5');
  assert.equal(data.rows[1].station, 'East');
});

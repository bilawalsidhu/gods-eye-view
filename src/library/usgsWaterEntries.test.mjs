import test from 'node:test';
import assert from 'node:assert/strict';
import { LIBRARY_ENTRIES } from './catalog.js';
import {
  boundLibraryFeatures,
  datasetRequestUrl,
  parseLibraryBody,
} from './formats.js';

const IDS = [
  'usgs-stream-gage-height',
  'usgs-stream-discharge',
  'usgs-lake-reservoir-levels',
  'usgs-spring-gauges',
];
const entries = IDS.map((id) => LIBRARY_ENTRIES.find((e) => e.id === id));

test('the USGS water entries exist, one per gauge type and measurement', () => {
  for (const entry of entries) assert.ok(entry, 'entry missing');
  const queries = entries.map((e) => [
    e.source.query.site_type_code,
    e.source.query.parameter_code,
  ]);
  assert.deepEqual(queries, [
    ['ST', '00065'],
    ['ST', '00060'],
    ['LK', '00065,00062,62614,62615'],
    ['SP', '00065,00060'],
  ]);
});

test('each USGS water entry reads the live OGC API straight from the browser', () => {
  for (const entry of entries) {
    assert.equal(entry.kind, 'dataset');
    assert.equal(entry.source.format, 'geojson');
    assert.equal(entry.source.fetch, 'browser-direct');
    assert.ok(entry.source.maxFeatures <= 20000);
    assert.ok(entry.source.maxBytes <= 32 * 1024 * 1024);
    const url = new URL(datasetRequestUrl(entry.source));
    assert.equal(url.origin, 'https://api.waterdata.usgs.gov');
    assert.equal(
      url.pathname,
      '/ogcapi/v1/collections/latest-continuous/items',
    );
    assert.equal(url.searchParams.get('f'), 'json');
    assert.ok(
      Number(url.searchParams.get('limit')) <= entry.source.maxFeatures,
    );
    assert.match(entry.licence.name, /public domain/);
    assert.equal(entry.display.rank.field, 'time');
  }
});

test('a capped USGS feed keeps the newest readings and shows value and unit', () => {
  const entry = entries[0];
  const reading = (id, time, value) => ({
    type: 'Feature',
    id: `r-${id}`,
    geometry: { type: 'Point', coordinates: [-122.1, 40.4] },
    properties: {
      monitoring_location_id: id,
      parameter_code: '00065',
      time,
      value,
      unit_of_measure: 'ft',
    },
  });
  const body = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      reading('USGS-1', '2026-12-10T00:00:00+00:00', '1.0'),
      reading('USGS-2', '2026-12-18T13:30:00+00:00', '2.5'),
      reading('USGS-3', '2026-12-15T00:00:00+00:00', '3.0'),
    ],
  });
  const { candidates } = parseLibraryBody('geojson', body, entry.source);
  const bounded = boundLibraryFeatures(candidates, {
    maxFeatures: 2,
    display: entry.display,
  });
  assert.equal(bounded.truncated, true);
  assert.deepEqual(
    bounded.features.map((f) => f.properties.name),
    ['USGS-2', 'USGS-3'],
  );
  assert.deepEqual(bounded.features[0].properties.__gevDetails, [
    'value: 2.5',
    'unit_of_measure: ft',
  ]);
});

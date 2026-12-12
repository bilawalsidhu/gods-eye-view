import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHIVE_SATELLITE_IDS,
  archiveSatellite,
  archiveSatelliteByNorad,
} from './archiveSatellites.js';

test('a platform name means an archive satellite however the archive spells it', () => {
  assert.equal(archiveSatellite('sentinel-2b'), 'S2B');
  assert.equal(archiveSatellite('Sentinel-2A'), 'S2A');
  assert.equal(archiveSatellite('LANDSAT-9'), 'L9');
  assert.equal(archiveSatellite('Landsat 8'), 'L8');
  assert.equal(archiveSatellite('NOAA-21'), 'N21');
  assert.equal(archiveSatellite('NOAA-20'), null);
  assert.equal(archiveSatellite(undefined), null);
});

test('a NORAD number means an archive satellite, as a string too', () => {
  assert.equal(archiveSatelliteByNorad(42063), 'S2B');
  assert.equal(archiveSatelliteByNorad('49260'), 'L9');
  assert.equal(archiveSatelliteByNorad(54234), 'N21');
  assert.equal(archiveSatelliteByNorad(25544), null);
  assert.equal(archiveSatelliteByNorad(null), null);
  assert.deepEqual(ARCHIVE_SATELLITE_IDS, [
    'S2A',
    'S2B',
    'S2C',
    'L8',
    'L9',
    'N21',
  ]);
});

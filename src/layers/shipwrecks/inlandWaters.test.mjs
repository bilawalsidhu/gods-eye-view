import test from 'node:test';
import assert from 'node:assert/strict';
import { inInlandWater } from './inlandWaters.js';

test('wrecks in lakes and rivers above sea level are inland', () => {
  for (const [name, lat, lon] of [
    ['Edmund Fitzgerald, Lake Superior', 46.999, -85.11],
    ['Lady Elgin, Lake Michigan', 42.19, -87.66],
    ['General Butler, Lake Champlain', 44.472, -73.228],
    ['SS Tahoe, Lake Tahoe', 39.092, -119.954],
    ['Lake Garda', 45.6, 10.65],
    ['Lake Baikal', 53.5, 108],
    ['Sultana, the Mississippi', 35.191, -90.114],
    ['Fraidieu, Lake Geneva', 46.39, 6.48],
    ['MV Nyerere, Lake Victoria', -1.877, 33.021],
    ['Sinar Bangun, Lake Toba', 2.767, 98.782],
  ])
    assert.equal(inInlandWater(lat, lon), true, name);
});

test('wrecks at sea, and near the coast by those waters, are not', () => {
  for (const [name, lat, lon] of [
    ['RMS Titanic', 41.726, -49.948],
    ['General Slocum, New York', 40.79, -73.9],
    ['Vasa, Stockholm', 59.328, 18.091],
    ['off the Normandy beaches', 49.4, -0.6],
    ['San Francisco Bay', 37.8, -122.4],
    ['Puget Sound', 47.6, -122.4],
    ['Venice', 45.4, 12.4],
    ['Genoa', 44.4, 8.9],
    ['Mobile Bay', 30.23, -88.02],
    ['Savannah', 32.03, -80.9],
    ['Osaka Bay', 34.6, 135.3],
    ['Wismar Bay', 53.95, 11.4],
  ])
    assert.equal(inInlandWater(lat, lon), false, name);
});

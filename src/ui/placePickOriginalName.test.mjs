import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMilitaryInstallations } from '../data/militaryInstallationData.js';
import { setLocale } from '../i18n/index.js';
import { placeForSearch } from './placePick.js';

const [site] = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'way',
      id: 1,
      center: { lat: 33.94, lon: 44.36 },
      tags: {
        military: 'airfield',
        name: 'قاعدة بلد الجوية',
        'name:en': 'Balad Air Base',
      },
    },
  ],
}).records;

const dataManager = {
  isEnabled: () => true,
  layers: new Map([
    ['military-installations', { module: { getRecordsNear: () => [site] } }],
  ]),
};

test("a search for a site's mapped or English name opens the loaded site", async (t) => {
  t.after(() => setLocale('en'));
  for (const locale of ['ar', 'ru']) {
    setLocale(locale);
    const found = await placeForSearch(
      {
        query: 'قاعدة بلد الجوية',
        label: 'قاعدة بلد الجوية',
        lat: 33.945,
        lon: 44.362,
      },
      { dataManager, findAirport: async () => null, airportWaitMs: 1 },
    );
    const english = await placeForSearch(
      {
        query: 'Balad Air Base',
        label: 'Balad Air Base',
        lat: 33.945,
        lon: 44.362,
      },
      { dataManager, findAirport: async () => null, airportWaitMs: 1 },
    );
    assert.equal(found.identity.layerId, 'military-installations');
    assert.equal(english.identity.layerId, 'military-installations');
  }
});

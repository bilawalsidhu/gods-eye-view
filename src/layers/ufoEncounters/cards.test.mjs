import test from 'node:test';
import assert from 'node:assert/strict';
import { describeUfoEncounter } from './cards.js';
import { normalizeUfoSnapshot } from './records.js';
import { eraOf } from './eras.js';

test('normalizeUfoSnapshot parses valid incidents and drops invalid coordinates', () => {
  const payload = {
    license: 'CC-BY-4.0',
    incidents: [
      {
        id: 'UFO115-INC-1942-001',
        slug: 'battle-of-los-angeles-1942',
        year: 1942,
        name: 'The Battle of Los Angeles — 1942',
        date: '1942-02-25',
        location: { place: 'Los Angeles County, CA', country: 'United States', lat: 34.0195, lng: -118.4912 },
        categories: ['military', 'historical'],
        classification: 'official_investigation',
        summary: 'Air raid sirens sounded across Los Angeles County.',
        bullets: [
          '1942-02-25 · Los Angeles County, CA, United States',
          'Official investigation · military, historical',
          'Air raid sirens sounded across Los Angeles County.',
        ],
        image: 'https://ufo115.com/img/evidence/q/la-960.webp',
        url: 'https://ufo115.com/evidence-timeline/incidents/battle-of-los-angeles-1942',
      },
      { id: 'bad', name: 'No Coords', location: { lat: null, lng: null } },
    ],
  };
  const records = normalizeUfoSnapshot(payload);
  assert.equal(records.length, 1);
  assert.equal(records[0].era, '1940s-1960s');
  assert.equal(records[0].image, 'https://ufo115.com/img/evidence/q/la-960.webp');
  assert.equal(records[0].bullets.length, 3);
});

test('describeUfoEncounter returns hero image, bullets, classification, and editorial dossier link', () => {
  const card = describeUfoEncounter({
    id: 'UFO115-INC-2004-001',
    slug: 'nimitz-tic-tac-2004',
    name: 'USS Nimitz Tic Tac Encounter — 2004',
    date: '2004-11-14',
    year: 2004,
    place: 'Pacific Ocean off San Diego',
    country: 'United States',
    classification: 'official_investigation',
    categories: ['military', 'uap'],
    summary: 'Navy fighter pilots intercepted a white tic-tac-shaped object off Southern California.',
    bullets: [],
    image: 'https://ufo115.com/img/evidence/q/nimitz-960.webp',
    url: 'https://ufo115.com/evidence-timeline/incidents/nimitz-tic-tac-2004',
    era: eraOf({ year: 2004 }),
  });
  assert.equal(card.era, '1990s-2000s');
  assert.equal(card.classificationLabel, 'Official Investigation');
  assert.equal(card.bullets.length, 3);
  assert.equal(card.url, 'https://ufo115.com/evidence-timeline/incidents/nimitz-tic-tac-2004');
});

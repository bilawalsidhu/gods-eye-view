import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import {
  describeEntity,
  formatFact,
  listTitle,
  viewSummaryForLayer,
} from './entityContext.js';
import { sayWords } from '../ui/stores/entityCard.js';

function manager(layers) {
  const map = new Map(
    Object.entries(layers).map(([id, { name, records }]) => [
      id,
      { id, name, enabled: true, module: { getAnalystRecords: () => records } },
    ]),
  );
  return {
    layers: map,
    isEnabled: (id) => map.get(id)?.enabled === true,
    getAll: () => [...map.values()],
  };
}

test('numeric transit fleet labels stay distinct', () => {
  const records = [
    { id: '417', label: '417', key: 'feed:v1', lat: 30.2, lon: -97.7 },
    { id: '418', label: '418', key: 'feed:v2', lat: 30.3, lon: -97.7 },
  ];
  const m = manager({ transit: { name: 'Transit', records } });
  const rows = records.map((r) => listTitle('transit', r).title);
  const cards = [
    describeEntity(m, {
      layerId: 'transit',
      id: 'feed:v1',
      lat: 30.2,
      lon: -97.7,
    }).title,
    describeEntity(m, {
      layerId: 'transit',
      id: 'feed:v2',
      lat: 30.3,
      lon: -97.7,
    }).title,
  ];

  assert.deepEqual(rows, ['417', '418']);
  assert.deepEqual(cards, ['417', '418']);
});

test('compass point follows the language', () => {
  const fact = formatFact('directionDeg', 225);
  try {
    setLocale('fr');
    const fr = sayWords(fact.words, fact.value);
    setLocale('es');
    const es = sayWords(fact.words, fact.value);

    assert.match(fr, /SO/);
    assert.match(es, /SO/);
  } finally {
    setLocale('en');
  }
});

test('perimeter cause/behavior/complexity translate', () => {
  try {
    setLocale('de');
    const out = [
      'cause:Human',
      'behavior:Moderate',
      'complexity:Type 3 Incident',
    ].map((p) => {
      const [f, v] = p.split(':');
      const fact = formatFact(f, v);
      return sayWords(fact.words, fact.value);
    });

    assert.notEqual(out[0], 'Human');
    assert.notEqual(out[1], 'Moderate');
    assert.notEqual(out[2], 'Type 3 Incident');
  } finally {
    setLocale('en');
  }
});

test('nearest-first breakdown covers every counted vessel', () => {
  const records = [];
  for (let i = 0; i < 100; i++)
    records.push({
      id: 'c' + i,
      mmsi: String(200000000 + i),
      shipType: 70,
      lat: 0.001 * (i % 10),
      lon: 0.001 * Math.floor(i / 10),
    });
  for (let i = 0; i < 50; i++)
    records.push({
      id: 't' + i,
      mmsi: String(300000000 + i),
      shipType: 80,
      lat: 0.5 + 0.001 * i,
      lon: 0.5,
    });
  const m = manager({ 'ais-live-vessels': { name: 'Vessels', records } });
  const row = m.layers.get('ais-live-vessels');
  const rect = { west: -1, east: 1, south: -1, north: 1 };
  const g = viewSummaryForLayer(
    m,
    row,
    rect,
    { lat: 0, lon: 0 },
    {
      perLayer: 100,
      breakdown: true,
      inspector: {
        nearestOnly: true,
        snapshot: { source: null, points: records },
      },
    },
  );
  const total = (g.breakdown?.splits?.[0]?.parts || []).reduce(
    (s, p) => s + p.count,
    0,
  );

  assert.equal(g.count, 150);
  assert.equal(total, 150);
});

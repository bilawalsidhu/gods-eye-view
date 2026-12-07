import test from 'node:test';
import assert from 'node:assert/strict';
import { searchS2Days } from './stac.js';

const COG =
  'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11';
const SEARCH = 'https://earth-search.aws.element84.com/v1/search';
const QATAR = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };
const ring = [
  [50.9998, 25.3167],
  [50.9998, 24.3251],
  [52.0819, 24.3212],
  [52.0906, 25.3126],
  [50.9998, 25.3167],
];
const item = (id, datetime) => ({
  type: 'Feature',
  id,
  collection: 'sentinel-2-l2a',
  geometry: { type: 'Polygon', coordinates: [ring] },
  properties: { datetime, 'eo:cloud_cover': 5, 'proj:epsg': 32639 },
  assets: {
    visual: {
      'proj:transform': [10, 0, 300000, 0, -10, 5900040],
      'proj:shape': [10980, 10980],
      href: `${COG}/${id}/TCI.tif`,
    },
    thumbnail: { href: `${COG}/${id}/preview.jpg` },
  },
});

test('a capped S2 search drops older in-window days without an error', async () => {
  // 4 pages of 100 scenes over the newest days, then a page holding 2026-11-05.
  const pages = [];
  for (let p = 0; p < 4; p++) {
    const features = [];
    for (let i = 0; i < 100; i++) {
      const n = p * 100 + i;
      const day = 29 - Math.floor(n / 20); // 20 scenes per day, days 29..10
      features.push(
        item(
          `S2X_${n}_${day}`,
          `2026-11-${String(day).padStart(2, '0')}T07:22:45Z`,
        ),
      );
    }
    pages.push(features);
  }
  pages.push([item('S2X_PIN', '2026-11-05T07:22:45Z')]);
  let calls = 0;
  const fetchImpl = async (url) => {
    const next = new URL(url).searchParams.get('next');
    const index = next ? Number(next) : 0;
    calls++;
    return new Response(
      JSON.stringify({
        features: pages[index],
        links:
          index + 1 < pages.length
            ? [
                {
                  rel: 'next',
                  method: 'GET',
                  href: `${SEARCH}?next=${index + 1}`,
                },
              ]
            : [],
      }),
    );
  };
  const result = await searchS2Days({
    box: QATAR,
    days: 30,
    now: new Date('2026-11-30T00:00:00Z'),
    fetchImpl,
  });
  const days = result.candidates.map((c) => c.day);
  assert.equal(result.cutoff, '2026-11-10');
  assert.equal(days.at(-1), '2026-11-11');
});

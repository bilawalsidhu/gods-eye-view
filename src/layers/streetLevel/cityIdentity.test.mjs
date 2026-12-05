import assert from 'node:assert/strict';
import test from 'node:test';
import { COVERAGE_RETRY_MS } from './cityMarkers.js';
import { cityMarkerScene } from '../../testSupport/cityMarkerScene.mjs';

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a saved Paris row id does not fly to Lyon after the coverage changes', async (t) => {
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  let asks = 0;
  const { markers, state, flights } = cityMarkerScene(t, {
    providers: [
      {
        on: true,
        def: { id: 'mapillary' },
        instance: {
          overview: async () => {
            asks++;
            if (asks === 1) throw new Error('offline');
            return { configured: true, cells: [[4.84, 45.76, 3]] };
          },
        },
      },
      {
        on: true,
        def: { id: 'kartaview' },
        instance: {
          hasImageryNear: async (city) => city.name === 'Paris',
        },
      },
    ],
  });
  await wait();
  const [paris] = markers.cities();
  assert.equal(paris.name, 'Paris');
  const countBefore = markers.shownCount();
  state.providers.get('kartaview').on = false;
  clock.now += COVERAGE_RETRY_MS;
  markers.update();
  await wait();
  assert.equal(markers.cities()[0].name, 'Lyon');
  assert.equal(
    markers.shownCount(),
    countBefore,
    'same count: a count-based revision does not change',
  );
  markers.handlePick(paris.id);
  assert.ok(
    !flights.some((target) => Math.abs(target.lat - 45.764) < 0.01),
    `the stale Paris row (${paris.id}) must not fly to Lyon`,
  );
});

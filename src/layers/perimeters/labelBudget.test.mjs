import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fireAt,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';
import { PERIMETER_LABEL_SOURCE_ID } from './index.js';

function withOverlay(read, host) {
  const published = host?.published ?? new Map();
  const options = new Map();
  let onClick = null;
  let cardHit = null;
  const overlayHost = host?.overlayHost ?? {
    setEntries(sourceId, list, opts) {
      published.set(sourceId, list);
      options.set(sourceId, opts);
    },
    setVisible() {},
    clearSource: (sourceId) => published.delete(sourceId),
  };
  const h = harness(read, {
    overlayHost,
    inputFor: () => ({
      onClick(handler) {
        onClick = handler;
        return () => {};
      },
    }),
    picking: {
      clickCard: () => cardHit,
      resolvePickId: (p) => p?.id ?? null,
      isOwnedByOtherLayer: () => false,
    },
  });
  return {
    ...h,
    published,
    labels: () => published.get(PERIMETER_LABEL_SOURCE_ID) ?? [],
    labelOptions: () => options.get(PERIMETER_LABEL_SOURCE_ID),
    card: () => published.get('fire-perimeters')?.[0] ?? null,
    clickLabel(entryId) {
      cardHit = { sourceId: PERIMETER_LABEL_SOURCE_ID, entryId };
      onClick({ topHit: null, drawHit: null });
      cardHit = null;
    },
  };
}

test('a small fire is offered a label though 64 bigger fires lie elsewhere', async () => {
  const fires = [{ ...fireAt('local', -120, 38), name: 'Local', acres: 10 }];
  for (let i = 0; i < 64; i++)
    fires.push({
      ...fireAt(`far${i}`, -100 + i * 0.01, 30),
      name: `Far${i}`,
      acres: 1000 + i,
    });
  const h = withOverlay(() => snapshot(fires, []));
  await h.layer.update();
  const ids = h.labels().map((e) => e.id);
  assert.ok(
    ids.includes('fire-perimeter-label:local'),
    'the local fire competes for a label on screen',
  );
  // The host keeps only `cohortLimit` entries before it projects them.
  const { cohortLimit, maxVisible } = h.labelOptions();
  assert.ok(cohortLimit >= ids.length, 'every published fire stays in');
  assert.equal(maxVisible, 64, 'at most 64 labels show at once');
  h.layer.destroy();
});

/** 900 fires around 100° E, 30° N, and a 10-acre fire at 120° W, 38° N. */
const crowd = () => {
  const fires = [];
  for (let i = 0; i < 900; i++)
    fires.push({
      ...fireAt(`far${i}`, 100 + i * 0.01, 30),
      name: `Far${i}`,
      acres: 1000 + i,
    });
  fires.push({ ...fireAt('local', -120, 38), name: 'Local', acres: 10 });
  return fires;
};
const over = (h, lon, lat) =>
  h.renderer.camera.setView({ destination: { lon, lat, height: 150000 } });

test("past the overlay host's 900 labels, a small fire in view is still published", async () => {
  const fires = crowd();
  const h = withOverlay(() => snapshot(fires, []));
  over(h, -120, 38);
  await h.layer.update();
  const ids = h.labels().map((e) => e.id);
  assert.ok(ids.length <= 900, `${ids.length} labels published`);
  assert.ok(ids.includes('fire-perimeter-label:local'));
  h.layer.destroy();
});

test('a camera move publishes the labels of the fires it stops over', async () => {
  const fires = crowd();
  const h = withOverlay(() => snapshot(fires, []));
  over(h, 100, 30);
  // The stub's first frame takes the camera as it is: no move to end.
  h.renderer.testing.advance(1000);
  await h.layer.update();
  const has = () =>
    h.labels().some((e) => e.id === 'fire-perimeter-label:local');
  assert.equal(has(), false);
  over(h, -120, 38);
  h.renderer.testing.advance(1000);
  assert.equal(has(), true);
  h.layer.destroy();
});

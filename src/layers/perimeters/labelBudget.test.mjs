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

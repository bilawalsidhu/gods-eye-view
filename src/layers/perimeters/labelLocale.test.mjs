import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fireAt,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';
import { PERIMETER_LABEL_SOURCE_ID } from './index.js';
import { formatNumber, setLocale } from '../../i18n/index.js';

function withOverlay(read, host) {
  const published = host?.published ?? new Map();
  let onClick = null;
  let cardHit = null;
  const overlayHost = host?.overlayHost ?? {
    setEntries: (sourceId, list) => published.set(sourceId, list),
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
    card: () => published.get('fire-perimeters')?.[0] ?? null,
    clickLabel(entryId) {
      cardHit = { sourceId: PERIMETER_LABEL_SOURCE_ID, entryId };
      onClick({ topHit: null, drawHit: null });
      cardHit = null;
    },
  };
}

test('labels follow a locale switch without another read', async () => {
  await setLocale('en');
  const fires = [{ ...fireAt('a', -120, 38), name: 'Alder', acres: 12345 }];
  let reads = 0;
  const h = withOverlay(() => (reads++, snapshot(fires, [])));
  try {
    await h.layer.update();
    await setLocale('ru');
    assert.equal(reads, 1);
    assert.equal(h.labels()[0].accessibilityLabel, 'Выбрать пожар Alder');
    assert.equal(h.labels()[0].title, `Alder · ${formatNumber(12345)} акров`);
  } finally {
    await setLocale('en');
    h.layer.destroy();
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fireAt,
  harness,
  piece,
  snapshot,
} from '../../testSupport/perimeterLayerHarness.mjs';
import { PERIMETER_LABEL_SOURCE_ID } from './index.js';

test('labels come back with the layer while the source is down', async () => {
  let up = true;
  const read = () => {
    if (!up) throw new Error('source down');
    return snapshot(
      [{ ...fireAt('a', -120, 38), name: 'Alder', acres: 12345 }],
      [piece('a', 'p1', 0)],
    );
  };
  const published = new Map();
  const visible = new Map();
  const overlayHost = {
    setEntries: (id, list) => published.set(id, list),
    setVisible: (id, on) => visible.set(id, on),
    clearSource: (id) => published.delete(id),
  };
  const labelCount = () =>
    published.get(PERIMETER_LABEL_SOURCE_ID)?.length ?? 0;
  const h = harness(read, { overlayHost });
  try {
    assert.equal(await h.layer.update(), true);
    assert.equal(labelCount(), 1);
    h.layer.disable();
    assert.equal(labelCount(), 0);

    up = false;
    h.layer.enable();
    assert.equal(visible.get(PERIMETER_LABEL_SOURCE_ID), true);
    assert.equal(labelCount(), 1, 'labels are back before any read');
    assert.equal(await h.layer.update(), false);
    assert.equal(labelCount(), 1, 'a failed read keeps them');
  } finally {
    h.layer.destroy();
  }
});

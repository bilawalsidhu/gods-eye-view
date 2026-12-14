import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fireAt,
  harness,
  piece,
  snapshot,
} from '../../testSupport/perimeterLayerHarness.mjs';
import { PERIMETER_LABEL_SOURCE_ID } from './index.js';

test('labels wait for a read after the layer is turned back on, even while the source is down', async () => {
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

    // A turned-off layer holds no fires: with the source down, turning it
    // back on shows an empty map until a read succeeds.
    up = false;
    h.layer.enable();
    assert.equal(visible.get(PERIMETER_LABEL_SOURCE_ID), true);
    assert.equal(labelCount(), 0, 'no fires to label before a read');
    assert.equal(await h.layer.update(), false);
    assert.equal(labelCount(), 0, 'a failed read leaves the map empty');

    up = true;
    assert.equal(await h.layer.update(), true);
    assert.equal(labelCount(), 1, 'the next read that succeeds brings them');
  } finally {
    h.layer.destroy();
  }
});

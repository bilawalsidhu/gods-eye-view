import test from 'node:test';
import assert from 'node:assert/strict';
import * as context from '../../data/contextStore.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import { setLocale } from '../../i18n/index.js';
import { baladSite } from '../../testSupport/baladInstallation.mjs';
import { installationsLayerHarness } from '../../testSupport/installationsLayerHarness.mjs';
import { createControls } from './controls.js';

test("the selected site's map label names it in the UI language and follows a switch", (t) => {
  setLocale('en');
  const record = baladSite({ lat: 0, lon: 0 });
  const h = installationsLayerHarness(t, [record], { selectedId: record.id });
  t.after(() => {
    setLocale('en');
    h.dispose();
  });
  h.parts.rendering.renderRecords({ claimSelection: true });
  const card = () =>
    readEntityRecord(h.state.renderedKeys.get(record.id).carrier).labelModel
      .title;
  assert.equal(h.labels[0]?.title, 'Balad Air Base');
  assert.equal(card(), 'Balad Air Base');
  setLocale('ru');
  assert.equal(h.labels[0]?.title, 'Авиабаза Балад');
  assert.equal(card(), 'Авиабаза Балад');
  // No German name: English.
  setLocale('de');
  assert.equal(h.labels[0]?.title, 'Balad Air Base');
  assert.equal(card(), 'Balad Air Base');
  // The record keeps its English and original names for the data.
  assert.equal(record.name, 'Balad Air Base');
  assert.equal(record.originalName, 'قاعدة بلد الجوية');
  const stored = context.getContextStore().entities.get(record.id);
  assert.deepEqual(stored.properties.localNames, record.localNames);
  assert.equal(stored.properties.originalName, record.originalName);
});

test('a language switch relabels only while the layer is attached, once per switch', (t) => {
  setLocale('en');
  const record = baladSite({ lat: 0, lon: 0 });
  const h = installationsLayerHarness(t, [record], { selectedId: record.id });
  t.after(() => {
    setLocale('en');
    h.dispose();
  });
  h.parts.rendering.renderRecords({ claimSelection: true });
  h.parts.rendering.detach();
  let count = h.published();
  setLocale('ru');
  assert.equal(h.published(), count, 'nothing is published after detach');
  h.parts.rendering.attach(h.state.viewer);
  count = h.published();
  setLocale('de');
  assert.equal(h.published(), count + 1, 'one relabel per switch');
  assert.equal(h.labels[0]?.title, 'Balad Air Base');
});

test('a detection callout names an unselected site as its map label does', (t) => {
  t.after(() => setLocale('en'));
  const record = baladSite({ lat: 0, lon: 0 });
  const { methods } = createControls({
    state: {
      enabled: true,
      records: [record],
      recordById: new Map([[record.id, record]]),
    },
    services: {},
    parts: {
      namedMarkers: {
        visit: (visitor) => visitor(record.id, { position: {}, show: true }),
      },
    },
    source: {},
  });
  setLocale('ru');
  assert.equal(methods.getDetectableObjects()[0]?.id, 'Авиабаза Балад');
});

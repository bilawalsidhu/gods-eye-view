import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import { declareDetectionFields } from '../../data/detectionFields.js';
import { createModel } from './model.js';
import { createQueries } from './queries.js';

const record = () =>
  adaptFirmsRecords([
    { lat: 31.2, lon: 10.4, frp: 343, acqDate: '2026-12-01', acqTime: '0800' },
  ])[0];

test('a fire record declares, unset, every field the layer writes on it later', () => {
  // Every `fire.<field> =` / `??=` in the layer's code.
  const dir = new URL('./', import.meta.url);
  const written = new Set();
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const source = readFileSync(new URL(name, dir), 'utf8');
    for (const m of source.matchAll(/\bfire\.([_A-Za-z]+)\s*(?:\?\?=|=(?!=))/g))
      written.add(m[1]);
  }
  const fire = record();
  for (const field of written)
    assert.ok(Object.hasOwn(fire, field), `${field} is declared`);
});

test('a fire drawn and listed keeps the shape it was made with; a pooled entry carries detection fields', () => {
  const fire = record();
  const keys = Object.keys(fire);
  const layerState = {
    _enabled: true,
    _firesByFrp: [fire],
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1280, clientHeight: 720 } },
  };
  const model = createModel({
    layerState,
    services: {
      anchors: {
        fireAnchorHeight: () => 0,
        fireAnchorPoint: (lat, lon) => ({ lat, lon }),
        fireAnchorHeightAt: (_point, out) => {
          out[0] = 0;
        },
      },
    },
  });
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 1_500_000 },
      rendering: { scenePorts: () => ({}) },
    },
    config: {},
  });
  // Selected, and at the ground (below the cull height), so its selected
  // card id and its cull point are written too.
  layerState._selectedFire = fire;
  const [entry] = methods.getDetectableObjects();
  model.fireCullPosition(fire);
  assert.ok(fire._detSelCardId && fire.cullPosition);
  // Every field it was given since is one it was made with, in that order.
  assert.deepEqual(Object.keys(fire), keys);
  assert.ok(fire.position && fire._detKey && fire._anchorPoint);
  const fields = {};
  declareDetectionFields(fields);
  for (const field of Object.keys(fields))
    assert.ok(Object.hasOwn(entry, field), `entry declares ${field}`);
});

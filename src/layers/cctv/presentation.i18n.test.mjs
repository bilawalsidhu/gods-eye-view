// The CCTV HUD summary shows the CAL badge, source kind and view band in the
// UI language; English keeps its codes, and unknown source codes stay codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../../i18n/index.js';
import { createPresentation } from './presentation.js';

function summary(
  sourceKind,
  { overlap = 0, records = 1, selected = true } = {},
) {
  const camera = {
    id: 'c1',
    city: 'Austin',
    name: 'Cam',
    rangeM: 100,
    fovDeg: 60,
    feedType: 'image',
  };
  const record = { camera };
  const presentation = createPresentation({
    state: {
      _records: Array.from({ length: records }, () => record),
      _healthById: new Map(sourceKind ? [['c1', { sourceKind }]] : []),
      _showProjection: false,
      _coverageMode: 'sector',
    },
    services: {},
    parts: {
      selection: { getActiveRecord: () => (selected ? record : null) },
      model: {
        sectorAreaKm2: () => 1,
        currentViewContext: () => 'street:1:2',
      },
      geometry: { coverageNeighborCount: () => overlap },
      calibration: { deriveCalBadge: () => 'raw-prior' },
    },
    source: {},
  });
  return presentation.buildSummaryText();
}

test('en: CAL, SRC and CONTEXT keep their English codes', () => {
  setLocale('en');
  assert.match(summary('upstream'), /CAL RAW PRIOR · SRC UPSTREAM/);
  assert.match(summary(null), /SRC IMAGE · STREET CONTEXT/);
  assert.match(summary('upstream-image'), /SRC UPSTREAM-IMAGE/);
});

test('fr: CAL, SRC and CONTEXT values are translated', () => {
  setLocale('fr');
  try {
    assert.match(summary(null), /1,00\s*km²/);
    const fields = summary('upstream').split(' · ');
    for (const field of ['CAL ESTIM. INITIALE', 'SRC AMONT', 'CONTEXTE RUE'])
      assert.ok(fields.includes(field), field);
    assert.match(summary('upstream-image'), /SRC UPSTREAM-IMAGE/);
  } finally {
    setLocale('en');
  }
});

test('en: camera counts take the singular for one', () => {
  setLocale('en');
  assert.match(summary(null, { overlap: 1 }), /OVERLAP 1 cam ·/);
  assert.match(summary(null, { overlap: 2 }), /OVERLAP 2 cams ·/);
  assert.match(
    summary(null, { selected: false }),
    /^1 CAMERA STANDING BY · NO CAMERA SELECTED/,
  );
  assert.match(
    summary(null, { selected: false, records: 2 }),
    /^2 CAMERAS STANDING BY · NO CAMERA SELECTED/,
  );
});

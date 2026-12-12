import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowCardPreviews,
  cesiumCardPreviews,
  cesiumCardPreviewsForDevice,
  cockpitEyeHeightM,
} from './cardPreviews.js';

test('the cockpit preview looks out from the reported altitude, else the height the craft is drawn at', () => {
  assert.equal(cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: 10_000 }), 10_000);
  assert.equal(cockpitEyeHeightM({ altitudeM: 3_000, renderAltitudeM: 10_000 }), 3_000);
  assert.equal(cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: null }), 60);
});

test('multi-Cesium card previews are gated off on touch-only and <= 4 GB devices', () => {
  assert.equal(allowCardPreviews({ touchOnly: true }), false);
  assert.equal(allowCardPreviews({ touchOnly: true, deviceMemory: 8 }), false);
  assert.equal(allowCardPreviews({ touchOnly: false, deviceMemory: 4 }), false);
  assert.equal(allowCardPreviews({ touchOnly: false, deviceMemory: 2 }), false);
  assert.equal(allowCardPreviews({ touchOnly: false, deviceMemory: 8 }), true);
  assert.equal(allowCardPreviews({ touchOnly: false }), true);

  assert.equal(cesiumCardPreviewsForDevice({ touchOnly: true }), undefined);
  assert.equal(
    cesiumCardPreviewsForDevice({ touchOnly: false, deviceMemory: 4 }),
    undefined,
  );
  assert.equal(
    cesiumCardPreviewsForDevice({ touchOnly: false, deviceMemory: 8 }),
    cesiumCardPreviews,
  );
});

test('cesiumCardPreviewsForDevice reads browser matchMedia for touch-only detection', () => {
  const realMatchMedia = globalThis.matchMedia;
  try {
    globalThis.matchMedia = (q) => ({ matches: q === '(pointer: coarse)' });
    assert.equal(cesiumCardPreviewsForDevice(), undefined);

    globalThis.matchMedia = (q) => ({ matches: q === '(any-pointer: fine)' });
    assert.equal(cesiumCardPreviewsForDevice(), cesiumCardPreviews);
  } finally {
    globalThis.matchMedia = realMatchMedia;
  }
});

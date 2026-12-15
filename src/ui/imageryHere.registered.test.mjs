// A satellite an app registered in a family Recent Imagery has no product
// for: Imaging passes offers no Image for it, and a pass pick resolves to
// nothing instead of throwing.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../layers/recentImagery/extensions.js';
import { imageSatelliteByNorad } from '../data/archiveSatellites.js';
import { passPickParams } from './imageryHere.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const registerRadar = () =>
  registerRecentImageryExtensions({
    satellites: {
      X1A: { name: 'Test-1A', norad: 99001, family: 'radar', code: 'x1' },
    },
  });

test('a registered satellite without a product resolves no pass pick', () => {
  registerRadar();
  assert.equal(
    passPickParams({ satellite: 'X1A', day: '2026-12-01' }, null, 'auto'),
    null,
  );
  assert.ok(
    passPickParams({ satellite: 'L9', day: '2026-12-01' }, null, 'auto'),
  );
});

test('passes offer an image only for satellites with a product', () => {
  registerRadar();
  assert.equal(imageSatelliteByNorad(99001), null);
  assert.equal(imageSatelliteByNorad(49260), 'L9');
  assert.equal(imageSatelliteByNorad(54234), 'N21');
});

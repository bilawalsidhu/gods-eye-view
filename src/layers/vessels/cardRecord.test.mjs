// What a vessel's card reads of its record: its IMO number, when the feed
// gives one, and when its position was fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';

test("a vessel's card record carries its IMO number when the feed gives one", async () => {
  const { layer } = await setupVesselLayer([
    observation('353136000', { type: '70', imo: '9811000' }),
    observation('235123456', { type: '70' }),
  ]);
  const ship = layer.getContextRecord('353136000');
  assert.equal(ship.imo, '9811000');
  assert.ok(Number.isFinite(ship.positionEpochSec));
  assert.equal('imo' in layer.getContextRecord('235123456'), false);
});

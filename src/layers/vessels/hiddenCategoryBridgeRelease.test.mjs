// Leaving the bridge of a ship whose category was hidden during the ride
// keeps it selected and drawn: the selected vessel stays when its category
// is hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';

test('bridge release keeps a selected ship whose category was hidden during the ride', async () => {
  const { layer, icons, publishedCards } = await setupVesselLayer([
    observation('366000020', { type: '80' }),
  ]);
  layer.selectById('366000020');
  layer.setCockpitSubject('366000020');
  layer.setParams({ tankers: false });
  // Held while ridden, as intended.
  assert.equal(layer.getSelectedInfo()?.id, '366000020');
  layer.setCockpitSubject(null);
  assert.equal(icons.item('366000020').show, true);
  assert.equal(layer.getSelectedInfo()?.id, '366000020');
  assert.deepEqual(publishedCards(), ['vessel:366000020']);
  layer.clearSelection();
  assert.equal(icons.item('366000020').show, false);
  assert.deepEqual(publishedCards(), []);
});

test('bridge release of a visible ship keeps its selection', async () => {
  const { layer, publishedCards } = await setupVesselLayer([
    observation('366000021', { type: '80' }),
  ]);
  layer.selectById('366000021');
  layer.setCockpitSubject('366000021');
  layer.setCockpitSubject(null);
  assert.equal(layer.getSelectedInfo()?.id, '366000021');
  assert.deepEqual(publishedCards(), ['vessel:366000021']);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { VesselRecords } from './records.js';
import { createVesselSnapshotRenderer } from './snapshotRenderer.js';

test('the selected vessel is looked up again when a refresh brings its IMO', () => {
  const records = new VesselRecords();
  const state = { records, selectedRecord: null };
  const asked = [];
  const renderer = createVesselSnapshotRenderer({
    state,
    rendering: {
      ensureCollections() {},
      makeOccluder: () => null,
      renderRowLimit: () => Infinity,
      prepareRecordVisual() {},
      addRecordPrimitives() {},
      syncRecordIcon() {},
      updateVisibility() {},
    },
    selection: { registerSelectedContext() {} },
    cards: { updateSelectedVesselHud() {} },
    photos: { requestVesselPhoto: (record) => asked.push(record.imo) },
    followsClock: () => false,
  });
  const row = { id: 'a', mmsi: '310627000', lat: 51.9, lon: 4.05 };
  renderer.reconcileVessels({}, [row]);
  state.selectedRecord = records.byId.get('a');
  renderer.reconcileVessels({}, [{ ...row, imo: '9241061' }]);
  assert.deepEqual(asked, ['9241061']);
});

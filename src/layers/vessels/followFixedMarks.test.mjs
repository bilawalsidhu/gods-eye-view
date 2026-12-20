// A spoken "track" (trackById) follows a ship or a drifting distress beacon,
// never what does not move (an aid to navigation, a station, a platform):
// such a request leaves the selection as it was. A ship whose type names the
// buoys it works on is a ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../../geo/index.js';
import { north, observation, setupVesselLayer } from './vesselLayerFixture.mjs';

/** A camera port over the fleet that follows what it is given. */
const followingCamera = () => ({
  followed: null,
  follow(target) {
    this.followed = target;
  },
  cancelFlight() {},
  pose: () => ({
    lat: 54.5,
    lon: 10.2,
    height: 20_000,
    position: fromDegrees(10.2, 54.5, 20_000),
    heading: 0,
    pitch: -Math.PI / 2,
    roll: 0,
  }),
});

test('a track request follows a ship or a beacon, never an aid to navigation', async () => {
  const camera = followingCamera();
  const { layer } = await setupVesselLayer(
    [
      observation('235000001', { type: '70' }),
      observation('992351234', {
        latitude: north(1),
        type: 'Special Mark',
        speedMps: 0,
      }),
      observation('970123456', { latitude: north(2), type: '' }),
      observation('235000002', {
        latitude: north(3),
        type: 'Buoy Handling Vessel',
      }),
    ],
    { camera },
  );
  assert.equal(layer.trackById('235000001'), true);
  assert.equal(camera.followed?.key, 'ais-live-vessels:235000001');
  camera.followed = null;
  assert.equal(layer.trackById('992351234'), false);
  assert.equal(camera.followed, null, 'the aid is not followed');
  assert.equal(
    layer.getSelectedInfo()?.id,
    '235000001',
    'the selection stays as it was',
  );
  assert.equal(layer.trackById('970123456'), true, 'a beacon drifts');
  assert.equal(camera.followed?.key, 'ais-live-vessels:970123456');
  assert.equal(layer.trackById('235000002'), true, 'a buoy handling ship');
  assert.equal(camera.followed?.key, 'ais-live-vessels:235000002');
});

// A followed ship that a later poll names a coast station: the camera lets it
// go, as it would never have followed it, and it stays selected.
test('a followed record found to be a station is let go and stays selected', async () => {
  const camera = followingCamera();
  const ship = (type, observedAtMs) =>
    observation('235000003', { type, speedMps: 0, observedAtMs });
  const { layer, refresh } = await setupVesselLayer([ship('', 500)], {
    camera,
  });
  assert.equal(layer.trackById('235000003'), true);
  assert.equal(layer.isFollowed(), true);
  await refresh([ship('Coast Station', 600)], 600);
  assert.equal(layer.isFollowed(), false, 'no longer followed');
  assert.equal(layer.getSelectedInfo()?.id, '235000003', 'still selected');
});

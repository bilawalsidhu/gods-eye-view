import test from 'node:test';
import assert from 'node:assert/strict';
import { RAIL_POLL_MS } from './policy.js';
import {
  BOSTON,
  railLayerHarness as harness,
  railTrain as train,
} from '../../testSupport/railLayerHarness.mjs';
import { PACE_MAX_HZ, PACE_MIN_HZ } from '../../renderPace.js';

const M_PER_DEG = 111_320;
const LAT = BOSTON.lat;
const KX = M_PER_DEG * Math.cos((LAT * Math.PI) / 180);

test('rail paces moving trains by screen-pixel speed via createRenderPace', async (t) => {
  const calls = [];
  const app = harness(t, {
    at: BOSTON,
    altitude: 30_000,
    lookingDownCamera: true,
    render: {
      governorRequestRender: (owner) => calls.push(['request', owner]),
      holdContinuousRender: (owner, options) =>
        calls.push(['hold', owner, options?.maxFps ?? 0]),
      releaseContinuousRender: (owner) => calls.push(['release', owner]),
    },
  });

  // One train running east at ~15 m/s (225 m per 15 s poll).
  let step = 0;
  app.feeds.set('mbta-rail', () => [
    train('T1', LAT, BOSTON.lon + (step * 225) / KX, { speedMps: 15 }),
  ]);
  await app.enable();
  for (let i = 0; i < 4; i += 1) {
    step += 1;
    app.run(RAIL_POLL_MS);
    await app.poll();
  }

  const rendering = app.parts().rendering;
  assert.equal(app.state()._moving.size, 1, 'train is actively gliding');
  assert.equal(
    rendering._paceStateForTest().running,
    true,
    'render pace is active',
  );
  assert.equal(
    rendering._paceStateForTest().held,
    false,
    'distant moving train at 30 km does not hold continuous 30 FPS rendering',
  );
  assert.equal(app.state()._renderHeld, false);
  assert.equal(
    calls.some(([kind]) => kind === 'hold'),
    false,
    'no continuous hold requested while screen speed is low',
  );
  assert.equal(
    rendering._paceStateForTest().hz,
    PACE_MIN_HZ,
    'eases down to the 3 Hz floor at high altitude',
  );
  assert.ok(
    calls.some(([kind, owner]) => kind === 'request' && owner === 'rail'),
    'on-demand timer requests discrete frames for rail',
  );

  // Zoom in close directly over the train (300 m -> ~39 px/s -> > 12 Hz):
  // pace takes a continuous hold.
  const entry = app.state()._trains.values().next().value;
  app.moveCameraQuietly({
    lat: entry.sample.lat,
    lon: entry.sample.lon,
    altitude: 300,
  });
  app.run(16, 16);
  assert.equal(
    rendering._paceStateForTest().held,
    true,
    'close fast-moving train holds continuous rendering',
  );
  assert.equal(app.state()._renderHeld, true);
  assert.ok(rendering._paceStateForTest().heldFps <= PACE_MAX_HZ);
  assert.ok(
    calls.some(
      ([kind, owner, fps]) =>
        kind === 'hold' && owner === 'rail' && fps > 0 && fps <= PACE_MAX_HZ,
    ),
  );

  // Zoom back out to 30 km: pace eases down and releases the continuous hold.
  app.moveCameraQuietly({ altitude: 30_000 });
  app.run(400, 16);
  assert.equal(
    rendering._paceStateForTest().held,
    false,
    'zooming back out releases continuous hold back to timer pacing',
  );
  assert.equal(app.state()._renderHeld, false);
  assert.ok(
    calls.some(([kind, owner]) => kind === 'release' && owner === 'rail'),
  );
});

test('rail stops createRenderPace while document is hidden and resumes on visibility return', async (t) => {
  const calls = [];
  const app = harness(t, {
    at: BOSTON,
    altitude: 300,
    lookingDownCamera: true,
    render: {
      governorRequestRender: (owner) => calls.push(['request', owner]),
      holdContinuousRender: (owner, options) =>
        calls.push(['hold', owner, options?.maxFps ?? 0]),
      releaseContinuousRender: (owner) => calls.push(['release', owner]),
    },
  });

  let step = 0;
  app.feeds.set('mbta-rail', () => [
    train('T1', LAT, BOSTON.lon + (step * 225) / KX, { speedMps: 15 }),
  ]);
  await app.enable();
  for (let i = 0; i < 4; i += 1) {
    step += 1;
    app.run(RAIL_POLL_MS);
    await app.poll();
  }

  const entry = app.state()._trains.values().next().value;
  app.moveCameraQuietly({
    lat: entry.sample.lat,
    lon: entry.sample.lon,
    altitude: 300,
  });
  app.run(16, 16);

  const rendering = app.parts().rendering;
  assert.equal(rendering._paceStateForTest().running, true);
  assert.equal(rendering._paceStateForTest().held, true);

  // Hiding the document stops the pace and releases the hold immediately.
  document.hidden = true;
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rendering._paceStateForTest().running, false);
  assert.equal(rendering._paceStateForTest().held, false);
  assert.equal(app.state()._renderHeld, false);

  const countWhileHidden = calls.length;
  t.mock.timers.tick(2_000);
  assert.equal(
    calls.length,
    countWhileHidden,
    'no pace timers fire while document is hidden',
  );

  // Returning visible resumes pacing while moving trains remain.
  document.hidden = false;
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rendering._paceStateForTest().running, true);
});

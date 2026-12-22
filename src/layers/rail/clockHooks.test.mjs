// Rail's feed checks read the layer's clock (`parts.clock`) and hand their
// work to a host that takes its answers late (`afterTakes`,
// `retireRecords`); a train a host's placement draws at a time
// (`placement.atTime`) gets no line, stops or timetable. Without them the
// layer runs exactly as it always has.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROUTE_SPLIT_INTERVAL_MS,
  STOP_REFRESH_MS,
  railTrainKey,
} from './policy.js';
import { scheduleRetryDelayMs } from './schedules.js';
import {
  BOSTON,
  railLayerHarness as harness,
  railTrain as train,
} from '../../testSupport/railLayerHarness.mjs';
import { CAMERA_DEBOUNCE_MS } from '../../data/transitPolicy.js';

const ORBITAL_M = 20_000_000;
const FEED = 'mbta-rail';
const KEY = railTrainKey(FEED, 'T1');
const PARKED = railTrainKey(FEED, 'T1-parked');

/** Two trains on Boston's feed, the first selected. */
async function selectedOverBoston(t, options) {
  const app = harness(t, options);
  app.feeds.set(FEED, () => [
    train('T1', BOSTON.lat, BOSTON.lon),
    train('T1-parked', BOSTON.lat - 0.05, BOSTON.lon - 0.05),
  ]);
  await app.enable();
  app.parts().selection.selectTrain(KEY);
  await app.recheck();
  assert.ok(app.entry(KEY) && app.entry(PARKED));
  return app;
}

test('afterTakes holds the selected train’s feed only once the host’s answers are taken', async (t) => {
  const app = await selectedOverBoston(t);
  const jobs = [];
  app.parts().ingestion.afterTakes = (job) => jobs.push(job);
  await app.moveCamera({ altitude: ORBITAL_M });
  const state = app.state();
  assert.equal(jobs.length, 2, 'the hold, then the sweep');
  assert.equal(state._heldFeedId, null, 'not held yet');
  assert.ok(app.entry(PARKED), 'its other trains not dropped yet');
  jobs.shift()();
  assert.equal(state._heldFeedId, FEED);
  assert.equal(app.entry(PARKED), undefined);
  assert.ok(app.entry(KEY));

  // Back down, the feed is let go and polled again only once taken too.
  jobs.length = 0;
  await app.moveCamera({ altitude: 30_000 });
  const before = app.requested.length;
  assert.equal(state._heldFeedId, FEED);
  jobs.shift()();
  assert.equal(state._heldFeedId, null);
  await app.settle();
  assert.equal(app.requested.length, before + 1, 'polled at once');
  assert.ok(app.entry(PARKED), 'its other trains are back');
});

test('a selection cleared before the take holds no feed', async (t) => {
  const app = await selectedOverBoston(t);
  const jobs = [];
  app.parts().ingestion.afterTakes = (job) => jobs.push(job);
  await app.moveCamera({ altitude: ORBITAL_M });
  app.parts().selection.clearSelection();
  jobs.shift()();
  assert.equal(app.state()._heldFeedId, null);
  assert.ok(app.entry(PARKED), 'no train dropped for a hold');
});

test('a take from before the layer was turned off and on changes nothing', async (t) => {
  const app = await selectedOverBoston(t);
  const jobs = [];
  app.parts().ingestion.afterTakes = (job) => jobs.push(job);
  await app.moveCamera({ altitude: ORBITAL_M });
  const stale = jobs.shift();
  // Off, back down, on again with the same train selected anew; its feed is
  // the view's own now, so nothing holds it.
  app.layer.disable(app.viewer);
  delete app.parts().ingestion.afterTakes;
  app.moveCameraQuietly({ altitude: 30_000 });
  await app.enable();
  app.parts().selection.selectTrain(KEY);
  await app.recheck();
  assert.ok(app.entry(KEY) && app.entry(PARKED));
  stale();
  assert.equal(app.state()._heldFeedId, null, 'nothing held');
  assert.ok(app.entry(PARKED), 'no train dropped for an old hold');
});

test('the sweep runs when the host says, as of when the check asked for it', async (t) => {
  const app = await selectedOverBoston(t);
  const jobs = [];
  app.parts().ingestion.afterTakes = (job) => jobs.push(job);
  const swept = [];
  app.parts().ingestion.sweepAgedTrains = (nowMs) => swept.push(nowMs);
  await app.moveCamera({ altitude: 30_000 });
  const askedAt = Date.now();
  assert.deepEqual(swept, []);
  t.mock.timers.tick(5_000);
  for (const job of jobs) job();
  assert.deepEqual(swept, [askedAt]);
});

test('with no hooks, the hold and the sweep are in place when the check returns', async (t) => {
  const app = await selectedOverBoston(t);
  const swept = [];
  const sweep = app.parts().ingestion.sweepAgedTrains;
  app.parts().ingestion.sweepAgedTrains = (nowMs) => {
    swept.push(nowMs);
    return sweep(nowMs);
  };
  app.moveCameraQuietly({ altitude: ORBITAL_M });
  app.parts().viewport.runProximityCheck();
  assert.equal(app.state()._heldFeedId, FEED);
  assert.equal(app.entry(PARKED), undefined);
  assert.deepEqual(swept, [Date.now()]);
});

test('retireRecords hears of a feed left behind once its trains are gone', async (t) => {
  const app = await selectedOverBoston(t);
  app.parts().selection.clearSelection();
  await app.recheck();
  const retired = [];
  app.parts().ingestion.retireRecords = (feedId) =>
    retired.push([feedId, app.state()._trains.size]);
  await app.moveCamera({ altitude: ORBITAL_M });
  assert.deepEqual(retired, [[FEED, 0]]);
});

/** A clock `offsetMs` behind the page's, recording every timer set. */
function recordingClock(offsetMs) {
  const set = [];
  const cleared = [];
  return {
    set,
    cleared,
    wall: () => Date.now() - offsetMs,
    mono: () => performance.now() - offsetMs,
    timeout(run, ms) {
      const id = setTimeout(run, ms);
      set.push({ id, ms });
      return id;
    },
    clear(id) {
      cleared.push(id);
      clearTimeout(id);
    },
  };
}

test('the camera’s checks are timed and read on the layer’s clock', async (t) => {
  const app = await selectedOverBoston(t);
  const clock = recordingClock(5_000);
  app.parts().clock = clock;
  const released = [];
  const release = app.parts().routes.releaseIdleFeeds;
  app.parts().routes.releaseIdleFeeds = (nowMs) => {
    released.push(nowMs);
    return release(nowMs);
  };
  const swept = [];
  const sweep = app.parts().ingestion.sweepAgedTrains;
  app.parts().ingestion.sweepAgedTrains = (nowMs) => {
    swept.push(nowMs);
    return sweep(nowMs);
  };
  await app.moveCamera({ altitude: 30_000 });
  assert.deepEqual(
    clock.set.map(({ ms }) => ms),
    [CAMERA_DEBOUNCE_MS],
  );
  assert.deepEqual(released, [Date.now() - 5_000]);
  assert.deepEqual(swept, [Date.now() - 5_000]);

  // A selection's recheck, and turning the layer off, clear on it too.
  app.parts().viewport.requestProximityCheck();
  assert.deepEqual(
    clock.set.map(({ ms }) => ms),
    [CAMERA_DEBOUNCE_MS, 0],
  );
  const pending = clock.set.at(-1).id;
  assert.equal(clock.cleared.includes(pending), false);
  app.layer.disable(app.viewer);
  assert.equal(clock.cleared.includes(pending), true);
});

test('the catalog’s retry is set on the layer’s clock', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const app = harness(t, {
    catalog: () => {
      throw new Error('down');
    },
  });
  const clock = recordingClock(0);
  app.parts().clock = clock;
  await app.enable();
  assert.ok(app.catalogRequests.length >= 1);
  assert.ok(
    clock.set.some(({ ms }) => ms === scheduleRetryDelayMs(1)),
    'the retry is the clock’s',
  );
});

/** A pack whose one shape runs through Boston for route R1. */
const BOSTON_PACK = Object.freeze({
  version: 1,
  feedId: FEED,
  shapes: [[BOSTON.lat, BOSTON.lon - 0.02, BOSTON.lat, BOSTON.lon + 0.02]],
  dist: [[]],
  shapeSources: ['operator'],
  trips: {},
  routes: { R1: [0] },
});

/** A train selected over Boston with its line and stops, `atTime` or live. */
async function routeOf(t, atTime) {
  const asked = [];
  const selected = [];
  const app = harness(t, {
    paths: { [FEED]: BOSTON_PACK },
    stops: {
      stopsFor: (trip) => {
        asked.push(trip.tripId);
        return { stops: [], headsign: 'Delta' };
      },
      onSelect: (trip) => selected.push(trip?.tripId ?? null),
    },
  });
  app.feeds.set(FEED, () => [train('T1', BOSTON.lat, BOSTON.lon)]);
  await app.enable();
  const entry = app.entry(KEY);
  if (atTime) entry.placement = Object.freeze({ atTime: true, forget() {} });
  const cards = [];
  const refresh = app.parts().selection.refreshSelectedCard;
  app.parts().selection.refreshSelectedCard = (force) => {
    if (force === false) cards.push(Date.now());
    return refresh(force);
  };
  app.parts().selection.selectTrain(KEY);
  t.mock.timers.tick(STOP_REFRESH_MS);
  return { app, asked, selected, cards };
}

test('a train drawn at a time gets no line, no stops and no timetable; its card follows each tick', async (t) => {
  const { app, asked, selected, cards } = await routeOf(t, true);
  assert.equal(app.state()._route, null);
  assert.deepEqual(asked, []);
  assert.deepEqual(selected, [null]);
  assert.equal(cards.length, STOP_REFRESH_MS / ROUTE_SPLIT_INTERVAL_MS);
});

test('a live train keeps its line, stops and timetable; its card follows the stops', async (t) => {
  const { app, asked, selected, cards } = await routeOf(t, false);
  assert.ok(app.state()._route, 'its line');
  assert.deepEqual(asked, ['trip-T1', 'trip-T1']);
  assert.deepEqual(selected, ['trip-T1']);
  assert.equal(cards.length, 1);
});

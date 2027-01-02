// What Live Vessels tells the user when its feed is regional or its settings
// are refused. The layer, the source and the catalog are the real ones; only
// the server's answer is a fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { translateFeedError } from '../ui/statusText.js';
import aisLiveVesselsLayer from './aisLiveVessels.js';
import { layerFeedState } from './feedState.js';
import { createVesselSource } from '../sources/live/standalone.js';

const { parts, _setAisRuntimeForTest, _setVesselStateForTest } =
  aisLiveVesselsLayer.testing;
const { deriveAisFeedError } = parts.queries;

const REGIONAL_NOTE = 'Finland and the Baltic only';
const REFUSED_ERROR =
  'Open Waters refused the token. Check OPENWATERS_API_TOKEN.';

function apply(payload) {
  parts.ingestion.applyAisFeedSnapshot({}, { rows: [], ...payload });
}

test('a feed whose settings are refused names what to change and shows no countdown', () => {
  const now = 1_000_000;
  _setAisRuntimeForTest({
    now: () => now,
    setTimeout: () => null,
    clearTimeout: () => {},
  });
  try {
    assert.equal(
      deriveAisFeedError({ status: 'config-error', error: REFUSED_ERROR }, 0),
      `feed settings rejected — ${REFUSED_ERROR}`,
    );
    apply({
      status: 'config-error',
      error: REFUSED_ERROR,
      nextAttemptAt: now + 3_600_000,
      refreshing: true,
    });
    assert.equal(
      aisLiveVesselsLayer.getStats().retryInSec,
      0,
      'an hour-long countdown would imply waiting is the fix',
    );
    assert.equal(
      aisLiveVesselsLayer.getStats().error,
      `feed settings rejected — ${REFUSED_ERROR}`,
    );
  } finally {
    _setAisRuntimeForTest(null);
  }
});

test('a regional feed says on its row that it covers one region; a worldwide one does not', () => {
  apply({ status: 'live', lastMessageAt: 5, countScope: 'regional' });
  assert.equal(aisLiveVesselsLayer.getRowControls().info, REGIONAL_NOTE);

  apply({ status: 'live', lastMessageAt: 6, countScope: 'worldwide' });
  assert.equal(aisLiveVesselsLayer.getRowControls().info, undefined);

  apply({ status: 'live', lastMessageAt: 7, countScope: 'regional' });
  apply({ status: 'live', lastMessageAt: 8 });
  assert.equal(
    aisLiveVesselsLayer.getRowControls().info,
    undefined,
    'the note leaves with the feed that needed it',
  );
});

test('a poll brings the regional note to the row', async (t) => {
  t.after(() => _setVesselStateForTest({ enabled: false }));
  _setVesselStateForTest({ viewer: {}, records: [], enabled: true });
  let countScope = 'regional';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      source: 'Digitraffic',
      countScope,
      status: 'live',
      rows: [],
    }),
  );
  await parts.ingestion.loadLivePositions({});
  assert.equal(aisLiveVesselsLayer.getRowControls().info, REGIONAL_NOTE);

  countScope = 'worldwide';
  await parts.ingestion.loadLivePositions({});
  assert.equal(aisLiveVesselsLayer.getRowControls().info, undefined);
});

test('the source carries the provider the server names and how far its feed reaches', async () => {
  const source = createVesselSource({
    fetchImpl: async () =>
      Response.json(
        {
          source: 'Digitraffic',
          countScope: 'regional',
          status: 'live',
          rows: [
            { mmsi: '230777001', lat: 60.1, lon: 24.9, speed: 9, course: 45 },
          ],
        },
        { headers: { 'X-Feed-Source': 'Digitraffic' } },
      ),
  });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.source, 'Digitraffic');
  assert.equal(snapshot.countScope, 'regional');
  assert.equal(snapshot.records.length, 1);
  assert.equal(
    snapshot.loadedCountArea,
    undefined,
    'a regional feed certifies no count',
  );
});

test('both new lines read in the UI language', () => {
  setLocale('es');
  try {
    assert.equal(
      translateFeedError(
        deriveAisFeedError(
          { status: 'config-error', error: 'OPENWATERS_API_TOKEN is not set.' },
          0,
        ),
      ),
      'configuración de la fuente rechazada — OPENWATERS_API_TOKEN is not set.',
    );
    apply({ status: 'live', lastMessageAt: 9, countScope: 'regional' });
    assert.equal(
      aisLiveVesselsLayer.getRowControls().info,
      'Solo Finlandia y el Báltico',
    );
  } finally {
    setLocale('en');
  }
});

/** The layer polling a server that answers `answer()`. */
function polled(t, answer) {
  t.after(() => _setVesselStateForTest({ enabled: false }));
  _setVesselStateForTest({ viewer: {}, records: [], enabled: true });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(answer(), { headers: { 'X-Feed-Source': 'Open Waters' } }),
  );
  return async () => {
    await parts.ingestion.loadLivePositions({});
    return aisLiveVesselsLayer.getStats();
  };
}

test("a refused setting's reason reaches the row from the server", async (t) => {
  const poll = polled(t, () => ({
    source: 'Open Waters',
    status: 'config-error',
    error: REFUSED_ERROR,
    refreshing: true,
    rows: [],
  }));
  assert.equal(
    (await poll()).error,
    `feed settings rejected — ${REFUSED_ERROR}`,
  );
});

test('a view too wide to load asks the user to zoom in, and is no fault', async (t) => {
  const poll = polled(t, () => ({
    source: 'Open Waters',
    countScope: 'view',
    status: 'zoom-in',
    error: null,
    refreshing: false,
    lastMessageAt: null,
    rows: [],
  }));
  const stats = await poll();
  assert.equal(stats.status, 'zoom-in');
  assert.equal(stats.statusMessage, 'Zoom in to load ships');
  assert.equal(stats.error, null);
  assert.equal(stats.stale, false);
  assert.equal(layerFeedState(stats), 'nominal');
});

test('water with no ships in it is an empty answer, not a feed still waiting', async (t) => {
  const readAt = Date.now();
  const poll = polled(t, () => ({
    source: 'Open Waters',
    countScope: 'view',
    status: 'live',
    error: null,
    refreshing: false,
    lastMessageAt: readAt,
    newestPositionAt: null,
    rows: [],
  }));
  const stats = await poll();
  assert.equal(stats.error, null);
  assert.equal(stats.status, undefined);
  assert.equal(stats.count, 0);
  assert.equal(stats.stale, false);
  assert.equal(stats.lastUpdate, readAt);
});

test('the layer covers what was read, and no place at all from too far out', async (t) => {
  let answer = {};
  const poll = polled(t, () => ({
    source: 'Open Waters',
    countScope: 'view',
    status: 'live',
    error: null,
    refreshing: false,
    lastMessageAt: Date.now(),
    rows: [],
    ...answer,
  }));
  const areaRead = { lat: 52, lon: 4, radiusKm: 380 };
  answer = { areaRead };
  assert.deepEqual((await poll()).appliedArea, areaRead);
  answer = { areaRead: null, status: 'zoom-in' };
  const stats = await poll();
  // null would say every ship in the world is loaded.
  assert.ok(!('appliedArea' in stats));
  assert.equal(stats.status, 'zoom-in');
});

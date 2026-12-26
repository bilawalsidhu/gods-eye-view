// What Live Vessels tells the user when its feed is regional or its settings
// are refused. The layer, the source and the catalog are the real ones; only
// the server's answer is a fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { translateFeedError } from '../ui/statusText.js';
import aisLiveVesselsLayer from './aisLiveVessels.js';
import { createVesselSource } from '../sources/live/standalone.js';

const { parts, _setAisRuntimeForTest, _setVesselStateForTest } =
  aisLiveVesselsLayer.testing;
const { deriveAisFeedError } = parts.queries;

const REGIONAL_NOTE =
  'Finland and the Baltic only. No free worldwide AIS feed exists.';
const AREA_ERROR =
  'Open Waters boxes cover 600 sq degrees, over the 400 sq degrees the token allows. Narrow OPENWATERS_BOUNDING_BOXES.';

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
      deriveAisFeedError({ status: 'config-error', error: AREA_ERROR }, 0),
      `feed settings rejected — ${AREA_ERROR}`,
    );
    apply({
      status: 'config-error',
      error: AREA_ERROR,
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
      `feed settings rejected — ${AREA_ERROR}`,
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
      'Solo Finlandia y el Báltico. No existe una fuente AIS mundial gratuita.',
    );
  } finally {
    setLocale('en');
  }
});

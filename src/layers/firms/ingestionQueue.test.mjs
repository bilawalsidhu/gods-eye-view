import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FIRE_FILTER } from '../../data/firmsIntensity.js';
import { createIngestion } from './ingestion.js';

const NOW = Date.UTC(2026, 11, 19, 12);
const conae = {
  provider: 'conae-goes',
  lat: -27.4,
  lon: -55.9,
  frp: null,
  confidence: null,
  instrument: 'GOES',
  satellite: 'GOES-19',
  acqMs: NOW - 60_000,
};
const nasa = {
  provider: 'firms',
  lat: -27.5,
  lon: -55.8,
  frp: 50,
  confidence: 'high',
  instrument: 'VIIRS',
  satellite: 'N20',
  acqDate: '2026-12-19',
  acqTime: '1159',
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fixture() {
  const state = {
    _initialized: true,
    _enabled: true,
    _filter: { minFrp: 20, confidence: 'all' },
    _cellCacheByGrid: new Map(),
    _allFires: [],
    _allFiresByFrp: [],
    _heldFires: [],
    _fires: [],
  };
  const reads = [];
  const ingestion = createIngestion({
    layerState: state,
    services: { context: { clearSelectedEntityContextForLayer() {} } },
    components: {
      rendering: {
        renderCurrentLod() {},
        resetShownMemo() {},
        holdFireNews() {},
        releaseFireNews() {},
      },
      selection: {},
    },
    config: { id: 'firms', source: 'NASA FIRMS' },
    feed: {
      getSnapshot: ({ signal }) =>
        new Promise((resolve, reject) =>
          reads.push({ resolve, reject, signal }),
        ),
    },
  });
  return { state, reads, ingestion };
}

test('updates during a mixed-provider read coalesce and retain the newest source status, filter and unknown values', async () => {
  const { state, reads, ingestion } = fixture();
  const first = ingestion.loadHeatmap();
  assert.equal(reads.length, 1);
  let finished = 0;
  const second = ingestion.methods.update().then(() => finished++);
  const third = ingestion.methods.update().then(() => finished++);
  await flush();
  assert.equal(finished, 0);
  assert.equal(reads.length, 1);
  reads[0].resolve({
    fires: [conae],
    fetchedAt: NOW - 10_000,
    sourceLabel: 'CONAE GOES',
    sources: [
      { source: 'NASA FIRMS', ok: false, count: 0 },
      { source: 'CONAE GOES', ok: true, count: 1 },
    ],
  });
  await first;
  await flush();
  assert.equal(reads.length, 2);
  assert.equal(finished, 0);
  assert.equal(state._error, null);
  assert.equal(
    state._sources.find((source) => source.source === 'NASA FIRMS').ok,
    false,
  );
  assert.equal(state._count, 0);
  const payload = {
    fires: [conae, nasa],
    fetchedAt: NOW,
    sourceLabel: 'NASA FIRMS + CONAE GOES',
    sources: [
      { source: 'NASA FIRMS', ok: true, count: 1 },
      { source: 'CONAE GOES', ok: true, count: 1 },
    ],
  };
  reads[1].resolve(payload);
  await Promise.all([second, third]);
  assert.equal(finished, 2);
  assert.equal(reads.length, 2);
  assert.equal(state._error, null);
  assert.equal(state._lastUpdate, NOW);
  assert.equal(state._allFiresPayload, payload);
  assert.deepEqual(state._sources, payload.sources);
  assert.equal(state._sourceLabel, payload.sourceLabel);
  assert.equal(state._totalCount, 2);
  assert.deepEqual(
    state._fires.map((fire) => fire.provider),
    ['firms'],
  );
  state._filter = DEFAULT_FIRE_FILTER;
  ingestion.applyFilter();
  assert.equal(state._count, 2);
  assert.equal(state._fires[0].provider, 'conae-goes');
  assert.equal(state._fires[0].frp, null);
  assert.equal(state._fires[0].confidence, null);
});

test('a queued update does not restart a disabled layer or ingest its aborted response', async () => {
  const { state, reads, ingestion } = fixture();
  const first = ingestion.loadHeatmap();
  const queued = ingestion.methods.update();
  state.request.abort();
  state.request = null;
  state._loading = false;
  state._enabled = false;
  assert.equal(reads[0].signal.aborted, true);
  reads[0].resolve({ fires: [conae], fetchedAt: NOW });
  await Promise.all([first, queued]);
  assert.equal(reads.length, 1);
  assert.deepEqual(state._allFires, []);
});

test('a failed read does not discard a pending refresh', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { state, reads, ingestion } = fixture();
  const first = ingestion.loadHeatmap();
  const pending = ingestion.methods.update();
  reads[0].reject(new Error('offline'));
  await first;
  await flush();
  assert.equal(reads.length, 2);
  assert.equal(state._error, 'live feed unavailable');
  reads[1].resolve({
    fires: [nasa],
    sourceLabel: 'NASA FIRMS',
    fetchedAt: NOW,
  });
  await pending;
  assert.equal(state._error, null);
  assert.equal(state._count, 1);
  assert.equal(state._lastUpdate, NOW);
});

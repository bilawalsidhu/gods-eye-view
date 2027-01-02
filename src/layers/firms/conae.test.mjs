import test from 'node:test';
import { formatNumber, setLocale, t } from '../../i18n/index.js';
import { translateFeedError } from '../../ui/statusText.js';
import assert from 'node:assert/strict';
import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { createFirmsState } from './state.js';
import { createModel } from './model.js';
import { createIngestion } from './ingestion.js';
import { createQueries } from './queries.js';
import { createSelection } from './selection.js';

const NOW = Date.UTC(2026, 9, 15, 4);
const raw = {
  lat: -27.4,
  lon: -55.9,
  provider: 'conae-goes',
  frp: 12.5,
  brightness: null,
  confidence: null,
  instrument: 'GOES',
  satellite: 'GOES-19',
  acqMs: NOW - 60_000,
};
const services = { anchors: { fireAnchorHeight: () => 0 } };
const model = createModel({ layerState: {}, services });
const [fire] = adaptFirmsRecords([raw]);

test('GOES keeps unknown measurements and source identity through cards and analyst records', () => {
  assert.equal(fire.confidence, null);
  assert.equal(fire.brightness, null);
  assert.equal(fire.acqMs, raw.acqMs);
  const selected = model.buildSelectedFireCard(fire, NOW);
  assert.match(selected.title, /THERMAL DETECTION/);
  assert.match(selected.details.join(' '), /confidence not published/);
  assert.match(selected.details.join(' '), /CONAE GOES/);
  assert.doesNotMatch(selected.details.join(' '), /low conf/);
  const ambient = model.buildFireCard({ fire, position: {} }, NOW);
  assert.match(ambient.details[0], /GOES-19.*CONAE/);
  const record = model.mapAnalystRecord(fire);
  assert.equal(record.source, 'CONAE GOES');
  assert.equal(record.confidence, null);
  assert.equal(record.acqTime, raw.acqMs);
  const [unknown] = adaptFirmsRecords([{ ...raw, frp: null }]);
  assert.equal(unknown.frp, null);
  assert.match(model.buildSelectedFireCard(unknown, NOW).title, /FRP n\/a/);
  assert.equal(model.mapAnalystRecord(unknown).frp, null);
});

test('GOES acquisition and provider identities do not collapse into FIRMS or other satellites', () => {
  assert.notEqual(
    fireDetectionKey(fire),
    fireDetectionKey({ ...fire, provider: 'firms' }),
  );
  assert.notEqual(
    fireDetectionKey(fire),
    fireDetectionKey({ ...fire, satellite: 'GOES-16' }),
  );
  assert.notEqual(
    fireDetectionKey(fire),
    fireDetectionKey({ ...fire, acqMs: fire.acqMs + 600_000 }),
  );
  assert.equal(
    fireDetectionKey(fire),
    fireDetectionKey({ ...fire, index: 99 }),
  );
});

test('mixed cells count observations and do not invent an FRP measurement', () => {
  const card = model.buildCellCard(
    {
      cell: { count: 2, maxFrp: null, hasConae: true },
      position: {},
    },
    NOW,
  );
  assert.equal(card.title, '2 DETECTIONS');
  assert.equal(card.details[0], 'FRP n/a');
});

test('keyless CONAE ingestion exposes partial provider failures and correct selection context', async () => {
  const sources = [
    { source: 'NASA FIRMS', ok: false, count: 0 },
    { source: 'CONAE GOES', ok: true, count: 1 },
  ];
  const state = createFirmsState({ config: { source: 'NASA FIRMS' } });
  state._initialized = true;
  state._enabled = true;
  let context;
  const svc = {
    ...services,
    picking: {},
    focus: {},
    context: {
      clearSelectedEntityContextForLayer() {},
      registerEntityContext(entity, record) {
        context = record;
      },
    },
  };
  const components = {
    model,
    rendering: {
      renderCurrentLod() {},
      resetShownMemo() {},
      holdFireNews() {},
      releaseFireNews() {},
    },
    selection: {},
  };
  const config = {
    id: 'local-firms',
    name: 'Active Fires',
    source: 'NASA FIRMS',
  };
  const feed = {
    getSnapshot: async () => ({
      fires: [raw],
      fetchedAt: NOW,
      stale: false,
      sourceLabel: 'CONAE GOES',
      sources,
    }),
  };
  await createIngestion({
    layerState: state,
    services: svc,
    components,
    config,
    feed,
  }).loadHeatmap();
  const query = createQueries({
    layerState: state,
    services: svc,
    components,
    config,
  }).methods;
  assert.equal(query.getStats().keyRequired, false);
  assert.equal(query.getStats().count, 1);
  assert.equal(query.getStats().error, null);
  assert.equal(query.getStats().partial, true);
  assert.match(query.getStats().loadingLabel, /PARTIAL.*NASA FIRMS/);
  assert.equal(state._sourceLabel, 'CONAE GOES');
  state._selectedFire = state._fires[0];
  assert.equal(query.getSelectedInfo().confidencePct, null);
  assert.equal(query.getSelectedInfo().source, 'CONAE GOES');
  createSelection({
    layerState: state,
    services: svc,
    components,
    config,
  }).registerFireContext(state._selectedFire);
  assert.equal(context.source, 'CONAE GOES');
  assert.equal(context.properties.confidence, 'not published');
  assert.match(context.label, /Thermal detection/);
});

test('mixed FIRMS/CONAE timestamps remain honest across consumers', () => {
  const [untimed, goes] = adaptFirmsRecords([
    {
      lat: -27.5,
      lon: -55.8,
      provider: 'firms',
      frp: 8,
      confidence: 'n',
      instrument: 'VIIRS',
      satellite: 'N20',
      acqDate: '2026-02-30',
      acqTime: '1200',
    },
    raw,
  ]);
  assert.equal(untimed.acqMs, 0);
  assert.equal(goes.acqMs, NOW - 60_000);
  assert.notEqual(fireDetectionKey(untimed), fireDetectionKey(goes));

  const selectedCard = model.buildSelectedFireCard(untimed, NOW);
  const ambientCard = model.buildFireCard({ fire: untimed, position: {} }, NOW);
  const cellCard = model.buildCellCard(
    { cell: { count: 1, maxFrp: 8, newestAcqMs: 0 }, position: {} },
    NOW,
  );
  assert.doesNotMatch(selectedCard.details[0], /ago/);
  assert.doesNotMatch(ambientCard.details[0], /\d+[hdm]|<1h/);
  assert.doesNotMatch(cellCard.details[0], /new /);
  assert.equal(model.mapAnalystRecord(untimed).acqTime, null);
  assert.equal(model.mapAnalystRecord(goes).acqTime, raw.acqMs);
  assert.match(model.buildSelectedFireCard(goes, NOW).details[0], /ago/);
  assert.match(
    model.buildSelectedFireCard(goes, NOW).details.join(' '),
    /thermal anomaly, not a confirmed wildfire/,
  );

  const layerState = {
    _enabled: true,
    _selectedFire: untimed,
    _fires: [untimed, goes],
    _firesByFrp: [untimed, goes],
    _contextIds: new Set(),
    _sources: [
      { source: 'NASA FIRMS', ok: false, count: 1 },
      { source: 'CONAE GOES', ok: true, count: 1 },
    ],
    _count: 2,
    _cellCount: 0,
    _lastUpdate: NOW,
    _loading: false,
    _stale: false,
    _keyRequired: false,
    _error: null,
    _allFiresPayload: {
      sources: [
        { source: 'NASA FIRMS', ok: false },
        { source: 'CONAE GOES', ok: true },
      ],
    },
  };
  const config = {
    id: 'local-firms',
    name: 'Active Fires',
    source: 'NASA FIRMS',
  };
  const queries = createQueries({
    layerState,
    services: {},
    components: { model },
    config,
  }).methods;
  assert.equal(queries.getSelectedInfo().observedAt, null);
  assert.equal(queries.getSelectedInfo().source, 'VIIRS');
  assert.deepEqual(
    queries.getAnalystRecords(10).map((item) => item.acqTime),
    [null, raw.acqMs],
  );
  assert.equal(queries.getStats().count, 2);
  assert.equal(queries.getStats().keyRequired, false);
  assert.equal(queries.getStats().error, null);
  assert.equal(queries.getStats().partial, true);
  assert.match(queries.getStats().loadingLabel, /PARTIAL.*NASA FIRMS/);

  let context;
  createSelection({
    layerState,
    services: {
      picking: {},
      focus: {},
      context: {
        registerEntityContext(_entity, record) {
          context = record;
        },
      },
    },
    components: { model },
    config,
  }).registerFireContext(untimed);
  assert.equal(context.properties.age, 'unknown');
  assert.equal(context.source, 'NASA FIRMS');
  assert.equal(context.label.startsWith('Fire'), true);
});

for (const locale of ['es', 'ru', 'zh-CN']) {
  test(`${locale}: CONAE labels and unknown measurements follow the selected language`, async () => {
    await setLocale(locale);
    try {
      const card = model.buildSelectedFireCard({ ...fire, frp: null }, NOW);
      assert.ok(!card.title.includes('THERMAL DETECTION'));
      assert.ok(!card.title.includes('FRP n/a'));
      assert.ok(!card.details.join(' ').includes('confidence not published'));
      assert.ok(
        !translateFeedError('PARTIAL · NASA FIRMS unavailable').includes(
          'unavailable',
        ),
      );
      for (const count of [0, 1, 2, 5, 21, 1000]) {
        const cell = model.buildCellCard(
          { cell: { count, maxFrp: null, hasConae: true }, position: {} },
          NOW,
        );
        assert.ok(!cell.title.includes('DETECTION'));
        assert.ok(cell.title.includes(formatNumber(count)));
        if (locale === 'zh-CN')
          assert.equal(cell.title, `${formatNumber(count)} 次探测`);
      }
      const measured = model.buildSelectedFireCard({ ...fire, frp: 4.9 }, NOW);
      assert.ok(
        measured.title.includes(t('{value} MW', { value: formatNumber(4.9) })),
      );
      assert.ok(
        card.details.includes(
          t('CONAE GOES · thermal anomaly, not a confirmed wildfire'),
        ),
      );
      assert.doesNotMatch(
        [card.title, ...card.details].join(' '),
        /\{[A-Za-z0-9_]+\}/,
      );
      assert.equal(model.mapAnalystRecord(fire).source, 'CONAE GOES');
    } finally {
      setLocale('en');
    }
  });
}

test('unpublished FRP has a neutral color, distinct from measured zero in sprites, cells and cards', () => {
  const [unknown, zero] = adaptFirmsRecords([
    { ...raw, frp: null },
    { ...raw, frp: 0 },
  ]);
  assert.equal(model.detectionColorStop(unknown).name, 'unknown');
  assert.deepEqual(
    model.detectionColorStop(unknown).color.map((c) => Math.round(c * 255)),
    [148, 163, 184, 255],
  );
  assert.notEqual(model.detectionColorStop(zero).name, 'unknown');
  const card = model.buildSelectedFireCard(unknown, NOW);
  assert.equal(card.accent, '148, 163, 184');
  assert.match(card.title, /FRP n\/a/);
  assert.equal(model.cellCardAccent({ maxFrp: null }), card.accent);
});

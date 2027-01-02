import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from './index.js';
import { hudQuantity, LOCALIZED_LOCALITY } from '../hudLocalityFormat.js';
import { formatCockpitDistance } from '../ui/cockpitPresentation.js';
import { cctvSourceStatusLabel } from '../ui/cctvFrames.js';
import { READOUT_WORDS } from '../layers/recentImagery/display.js';
import { createModel } from '../layers/firms/model.js';
import { createQueries } from '../layers/firms/queries.js';
import { renderRadioState } from '../ui/radioPresentation.js';
import { translateFeedError } from '../ui/statusText.js';
import { updatedAgoText } from '../ui/dataAge.js';
import { staleAgeMs } from '../ui/layerRowState.js';
import { stepLabel } from '../ui/omnibarRows.js';

test('Chinese layer plan steps name the target state', () => {
  try {
    setLocale('zh-CN');
    const layer = { shown: 'CCTV' };
    assert.equal(
      stepLabel({ kind: 'layer', enabled: false, layer }),
      'CCTV：关',
    );
    assert.equal(
      stepLabel({ kind: 'layer', enabled: true, layer }),
      'CCTV：开',
    );
  } finally {
    setLocale('en');
  }
});

test('Chinese HUD and cockpit units keep their case without spacing coordinates', () => {
  try {
    setLocale('zh-CN');
    assert.equal(hudQuantity(0, 'km'), '0 km');
    assert.equal(hudQuantity(2069, 'km', 1), '2069.0 km');
    assert.equal(formatCockpitDistance(14000), '14\u00a0km');
    assert.equal(
      LOCALIZED_LOCALITY.sector({ latDeg: 21.33, lonDeg: -77.5 }),
      '扇区 21.33N 77.50W',
    );
    setLocale('ja');
    assert.equal(hudQuantity(13, 'km'), '13 km');
    assert.equal(hudQuantity(1.5, 'km', 1), '1.5 km');
    setLocale('en');
    assert.equal(hudQuantity(0, 'km'), '0KM');
    assert.equal(hudQuantity(2069, 'km', 1), '2069.0KM');
    assert.equal(formatCockpitDistance(14000), '14\u00a0KM');
  } finally {
    setLocale('en');
  }
});

test('FIRMS keyless error is English data, shown in the UI language by the Layers panel', () => {
  const layerState = { _keyRequired: true };
  const components = {
    model: createModel({ services: { anchors: {} } }),
  };
  const { methods } = createQueries({ layerState, components, config: {} });
  try {
    setLocale('zh-CN');
    const { error, loadingLabel } = methods.getStats();
    // `error` is what voice, the analyst and the HUD summary read.
    assert.equal(error, 'KEY REQUIRED');
    assert.equal(loadingLabel, t('KEY REQUIRED'));
    assert.equal(translateFeedError(error), '需要密钥');
  } finally {
    setLocale('en');
  }
});

test('FIRMS cached data says its age in the words every surface uses, in Chinese and English', () => {
  const now = Date.UTC(2026, 5, 1, 12);
  const realNow = Date.now;
  Date.now = () => now;
  const layerState = { _stale: true };
  const components = {
    model: createModel({ services: { anchors: {} } }),
  };
  const { methods } = createQueries({ layerState, components, config: {} });
  try {
    for (const [hours, zh, en] of [
      [0.5, '30 分钟前', '30 min ago'],
      [2, '2 小时前', '2 h ago'],
      [72, '3 天前', '3 d ago'],
    ]) {
      layerState._lastUpdate = now - hours * 3600000;
      // The row says the age by the shared rule; the label leaves it to it.
      const shown = () => updatedAgoText(staleAgeMs(methods.getStats(), now));
      setLocale('zh-CN');
      assert.equal(shown(), t('Updated {age}', { age: zh }));
      assert.equal(methods.getStats().loadingLabel, '');
      // Cached data is not an error: the row shows its age.
      assert.equal(methods.getStats().error, null);
      setLocale('en');
      assert.equal(shown(), `Updated ${en}`);
    }
  } finally {
    Date.now = realNow;
    setLocale('en');
  }
});

test('Recent Imagery spaces numeric Chinese ages and retains natural relative dates', () => {
  try {
    setLocale('zh-CN');
    assert.equal(READOUT_WORDS.daysAgo(9), '9 天前');
    assert.equal(READOUT_WORDS.daysAgo(0), '今天');
    assert.equal(READOUT_WORDS.daysAgo(1), '昨天');
    setLocale('en');
    assert.equal(READOUT_WORDS.daysAgo(9), '9 days ago');
    assert.equal(READOUT_WORDS.daysAgo(0), 'today');
  } finally {
    setLocale('en');
  }
});

test('CCTV translates the healthy status and preserves unknown provider codes', () => {
  try {
    for (const [locale, expected] of [
      ['zh-CN', '正常'],
      ['ru', 'НОРМА'],
      ['es', 'OK'],
      ['en', 'OK'],
    ]) {
      setLocale(locale);
      assert.equal(cctvSourceStatusLabel('ok'), expected);
      assert.equal(cctvSourceStatusLabel('CUSTOM'), 'CUSTOM');
    }
  } finally {
    setLocale('en');
  }
});

test('the Cockpit Radio toggle publishes a localized accessible name and no status while idle', () => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  try {
    for (const [locale, label] of [['zh-CN', '启用电台'], ['en', 'Enable Radio']]) {
      setLocale(locale);
      let shown = null;
      const host = {
        _radioPanel: {},
        store: { publish: (view) => (shown = view), publishTuner() {} },
        actions: { getLifecycle: () => null, scheduleLayout() {} },
      };
      renderRadioState.call(host, {
        enabled: false,
        categories: [],
        filter: 'all',
        filteredCount: 0,
        audioState: 'stopped',
        volume: 1,
      });
      // The toggle itself reads ON or OFF (UiToggle); a status chip shows
      // only while the layer is switching or uncertain.
      assert.equal(shown.cockpit.enable.status, null);
      assert.equal(shown.cockpit.enable.active, false);
      assert.equal(shown.cockpit.enable.label, label);
    }
  } finally {
    globalThis.document = originalDocument;
    setLocale('en');
  }
});

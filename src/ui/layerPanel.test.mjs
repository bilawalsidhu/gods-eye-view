import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import { presentStreetLevel } from './streetLevelPresentation.js';
import { streetLevelRowControls } from './streetLevelRowControls.js';
import { providerSnapshot } from '../testSupport/streetLevelFakes.mjs';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { installFakeResizeObserver } from '../testSupport/fakeResizeObserver.mjs';

test('partial feed controls distinguish incomplete records from stale data and outages', async () => {
  const { LayerPanel, layerFeedState, presentLayerToggle } =
    await import('./layerPanel.js');
  const layer = {
    id: 'ais-live-vessels',
    name: 'Live Vessels',
    source: 'AISStream',
    enabled: true,
    stats: {
      partial: true,
      stale: false,
      count: 2,
      acceptedRowCount: 2,
      rawRowCount: 3,
      lastUpdate: Date.now(),
    },
  };
  const panel = LayerPanel.prototype;
  let toggle = presentLayerToggle(layer);
  assert.equal(toggle.text, 'PARTIAL');
  assert.equal(toggle.feedState, 'partial');
  assert.equal(toggle.classes['feed-partial'], true);
  assert.equal(toggle.classes['feed-stale'], false);
  assert.match(toggle.ariaLabel, /PARTIAL/);
  assert.match(
    panel._buildMetaText(layer),
    /^PARTIAL · AISStream · 2 of 3 records accepted · /,
  );
  assert.match(
    panel._buildMetaText({
      ...layer,
      stats: { ...layer.stats, rawRowCount: 2 },
    }),
    /incomplete snapshot/,
  );
  assert.equal(layerFeedState({ ...layer.stats, stale: true }), 'stale');
  assert.equal(
    layerFeedState({ ...layer.stats, error: 'Connection lost' }),
    'degraded',
  );
  assert.equal(
    layerFeedState({ ...layer.stats, status: 'unavailable' }),
    'unavailable',
  );
  assert.equal(layerFeedState({ ...layer.stats, loading: true }), 'loading');
  layer.stats = { ...layer.stats, partial: false };
  toggle = presentLayerToggle(layer);
  assert.equal(toggle.text, 'ON');
  assert.equal(toggle.classes['feed-partial'], false);
  layer.enabled = false;
  assert.equal(presentLayerToggle(layer).text, 'OFF');
});

test('a row at a past time ages its data from that time', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const at = Date.now() - 365 * 86_400_000;
  const layer = {
    id: 'weather-radar',
    enabled: true,
    lifecycleState: 'enabled',
    stats: {
      count: 1,
      source: 'NOAA MRMS',
      sourceVerbatim: true,
      lastUpdate: at - 10 * 60_000,
      atMs: at,
    },
  };
  assert.equal(
    LayerPanel.prototype._buildMetaText(layer),
    'NOAA MRMS · 10m ago',
  );
});

test('a stale row dates cached data by its oldest tile, not the last load', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const panel = LayerPanel.prototype;
  const layer = {
    id: 'traffic',
    name: 'Street Traffic',
    source: 'TomTom',
    enabled: true,
    stats: {
      mode: 'live',
      stale: true,
      count: 4,
      lastUpdate: Date.now() - 20_000,
      oldestTileAt: Date.now() - 3 * 3600_000,
    },
  };
  assert.match(panel._buildMetaText(layer), /^TomTom · Updated 3 h ago$/);
  delete layer.stats.oldestTileAt;
  assert.match(panel._buildMetaText(layer), /^TomTom · Updated 2\d s ago$/);
});

test('readout rows contain only toggles and metadata; ordinary rows retain controls', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const find = (id) => container.querySelector(`[data-layer-id="${id}"]`);
  const ids = [
    'wind',
    'weather-radar',
    'weather-satellite',
    'weather-lightning',
    'weather-cyclones',
    'other',
  ];
  const layers = ids.map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'Source',
    enabled: true,
    showInTogglePanel: true,
    stats: {},
  }));
  const calls = [];
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setEnabled: (...args) => calls.push(args),
    setLayerParams: (...args) => calls.push(args),
    hasRowControls: () => true,
    getRowControls: (id) => ({
      readout: id !== 'other',
      summary: { status: 'Loading' },
      info: 'Detailed time',
      chips: [{ id: 'config', label: 'Soft', params: { opacity: 'light' } }],
      legend: [{ label: 'Rain', color: '#abcdef' }],
      list: {
        items: [{ id: 'storm', text: 'Storm', params: { focus: true } }],
      },
    }),
  });
  try {
    panel.mount(container);
    for (const id of ids.slice(0, -1)) {
      const row = find(id);
      assert.equal(row.children.length, 2);
      assert.ok(row.querySelector('.data-name'));
      assert.ok(row.querySelector('.data-toggle-meta'));
      for (const cls of [
        'data-toggle-chip',
        'data-count',
        'data-toggle-controls',
        'data-toggle-controls-status',
        'data-row-list',
      ])
        assert.ok(!row.querySelector(`.${cls}`), cls);
      row.querySelector('.data-toggle-btn').click();
    }
    assert.deepEqual(
      calls.map(([id]) => id),
      ids.slice(0, -1),
    );
    const ordinary = find('other');
    assert.equal(
      ordinary.querySelector('.data-toggle-controls-info').textContent,
      'Detailed time',
    );
    assert.ok(ordinary.querySelector('.data-toggle-legend-item'));
    ordinary.querySelector('.data-toggle-chip').click();
    assert.deepEqual(calls.at(-1), [
      'other',
      { opacity: 'light' },
      { origin: 'user' },
    ]);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('a hidden row leaves the panel and comes back', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const shown = (id) =>
    Boolean(container.querySelector(`[data-layer-id="${id}"]`));
  const layers = ['recent-imagery', 'other'].map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'Source',
    enabled: false,
    showInTogglePanel: true,
    stats: {},
  }));
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => false,
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => false,
    getRowControls: () => null,
  });
  try {
    panel.mount(container);
    assert.equal(shown('recent-imagery'), true);
    panel.setRowHidden('recent-imagery', true);
    assert.equal(shown('recent-imagery'), false);
    assert.equal(shown('other'), true);
    panel.setRowHidden('recent-imagery', false);
    assert.equal(shown('recent-imagery'), true);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('the age clock re-words only rows that show an age', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const layers = [
    {
      id: 'traffic',
      stats: { stale: true, count: 4, lastUpdate: Date.now() - 3 * 60_000 },
    },
    { id: 'other', stats: { count: 4, lastUpdate: Date.now() } },
  ].map((layer) => ({
    ...layer,
    name: layer.id,
    icon: '*',
    source: 'Source',
    enabled: true,
    showInTogglePanel: true,
  }));
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => false,
    getRowControls: () => null,
  });
  try {
    panel.mount(container);
    assert.deepEqual([...panel._agedRows], ['traffic']);
    // The row stops showing an age once its feed is live again.
    layers[0].stats = { count: 4, lastUpdate: Date.now() };
    panel._paint({ only: new Set(['traffic']) });
    assert.deepEqual([...panel._agedRows], []);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('playing the world clock re-words a row whose age counts to it, only when its count changes', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const T = Date.UTC(2026, 5, 1, 12);
  let worldTime = T;
  const listeners = new Set();
  const clock = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    timeFor: () => () => worldTime,
  };
  const tick = (ms) => {
    worldTime += ms;
    layers[0].stats = { ...layers[0].stats, atMs: worldTime };
    for (const listener of [...listeners]) listener();
  };
  const layers = [
    {
      id: 'traffic',
      name: 'traffic',
      icon: '*',
      source: 'Source',
      enabled: true,
      showInTogglePanel: true,
      stats: { stale: true, count: 4, lastUpdate: T - 3 * 60_000, atMs: T },
    },
  ];
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => false,
    getRowControls: () => null,
    worldClock: clock,
  });
  const chip = () => panel._rowViews.get('traffic').toggle.text;
  try {
    panel.mount(container);
    assert.equal(chip(), '3M AGO');
    assert.equal(listeners.size, 1);
    // Within the same minute: nothing is re-worded.
    tick(30_000);
    assert.equal(panel._hasPending(), false);
    // Two minutes of playback: the row reads its new age.
    tick(90_000);
    tick(30_000);
    panel.paintPending();
    assert.equal(chip(), '5M AGO');
    // Live again: the clock is no longer followed.
    layers[0].stats = { count: 4, lastUpdate: Date.now() };
    panel._paint();
    assert.equal(listeners.size, 0);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('a row shown again after the scene moved while it was filtered out reads its new age', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const T = Date.UTC(2026, 5, 1, 12);
  let worldTime = T;
  const listeners = new Set();
  const clock = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    timeFor: () => () => worldTime,
  };
  // Each layer's stats are told at the scene time, as a layer's getStats is.
  const layers = ['flights', 'wind'].map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'Source',
    enabled: true,
    showInTogglePanel: true,
    get stats() {
      return {
        stale: true,
        count: 4,
        lastUpdate: T - 3 * 60_000,
        atMs: worldTime,
      };
    },
  }));
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => false,
    getRowControls: () => null,
    worldClock: clock,
  });
  const chip = () => panel._rowViews.get('flights').toggle.text;
  try {
    panel.mount(container);
    assert.equal(chip(), '3M AGO');
    // Filter to Wind, move the scene two minutes with playback paused (no
    // clock notification), then clear the filter.
    panel.finder.pick(['wind']);
    panel._onFinderInputs();
    worldTime += 2 * 60_000;
    panel.finder.clearAll();
    panel._onFinderInputs();
    await Promise.resolve();
    panel.paintPending();
    assert.equal(chip(), '5M AGO');
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('only shown rows keep their age current: not one the finder leaves out, nor one that is off', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const stale = { stale: true, count: 4, lastUpdate: Date.now() - 3 * 60_000 };
  const layers = ['traffic', 'wind', 'off'].map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'Source',
    enabled: id !== 'off',
    showInTogglePanel: true,
    stats: stale,
  }));
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: (id) => id !== 'off',
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => false,
    getRowControls: () => null,
  });
  try {
    panel.mount(container);
    assert.deepEqual([...panel._agedRows].sort(), ['traffic', 'wind']);
    // The finder picks Traffic alone: Wind is left out.
    panel.finder.pick(['traffic']);
    panel._onFinderInputs();
    assert.deepEqual([...panel._agedRows], ['traffic']);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('Street Level row keeps keyboard focus and announces errors separately from coverage', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const host = document.body.appendChild(document.createElement('div'));
  const layer = {
    id: 'street-level',
    name: 'Street Level',
    enabled: true,
    showInTogglePanel: true,
    stats: {},
  };
  const state = {
    enabled: true,
    providers: [providerSnapshot()],
    coverage: { count: 0 },
    sequence: { selectedId: 'sequence', images: 12 },
    street: {},
    filter: { pano: 'pano', sinceDays: 0 },
  };
  const writes = [];
  const panel = new LayerPanel({
    getLayers: () => [layer],
    isEnabled: () => layer.enabled,
    hasRowControls: () => true,
    getRowControls: () =>
      streetLevelRowControls(presentStreetLevel(state), {
        toggleProvider() {
          layer.enabled = false;
          panel._refreshTogglePanel();
        },
        openNearest: null,
      }),
    setLayerParams: (_id, params) => {
      writes.push(params);
      Object.assign(state.filter, params);
      panel._refreshTogglePanel();
    },
  });
  const row = () => host.querySelector('[data-layer-id="street-level"]');
  const find = (selector) => row().querySelector(selector);
  const selectEnd = (key, from) => {
    const option = find(`[data-chip-id="sl-pano-${from}"]`);
    option.focus();
    option.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  };

  try {
    panel.mount(host);
    selectEnd('Home', 'pano');
    selectEnd('End', 'all');
    assert.deepEqual(writes.splice(0), [{ pano: 'all' }, { pano: 'flat' }]);
    assert.equal(document.activeElement, find('[data-chip-id="sl-pano-flat"]'));

    const slider = find('.data-toggle-slider-input');
    slider.focus();
    for (const value of ['1', '3', '5']) {
      slider.value = value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await nextTick();
    assert.equal(slider.getAttribute('aria-valuetext'), 'LAST YEAR');
    assert.deepEqual(writes, []);
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    assert.deepEqual(writes, [{ sinceDays: 365 }]);

    const readout = find('.data-toggle-slider-value');
    const lastYear = readout.textContent;
    assert.match(lastYear, /^LAST YEAR · SINCE /);
    state.filter.sinceDays = 30;
    panel._refreshTogglePanel();
    assert.equal(slider.value, '5');
    assert.equal(readout.textContent, lastYear);
    assert.equal(slider.getAttribute('aria-valuetext'), lastYear);
    slider.blur();
    await nextTick();
    assert.equal(slider.value, '8');
    assert.match(readout.textContent, /^LAST MONTH · SINCE /);

    const alert = find('[role="status"]');
    assert.equal(alert.textContent, '');
    state.street.error = 'No imagery here';
    panel._refreshTogglePanel();
    assert.equal(
      find('[role="status"]'),
      alert,
      'the live region was already mounted',
    );
    assert.equal(alert.textContent, 'No imagery here');
    assert.match(
      find('.data-toggle-controls-info').textContent,
      /12 images in this sequence/,
    );

    const chip = find('[data-chip-id="sl-provider-mapillary"]');
    slider.focus();
    state.keyRequired = state.keyRejected = true;
    panel._refreshTogglePanel();
    assert.equal(find('.data-toggle-slider-input'), null);
    assert.equal(document.activeElement === find('.data-toggle-btn'), true);

    chip.focus();
    chip.click();
    assert.equal(document.activeElement, find('.data-toggle-btn'));
    assert.equal(find('[data-chip-id="sl-provider-mapillary"]'), null);
  } finally {
    panel.destroy();
    host.remove();
  }
});

test('the Recent Imagery readout mounts in its rail body and is rebuilt or released with the panel', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const body = document.body.appendChild(document.createElement('div'));
  body.id = 'recent-imagery-panel-body';
  const mounted = [];
  const factory = (container) => {
    const readout = {
      container,
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    };
    mounted.push(readout);
    return readout;
  };
  const panel = new LayerPanel({
    getLayers: () => [],
    isEnabled: () => false,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    getRowControls: () => null,
  });
  try {
    panel.attachRecentImagery(factory);
    assert.equal(mounted.length, 0, 'no body before the panel mounts');
    panel.mount(container);
    assert.equal(mounted.length, 1);
    assert.ok(mounted[0].container === body);
    panel.mount(container);
    assert.equal(mounted[0].destroyed, true, 'a remount rebuilds it');
    assert.equal(mounted.length, 2);
    panel.attachRecentImagery(null);
    assert.equal(mounted[1].destroyed, true);
    panel.attachRecentImagery(factory);
    assert.equal(mounted.length, 3);
    panel.destroy();
    assert.equal(mounted[2].destroyed, true);
    panel.attachRecentImagery(factory);
    assert.equal(mounted.length, 3, 'a destroyed panel mounts nothing');
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

test('an omitted source is visibly unavailable and cannot be toggled on', async () => {
  const { presentLayerToggle } = await import('./layerPanel.js');
  const layer = {
    id: 'flights',
    name: 'Flights',
    enabled: false,
    stats: {
      sourceUnavailable: true,
      status: 'unavailable',
      error: 'Data source not configured: flights',
    },
  };
  const toggle = presentLayerToggle(layer);
  assert.equal(toggle.text, 'UNAVAILABLE');
  assert.equal(toggle.ariaDisabled, true);
  assert.match(toggle.title, /not configured/);
  assert.equal(
    presentLayerToggle({ ...layer, enabled: true }).ariaDisabled,
    false,
    'an active layer can always be switched off',
  );
});

test('row text keeps a hyphenated code whole and never starts a line with the separator', async () => {
  const { rowTextRuns } = await import('./layerRowText.js');
  const text = (runs) => runs.map((run) => run.text).join('');
  const kept = (runs) => runs.filter((run) => run.keep).map((run) => run.text);

  const name = rowTextRuns('Локальный ADS-B');
  assert.equal(text(name), 'Локальный ADS-B');
  assert.deepEqual(kept(name), ['ADS-B']);

  const meta = rowTextRuns('UNAVAILABLE · NASA FIRMS · KEY REQUIRED');
  assert.equal(text(meta), 'UNAVAILABLE · NASA FIRMS · KEY REQUIRED');
  assert.deepEqual(kept(meta), [' ·', ' ·']);
  assert.ok(
    meta.every((run) => !run.text.startsWith('·')),
    'the space before each dot is held to the piece it closes',
  );

  assert.equal(rowTextRuns('Satellites'), null, 'plain text needs no runs');

  const compound = rowTextRuns('Kartierte ALPR-Kameras · ADS-B-Flüge');
  assert.equal(text(compound), 'Kartierte ALPR-Kameras · ADS-B-Flüge');
  assert.deepEqual(
    kept(compound),
    [' ·', 'ADS-B'],
    'a compound may break at its hyphen; the code inside it stays whole',
  );

  const long = rowTextRuns('see https-proxy-endpoint-config-x');
  assert.deepEqual(
    kept(long || []),
    [],
    'a long hyphenated run may still wrap',
  );
});

test('the unavailable chip may abbreviate, but its accessible name keeps the full state', async () => {
  const { presentLayerToggle } = await import('./layerPanel.js');
  const toggle = presentLayerToggle({
    id: 'local-firms',
    name: 'FIRMS Active Fires',
    enabled: false,
    stats: { sourceUnavailable: true, error: 'KEY REQUIRED' },
  });
  assert.equal(toggle.text, 'UNAVAILABLE');
  assert.equal(toggle.feedState, 'unavailable');
  assert.match(toggle.ariaLabel, /^Active Fires: UNAVAILABLE\./);
});

// Directions renders in the Tools panel's list; Data Layers keeps the rest.
async function utilitiesFixture({
  withUtilities = true,
  prepare = (list) => document.body.append(list),
  prepareUtilities = (list) => document.body.append(list),
  ids = ['radio', 'directions', 'flights'],
} = {}) {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.createElement('div');
  prepare(container);
  container.id = 'data-toggles';
  const utilities = document.createElement('div');
  utilities.id = 'utilities-toggles';
  if (withUtilities) prepareUtilities(utilities);
  const layers = ids.map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'S',
    enabled: false,
    showInTogglePanel: true,
    stats: {},
  }));
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: (id) => layers.find((layer) => layer.id === id).enabled,
    setEnabled() {},
    setLayerParams() {},
    getRowControls: () => null,
    hasRowControls: () => false,
  });
  panel.mount(container);
  const headings = (root) =>
    [...root.querySelectorAll('.data-layer-group-heading')].map((node) =>
      node.textContent.trim(),
    );
  const rowIds = (root) =>
    [...root.querySelectorAll('[data-layer-id]')].map(
      (node) => node.dataset.layerId,
    );
  const restore = () => {
    panel.destroy();
    document.body.replaceChildren();
  };
  return { container, utilities, panel, layers, headings, rowIds, restore };
}

test('Recent Imagery renders under TOOLS ▸ Imagery; Cameras keep live cameras and street level', async () => {
  const imagery = document.createElement('div');
  imagery.id = 'tools-imagery-toggles';
  const { container, utilities, rowIds, headings, restore } =
    await utilitiesFixture({
      ids: ['cctv', 'recent-imagery', 'street-level', 'directions'],
      prepareUtilities: (list) => document.body.append(list, imagery),
    });
  try {
    assert.deepEqual(rowIds(imagery), ['recent-imagery']);
    assert.deepEqual(
      headings(imagery),
      [],
      'TOOLS gives the section its heading',
    );
    assert.deepEqual(rowIds(utilities), ['directions']);
    assert.deepEqual(rowIds(container), ['cctv', 'street-level']);
    assert.deepEqual(headings(container), ['Cameras']);
  } finally {
    restore();
  }
});

test('Directions renders in the Tools list without a heading, and Radio under Audio', async () => {
  const { container, utilities, panel, headings, rowIds, restore } =
    await utilitiesFixture();
  try {
    assert.deepEqual(rowIds(utilities), ['directions']);
    assert.deepEqual(headings(utilities), []);
    assert.deepEqual(rowIds(container), ['flights', 'radio']);
    assert.deepEqual(headings(container), ['Movement', 'Audio']);
    panel.mount(container);
    assert.deepEqual(
      rowIds(utilities),
      ['directions'],
      'a remount replaces it',
    );
    panel.destroy();
    assert.deepEqual(rowIds(utilities), [], 'destroy releases both lists');
  } finally {
    restore();
  }
});

test('a refresh updates the Directions row in the Tools list', async () => {
  const { utilities, panel, layers, restore } = await utilitiesFixture();
  try {
    const toggle = () =>
      utilities.querySelector('[data-layer-id="directions"] .data-toggle-btn');
    assert.ok(!toggle().classList.contains('active'));
    layers.find(({ id }) => id === 'directions').enabled = true;
    panel._refreshTogglePanel();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(toggle().classList.contains('active'));
  } finally {
    restore();
  }
});

test('the panel lists Transit and Rail between Street Traffic and Bike Share, and Wildlife between Events and Weather, once each', async () => {
  // Deliberately shuffled.
  const { container, headings, rowIds, restore } = await utilitiesFixture({
    ids: [
      'air-quality',
      'bikeshare',
      'news',
      'rail',
      'wildlife-sightings',
      'traffic',
      'transit',
      'earthquakes',
      'wind',
    ],
  });
  try {
    assert.deepEqual(rowIds(container), [
      'traffic',
      'transit',
      'rail',
      'bikeshare',
      'earthquakes',
      'news',
      'wildlife-sightings',
      'air-quality',
      'wind',
    ]);
    assert.deepEqual(headings(container), [
      'Movement',
      'Events',
      'Wildlife',
      'Weather',
    ]);
  } finally {
    restore();
  }
});

// Each list the panel renders, counted per container.
function countRenders(panel) {
  const renders = [];
  const render = panel._renderRows;
  panel._renderRows = function (container, ...rest) {
    renders.push(container);
    return render.call(this, container, ...rest);
  };
  return renders;
}

test('a refresh skips a row list that is not displayed and repaints it once, current, when it is', async () => {
  const sizes = installFakeResizeObserver();
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture();
  try {
    const renders = countRenders(panel);
    const active = (root, id) =>
      root
        .querySelector(`[data-layer-id="${id}"] .data-toggle-btn`)
        .classList.contains('active');
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    layers.find(({ id }) => id === 'directions').enabled = true;
    panel._refreshTogglePanel();
    assert.deepEqual(renders, [], 'no list is rendered while not displayed');
    assert.equal(active(container, 'flights'), false);

    sizes.report(container, 240, 600);
    assert.equal(renders.length, 1, 'one render when Data Layers opens');
    assertSameNode(renders[0], container);
    assert.equal(active(container, 'flights'), true, 'with the latest rows');
    assert.equal(active(utilities, 'directions'), false, 'still owed');

    sizes.report(utilities, 240, 40);
    assert.equal(renders.length, 2);
    assertSameNode(renders[1], utilities);
    assert.equal(active(utilities, 'directions'), true);

    // Shown again with nothing owed, or refreshed with the same rows: no render.
    sizes.report(container, 0, 0);
    sizes.report(container, 240, 600);
    panel._refreshTogglePanel();
    assert.equal(renders.length, 2, 'unchanged rows are not rendered again');
    layers.find(({ id }) => id === 'radio').enabled = true;
    panel._refreshTogglePanel();
    assert.equal(renders.length, 3, 'changed rows render');
    assertSameNode(renders[2], container);
    assert.equal(active(container, 'radio'), true);
  } finally {
    restore();
    sizes.restore();
  }
});

test('filtering a list a refresh skipped filters its latest rows', async () => {
  const sizes = installFakeResizeObserver();
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture();
  try {
    const shown = () =>
      [...container.querySelectorAll('[data-layer-id]')]
        .filter((row) => !row.classList.contains('is-filtered'))
        .map((row) => row.dataset.layerId);
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    panel.finder.select({ show: 'on' });
    assert.deepEqual(shown(), ['flights']);
    panel.finder.select({ show: 'all' });
    assert.deepEqual(shown(), ['flights', 'radio']);
  } finally {
    restore();
    sizes.restore();
  }
});

test('a row read right after its panel is presented open sees current rows', async () => {
  const sizes = installFakeResizeObserver();
  const { flushPanelContent } = await import('./rail/panelContent.js');
  // Data Layers' list inside its panel, as LayerPanelsView renders it.
  const panelEl = document.createElement('div');
  panelEl.id = 'data-panel';
  panelEl.dataset.panelId = 'data-panel';
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture({
      prepare: (list) => {
        panelEl.append(list);
        document.body.append(panelEl);
      },
    });
  try {
    const renders = countRenders(panel);
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    assert.deepEqual(renders, []);
    // What the panel chrome does as it opens Data Layers, before the
    // ResizeObserver reports it displayed.
    flushPanelContent(panelEl);
    assert.ok(
      container
        .querySelector('[data-layer-id="flights"] .data-toggle-btn')
        .classList.contains('active'),
    );
    const flushed = renders.length;
    assert.ok(flushed >= 1);
    flushPanelContent(panelEl);
    sizes.report(container, 240, 600);
    assert.equal(renders.length, flushed, 'nothing owed, nothing rendered');
    panel.destroy();
    flushPanelContent(panelEl);
    assert.equal(renders.length, flushed, 'destroy releases the flush');
  } finally {
    restore();
    sizes.restore();
  }
});

test('a mode that shows the panels again repaints owed rows before anything reads them', async () => {
  const sizes = installFakeResizeObserver();
  const { SceneControls } = await import('./sceneControls.js');
  const panelEl = document.createElement('div');
  panelEl.id = 'data-panel';
  panelEl.dataset.panelId = 'data-panel';
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture({
      prepare: (list) => {
        panelEl.append(list);
        document.body.append(panelEl);
      },
    });
  const active = (id) =>
    container
      .querySelector(`[data-layer-id="${id}"] .data-toggle-btn`)
      .classList.contains('active');
  try {
    // Scene playback hides the panels; a refresh meanwhile is owed.
    SceneControls.prototype.setPlaybackActive.call({ destroyed: false }, true);
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    assert.equal(active('flights'), false);
    // Leaving playback shows them again: the rows are current at once.
    SceneControls.prototype.setPlaybackActive.call({ destroyed: false }, false);
    assert.equal(active('flights'), true);
    // A refresh before the observer's next report paints rather than owes.
    layers.find(({ id }) => id === 'radio').enabled = true;
    panel._refreshTogglePanel();
    assert.equal(active('radio'), true);
  } finally {
    document.body.classList.remove('scene-playback-mode');
    restore();
    sizes.restore();
  }
});

test('a layout pass repaints owed rows only where a list is displayed', async () => {
  const sizes = installFakeResizeObserver();
  const { flushDisplayedPanelContent } = await import('./rail/panelContent.js');
  const panelEl = document.createElement('div');
  panelEl.id = 'data-panel';
  panelEl.dataset.panelId = 'data-panel';
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture({
      prepare: (list) => {
        panelEl.append(list);
        document.body.append(panelEl);
      },
    });
  try {
    const renders = countRenders(panel);
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    // Nothing has a layout box: the pass leaves the rows owed.
    container.getClientRects = () => [];
    utilities.getClientRects = () => [];
    flushDisplayedPanelContent();
    assert.deepEqual(renders, []);
    // A class showed Data Layers before the observer reported it.
    container.getClientRects = () => [{}];
    flushDisplayedPanelContent();
    assert.equal(renders.length, 1);
    assertSameNode(renders[0], container);
    assert.ok(
      container
        .querySelector('[data-layer-id="flights"] .data-toggle-btn')
        .classList.contains('active'),
    );
  } finally {
    restore();
    sizes.restore();
  }
});

/** Data Layers and Tools lists, each inside its own panel. */
function twoPanels() {
  const panelOf = (id) => {
    const panelEl = document.createElement('div');
    panelEl.id = id;
    panelEl.dataset.panelId = id;
    return panelEl;
  };
  const dataPanel = panelOf('data-panel');
  const utilitiesPanel = panelOf('utilities-panel');
  return {
    dataPanel,
    utilitiesPanel,
    prepare: (list) => {
      dataPanel.append(list);
      document.body.append(dataPanel);
    },
    prepareUtilities: (list) => {
      utilitiesPanel.append(list);
      document.body.append(utilitiesPanel);
    },
  };
}

test('opening one panel paints and marks displayed only the lists inside it', async () => {
  const sizes = installFakeResizeObserver();
  const { flushPanelContent } = await import('./rail/panelContent.js');
  const panels = twoPanels();
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture(panels);
  try {
    const renders = countRenders(panel);
    sizes.report(container, 0, 0);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    assert.deepEqual(renders, []);
    // The panel chrome opens Data Layers; Tools stays collapsed.
    flushPanelContent(panels.dataPanel);
    assert.equal(renders.length, 1);
    assertSameNode(renders[0], container);
    // Tools was not shown: later refreshes still skip it.
    layers.find(({ id }) => id === 'directions').enabled = true;
    panel._refreshTogglePanel();
    assert.ok(
      renders.every((element) => element === container),
      'the collapsed Tools list is never rendered',
    );
    // Opening Tools paints it then, current.
    flushPanelContent(panels.utilitiesPanel);
    assert.ok(renders.includes(utilities));
    assert.ok(
      utilities
        .querySelector('[data-layer-id="directions"] .data-toggle-btn')
        .classList.contains('active'),
    );
  } finally {
    restore();
    sizes.restore();
  }
});

test('a layout pass presents no rows when no displayed list is owed', async () => {
  const sizes = installFakeResizeObserver();
  const { flushDisplayedPanelContent } = await import('./rail/panelContent.js');
  const panels = twoPanels();
  const { container, utilities, panel, layers, restore } =
    await utilitiesFixture(panels);
  try {
    // Data Layers is open and current; Tools is collapsed and owed.
    sizes.report(container, 240, 600);
    sizes.report(utilities, 0, 0);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel._refreshTogglePanel();
    container.getClientRects = () => [{}];
    utilities.getClientRects = () => [];
    let presented = 0;
    const present = panel._presentRow;
    panel._presentRow = function (...args) {
      presented++;
      return present.apply(this, args);
    };
    flushDisplayedPanelContent();
    flushDisplayedPanelContent();
    assert.equal(presented, 0);
  } finally {
    restore();
    sizes.restore();
  }
});

test('a language change renders rows the equality check would otherwise skip', async () => {
  const { setLocale } = await import('../i18n/index.js');
  const { container, panel, restore } = await utilitiesFixture();
  try {
    const renders = countRenders(panel);
    panel._refreshTogglePanel();
    assert.deepEqual(renders, [], 'unchanged rows are skipped');
    const heading = () =>
      container.querySelector('.data-layer-group-heading').textContent.trim();
    assert.equal(heading(), 'Movement');
    await setLocale('fr');
    assert.ok(renders.length >= 1, 'the new language renders');
    assert.notEqual(heading(), 'Movement');
    const after = renders.length;
    panel._refreshTogglePanel();
    assert.equal(renders.length, after, 'and is then the rows shown');
  } finally {
    await setLocale('en');
    restore();
  }
});

test('while the page is hidden an invalidation waits, and paints once the page is shown', async () => {
  const sizes = installFakeResizeObserver();
  const { container, panel, layers, restore } = await utilitiesFixture();
  const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  let pageHidden = true;
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => pageHidden,
  });
  try {
    const renders = countRenders(panel);
    sizes.report(container, 240, 600);
    layers.find(({ id }) => id === 'flights').enabled = true;
    panel.invalidate('flights');
    panel.paintPending();
    assert.deepEqual(renders, []);
    pageHidden = false;
    // What the page's return calls (LayerPresentation.flushVisible).
    panel.paintPending();
    assert.equal(renders.length, 1);
    panel.paintPending();
    assert.equal(renders.length, 1, 'nothing left pending');
    assert.ok(
      container
        .querySelector('[data-layer-id="flights"] .data-toggle-btn')
        .classList.contains('active'),
    );
  } finally {
    if (hidden) Object.defineProperty(document, 'hidden', hidden);
    else delete document.hidden;
    restore();
    sizes.restore();
  }
});

test("destroy and remount disconnect the row lists' observers", async () => {
  const sizes = installFakeResizeObserver();
  const { container, utilities, panel, restore } = await utilitiesFixture();
  try {
    const first = [...sizes.watching(container), ...sizes.watching(utilities)];
    assert.equal(first.length, 2);
    panel.mount(container);
    assert.ok(first.every((observer) => observer.disconnected));
    const second = [...sizes.watching(container), ...sizes.watching(utilities)];
    assert.equal(second.length, 2);
    panel.destroy();
    assert.ok(second.every((observer) => observer.disconnected));
    assert.deepEqual(sizes.watching(container), []);
  } finally {
    restore();
    sizes.restore();
  }
});

test('without the Tools list, Directions stays in Data Layers under Tools', async () => {
  const { container, headings, rowIds, restore } = await utilitiesFixture({
    withUtilities: false,
  });
  try {
    assert.deepEqual(rowIds(container), ['flights', 'directions', 'radio']);
    assert.deepEqual(headings(container), ['Movement', 'Tools', 'Audio']);
  } finally {
    restore();
  }
});

test('a layer with no feed in view says why instead of "never"', async () => {
  const { LayerPanel, presentLayerCount, presentLayerToggle } =
    await import('./layerPanel.js');
  const { setLocale } = await import('../i18n/index.js');
  const panel = LayerPanel.prototype;
  const rows = [
    {
      id: 'transit',
      name: 'Transit',
      source: 'GTFS-RT',
      enabled: true,
      stats: {
        count: 0,
        lastUpdate: null,
        source: 'GTFS-RT',
        status: 'zoom-in',
        statusMessage: 'No feed here yet · 16 regions available',
      },
      meta: 'GTFS-RT · No feed here yet · 16 regions available',
    },
    {
      id: 'bikeshare',
      name: 'Bikeshare',
      source: 'GBFS',
      enabled: true,
      stats: {
        count: 0,
        lastUpdate: null,
        loading: false,
        status: 'zoom-in',
        statusMessage: 'Fly below 48 km to a covered city',
      },
      meta: 'GBFS · Fly below 48 km to a covered city',
    },
  ];
  for (const layer of rows) {
    // Guidance is normal operation: the layer is on and nothing has failed.
    assert.equal(presentLayerToggle(layer).text, 'ON');
    assert.equal(presentLayerCount(layer.stats).empty, true);
    assert.equal(panel._buildMetaText(layer), layer.meta);
  }

  setLocale('ru');
  try {
    for (const layer of rows) {
      const meta = panel._buildMetaText(layer);
      assert.doesNotMatch(meta, /never|Fly below|No feed|covered/, meta);
      assert.match(meta, /^(GTFS-RT|GBFS) · /, meta);
    }
  } finally {
    setLocale('en');
  }
});

test('a chip count is shortened like the row count', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const panel = Object.create(LayerPanel.prototype);
  panel._rowControlsFor = () => ({
    chips: [
      { id: 'a', label: 'A', active: true, swatch: '#fff', count: 10700 },
      { id: 'b', label: 'B', active: true, swatch: '#fff', count: 42 },
      { id: 'c', label: 'C', active: false },
    ],
  });
  const { chips, hidden } = panel._presentControls(
    {},
    { id: 'x', enabled: true },
  );
  assert.equal(hidden, false);
  assert.deepEqual(
    chips.map((chip) => chip.countText),
    ['10.7K', '42', undefined],
  );
  assert.equal(chips[0].swatch, '#fff', 'the rest of the chip passes through');
});

// ── The scheduler: one paint per frame, nothing while hidden ───────────────

/** A panel over plain layer descriptors, with a clock the test moves. */
async function schedulerFixture({ layers: specs }) {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  container.id = 'data-toggles';
  const recentBody = document.body.appendChild(document.createElement('div'));
  recentBody.id = 'recent-imagery-panel-body';
  const listeners = new Set();
  const weatherClock = {
    getState: () => ({ mode: 'latest', timeline: [], products: [] }),
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
  const layers = specs.map((spec) => ({
    icon: '*',
    source: 'S',
    enabled: true,
    showInTogglePanel: true,
    stats: {},
    name: spec.id,
    ...spec,
  }));
  const reads = new Map();
  const panel = new LayerPanel({
    weatherClock,
    getLayers: () => layers,
    isEnabled: (id) =>
      layers.find((layer) => layer.id === id)?.enabled === true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => true,
    getRowControls: (id) => {
      reads.set(id, (reads.get(id) ?? 0) + 1);
      return layers.find((layer) => layer.id === id).controls?.() ?? null;
    },
  });
  const readout = { updates: 0, update() {}, destroy() {} };
  readout.update = () => readout.updates++;
  panel.attachRecentImagery(() => readout);
  panel.mount(container);
  const frame = () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    );
  await frame();
  reads.clear();
  return {
    container,
    panel,
    layers,
    reads,
    readout,
    frame,
    tick: () => {
      for (const callback of [...listeners]) callback();
    },
    restore() {
      panel.destroy();
      document.body.replaceChildren();
    },
  };
}

test('invalidations before a frame share it, and an unchanged row is not rendered again', async () => {
  let label = 'One';
  const f = await schedulerFixture({
    layers: [{ id: 'flights', controls: () => ({ info: label }) }],
  });
  try {
    const renders = countRenders(f.panel);
    for (let i = 0; i < 100; i++) f.panel.invalidate('flights');
    assert.deepEqual(renders, [], 'invalidate never paints');
    await f.frame();
    assert.equal(f.reads.get('flights'), 1, 'one frame reads the row once');
    assert.deepEqual(renders, [], 'the row it read is the one shown');
    label = 'Two';
    f.panel.invalidate('flights');
    f.panel.invalidate('flights');
    await f.frame();
    assert.equal(renders.length, 1);
    assert.equal(
      f.container.querySelector('.data-toggle-controls-info').textContent,
      'Two',
    );
    await f.frame();
    assert.equal(renders.length, 1, 'nothing is left pending');
  } finally {
    f.restore();
  }
});

test('a hidden list stays owed across invalidations and paints exactly once when shown', async () => {
  const sizes = installFakeResizeObserver();
  let label = 'One';
  const f = await schedulerFixture({
    layers: [{ id: 'flights', controls: () => ({ info: label }) }],
  });
  try {
    const renders = countRenders(f.panel);
    sizes.report(f.container, 0, 0);
    for (const next of ['Two', 'Three', 'Four']) {
      label = next;
      f.panel.invalidate('flights');
      await f.frame();
    }
    assert.deepEqual(renders, [], 'nothing paints while hidden');
    sizes.report(f.container, 240, 600);
    await f.frame();
    await f.frame();
    assert.equal(renders.length, 1, 'one catch-up paint');
    assert.equal(
      f.container.querySelector('.data-toggle-controls-info').textContent,
      'Four',
      'the catch-up shows the latest row',
    );
  } finally {
    f.restore();
    sizes.restore();
  }
});

test('a layer that follows the time is read again when it moves; others are not', async () => {
  let minute = 0;
  const f = await schedulerFixture({
    layers: [
      {
        id: 'wind',
        followsTime: true,
        controls: () => ({ info: `minute ${minute}` }),
      },
      { id: 'flights', controls: () => ({ info: 'static' }) },
    ],
  });
  try {
    const renders = countRenders(f.panel);
    for (let step = 1; step <= 3; step++) {
      minute = step;
      f.tick();
      f.tick();
      await f.frame();
      assert.equal(renders.length, step, `step ${step} paints once`);
    }
    assert.equal(f.reads.get('wind'), 3, 'the follower is read once a step');
    assert.equal(f.reads.get('flights') ?? 0, 0, 'the other row is not read');
    f.layers[0].enabled = false;
    f.panel.invalidate();
    await f.frame();
    const after = renders.length;
    f.tick();
    await f.frame();
    assert.equal(renders.length, after, 'an off follower is not read again');
  } finally {
    f.restore();
  }
});

test('the Recent Imagery readout updates on its layer invalidation, once per frame', async () => {
  const f = await schedulerFixture({
    layers: [{ id: 'recent-imagery' }, { id: 'flights' }],
  });
  try {
    f.readout.updates = 0;
    for (let i = 0; i < 10; i++) f.panel.invalidate('recent-imagery');
    await f.frame();
    assert.equal(f.readout.updates, 1);
    f.panel.invalidate('flights');
    await f.frame();
    assert.equal(f.readout.updates, 1, 'another layer does not update it');
  } finally {
    f.restore();
  }
});

test('a rebuild between an invalidation and its frame keeps it: the readout still updates', async () => {
  const f = await schedulerFixture({
    layers: [{ id: 'recent-imagery' }, { id: 'flights' }],
  });
  try {
    f.readout.updates = 0;
    f.panel.invalidate('recent-imagery');
    // A Data Library add or remove rebuilds the rows before the frame.
    f.panel.rerender();
    await f.frame();
    await f.frame();
    assert.equal(f.readout.updates, 1, 'the invalidation was not dropped');
    f.panel.invalidate('recent-imagery');
    f.panel.destroy();
    await f.frame();
    assert.equal(f.readout.updates, 1, 'destroy drops what was pending');
  } finally {
    f.restore();
  }
});

test('AUTO chip appears only when owned and on, calls pinLayer on click, and repaints on ownership change', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  container.id = 'data-toggles';
  const autoIds = new Set(['flights', 'earthquakes']);
  const pinned = [];
  const layers = [
    {
      id: 'flights',
      name: 'Live Flights',
      icon: '✈',
      source: 'S',
      enabled: true,
      showInTogglePanel: true,
      stats: {},
    },
    {
      id: 'earthquakes',
      name: 'Earthquakes (24h)',
      icon: '●',
      source: 'S',
      enabled: false,
      showInTogglePanel: true,
      stats: {},
    },
  ];
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: (id) => layers.find((l) => l.id === id)?.enabled === true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    getRowControls: () => null,
    isAutoLayer: (id) => autoIds.has(id),
    pinLayer: (id) => {
      pinned.push(id);
      autoIds.delete(id);
      panel.invalidate(id);
    },
  });
  panel.mount(container);
  const frame = () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    );
  await frame();

  const flightsRow = container.querySelector('[data-layer-id="flights"]');
  const quakesRow = container.querySelector('[data-layer-id="earthquakes"]');
  const chip = flightsRow.querySelector('.data-auto-chip');
  assert.ok(chip, 'enabled auto layer shows AUTO chip');
  assert.equal(chip.textContent, 'AUTO');
  assert.equal(
    quakesRow.querySelector('.data-auto-chip'),
    null,
    'off layer hides AUTO chip',
  );

  chip.click();
  await frame();
  assert.deepEqual(pinned, ['flights']);
  assert.equal(
    flightsRow.querySelector('.data-auto-chip'),
    null,
    'chip disappears after pin invalidates row',
  );
  panel.destroy();
});

test('an AUTO vessel row keeps its cap hint visible while a refresh is pending', async (t) => {
  const { readFileSync } = await import('node:fs');
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const style = document.head.appendChild(document.createElement('style'));
  // Production import order (style.css); flatten lines for Happy DOM's parser.
  style.textContent = ['layers.css', 'radio.css', 'rtl.css']
    .map((name) => readFileSync(new URL(`./styles/${name}`, import.meta.url)))
    .join('\n')
    .replace(/\s+/g, ' ');
  t.after(() => style.remove());
  const container = document.body.appendChild(document.createElement('div'));
  container.id = 'data-toggles';
  const stats = {
    count: 12000,
    capped: true,
    totalCount: 18000,
    lastUpdate: Date.now(),
  };
  const layer = {
    id: 'ais-live-vessels',
    name: 'Live Vessels',
    icon: '⛴',
    source: 'S',
    enabled: true,
    showInTogglePanel: true,
    stats,
  };
  const panel = new LayerPanel({
    getLayers: () => [layer],
    isEnabled: () => true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    getRowControls: () => null,
    isAutoLayer: () => true,
    pinLayer() {},
  });
  t.after(() => panel.destroy());
  panel.mount(container);
  const frame = () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    );
  await frame();
  layer.stats = { ...stats, loading: true };
  panel.invalidate(layer.id);
  await frame();
  const row = container.querySelector('[data-layer-id="ais-live-vessels"]');
  assert.ok(row.querySelector('.data-auto-chip'));
  assert.ok(row.querySelector('.data-toggle-btn.feed-loading'));
  const count = row.querySelector('.data-count');
  assert.equal(count.textContent, '12K of 18K');
  assert.notEqual(getComputedStyle(count).display, 'none');
  assert.ok(count.classList.contains('data-count-cap'));
  // It takes its own line under the name, clear of the AUTO and LOADING chips.
  assert.equal(
    getComputedStyle(row.querySelector('.data-toggle-right')).display,
    'contents',
  );
  assert.equal(getComputedStyle(count).order, '1');
  // An ordinary AUTO count still gives way to the loading badge.
  layer.stats = { count: 12000, loading: true, lastUpdate: Date.now() };
  panel.invalidate(layer.id);
  await frame();
  const plain = row.querySelector('.data-count');
  assert.equal(plain.textContent, '12.0K');
  assert.equal(getComputedStyle(plain).display, 'none');
});

test('a manual vessel row puts its cap hint on its own line in English, including while refreshing', async (t) => {
  const { readFileSync } = await import('node:fs');
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const style = document.head.appendChild(document.createElement('style'));
  // Production import order (style.css); flatten lines for Happy DOM's parser.
  style.textContent = ['layers.css', 'radio.css', 'rtl.css']
    .map((name) => readFileSync(new URL(`./styles/${name}`, import.meta.url)))
    .join('\n')
    .replace(/\s+/g, ' ');
  t.after(() => style.remove());
  const container = document.body.appendChild(document.createElement('div'));
  container.id = 'data-toggles';
  const stats = {
    count: 12000,
    capped: true,
    totalCount: 18000,
    lastUpdate: Date.now(),
  };
  const layer = {
    id: 'ais-live-vessels',
    name: 'Live Vessels',
    icon: '⛴',
    source: 'S',
    enabled: true,
    showInTogglePanel: true,
    stats,
  };
  const panel = new LayerPanel({
    getLayers: () => [layer],
    isEnabled: () => true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    getRowControls: () => null,
    isAutoLayer: () => false,
    pinLayer() {},
  });
  t.after(() => panel.destroy());
  panel.mount(container);
  const frame = () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    );
  await frame();
  const row = container.querySelector('[data-layer-id="ais-live-vessels"]');
  assert.equal(row.querySelector('.data-auto-chip'), null);
  const count = row.querySelector('.data-count');
  assert.equal(count.textContent, '12K of 18K');
  assert.ok(count.classList.contains('data-count-cap'));
  assert.equal(
    getComputedStyle(row.querySelector('.data-toggle-right')).display,
    'contents',
  );
  assert.equal(getComputedStyle(count).order, '1');
  assert.notEqual(getComputedStyle(count).display, 'none');
  assert.equal(getComputedStyle(count).textAlign, 'start');
  assert.equal(
    getComputedStyle(row.querySelector('.data-toggle-btn')).flexShrink,
    '0',
  );

  layer.stats = { ...stats, loading: true };
  panel.invalidate(layer.id);
  await frame();
  assert.ok(row.querySelector('.data-toggle-btn.feed-loading'));
  const refreshing = row.querySelector('.data-count');
  assert.equal(refreshing.textContent, '12K of 18K');
  assert.notEqual(getComputedStyle(refreshing).display, 'none');
  assert.equal(
    getComputedStyle(row.querySelector('.data-toggle-right')).display,
    'contents',
  );
  assert.equal(getComputedStyle(refreshing).order, '1');
  assert.equal(
    getComputedStyle(row.querySelector('.data-toggle-btn')).flexShrink,
    '0',
  );

  layer.stats = { count: 12000, loading: false, lastUpdate: Date.now() };
  panel.invalidate(layer.id);
  await frame();
  const plain = row.querySelector('.data-count');
  assert.equal(plain.textContent, '12.0K');
  assert.equal(plain.classList.contains('data-count-cap'), false);

  // Fresh mount verifies :has(.data-count-cap) without Happy DOM's in-place class cache.
  panel.destroy();
  container.replaceChildren();
  const plainLayer = { ...layer };
  const plainPanel = new LayerPanel({
    getLayers: () => [plainLayer],
    isEnabled: () => true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    getRowControls: () => null,
    isAutoLayer: () => false,
    pinLayer() {},
  });
  t.after(() => plainPanel.destroy());
  plainPanel.mount(container);
  await frame();
  const plainRow = container.querySelector(
    '[data-layer-id="ais-live-vessels"]',
  );
  assert.equal(
    getComputedStyle(plainRow.querySelector('.data-toggle-right')).display,
    'flex',
  );
});

for (const locale of ['ar', 'he']) {
  test(`an AUTO vessel row aligns its cap hint under the name in ${locale} while refreshing`, async (t) => {
    const { readFileSync } = await import('node:fs');
    const { setLocale } = await import('../i18n/index.js');
    const { LayerPanel } = await import('./layerPanel.js');
    const prevLang = document.documentElement.lang;
    const prevDir = document.documentElement.dir;
    t.after(() => {
      setLocale('en');
      document.documentElement.lang = prevLang;
      document.documentElement.dir = prevDir;
    });
    setLocale(locale);
    document.documentElement.lang = locale;
    document.documentElement.dir = 'rtl';
    document.body.replaceChildren();
    const style = document.head.appendChild(document.createElement('style'));
    // Production import order (style.css); flatten lines for Happy DOM's parser.
    style.textContent = ['layers.css', 'radio.css', 'rtl.css']
      .map((name) => readFileSync(new URL(`./styles/${name}`, import.meta.url)))
      .join('\n')
      .replace(/\s+/g, ' ');
    t.after(() => style.remove());
    const container = document.body.appendChild(document.createElement('div'));
    container.id = 'data-toggles';
    const layer = {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      icon: '⛴',
      source: 'S',
      enabled: true,
      showInTogglePanel: true,
      stats: {
        count: 12000,
        capped: true,
        totalCount: 18000,
        loading: true,
        lastUpdate: Date.now(),
      },
    };
    const panel = new LayerPanel({
      getLayers: () => [layer],
      isEnabled: () => true,
      setEnabled() {},
      setLayerParams() {},
      hasRowControls: () => false,
      getRowControls: () => null,
      isAutoLayer: () => true,
      pinLayer() {},
    });
    t.after(() => panel.destroy());
    panel.mount(container);
    await new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    );
    const row = container.querySelector('[data-layer-id="ais-live-vessels"]');
    assert.ok(row.classList.contains('data-toggle-row--count-line'));
    assert.ok(row.querySelector('.data-auto-chip'));
    assert.ok(row.querySelector('.data-toggle-btn.feed-loading'));
    const count = row.querySelector('.data-count');
    assert.ok(count.classList.contains('data-count-cap'));
    const computed = getComputedStyle(count);
    assert.notEqual(computed.display, 'none');
    assert.equal(computed.textAlign, 'start');
    assert.equal(computed.paddingLeft, '0px');
    assert.equal(computed.paddingInlineStart, '26px');
  });
}

test('the official cyclone advisory is an external link in Data Layers', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  const id = 'weather-cyclones';
  const href = 'https://www.nhc.noaa.gov/text/MIATCMEP5.shtml';
  const panel = new LayerPanel({
    getLayers: () => [
      {
        id,
        name: 'Cyclones',
        enabled: true,
        showInTogglePanel: true,
        stats: {},
      },
    ],
    isEnabled: () => true,
    hasRowControls: () => true,
    getRowControls: () => ({
      readout: true,
      summary: {
        actions: [{ id: 'advisory', label: 'Official advisory ↗', href }],
      },
    }),
  });
  try {
    panel.mount(container);
    const link = container.querySelector('a[data-chip-id="advisory"]');
    assert.equal(link?.getAttribute('href'), href);
    assert.equal(link.getAttribute('target'), '_blank');
    assert.ok(link.relList.contains('noopener'));
  } finally {
    panel.destroy();
    container.remove();
  }
});

test('a JTWC storm row explains its warning; an NHC storm row does not', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  const id = 'weather-cyclones';
  const href = 'https://www.metoc.navy.mil/jtwc/products/wp2826web.txt';
  const note =
    'JTWC warning: the regional centre’s warning is official. JTWC winds are 1-minute averages.';
  let summary = {
    actions: [{ id: 'advisory', label: 'JTWC warning ↗', href }],
    lines: [
      { id: 'position', text: 'Position as of 06:00' },
      { id: 'note', text: note },
    ],
  };
  const panel = new LayerPanel({
    getLayers: () => [
      {
        id,
        name: 'Cyclones',
        enabled: true,
        showInTogglePanel: true,
        stats: {},
      },
    ],
    isEnabled: () => true,
    hasRowControls: () => true,
    getRowControls: () => ({ readout: true, summary }),
  });
  try {
    panel.mount(container);
    const row = container.querySelector(`[data-layer-id="${id}"]`);
    assert.equal(
      row.querySelector('.data-toggle-controls-info').textContent,
      note,
    );
    assert.ok(row.querySelector('a[data-chip-id="advisory"]'));
    summary = {
      actions: [{ id: 'advisory', label: 'Official advisory ↗', href }],
      lines: [{ id: 'position', text: 'Position as of 06:00' }],
    };
    panel._refreshTogglePanel();
    await nextTick();
    const info = row.querySelector('.data-toggle-controls-info');
    assert.ok(!info || info.hidden || info.textContent === '');
  } finally {
    panel.destroy();
    container.remove();
  }
});

test('weather product controls apply their options from Data Layers', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  const layers = ['wind', 'air-quality', 'weather-satellite'].map((id) => ({
    id,
    name: id,
    enabled: true,
    showInTogglePanel: true,
    stats: {},
  }));
  const controls = {
    wind: {
      summary: {
        actions: [
          { id: 'read-wind', label: 'Read wind', params: { inspect: true } },
        ],
        settings: [
          { chips: [{ id: 'ifs', label: 'ECMWF', params: { model: 'ifs' } }] },
          {
            chips: ['pressure', 'temperature'].map((overlay) => ({
              id: overlay,
              label: overlay,
              params: { overlay },
            })),
          },
        ],
      },
    },
    'air-quality': {
      summary: {
        toggles: [
          {
            id: 'stations',
            label: 'Stations',
            on: true,
            params: { stations: false },
          },
        ],
      },
      sublists: [
        { tiles: [{ id: 'pm25', label: 'PM2.5', params: { view: 'pm25' } }] },
      ],
    },
    'weather-satellite': {
      summary: {
        settings: [
          {
            range: {
              id: 'cloud-filter',
              min: 0,
              max: 100,
              value: 20,
              label: 'Filter',
              unit: '%',
              param: 'infrared',
              commitOnChange: true,
            },
          },
        ],
      },
    },
  };
  const applied = [];
  const windResult = {
    id: 'reading',
    label: 'WIND AT 10°N 20°E',
    lines: [
      { id: 'wind', text: '12 km/h from NW' },
      { id: 'meta', text: 'GFS · valid 12:00' },
      { id: 'scalar', text: 'Sea-level pressure · 1013 hPa' },
      { id: 'explanation', text: 'Forecast, not an observation' },
    ],
    clear: { params: { inspect: false } },
  };
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setLayerParams: (id, params) => {
      applied.push([id, params]);
      if (id === 'wind' && 'inspect' in params)
        controls.wind.summary.result = params.inspect ? windResult : null;
    },
    hasRowControls: () => true,
    getRowControls: (id) => ({ readout: true, ...controls[id] }),
  });
  try {
    panel.mount(container);
    const readWind = container.querySelector('[data-chip-id="read-wind"]');
    assert.equal(readWind.hasAttribute('aria-pressed'), false);
    readWind.click();
    panel.rerender();
    const reading = () =>
      container.querySelector('.data-toggle-controls-info:not([hidden])');
    // The model and valid time show inline; the explanation is the title.
    assert.equal(
      reading().textContent,
      'WIND AT 10°N 20°E · Sea-level pressure · 1013 hPa · 12 km/h from NW · GFS · valid 12:00',
    );
    assert.equal(
      reading().getAttribute('title'),
      'Forecast, not an observation',
    );
    container.querySelector('[data-chip-id="clear-result"]').click();
    panel.rerender();
    assert.equal(reading(), null);
    assert.equal(
      container.querySelector('[data-chip-id="clear-result"]'),
      null,
    );
    assert.ok(container.querySelector('[data-chip-id="read-wind"]'));
    for (const label of [
      'ECMWF',
      'pressure',
      'temperature',
      'PM2.5',
      'Stations',
    ]) {
      const chip = [...container.querySelectorAll('.data-toggle-chip')].find(
        (node) => node.textContent.trim() === label,
      );
      assert.ok(chip, label);
      chip.click();
    }
    const filter = container.querySelector(
      'input[data-slider-id="cloud-filter"]',
    );
    assert.ok(filter);
    filter.value = 45;
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    assert.deepEqual(applied, [
      ['wind', { inspect: true }],
      ['wind', { inspect: false }],
      ['wind', { model: 'ifs' }],
      ['wind', { overlay: 'pressure' }],
      ['wind', { overlay: 'temperature' }],
      ['air-quality', { view: 'pm25' }],
      ['air-quality', { stations: false }],
      ['weather-satellite', { infrared: 45 }],
    ]);
  } finally {
    panel.destroy();
    container.remove();
  }
});

test('a weather setting names its chips as a group', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  const panel = new LayerPanel({
    getLayers: () => [
      {
        id: 'weather-satellite',
        name: 'Weather Satellite',
        enabled: true,
        showInTogglePanel: true,
        stats: {},
      },
    ],
    isEnabled: () => true,
    setLayerParams: () => {},
    hasRowControls: () => true,
    getRowControls: () => ({
      readout: true,
      summary: {
        settings: [
          {
            label: 'Image',
            chips: [
              { id: 'full', label: 'Full' },
              { id: 'soft', label: 'Soft' },
            ],
          },
          { label: 'Opacity', chips: [{ id: 'o50', label: '50%' }] },
        ],
      },
    }),
  });
  try {
    panel.mount(container);
    const row = container.querySelector('[data-layer-id="weather-satellite"]');
    const groups = row.querySelectorAll('[role="group"]');
    assert.equal(groups.length, 2);
    const label = (group) =>
      document.getElementById(group.getAttribute('aria-labelledby'))
        ?.textContent;
    assert.equal(label(groups[0]), 'Image');
    assert.ok(groups[0].querySelector('[data-chip-id="full"]'));
    assert.ok(groups[0].querySelector('[data-chip-id="soft"]'));
    assert.equal(label(groups[1]), 'Opacity');
  } finally {
    panel.destroy();
    container.remove();
  }
});

test('a capped row compares only against its own total when enabled', async () => {
  const { presentLayerCount } = await import('./layerPanel.js');
  const capped = { count: 12000, capped: true, totalCountWorldwide: true };
  // Without its own total, a cut row keeps its plain count.
  assert.equal(presentLayerCount(capped).text, '12.0K');
  assert.equal(presentLayerCount(capped).cap, false);
  const stats = { ...capped, totalCount: 215047 };
  assert.equal(presentLayerCount(stats).text, '12K of 215K');
  assert.equal(presentLayerCount(stats).cap, true);
  assert.equal(
    presentLayerCount({ ...stats, atMs: 0, appliedAtMs: 0 }).text,
    '12K of 215K',
  );
  assert.equal(presentLayerCount({ ...stats, appliedAtMs: 1 }).text, '12.0K');
  assert.equal(
    presentLayerCount({ ...stats, cappedShownCount: 9000 }).text,
    '9K of 215K',
  );
  assert.equal(presentLayerCount(stats, { enabled: false }).text, '12.0K');
  assert.equal(presentLayerCount({ ...stats, capped: false }).text, '12.0K');
  assert.equal(
    presentLayerCount({ ...capped, totalCount: 12000 }).text,
    '12.0K',
  );
  assert.equal(
    presentLayerCount({ ...stats, countLabel: '12 nearby' }).text,
    '12 nearby',
  );
});

test('a capped row uses exact counts when both compact numbers match', async () => {
  const { presentLayerCount } = await import('./layerPanel.js');
  const stats = { count: 12000, capped: true, totalCount: 12010 };
  assert.equal(presentLayerCount(stats).text, '12,000 of 12,010');
});

test('a capped row keeps its hint during refresh until an error', async () => {
  const { presentLayerCount } = await import('./layerPanel.js');
  const stats = { count: 12000, capped: true, totalCount: 215047 };
  const loading = { ...stats, loading: true };
  assert.equal(presentLayerCount(loading).text, '12K of 215K');
  assert.equal(presentLayerCount({ ...loading, count: 0 }).text, '—');
  assert.equal(
    presentLayerCount({ ...stats, cappedShownCount: 0 }).text,
    '0 of 215K',
  );
  const filtered = { ...loading, count: 0, cappedShownCount: 0 };
  assert.equal(
    presentLayerCount({ ...filtered, acceptedRowCount: 12000 }).text,
    '0 of 215K',
  );
  assert.equal(presentLayerCount({ ...stats, error: 'timeout' }).text, '12.0K');
});

test('capped counts use compact millions across the rounding boundary', async () => {
  const { shortCount } = await import('./layerRowState.js');
  assert.equal(shortCount(999950), '1M');
  assert.equal(shortCount(1500000), '1.5M');
});

for (const locale of ['de', 'ja', 'ru']) {
  test(`a capped row uses compact numbers in ${locale}`, async (t) => {
    const { presentLayerCount } = await import('./layerPanel.js');
    const { setLocale, t: translate } = await import('../i18n/index.js');
    t.after(() => setLocale('en'));
    setLocale(locale);
    const compact = new Intl.NumberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    const row = presentLayerCount({
      count: 12000,
      capped: true,
      totalCount: 215047,
    });
    assert.equal(row.countLine, true);
    assert.equal(
      row.text,
      translate('{shown} of {total}', {
        shown: compact.format(12000),
        total: compact.format(215047),
      }),
    );
  });
}

test('the opacity slider shows on an enabled layer that can be dimmed and drives its owner', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const { LayerOpacity } = await import('./layerOpacity.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const told = [];
  const dimmable = {
    layers: new Map([
      ['perimeters', { module: { setOpacity: (v) => told.push(v) } }],
      ['flights', { module: {} }],
    ]),
  };
  const opacity = new LayerOpacity(dimmable, {
    locationRef: null,
    historyRef: null,
  });
  const layers = ['perimeters', 'flights', 'off'].map((id) => ({
    id,
    name: id,
    icon: '*',
    source: 'Source',
    enabled: id !== 'off',
    showInTogglePanel: true,
    stats: {},
  }));
  dimmable.layers.set('off', { module: { setOpacity() {} } });
  const panel = new LayerPanel({
    getLayers: () => layers,
    isEnabled: () => true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    subscribeRowControls() {},
    getRowControls: () => null,
    opacity,
  });
  // Count the panel's live subscriptions to the owner.
  let live = 0;
  const subscribe = opacity.subscribe.bind(opacity);
  opacity.subscribe = (listener) => {
    live++;
    const stop = subscribe(listener);
    return () => {
      live--;
      return stop();
    };
  };
  const sliderOf = (id) =>
    container.querySelector(`[data-layer-id="${id}"] input[type="range"]`);
  try {
    panel.mount(container);
    assert.equal(live, 1);
    panel.mount(container);
    assert.equal(live, 1, 'a remount releases the earlier subscription');
    assert.ok(sliderOf('perimeters'), 'an enabled, dimmable layer has one');
    assert.equal(sliderOf('flights'), null, 'no setOpacity hook, no slider');
    assert.equal(sliderOf('off'), null, 'a layer that is off has none');
    assert.equal(sliderOf('perimeters').value, '100');

    const slider = sliderOf('perimeters');
    slider.value = '40';
    slider.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.deepEqual(told, [0.4]);
    assert.equal(opacity.get('perimeters'), 0.4);
    assert.equal(
      container.querySelector(
        '[data-layer-id="perimeters"] .data-toggle-opacity-value',
      ).textContent,
      '40%',
    );
    assert.equal(
      sliderOf('perimeters').getAttribute('aria-label'),
      'perimeters opacity',
    );

    // A change from elsewhere moves the handle, even one a drag left focused.
    sliderOf('perimeters').focus();
    assert.equal(document.activeElement, sliderOf('perimeters'));
    opacity.set('perimeters', 0.75);
    assert.equal(sliderOf('perimeters').value, '75');

    sliderOf('perimeters').dispatchEvent(
      new window.MouseEvent('dblclick', { bubbles: true }),
    );
    assert.equal(opacity.get('perimeters'), 1);
    assert.equal(sliderOf('perimeters').value, '100');
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
  assert.equal(live, 0, 'a destroyed panel releases its subscription');
  // The owner outlives the panel and still works.
  opacity.set('perimeters', 0.2);
  assert.equal(told.at(-1), 0.2);
  opacity.destroy();
});

test('a panel with no opacity owner shows no sliders', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const panel = new LayerPanel({
    getLayers: () => [
      {
        id: 'perimeters',
        name: 'p',
        icon: '*',
        source: 'S',
        enabled: true,
        showInTogglePanel: true,
        stats: {},
      },
    ],
    isEnabled: () => true,
    setEnabled() {},
    setLayerParams() {},
    hasRowControls: () => false,
    subscribeRowControls() {},
    getRowControls: () => null,
  });
  try {
    panel.mount(container);
    assert.equal(container.querySelector('input[type="range"]'), null);
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
});

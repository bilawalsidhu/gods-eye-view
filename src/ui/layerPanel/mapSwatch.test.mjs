// src/ui/layerPanel/mapSwatch.test.mjs — a layer row's swatch shows the
// colours the layer's map marks are drawn in, as the layer names them.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'vue';
import LayerRows from './LayerRows.vue';
import { presentMapSwatch } from '../layerPanel.js';
import { createInfrastructureLayers } from '../../data/infrastructure.js';
import { createLifecycle } from '../../layers/submarineCables/lifecycle.js';
import { BASE_CABLE_COLOR } from '../../layers/submarineCables/policy.js';
import { earthquakeDepthSwatch } from '../../layers/earthquakes/model.js';
import { depthAccent } from '../../layers/earthquakes/model.js';
import { inLocale } from '../../testSupport/inLocale.mjs';
import { t } from '../../i18n/index.js';

const row = (swatch) => ({
  key: 'cctv',
  id: 'cctv',
  englishName: 'CCTV',
  icon: '📹',
  name: 'CCTV',
  swatch,
  meta: 'CCTV · 12s ago',
  toggle: {
    classes: [],
    text: 'OFF',
    ariaLabel: 'CCTV',
    title: '',
    ariaBusy: 'false',
    ariaDisabled: 'false',
    feedState: '',
  },
  count: null,
  controls: null,
});

test('a swatch is a dot per colour, each titled with what it stands for', () => {
  const swatch = presentMapSwatch([
    { color: '#5dff8f', label: 'Live video' },
    { color: '#7dd3fc', label: 'Snapshot' },
  ]);
  assert.deepEqual(swatch, {
    dots: [
      { color: '#5dff8f', title: 'Live video' },
      { color: '#7dd3fc', title: 'Snapshot' },
    ],
    label: 'Live video · Snapshot',
  });
  assert.deepEqual(presentMapSwatch([{ color: '#52d4ff' }]), {
    dots: [{ color: '#52d4ff', title: '' }],
    label: '',
  });
});

test('a layer that names no colours has no swatch, and a long one is cut', () => {
  assert.equal(presentMapSwatch(null), null);
  assert.equal(presentMapSwatch([]), null);
  assert.equal(presentMapSwatch([{ label: 'No colour' }]), null);
  const many = ['#111111', '#222222', '#333333', '#444444', '#555555'];
  assert.deepEqual(
    presentMapSwatch(many.map((color) => ({ color }))).dots.map(
      (dot) => dot.color,
    ),
    many.slice(0, 4),
  );
});

test('the row draws its swatch at the start of the line under its name, and none when it has none', () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  render(
    h(LayerRows, {
      items: [
        row(
          presentMapSwatch([
            { color: '#5dff8f', label: 'Live video' },
            { color: '#7dd3fc', label: 'Snapshot' },
          ]),
        ),
      ],
    }),
    container,
  );
  const meta = container.querySelector('.data-toggle-meta');
  const swatch = meta.querySelector('.data-swatch');
  assert.equal(meta.firstElementChild, swatch);
  // The name's line carries nothing more, so no name wraps for a swatch.
  assert.equal(container.querySelector('.data-toggle-top .data-swatch'), null);
  assert.equal(swatch.getAttribute('aria-label'), 'Live video · Snapshot');
  const dots = [...swatch.querySelectorAll('.data-swatch-dot')];
  assert.deepEqual(
    dots.map((dot) => [dot.style.background, dot.title]),
    [
      ['#5dff8f', 'Live video'],
      ['#7dd3fc', 'Snapshot'],
    ],
  );

  // Colours with no words are decoration to a screen reader.
  render(
    h(LayerRows, { items: [row(presentMapSwatch([{ color: '#52d4ff' }]))] }),
    container,
  );
  assert.equal(
    container.querySelector('.data-swatch').getAttribute('aria-hidden'),
    'true',
  );

  render(h(LayerRows, { items: [row(null)] }), container);
  assert.equal(container.querySelector('.data-swatch'), null);
  assert.equal(
    container.querySelector('.data-toggle-meta').textContent,
    'CCTV · 12s ago',
  );
  render(null, container);
});

const services = {
  overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  registerEntityContext() {},
  selectEntityContext() {},
  clearSelectedEntityContextForLayer() {},
  removeEntityContextsForLayer() {},
  governorRequestRender() {},
};

test('datacenters and dams name their pin colour, or their far dots where they draw them', () => {
  const [datacenters, dams] = createInfrastructureLayers(services);
  assert.deepEqual(datacenters.getMapSwatch(), [{ color: '#00d4ff' }]);
  assert.deepEqual(dams.getMapSwatch(), [{ color: '#22b8ff' }]);

  const [styledDatacenters, styledDams] = createInfrastructureLayers(services, {
    datacenters: {
      color: '#c9a36a',
      globeDotColor: '#ffc857',
      globeDotsLimit: Number.POSITIVE_INFINITY,
    },
    // No far dots: the colour is the pins'.
    dams: { color: '#6e9ec2', globeDotColor: '#123456', globeDotsLimit: 0 },
  });
  assert.deepEqual(styledDatacenters.getMapSwatch(), [{ color: '#ffc857' }]);
  assert.deepEqual(styledDams.getMapSwatch(), [{ color: '#6e9ec2' }]);
});

test('cables and earthquakes name the colours they draw with', () => {
  const cables = createLifecycle({ state: {}, parts: {}, source: {} });
  assert.deepEqual(cables.getMapSwatch(), [{ color: BASE_CABLE_COLOR }]);
  // English keys, which the panel translates: the layer loads no catalog.
  const depths = earthquakeDepthSwatch();
  assert.deepEqual(depths, [
    { color: depthAccent(10), labelKey: 'Shallow', labelContext: 'earthquake' },
    {
      color: depthAccent(150),
      labelKey: 'Intermediate',
      labelContext: 'earthquake',
    },
    { color: depthAccent(500), labelKey: 'Deep', labelContext: 'earthquake' },
  ]);
  assert.equal(presentMapSwatch(depths).label, 'Shallow · Intermediate · Deep');
  inLocale('de', () =>
    assert.equal(
      presentMapSwatch(depths).label,
      ['Shallow', 'Intermediate', 'Deep']
        .map((word) => t(word, { context: 'earthquake' }))
        .join(' · '),
    ),
  );
});

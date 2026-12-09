// src/ui/layerPanel/mapSwatch.test.mjs — a layer row's swatch shows the
// colours the layer's map marks are drawn in, as the layer names them.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'vue';
import LayerRows from './LayerRows.vue';
import { controlsKeyColors, presentMapSwatch } from '../layerPanel.js';
import { createInfrastructureLayers } from '../../data/infrastructure.js';
import { createLifecycle } from '../../layers/submarineCables/lifecycle.js';
import { earthquakeDepthSwatch } from '../../layers/earthquakes/model.js';
import {
  depthAccent,
  depthHudAccent,
} from '../../layers/earthquakes/model.js';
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
      { color: '#5dff8f', hollow: false, title: 'Live video' },
      { color: '#7dd3fc', hollow: false, title: 'Snapshot' },
    ],
    label: 'Live video · Snapshot',
  });
  assert.deepEqual(presentMapSwatch([{ color: '#52d4ff' }]), {
    dots: [{ color: '#52d4ff', hollow: false, title: '' }],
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

test('cables, each drawn in its own colour, have no swatch', () => {
  const cables = createLifecycle({ state: {}, parts: {}, source: {} });
  assert.equal(cables.getMapSwatch, undefined);
});

test('earthquakes name the colours their markers are drawn in', () => {
  // English keys, which the panel translates: the layer loads no catalog.
  const depths = earthquakeDepthSwatch();
  assert.deepEqual(depths, [
    { color: depthHudAccent(10), labelKey: 'Shallow', labelContext: 'earthquake' },
    {
      color: depthHudAccent(150),
      labelKey: 'Intermediate',
      labelContext: 'earthquake',
    },
    { color: depthHudAccent(500), labelKey: 'Deep', labelContext: 'earthquake' },
  ]);
  // The epicentre markers' colours, not the ground discs' pure hues.
  assert.deepEqual(
    depths.map((depth) => depth.color),
    ['#ff4d5e', '#ffa033', '#ffd84a'],
  );
  assert.notEqual(depths[0].color, depthAccent(10));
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

test('a hollow colour is drawn as a ring, as the map draws it', () => {
  const swatch = presentMapSwatch([
    { color: '#5dff8f', label: 'Live video' },
    { color: '#94a3b8', label: 'Unknown', hollow: true },
  ]);
  assert.deepEqual(
    swatch.dots.map((dot) => dot.hollow),
    [false, true],
  );
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  render(h(LayerRows, { items: [row(swatch)] }), container);
  const [solid, ring] = container.querySelectorAll('.data-swatch-dot');
  assert.equal(solid.style.background, '#5dff8f');
  assert.equal(solid.style.boxShadow, '');
  assert.equal(ring.style.background, 'transparent');
  assert.equal(ring.style.boxShadow, 'inset 0 0 0 1.5px #94a3b8');
  render(null, container);
});

test('shown controls that key the colours themselves stand in for the swatch', () => {
  const controls = (over) => ({ hidden: false, chips: [], legend: [], ...over });
  assert.equal(controlsKeyColors(null), false);
  assert.equal(controlsKeyColors(controls()), false);
  assert.equal(
    controlsKeyColors(controls({ chips: [{ id: 'prev', label: 'Prev' }] })),
    false,
  );
  assert.equal(
    controlsKeyColors(controls({ legend: [{ color: '#52d4ff', text: 'x' }] })),
    true,
  );
  assert.equal(
    controlsKeyColors(
      controls({ chips: [{ id: 'video', label: 'VIDEO', swatch: '#5dff8f' }] }),
    ),
    true,
  );
  // Hidden controls (the layer is off) key nothing.
  assert.equal(
    controlsKeyColors(
      controls({ hidden: true, legend: [{ color: '#52d4ff', text: 'x' }] }),
    ),
    false,
  );
});

test('a row keeps its swatch while off and yields it to its own colour key while on', async () => {
  const { LayerPanel } = await import('../layerPanel.js');
  const layer = (enabled) => ({
    id: 'alpr-cameras',
    name: 'ALPR Cameras',
    icon: '📷',
    source: 'OpenStreetMap',
    enabled,
    showInTogglePanel: true,
    mapSwatch: [{ color: '#52d4ff' }],
    stats: {},
  });
  const panel = new LayerPanel({
    getLayers: () => [],
    isEnabled: () => false,
    setEnabled() {},
    getRowControls: () => ({
      legend: [{ label: 'Camera badges', color: '#52d4ff', count: 0 }],
    }),
    hasRowControls: () => true,
  });
  const row = { key: 'alpr-cameras', id: 'alpr-cameras', controls: true };
  assert.deepEqual(panel._presentRow({ ...row }, layer(false)).swatch.dots, [
    { color: '#52d4ff', hollow: false, title: '' },
  ]);
  assert.equal(panel._presentRow({ ...row }, layer(true)).swatch, null);
  // A layer with no key of its own keeps its swatch while on.
  assert.notEqual(
    panel._presentRow({ ...row, controls: false }, layer(true)).swatch,
    null,
  );
  panel.destroy();
});

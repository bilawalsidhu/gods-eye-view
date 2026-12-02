import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import * as context from '../../data/contextStore.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import { formatAwarenessLabel } from '../../data/militaryAwarenessEngine.js';
import { normalizeMilitaryInstallations } from '../../data/militaryInstallationData.js';
import { setLocale } from '../../i18n/index.js';
import { inLocale } from '../../testSupport/inLocale.mjs';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import { createRendering } from './rendering.js';
import { createNamedMarkers } from './namedMarkers.js';
import { createPanel } from '../awareness/panel.js';
import { createSubject } from '../awareness/subject.js';

// One site as the Overpass proxy returns it: an Arabic primary name with
// English and Russian names beside it.
const [site] = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'way',
      id: 1,
      center: { lat: 0, lon: 0 },
      tags: {
        military: 'airfield',
        name: 'قاعدة بلد الجوية',
        'name:en': 'Balad Air Base',
        'name:ru': 'Авиабаза Балад',
      },
    },
  ],
}).records;

function harness(t) {
  // The context store lives on the window.
  const previousWindow = globalThis.window;
  globalThis.window = new EventTarget();
  const record = { ...site, namedArea: true, areaM2: 1 };
  const state = {
    enabled: true,
    selectedId: null,
    records: [record],
    recordById: new Map([[record.id, record]]),
    renderedKeys: new Map(),
    viewer: {
      camera: { positionWC: Cesium.Cartesian3.fromDegrees(0, 0, 1e6) },
      scene: {
        globe: { show: false },
        canvas: Object.assign(new EventTarget(), {
          clientWidth: 1280,
          clientHeight: 800,
        }),
        primitives: { add: (p) => p, remove() {} },
      },
    },
  };
  bindFakeCesiumScene(state.viewer);
  t.mock.method(
    Cesium.SceneTransforms,
    'worldToWindowCoordinates',
    () => new Cesium.Cartesian2(640, 400),
  );
  let labels = [];
  let fetches = 0;
  const parts = {};
  const ctx = {
    state,
    services: {
      context,
      anchors: {},
      ground: { floorAltitudeM: () => 0, cachedGroundFloor: () => 0 },
      render: { governorRequestRender() {} },
    },
    parts,
    source: {
      getMappedSites: () => {
        fetches++;
        return Promise.resolve({ records: [] });
      },
    },
    overlayHost: {
      setEntries(_id, entries) {
        labels = entries;
      },
      clearSource() {},
      setVisible() {},
    },
  };
  parts.rendering = createRendering(ctx);
  parts.rendering.attach(state.viewer);
  parts.namedMarkers = createNamedMarkers(ctx);
  t.after(() => {
    setLocale('en');
    parts.namedMarkers.destroy();
    parts.rendering.clearRendered();
    parts.rendering.detach();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  parts.rendering.renderRecords();
  return {
    record,
    get label() {
      return labels[0]?.title;
    },
    get card() {
      const rendered = state.renderedKeys.get(record.id);
      return readEntityRecord(rendered.carrier).labelModel.title;
    },
    fetches: () => fetches,
    /** The site's context-store entry, as a selection hands it to Contacts. */
    stored: () => context.getContextStore().entities.get(record.id),
  };
}

test('map labels name a site in the UI language and follow a switch without a refetch', (t) => {
  setLocale('en');
  const h = harness(t);
  assert.equal(h.label, 'Balad Air Base');
  assert.equal(h.card, 'Balad Air Base');
  setLocale('ru');
  assert.equal(h.label, 'Авиабаза Балад');
  assert.equal(h.card, 'Авиабаза Балад');
  // No Russian or German name: English.
  setLocale('de');
  assert.equal(h.label, 'Balad Air Base');
  assert.equal(h.card, 'Balad Air Base');
  assert.equal(h.fetches(), 0);
  // The record keeps its English and original names for the data.
  assert.equal(h.record.name, 'Balad Air Base');
  assert.equal(h.record.originalName, 'قاعدة بلد الجوية');
});

test('the Contacts line names a site in the UI language', () => {
  const nearby = { ...site, distanceM: 1200 };
  inLocale('en', () =>
    assert.equal(formatAwarenessLabel(nearby), 'Balad Air Base'),
  );
  inLocale('ru', () =>
    assert.equal(formatAwarenessLabel(nearby), 'Авиабаза Балад'),
  );
  inLocale('es', () =>
    assert.equal(formatAwarenessLabel(nearby), 'Balad Air Base'),
  );
});

test('the Contacts heading names a selected site in the UI language', (t) => {
  setLocale('en');
  const h = harness(t);
  const { subjectFromContext } = createSubject({
    state: {},
    services: { flights: {}, military: {}, vessels: {}, installations: {} },
    parts: {},
  });
  const subject = subjectFromContext(h.stored());
  // The subject's label stays English data.
  assert.equal(subject.label, 'Balad Air Base');
  const state = {
    enabled: true,
    results: { subject, cohorts: [] },
    cohortPages: new Map(),
    panelListeners: new Set(),
    panelSignature: '',
    navigationIndex: 0,
  };
  const panel = createPanel({
    state,
    parts: {
      navigation: { canNavigateNext: () => false },
      rendering: { hideDirectionOverlay() {} },
    },
  });
  t.after(() => state.offPanelLocale?.());
  panel.renderResults();
  assert.match(state.panelView.subject, /^Balad Air Base · /);
  setLocale('ru');
  assert.match(state.panelView.subject, /^Авиабаза Балад · /);
});

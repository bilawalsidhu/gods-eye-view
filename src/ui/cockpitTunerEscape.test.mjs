import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { RadioControls } from './radioControls.js';
import { renderRadioState } from './radioPresentation.js';
import { useRadioStore } from './stores/radio.js';
import RadioTuner from './views/panels/RadioTuner.vue';

const STATIONS = [
  { id: 's1', name: 'One' },
  { id: 's2', name: 'Two' },
  { id: 's3', name: 'Three' },
];

test('Escape during a Cockpit tuner preview cancels instead of committing', async (t) => {
  document.body.replaceChildren();
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('radio-tuner-dial') ||
      this.id === 'radio-tuner-slider'
      ? { left: 0, top: 0, width: 300, height: 20, right: 300, bottom: 20 }
      : rect.call(this);
  };
  const RO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  // The Cockpit Radio popover with its launcher; the tuner sits inside the popover.
  const toggle = document.body.appendChild(document.createElement('button'));
  toggle.id = 'cockpit-radio-toggle-btn';
  const popover = document.body.appendChild(document.createElement('div'));
  popover.id = 'cockpit-radio-panel';
  const host = popover.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(RadioTuner).use(pinia);
  app.mount(host);
  const calls = [];
  let controls;
  const radio = {
    subscribe: () => () => {},
    getTunerStations: () => STATIONS,
    beginTuning: () => (calls.push(['begin']), true),
    previewTuningStation: (id) => calls.push(['preview', id]),
    commitTuningStation: (id) => (calls.push(['commit', id]), { ok: true }),
    cancelTuning: () => calls.push(['cancel']),
    endTuning: () => calls.push(['end']),
  };
  controls = new RadioControls({
    elements: {
      _radioPanel: document.createElement('section'),
      _radioTunerSlider: document.getElementById('radio-tuner-slider'),
      _cockpitRadioToggleBtn: toggle,
    },
    radio,
    actions: {
      isRegistered: () => true,
      isEnabled: () => true,
      setPanelCollapsed() {},
      setSignalCollapsed() {},
      layoutCockpit() {},
      isCockpitActive: () => true,
      signalUserCollapsed: () => false,
      scheduleLayout() {},
      getLifecycle: () => null,
      revealStyleParameters() {},
    },
    canvas: document.createElement('canvas'),
    store: useRadioStore(pinia),
  });
  t.after(() => {
    controls.destroy();
    app.unmount();
    HTMLElement.prototype.getBoundingClientRect = rect;
    globalThis.ResizeObserver = RO;
  });
  renderRadioState.call(controls, {
    enabled: true,
    categories: [{ id: 'all', label: 'All', count: 3, color: '' }],
    filter: 'all',
    filteredCount: 3,
    stationCount: 3,
    volume: 0.8,
    audioState: 'playing',
    selected: STATIONS[1],
  });
  await nextTick();
  controls._setCockpitDisclosure('radio', true);
  const slider = document.getElementById('radio-tuner-slider');
  slider.focus();
  slider.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
  );
  await nextTick();
  assert.ok(calls.some(([n]) => n === 'preview'));
  let reachedDocument = false;
  const onKey = (event) => {
    if (event.key === 'Escape') reachedDocument = true;
  };
  document.addEventListener('keydown', onKey);
  t.after(() => document.removeEventListener('keydown', onKey));
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  slider.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(
    reachedDocument,
    false,
    "the layers' document Escape handlers must not see it",
  );
  await nextTick();

  assert.equal(
    calls.some(([n]) => n === 'commit'),
    false,
    'Escape committed the previewed station',
  );
  assert.ok(calls.some(([n]) => n === 'cancel'));
});

import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import LayerFilters from './views/panels/LayerFilters.vue';
import { useEntityCardStore } from './stores/entityCard.js';

function mount(t, layerId, descriptor) {
  const pinia = createPinia();
  const calls = [];
  const module = {
    getRowControls: () => ({
      slider: { min: 0, step: 1, value: 0, ...descriptor },
    }),
  };
  useEntityCardStore(pinia).connect({
    dataManager: () => ({
      layers: new Map([[layerId, { module }]]),
      isEnabled: () => true,
      getAll: () => [],
      subscribe: () => () => {},
      setLayerParams: (...args) => calls.push(args),
    }),
  });
  const el = document.body.appendChild(document.createElement('div'));
  const app = createApp(LayerFilters, { layerId }).use(pinia);
  app.mount(el);
  t.after(() => {
    app.unmount();
    el.remove();
  });
  return { calls, el, input: el.querySelector('input') };
}

test('a commit-on-change slider previews its stop while dragged and applies on release', async (t) => {
  const { calls, input, el } = mount(t, 'street-level', {
    id: 'since',
    max: 8,
    valueText: 'ANY DATE',
    commitOnChange: true,
    previewText: (v) => `since ${v}`,
    params: (v) => ({ sinceDays: v }),
  });
  input.value = 5;
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(calls.length, 0);
  assert.equal(
    el.querySelector('.street-card-controls__value').textContent,
    'since 5',
  );
  assert.equal(input.getAttribute('aria-valuetext'), 'since 5');
  input.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [
    ['street-level', { sinceDays: 5 }, { origin: 'user' }],
  ]);
});

test('the FIRMS intensity slider applies while dragged and names its value', (t) => {
  const { calls, input } = mount(t, 'local-firms', {
    id: 'min-frp',
    max: 1000,
    valueText: 'All',
    params: (minFrp) => ({ minFrp }),
  });
  assert.equal(input.getAttribute('aria-valuetext'), 'All');
  input.value = 500;
  input.dispatchEvent(new Event('input'));
  assert.deepEqual(calls, [
    ['local-firms', { minFrp: 500 }, { origin: 'user' }],
  ]);
});

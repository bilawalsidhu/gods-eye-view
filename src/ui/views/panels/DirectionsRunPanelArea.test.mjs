// src/ui/views/panels/DirectionsRunPanelArea.test.mjs — a Directions run of
// the area within a time: its time and Travel change it in place, and its
// area can be added to Areas.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, shallowRef } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import DirectionsRunPanel from './DirectionsRunPanel.vue';

const SCOPE = { kind: 'global', name: 'Reno' };
const PARAMS = {
  find: 'area',
  from: { label: 'Reno', lat: 39.53, lon: -119.81 },
  minutes: '15',
  mode: 'foot',
};
const RUN = {
  runId: 'r1',
  workflowId: 'directions',
  live: true,
  liveOn: true,
  status: 'succeeded',
  resolvedInput: { params: PARAMS, scope: SCOPE },
  mapArtifacts: [{ kind: 'outline', positions: [] }],
};

function mount(t, run, { listed = [run], add = async () => true } = {}) {
  document.body.replaceChildren();
  const pinia = createPinia();
  setActivePinia(pinia);
  const started = [];
  const store = useRunsStore(pinia);
  store.connect({
    registry: { list: () => [], subscribe: () => () => {} },
    runs: {
      list: () => listed,
      get: () => null,
      subscribe: () => () => {},
      start: (request) => {
        started.push(request);
        return { runId: 'r2' };
      },
    },
  });
  const added = [];
  useDisplayStore(pinia).connect({
    addDirectionsArea: (runId) => {
      added.push(runId);
      return add();
    },
  });
  const shown = shallowRef(run);
  const app = createApp({
    render: () => h(DirectionsRunPanel, { run: shown.value }),
  });
  app.use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { started, added, shown };
}

const options = (group) => [
  ...document.querySelectorAll(`[data-directions-area-${group}] button`),
];
const pick = (group, label) =>
  options(group)
    .find((button) => button.textContent.trim() === label)
    .click();

test('another time or Travel runs again in place of the run', async (t) => {
  const { started } = mount(t, RUN);
  assert.deepEqual(
    options('minutes').map((button) => button.textContent.trim()),
    ['5 min', '10 min', '15 min', '30 min', '45 min', '1 h'],
  );
  assert.match(document.body.textContent, /no live traffic or closures/);
  pick('minutes', '30 min');
  pick('travel', 'Bike');
  assert.deepEqual(started, [
    {
      workflowId: 'directions',
      params: { ...PARAMS, minutes: '30' },
      scope: SCOPE,
      origin: 'ui',
      replaces: 'r1',
    },
    {
      workflowId: 'directions',
      params: { ...PARAMS, mode: 'bike' },
      scope: SCOPE,
      origin: 'ui',
      replaces: 'r1',
    },
  ]);
});

test('while a Directions run goes, neither can be changed', (t) => {
  mount(t, RUN, { listed: [RUN, { ...RUN, runId: 'r2', status: 'running' }] });
  for (const button of [...options('minutes'), ...options('travel')])
    assert.equal(button.disabled, true);
});

test('Add to Areas adds the area once, and can be tried again when it could not', async (t) => {
  const button = () => document.querySelector('[data-directions-area-add]');
  const done = mount(t, RUN);
  button().click();
  await nextTick();
  assert.equal(button().textContent.trim(), 'Added to Areas');
  assert.equal(button().disabled, true);
  assert.deepEqual(done.added, ['r1']);
  mount(t, RUN, { add: async () => false });
  button().click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(button().textContent.trim(), 'Add to Areas');
  assert.equal(button().disabled, false);
});

test('after another time took the place of an added area, the new one can be added', async (t) => {
  const button = () => document.querySelector('[data-directions-area-add]');
  const { added, shown } = mount(t, RUN);
  button().click();
  await nextTick();
  assert.equal(button().disabled, true);
  shown.value = { ...RUN, runId: 'r2' };
  await nextTick();
  assert.equal(button().disabled, false);
  button().click();
  assert.deepEqual(added, ['r1', 'r2']);
});

test('a refused run has no area to add, and its time can still be changed', (t) => {
  mount(t, { ...RUN, status: 'failed', liveOn: false, mapArtifacts: null });
  assert.equal(document.querySelector('[data-directions-area-add]'), null);
  assert.equal(options('minutes').length, 6);
});

test('a kept run shows the same, from what it kept', (t) => {
  mount(t, { ...RUN, kept: true, liveOn: false });
  assert.equal(options('minutes').length, 6);
  assert.ok(document.querySelector('[data-directions-area-add]'));
});

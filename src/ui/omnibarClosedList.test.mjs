// A blurred or dismissed Omnibar keeps its text but builds no rows: a layer
// that bumps layerRevision (a Radio volume drag) runs no entity search until
// the field is focused again, and the arrow keys still reopen a dismissed
// list as before.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useRunsStore } from './stores/runs.js';
import { coverStartPanels } from './coveredStartPanels.js';
import Omnibar from './views/panels/Omnibar.vue';

const settle = async () => {
  await nextTick();
  await nextTick();
};

function mountOmnibar(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const entityCard = useEntityCardStore(pinia);
  const calls = { search: 0, inView: 0 };
  entityCard.search = (query) => {
    calls.search += 1;
    return [
      {
        key: `fires:${query}`,
        layerId: 'fires',
        layerName: 'Fires',
        icon: 'fire',
        title: `Fire ${query}`,
        identity: { layerId: 'fires', id: '1', label: `Fire ${query}` },
      },
    ];
  };
  entityCard.inView = () => {
    // The store's reads follow layerRevision; so does this one.
    void entityCard.layerRevision;
    calls.inView += 1;
    return [
      {
        icon: 'fire',
        count: 1,
        items: [
          {
            key: 'f1',
            distanceKm: 1,
            identity: { layerId: 'fires', id: 'f1' },
            title: 'Fire 1',
          },
        ],
      },
    ];
  };
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(Omnibar).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    document.body.replaceChildren();
  });
  const input = host.querySelector('input');
  assert.ok(input, 'Omnibar renders its search input');
  return { host, input, entityCard, calls, pinia };
}

const key = (input, name) =>
  input.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      cancelable: true,
    }),
  );

test('a blurred Omnibar searches nothing on layerRevision ticks, and searches again on focus', async (t) => {
  const { host, input, entityCard, calls } = mountOmnibar(t);
  input.dispatchEvent(new FocusEvent('focus'));
  input.value = 'fire';
  input.dispatchEvent(new Event('input'));
  await settle();
  assert.ok(calls.search >= 1, 'a focused Omnibar searches entities');
  assert.ok(
    host.querySelector('#gev-omnibar-list'),
    'the list shows while focused',
  );

  // Every tick while open searches again, as before.
  const before = calls.search;
  entityCard.layerRevision += 1;
  await settle();
  assert.ok(calls.search > before, 'an open list follows layerRevision');

  input.dispatchEvent(new FocusEvent('blur'));
  await settle();
  assert.equal(
    host.querySelector('#gev-omnibar-list'),
    null,
    'the list closes on blur',
  );
  const afterBlur = calls.search;
  for (let i = 0; i < 6; i += 1) {
    entityCard.layerRevision += 1;
    await settle();
  }
  assert.equal(calls.search, afterBlur, 'a closed list runs no entity search');

  input.dispatchEvent(new FocusEvent('focus'));
  await settle();
  assert.ok(calls.search > afterBlur, 'focusing again searches at once');
  assert.ok(
    host.querySelector('#gev-omnibar-list'),
    'and the list shows again',
  );
});

test('a dismissed empty Omnibar reads nothing in view until an arrow key reopens it', async (t) => {
  const { host, input, entityCard, calls } = mountOmnibar(t);
  input.dispatchEvent(new FocusEvent('focus'));
  await settle();
  assert.ok(calls.inView >= 1, 'the empty field lists what is in view');
  assert.ok(host.querySelector('.omnibar-strip'), 'as a strip of chips');

  // Escape with the list showing dismisses it; the field keeps focus.
  key(input, 'Escape');
  await settle();
  assert.equal(
    host.querySelector('#gev-omnibar-list'),
    null,
    'Escape closes the list',
  );
  const afterEscape = calls.inView;
  entityCard.layerRevision += 1;
  await settle();
  assert.equal(
    calls.inView,
    afterEscape,
    'a dismissed list reads nothing in view',
  );

  // ArrowDown reopens it on its first row, as before.
  key(input, 'ArrowDown');
  await settle();
  assert.ok(
    host.querySelector('#gev-omnibar-list'),
    'ArrowDown reopens the list',
  );
  assert.ok(host.querySelector('.omnibar-strip'), 'with its strip');
  assert.equal(
    input.getAttribute('aria-activedescendant'),
    'gev-omnibar-item-0',
  );
  assert.ok(calls.inView > afterEscape, 'read once the list shows again');
});

test('Enter on a workflow\u2019s name alone opens its Setup and runs nothing', async (t) => {
  const { host, input, pinia } = mountOmnibar(t);
  const runsStore = useRunsStore(pinia);
  const registry = createWorkflowRegistry();
  registry.register(
    CORE_WORKFLOWS.find((def) => def.workflowId === 'satellite_passes'),
  );
  let started = 0;
  runsStore.connect({
    runs: {
      list: () => [],
      subscribe: () => () => {},
      start: () => (started += 1),
    },
    registry,
    scopes: () => [],
  });
  t.after(() => runsStore.connect(null));
  input.dispatchEvent(new FocusEvent('focus'));
  input.value = 'imaging passes';
  input.dispatchEvent(new Event('input'));
  await settle();
  assert.match(
    host.querySelector('#gev-omnibar-list').textContent,
    /Setup · Imaging passes/,
  );
  key(input, 'Enter');
  await settle();
  assert.equal(runsStore.setupWorkflowId, 'satellite_passes');
  assert.equal(started, 0);
});

test('closing the panels also closes the one chat covers', async (t) => {
  const { input, pinia } = mountOmnibar(t);
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div id="left-panel-stack">
       <div id="utilities-panel" data-panel-id="utilities-panel" class="collapsed"></div>
       <div id="data-panel" data-panel-id="data-panel"></div>
     </div>`,
  );
  const closed = [];
  usePanelChromeStore(pinia).connect({ close: (id) => closed.push(id) });
  t.after(coverStartPanels(() => closed.push('chat moved')));
  input.dispatchEvent(new FocusEvent('focus'));
  input.value = 'close all panels';
  input.dispatchEvent(new Event('input'));
  await settle();
  key(input, 'Enter');
  await settle();
  assert.deepEqual(closed, ['data-panel']);
});

// A Contact card flight row rides its flight through the store's owner and
// hands focus to the panel toggle.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { createContextState } from './cockpitContextState.js';
import { useCockpitStore } from './stores/cockpit.js';
import CockpitContext from './views/panels/CockpitContext.vue';

test('a flight row rides its flight and focuses the panel toggle', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitContext).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const rides = [];
  let rode = false;
  store.connect({
    rideAirline: (id) => {
      rides.push(id);
      return rode;
    },
  });
  store.publishPresence({ context: true, contextCollapsed: false });
  store.publishContext({
    ...createContextState(),
    state: 'civilian',
    airlines: [{ id: 'abc123', name: 'DAL120', distance: '12 KM' }],
  });
  await nextTick();
  const row = document.querySelector('.cockpit-context-flight');
  const toggle = document.getElementById('cockpit-context-toggle');
  row.focus();
  row.click();
  assert.deepEqual(rides, ['abc123']);
  assert.notEqual(document.activeElement, toggle);
  rode = true;
  row.click();
  assert.deepEqual(rides, ['abc123', 'abc123']);
  assert.equal(document.activeElement, toggle);
});

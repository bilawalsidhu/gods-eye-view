// The bridge radar names its vessel stepping by purpose, apart from the
// radar section itself.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCockpitStore } from './stores/cockpit.js';
import CockpitRadar from './views/panels/CockpitRadar.vue';

test('the radar steps between vessels in a vessel navigation landmark', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitRadar).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  useCockpitStore(pinia).publishRadar({
    contacts: [],
    beyond: [],
    navigation: { previous: 'MAERSK ALABAMA', next: 'EVER GIVEN' },
    rangeLabel: '6 NM',
    rangeNm: 6,
    ringsNm: [2, 4, 6],
  });
  await nextTick();
  const section = document.getElementById('cockpit-radar');
  const nav = section.querySelector('nav');
  assert.equal(nav.getAttribute('aria-label'), 'Step between vessels');
  assert.notEqual(
    nav.getAttribute('aria-label'),
    section.getAttribute('aria-label'),
  );
  assert.equal(
    nav.querySelector('button[aria-label="Next"]').title,
    'EVER GIVEN',
  );
  assert.equal(
    nav.querySelector('button[aria-label="Previous"]').title,
    'MAERSK ALABAMA',
  );
});

test('a focused radar Next that turns off hands focus to Previous, then to the navigation row', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitRadar).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const publish = (previous, next) =>
    store.publishRadar({
      contacts: [],
      beyond: [],
      navigation: { previous, next },
      rangeLabel: '6 NM',
      rangeNm: 6,
      ringsNm: [2, 4, 6],
    });
  publish('A', 'B');
  await nextTick();
  const nav = host.querySelector('nav');
  nav.querySelector('button[aria-label="Next"]').focus();
  publish('A', null);
  await nextTick();
  await nextTick();
  assert.equal(
    document.activeElement,
    nav.querySelector('button[aria-label="Previous"]'),
  );
  publish(null, null);
  await nextTick();
  await nextTick();
  assert.equal(document.activeElement, nav);
});

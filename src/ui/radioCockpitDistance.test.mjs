import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import { useCockpitStore } from './stores/cockpit.js';
import { useEntityCardStore } from './stores/entityCard.js';
import RadioStations from './views/panels/RadioStations.vue';

test('the Cockpit radio list measures from the ridden subject, not the last Context view', async (t) => {
  const station = { id: 'near', name: 'City radio', lat: 30.267, lon: -97.743 };
  const ui = {
    source: 'internet',
    enabled: true,
    presentationActive: true,
    acceptedCatalogGeneration: 1,
    filter: 'all',
    categories: [{ id: 'all', label: 'All' }],
    selected: station,
  };
  const module = {
    getLoadedRadioStations: () => [station],
    stationMatchesRadioCategory: () => true,
    filterRadioStations: (stations) => stations,
  };
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp({
    render: () => h(RadioStations, { module, ui, cockpit: true }),
  }).use(pinia);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  app.mount(host);
  // The Context view was last left over the station.
  useEntityCardStore(pinia).setView({
    center: { lat: 30.267, lon: -97.743 },
    heightM: 20_000,
  });
  await nextTick();
  const shown = () =>
    host.querySelector('.radio-stations__meta-distance')?.textContent ?? '';
  assert.equal(shown(), '', 'no distance without the subject position');
  useCockpitStore(pinia).publishOrbital({
    name: 'ISS',
    latitude: 30.267 + 9,
    longitude: -97.743,
  });
  await nextTick();
  assert.match(shown(), /^1,00\d km$/);
});

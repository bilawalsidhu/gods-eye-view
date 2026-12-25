import '../../../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { useRadioStore } from '../../stores/radio.js';
import AircraftAtcChannels from './AircraftAtcChannels.vue';

test('ATC presets remain available when a local ADS-B aircraft goes stale', async (t) => {
  const pinia = createPinia();
  const selected = useEntityCardStore(pinia);
  const radio = useRadioStore(pinia);
  const tuned = [];
  radio.connect({ tuneAirportAtc: (channel) => tuned.push(channel) });
  radio.publishSdr({ connectDisabled: false });
  selected.card = {
    kind: 'aircraft',
    layerId: 'local-adsb',
    route: { verified: true, from: 'LAS' },
  };
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(AircraftAtcChannels).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });

  const channels = () =>
    [...host.querySelectorAll('button')].map((button) => button.textContent.trim());
  const live = channels();
  assert.ok(live.some((label) => label.startsWith('Tower')));
  assert.ok(live.some((label) => label.startsWith('Approach')));

  selected.lost = true;
  await nextTick();
  assert.deepEqual(channels(), live);
  host.querySelector('button').click();
  assert.deepEqual(tuned, [live[0].split(' · ')[1]]);
});

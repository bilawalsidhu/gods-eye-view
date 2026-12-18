// An open route profile labels the plane with its flight level only while
// heights are pressure altitudes, and changes label when that flips.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import {
  noteFlightLevelRuleChange,
  setFlightLevelRule,
} from '../../../data/flightLevelRule.js';
import RouteProfile from './RouteProfile.vue';

test('the plane reads in feet while heights are not pressure altitudes', async (t) => {
  let pressure = true;
  setFlightLevelRule(() => pressure);
  document.body.replaceChildren();
  const app = createApp({
    render: () =>
      h(RouteProfile, {
        from: 'SFO',
        to: 'JFK',
        share: 0.5,
        altitudeM: 11_064.24,
      }),
  });
  app.use(createPinia());
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    setFlightLevelRule(null);
  });
  const text = () => document.body.textContent;
  assert.match(text(), /FL360/);
  pressure = false;
  noteFlightLevelRuleChange();
  await nextTick();
  assert.doesNotMatch(text(), /FL\d/);
  assert.match(text(), /36,300 ft/);
  pressure = true;
  noteFlightLevelRuleChange();
  await nextTick();
  assert.match(text(), /FL360/);
});

// The card's altitude graph reads the same figure as the Cockpit: to the
// foot in the air, "On the ground" on the ground, and a lost reading is shown
// as the last one, not as the current figure.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import { cockpitAltitudeDisplayFt } from '../../../cockpitMath.js';
import { formatNumber, t as translate } from '../../../i18n/index.js';
import AltitudeGraph from './AltitudeGraph.vue';
import FlightCockpitView from './FlightCockpitView.vue';

function mount(t, initial) {
  document.body.replaceChildren();
  const props = reactive({ altitudeM: null, onGround: false, tick: 0, ...initial });
  const app = createApp({ render: () => h(AltitudeGraph, { ...props }) });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const graph = () => document.querySelector('.altitude-graph');
  return {
    props,
    graph,
    now: () => graph()?.querySelector('.altitude-graph__now')?.textContent,
    foot: () => graph()?.querySelector('.altitude-graph__foot')?.textContent,
    /** The next card refresh, with what it reads. */
    async read(next) {
      Object.assign(props, next, { tick: props.tick + 1 });
      await nextTick();
    },
  };
}

test('the figure reads to the foot through a landing, then "On the ground"', async (t) => {
  const card = mount(t, { altitudeM: 68.58, tick: 1 });
  await nextTick();
  assert.equal(card.now(), '225 ft');
  await card.read({ altitudeM: 60.96 });
  assert.equal(card.now(), '200 ft');
  await card.read({ altitudeM: 0, onGround: true });
  assert.equal(card.now(), translate('On the ground'));
  assert.doesNotMatch(card.now(), /ft/);
});

test('a lost reading is shown as the last one, not as current', async (t) => {
  const card = mount(t, { altitudeM: 60.96, tick: 1 });
  await nextTick();
  assert.equal(card.graph().classList.contains('altitude-graph--stale'), false);
  await card.read({ altitudeM: null });
  // The last figure stays, marked as the last reading.
  assert.equal(card.now(), '200 ft');
  assert.equal(card.graph().classList.contains('altitude-graph--stale'), true);
  assert.match(card.foot(), new RegExp(translate('Last reading · {age}', { age: '' }).trim()));
  // A reading again, and it is current.
  await card.read({ altitudeM: 68.58 });
  assert.equal(card.graph().classList.contains('altitude-graph--stale'), false);
  assert.equal(card.now(), '225 ft');
});

test('a landed contact that leaves the feed reads as last seen on the ground', async (t) => {
  const card = mount(t, { altitudeM: 0, onGround: true, tick: 1 });
  await nextTick();
  await card.read({ altitudeM: null, onGround: false });
  assert.equal(card.now(), translate('On the ground'));
  assert.equal(card.graph().classList.contains('altitude-graph--stale'), true);
});

test('the figure is the Cockpit readout, rounded to the foot', async (t) => {
  const card = mount(t, { altitudeM: null, tick: 0 });
  for (const [altitudeM, onGround] of [
    [68.58, false],
    [60.96, false],
    [0.2, false],
    [1234.5678, false],
    [10_668, false],
    [68.58, true],
    [300, true],
  ]) {
    await card.read({ altitudeM, onGround });
    const ft = Math.round(cockpitAltitudeDisplayFt(altitudeM, onGround));
    assert.equal(
      card.now(),
      onGround ? translate('On the ground') : translate('{n} ft', { n: formatNumber(ft) }),
      `${altitudeM} m${onGround ? ' on the ground' : ''}`,
    );
  }
});

test("the card's cockpit preview tape reads the Cockpit's figure too", async (t) => {
  document.body.replaceChildren();
  const props = reactive({ lat: 13.69, lon: 100.75, altitudeM: 68.58, onGround: false, heading: 190 });
  const app = createApp({ render: () => h(FlightCockpitView, { ...props }) }).use(createPinia());
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const tape = () => document.querySelector('.flight-cockpit__tape--alt b')?.textContent;
  for (const [altitudeM, onGround] of [
    [68.58, false],
    [60.96, false],
    [68.58, true],
  ]) {
    Object.assign(props, { altitudeM, onGround });
    await nextTick();
    assert.equal(tape(), formatNumber(Math.round(cockpitAltitudeDisplayFt(altitudeM, onGround))));
  }
});

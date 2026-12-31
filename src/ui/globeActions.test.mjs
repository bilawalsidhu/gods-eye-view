// src/ui/globeActions.test.mjs — the top-center globe actions call their
// owners through the globe actions store, and a clear under way keeps its
// button focusable and marks it busy.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useArStore } from './stores/ar.js';
import { useGlobeActionsStore } from './stores/globeActions.js';
import GlobeActions from './views/panels/GlobeActions.vue';
import CockpitView from './views/CockpitView.vue';

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useGlobeActionsStore(pinia);
  const calls = [];
  const token = store.connect({
    clear: () => calls.push('clear'),
    share: () => calls.push('share'),
    tilt: () => calls.push('tilt'),
    northUp: () => calls.push('northUp'),
    reset: () => calls.push('reset'),
  });
  const app = createApp(GlobeActions).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { calls, store, token, ar: useArStore(pinia) };
}
const $ = (id) => document.getElementById(id);

test('every button calls its owner', (t) => {
  const { calls } = mount(t);
  $('clear-selected-layers').click();
  $('share-btn').click();
  $('tilt-map-view').click();
  $('north-up-view').click();
  $('reset-globe-view').click();
  assert.deepEqual(calls, ['clear', 'share', 'tilt', 'northUp', 'reset']);
});

test('the AR button is there only where the device can show the AR view', async (t) => {
  const { ar } = mount(t);
  assert.equal($('ar-view-btn'), null, 'no owner');
  ar.publish({ supported: false });
  await nextTick();
  assert.equal($('ar-view-btn'), null, 'a computer');
  let started = 0;
  ar.connect({ start: () => started++ });
  ar.publish({ supported: true });
  await nextTick();
  $('ar-view-btn').click();
  assert.equal(started, 1);
});

test('the share button renders a Material Symbol icon matching its siblings', (t) => {
  mount(t);
  const share = $('share-btn');
  assert.equal(share.getAttribute('aria-label'), 'Copy share link');
  assert.equal(share.getAttribute('title'), 'Copy share link');
  assert.equal(
    share.querySelector('.share-icon'),
    null,
    'emoji share icon is retired',
  );
  for (const [id, glyph] of [
    ['clear-selected-layers', 'layers_clear'],
    ['share-btn', 'link'],
    ['tilt-map-view', 'view_in_ar'],
    ['north-up-view', 'navigation'],
    ['reset-globe-view', 'public'],
  ]) {
    const icon = $(id).querySelector('span.ui-icon.material-symbols-outlined');
    assert.ok(icon, `${id} renders a Material Symbol UiIcon`);
    assert.equal(icon.textContent.trim(), glyph);
    assert.equal(icon.getAttribute('aria-hidden'), 'true');
    assert.equal(
      icon.style.fontSize,
      '',
      `${id} leaves icon sizing to the stylesheet`,
    );
  }
});

test('the tilt and compass buttons show the published camera', async (t) => {
  const { store } = mount(t);
  const tilt = $('tilt-map-view');
  const north = $('north-up-view');
  assert.equal(tilt.getAttribute('aria-pressed'), 'false');
  assert.equal(tilt.getAttribute('aria-label'), 'Tilt map to oblique view');
  assert.equal(north.getAttribute('aria-label'), 'Reset map to north up');
  assert.equal(north.hasAttribute('data-north-up'), false);
  assert.equal(north.style.getPropertyValue('--camera-heading'), '');

  store.publishCamera({ tilted: true, heading: 0 });
  await nextTick();
  assert.equal(tilt.getAttribute('aria-pressed'), 'true');
  assert.equal(
    tilt.getAttribute('aria-label'),
    'Return map to straight-down view',
  );
  assert.equal(north.getAttribute('data-north-up'), 'true');
  assert.equal(north.style.getPropertyValue('--camera-heading'), '0deg');

  store.publishCamera({ tilted: false, heading: 47 });
  await nextTick();
  assert.equal(tilt.getAttribute('aria-pressed'), 'false');
  assert.equal(north.getAttribute('data-north-up'), 'false');
  assert.equal(north.style.getPropertyValue('--camera-heading'), '47deg');
  assert.equal(
    north.getAttribute('aria-label'),
    'Reset map to north up. Current heading 47 degrees',
  );
  store.publishCamera({ tilted: false, heading: 1 });
  await nextTick();
  assert.equal(
    north.getAttribute('aria-label'),
    'Reset map to north up. Current heading 1 degree',
  );

  // A disposed shell hands the next one an unmeasured compass.
  store.publishCamera(null);
  await nextTick();
  assert.equal(north.hasAttribute('data-north-up'), false);
  assert.equal(north.style.getPropertyValue('--camera-heading'), '');
});

test('the compass renders north-lock states, padlock SVG, ARIA, and routes toggleNorthLock', async (t) => {
  const { calls, store } = mount(t);
  const toggleToken = store.connect({
    toggleNorthLock: () => calls.push('toggleNorthLock'),
  });
  t.after(() => store.detach(toggleToken));
  const north = $('north-up-view');

  // Before northLocked publishes: no aria-pressed, no padlock SVG.
  assert.equal(north.hasAttribute('aria-pressed'), false);
  assert.equal(north.hasAttribute('data-north-locked'), false);
  assert.equal(north.querySelector('.camera-compass-lock'), null);

  // State C: Locked at 0°
  store.publishCamera({ tilted: false, heading: 0, northLocked: true });
  await nextTick();
  assert.equal(north.getAttribute('aria-pressed'), 'true');
  assert.equal(north.getAttribute('data-north-locked'), 'true');
  assert.equal(north.getAttribute('data-north-up'), 'true');
  assert.equal(north.getAttribute('aria-label'), 'North lock');
  assert.equal(north.getAttribute('title'), 'North locked · click to unlock');
  assert.equal(north.classList.contains('is-blocked-pulse'), false);
  assert.ok(north.querySelector('.camera-compass-lock'));

  // Blocked rotation pulse reflects on button class & attribute
  store.publishCamera({
    tilted: false,
    heading: 0,
    northLocked: true,
    blockedPulse: true,
  });
  await nextTick();
  assert.equal(north.classList.contains('is-blocked-pulse'), true);
  assert.equal(north.getAttribute('data-blocked-pulse'), 'true');

  // State B: Unlocked at 0° (distinct from locked!)
  store.publishCamera({ tilted: false, heading: 0, northLocked: false });
  await nextTick();
  assert.equal(north.getAttribute('aria-pressed'), 'false');
  assert.equal(north.getAttribute('data-north-locked'), 'false');
  assert.equal(north.getAttribute('data-north-up'), 'true');
  assert.equal(north.getAttribute('aria-label'), 'North lock');
  assert.equal(north.getAttribute('title'), 'Lock north-up');
  assert.equal(north.classList.contains('is-blocked-pulse'), false);

  // State A: Unlocked and rotated to 47°
  store.publishCamera({ tilted: false, heading: 47, northLocked: false });
  await nextTick();
  assert.equal(north.getAttribute('aria-pressed'), 'false');
  assert.equal(north.getAttribute('data-north-locked'), 'false');
  assert.equal(north.getAttribute('data-north-up'), 'false');
  assert.equal(north.style.getPropertyValue('--camera-heading'), '47deg');
  assert.equal(
    north.getAttribute('aria-label'),
    'North lock. Current heading 47 degrees',
  );
  assert.equal(north.getAttribute('title'), 'Reset to north');

  // Clicking routes through toggleNorthLock when connected.
  north.click();
  assert.deepEqual(calls, ['toggleNorthLock']);
});

test('a clear under way marks the button busy and keeps it focusable', async (t) => {
  const { store, token } = mount(t);
  const clear = $('clear-selected-layers');
  assert.equal(clear.getAttribute('aria-label'), 'Clear selected data layers');
  assert.equal(clear.hasAttribute('aria-busy'), false);
  store.publishClearBusy(token, true);
  await nextTick();
  assert.equal(clear.getAttribute('aria-busy'), 'true');
  assert.equal(clear.getAttribute('aria-disabled'), 'true');
  assert.equal(
    clear.getAttribute('aria-label'),
    'Clearing selected data layers',
  );
  assert.equal(clear.disabled, false);
  store.publishClearBusy(token, false);
  await nextTick();
  assert.equal(clear.getAttribute('aria-busy'), 'false');
  assert.equal(clear.getAttribute('aria-label'), 'Clear selected data layers');
  // The button shows the clear of the owner that answers it: a newer one's,
  // then the older one's again once the newer goes.
  store.publishClearBusy(token, true);
  const newer = store.connect({ clear() {} });
  await nextTick();
  assert.equal(clear.hasAttribute('aria-busy'), false);
  store.publishClearBusy(newer, false);
  await nextTick();
  assert.equal(clear.getAttribute('aria-busy'), 'false');
  store.detach(newer);
  await nextTick();
  assert.equal(clear.getAttribute('aria-busy'), 'true');
  // A shell disposed mid-clear hands the next one a bar that is not busy.
  store.detach(token);
  await nextTick();
  assert.equal(clear.hasAttribute('aria-busy'), false);
  assert.equal(clear.hasAttribute('aria-disabled'), false);
  assert.equal(clear.getAttribute('aria-label'), 'Clear selected data layers');
});

test('a detached owner no longer answers', (t) => {
  const { calls, store } = mount(t);
  const token = store.connect({ share: () => calls.push('newer share') });
  $('share-btn').click();
  store.detach(token);
  $('share-btn').click();
  assert.deepEqual(calls, ['newer share', 'share']);
});

test('the same camera state again changes nothing', () => {
  const store = useGlobeActionsStore(createPinia());
  store.publishCamera({ tilted: true, heading: 12 });
  const kept = store.camera;
  store.publishCamera({ tilted: true, heading: 12 });
  assert.equal(store.camera, kept);
  store.publishCamera({ tilted: true, heading: 13 });
  assert.notEqual(store.camera, kept);
  assert.deepEqual(store.camera, { tilted: true, heading: 13 });
});

test('a reset under way relabels the reset button for its owner', async (t) => {
  const { store, token } = mount(t);
  const reset = $('reset-globe-view');
  assert.equal(reset.getAttribute('aria-label'), 'Reset to full globe view');
  store.publishResetting(token, true);
  await nextTick();
  assert.equal(
    reset.getAttribute('aria-label'),
    'Resetting to full globe view',
  );
  assert.equal(store.clearBusy, null, 'a reset is not a clear');
  store.detach(token);
  await nextTick();
  assert.equal(reset.getAttribute('aria-label'), 'Reset to full globe view');
});

test('the cockpit reset asks the reset owner and shows its reset', async (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useGlobeActionsStore(pinia);
  const calls = [];
  const token = store.connect({ reset: () => calls.push('reset') });
  const app = createApp(CockpitView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const reset = $('cockpit-reset-globe');
  assert.equal(
    reset.getAttribute('aria-label'),
    'Reset cockpit to full globe view',
  );
  reset.click();
  assert.deepEqual(calls, ['reset']);
  store.publishResetting(token, true);
  await nextTick();
  assert.equal(
    reset.getAttribute('aria-label'),
    'Resetting cockpit to full globe view',
  );
});

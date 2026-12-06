import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { computed, createApp, h, nextTick, ref, Teleport } from 'vue';
import { stickyTeleportTarget } from './radioContext.js';

// ContextView.vue's mini-player Teleport: Cockpit Radio slot or dock footer,
// disabled while neither shows.
test('the mini player follows the dock after Cockpit Radio closed', async (t) => {
  document.body.innerHTML =
    '<div id="cockpit-radio-mini"></div><div id="context-mini-foot"></div><div id="app"></div>';
  const cockpitRadioOpen = ref(false);
  const docked = ref(false);
  const disabled = computed(() => !cockpitRadioOpen.value && !docked.value);
  const to = stickyTeleportTarget(
    () =>
      cockpitRadioOpen.value ? '#cockpit-radio-mini' : '#context-mini-foot',
    () => disabled.value,
  );
  const app = createApp({
    render: () =>
      h(Teleport, { to: to.value, disabled: disabled.value, defer: true }, [
        h('span', { id: 'player' }),
      ]),
  });
  app.mount('#app');
  t.after(() => app.unmount());
  const parent = () => document.getElementById('player').parentElement.id;
  await nextTick();
  cockpitRadioOpen.value = true;
  await nextTick();
  assert.equal(parent(), 'cockpit-radio-mini');
  cockpitRadioOpen.value = false;
  await nextTick();
  docked.value = true;
  await nextTick();
  assert.equal(parent(), 'context-mini-foot');
  docked.value = false;
  await nextTick();
  cockpitRadioOpen.value = true;
  await nextTick();
  assert.equal(parent(), 'cockpit-radio-mini');
});

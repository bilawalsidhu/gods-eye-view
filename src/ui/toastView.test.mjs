// src/ui/toastView.test.mjs — the page toast renders what its owners'
// createToast() publish, each owner on its own timer.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useStatusStore } from './stores/status.js';
import { createToast } from './toast.js';
import SceneChromeView from './views/SceneChromeView.vue';

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(SceneChromeView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const store = useStatusStore(pinia);
  const toast = () => document.getElementById('toast');
  return { store, toast };
}

test('a toast shows its message, then fades out keeping its text', async (t) => {
  const { store, toast } = fixture(t);
  assert.equal(toast().textContent, '');
  assert.equal(toast().classList.contains('visible'), false);
  const owner = createToast({ durationMs: 2000, store });
  owner.show('Link copied');
  await nextTick();
  assert.equal(toast().textContent, 'Link copied');
  assert.equal(toast().classList.contains('visible'), true);
  assert.equal(toast().getAttribute('role'), 'status');
  t.mock.timers.tick(1999);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), true);
  t.mock.timers.tick(1);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), false);
  assert.equal(toast().textContent, 'Link copied');
});

test('a newer toast restarts the time, and another owner hides it on its own time', async (t) => {
  const { store, toast } = fixture(t);
  const shell = createToast({ durationMs: 2000, store });
  const scenes = createToast({ durationMs: 2600, store });
  scenes.show('Scene not saved');
  t.mock.timers.tick(1000);
  shell.show('Saved');
  t.mock.timers.tick(1600);
  await nextTick();
  assert.equal(toast().textContent, 'Saved');
  assert.equal(toast().classList.contains('visible'), false);
  shell.show('Again');
  scenes.cancel();
  shell.hide();
  await nextTick();
  assert.equal(toast().classList.contains('visible'), false);
  assert.equal(toast().textContent, 'Again');
  t.mock.timers.tick(5000);
  assert.equal(store.toast.text, 'Again');
  assert.equal(store.toast.visible, false);
});

test('a repeated message is written again so the live region announces it', async (t) => {
  const { store, toast } = fixture(t);
  const owner = createToast({ durationMs: 2000, store });
  owner.show('Fly to a POI first');
  await nextTick();
  const textNode = () => toast().querySelector('.toast-text').firstChild;
  const first = textNode();
  t.mock.timers.tick(2000);
  await nextTick();
  assert.ok(textNode() === first, 'fading out leaves the text alone');
  owner.show('Fly to a POI first');
  await nextTick();
  assert.equal(toast().textContent, 'Fly to a POI first');
  assert.ok(textNode() !== first, 'the repeat is a new text node');
  assert.equal(toast().classList.contains('visible'), true);
});

test('an action toast renders a button, resists stale timers from other owners, and supports hold/release', async (t) => {
  const { store, toast } = fixture(t);
  const plain = createToast({ durationMs: 1000, store });
  const smart = createToast({ durationMs: 7000, store });

  plain.show('Plain notice');
  await nextTick();
  assert.equal(toast().querySelector('.toast-action'), null);
  assert.equal(toast().classList.contains('has-action'), false);

  let undone = 0;
  smart.show('Metro view · Transit on', {
    action: {
      label: 'Undo',
      run: () => {
        undone += 1;
        smart.hide();
      },
    },
  });
  await nextTick();
  assert.equal(toast().classList.contains('has-action'), true);
  assert.equal(
    toast().querySelector('.toast-text').textContent,
    'Metro view · Transit on',
  );
  const btn = toast().querySelector('.toast-action');
  assert.ok(btn);
  assert.equal(btn.textContent, 'Undo');
  assert.equal(btn.disabled, false);

  // Another owner's stale timer must not hide the action toast.
  t.mock.timers.tick(1000);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), true);

  // Holding pauses the 7 s timer; releasing grants at least 2 s.
  t.mock.timers.tick(5500); // 500 ms remaining
  smart.hold();
  t.mock.timers.tick(10_000);
  await nextTick();
  assert.equal(
    toast().classList.contains('visible'),
    true,
    'stayed visible while held',
  );
  smart.release();
  t.mock.timers.tick(1999);
  await nextTick();
  assert.equal(
    toast().classList.contains('visible'),
    true,
    'release keeps at least 2 s',
  );
  t.mock.timers.tick(1);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), false);

  // Clicking the button runs the action; a newer show() replaces the action toast.
  smart.show('City view · Bike Share on', {
    action: {
      label: 'Undo',
      run: () => {
        undone += 1;
        smart.hide();
      },
    },
  });
  await nextTick();
  toast().querySelector('.toast-action').click();
  await nextTick();
  assert.equal(undone, 1);
  assert.equal(toast().classList.contains('visible'), false);

  smart.show('City view · Bike Share on', {
    action: { label: 'Undo', run: () => {} },
  });
  plain.show('Replaced', { durationMs: 10_000 });
  await nextTick();
  assert.equal(toast().textContent, 'Replaced');
  assert.equal(toast().querySelector('.toast-action'), null);
  // The replaced action toast's 7 s timer must not hide the newer plain toast.
  t.mock.timers.tick(7000);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), true);

  // #17: In-place update on a held toast preserves the hold under a stationary pointer.
  smart.show('Regional view · Fire Perimeters on · Satellites off', {
    action: { label: 'Undo', run: () => {} },
  });
  await nextTick();
  smart.hold();
  smart.show(
    'Regional view · Fire Perimeters, Active Fires on · Satellites off',
    { action: { label: 'Undo', run: () => {} } },
  );
  await nextTick();
  t.mock.timers.tick(10_000);
  await nextTick();
  assert.equal(
    toast().classList.contains('visible'),
    true,
    'merged toast stays held until release()',
  );
  smart.release();
  t.mock.timers.tick(7000);
  await nextTick();
  assert.equal(toast().classList.contains('visible'), false);
});

test('a dialog holds even a new Undo until the last pointer or focus leaves', async (t) => {
  const { store, toast } = fixture(t);
  const dialog = document.body.appendChild(document.createElement('dialog'));
  t.after(() => dialog.remove());
  const settle = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  };
  const owner = createToast({ durationMs: 5000, store });
  dialog.setAttribute('open', '');
  await settle();
  owner.show('Back to Live', { action: { label: 'Undo', run() {} } });
  await nextTick();
  t.mock.timers.tick(6000);
  assert.equal(store.toast.visible, true);
  toast().dispatchEvent(new Event('pointerenter'));
  toast().dispatchEvent(new Event('focusin'));
  dialog.removeAttribute('open');
  await settle();
  toast().dispatchEvent(new Event('pointerleave'));
  t.mock.timers.tick(6000);
  assert.equal(store.toast.visible, true);
  toast().dispatchEvent(new Event('focusout'));
  t.mock.timers.tick(4999);
  assert.equal(store.toast.visible, true);
  t.mock.timers.tick(1);
  assert.equal(store.toast.visible, false);
});

test('a notice whose button is gone does not hold the next one', async (t) => {
  const { store, toast } = fixture(t);
  const owner = createToast({ durationMs: 5000, store });
  owner.show('Back to Live', {
    action: { label: 'Undo', run: () => owner.hide() },
  });
  await nextTick();
  toast().dispatchEvent(new Event('focusin'));
  // The button goes with no focusout, as a browser may do.
  toast().querySelector('.toast-action').click();
  await nextTick();
  assert.equal(store.toast.visible, false);
  owner.show('Metro view', { action: { label: 'Undo', run() {} } });
  await nextTick();
  t.mock.timers.tick(5000);
  assert.equal(store.toast.visible, false);
});

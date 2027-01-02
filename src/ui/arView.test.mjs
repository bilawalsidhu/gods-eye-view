// src/ui/arView.test.mjs — the AR view's screen over its store: what each
// state says and offers, the way out, and where the focus goes.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useArStore } from './stores/ar.js';
import ArView from './views/panels/ArView.vue';

const OFF = {
  supported: true,
  phase: 'off',
  problem: null,
  empty: false,
  stream: null,
  correction: 0,
};

function mount(t) {
  document.body.replaceChildren();
  const opener = document.body.appendChild(document.createElement('button'));
  opener.id = 'ar-view-btn';
  const pinia = createPinia();
  const store = useArStore(pinia);
  const calls = [];
  store.connect({
    start: () => calls.push('start'),
    stop: () => calls.push('stop'),
    correct: (value) => calls.push(['correct', Number(value)]),
  });
  const app = createApp(ArView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return {
    calls,
    async show(change) {
      store.publish({ ...OFF, ...change });
      await nextTick();
    },
  };
}
const panel = () => document.getElementById('ar-view');
const status = () => panel().querySelector('[role="status"]').textContent;
const labels = () =>
  [...panel().querySelectorAll('button')].map((b) => b.textContent.trim());
const escape = () =>
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
  );

test('closed, it draws nothing and leaves Escape alone', async (t) => {
  const { calls, show } = mount(t);
  await show({});
  assert.equal(panel(), null);
  assert.equal(escape(), true, 'not prevented');
  assert.deepEqual(calls, []);
});

test('each state says what it waits for, and the slider comes with the view', async (t) => {
  const { calls, show } = mount(t);
  await show({ phase: 'starting' });
  assert.match(status(), /Allow the camera/);
  assert.equal(document.getElementById('ar-camera'), null);
  await show({ phase: 'compass', stream: new MediaStream() });
  assert.match(status(), /find north/);
  assert.ok(document.getElementById('ar-camera'));
  assert.equal(panel().querySelector('input'), null);
  await show({
    phase: 'on',
    stream: new MediaStream(),
    empty: true,
    correction: -12,
  });
  assert.match(status(), /No layers are on/);
  assert.match(panel().querySelector('output').textContent, /^[-−]12°$/);
  const slider = panel().querySelector('input');
  slider.value = '20';
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  assert.deepEqual(calls, [['correct', 20]]);
  await show({ phase: 'on', stream: new MediaStream() });
  assert.equal(status(), '');
});

test('a refusal is named and can be tried again or closed', async (t) => {
  const { calls, show } = mount(t);
  await show({ problem: 'location' });
  assert.match(status(), /location is off or blocked/);
  assert.deepEqual(labels(), ['Try again', 'Close']);
  for (const button of panel().querySelectorAll('button')) button.click();
  escape();
  assert.deepEqual(calls, ['start', 'stop', 'stop']);
});

test('the focus goes to the way out, and back to the button that opened it', async (t) => {
  const { calls, show } = mount(t);
  document.getElementById('ar-view-btn').focus();
  await show({ phase: 'starting' });
  assert.equal(document.activeElement.textContent.trim(), 'Exit AR');
  assert.equal(escape(), false, 'the key is used up');
  assert.deepEqual(calls, ['stop']);
  await show({});
  assert.equal(document.activeElement.id, 'ar-view-btn');
});

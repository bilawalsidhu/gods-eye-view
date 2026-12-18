import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useStoriesStore } from './stores/stories.js';
import { storyById } from '../stories/catalog.js';
import StoryScreen from './views/stories/StoryScreen.vue';
import StoriesView from './views/StoriesView.vue';

test('the announcement stays unread when a lazy Stories open resolves to false', async (t) => {
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useStoriesStore(pinia);
  let allowed = false;
  store.connect({ open: async () => allowed });
  const app = createApp(StoriesView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    localStorage.removeItem('gevStoriesPopSeen');
  });

  const entry = host.querySelector('#hStories');
  entry.click();
  await nextTick();
  assert.equal(localStorage.getItem('gevStoriesPopSeen'), null);
  assert.ok(host.querySelector('#hPop'));

  allowed = true;
  entry.click();
  await nextTick();
  assert.equal(localStorage.getItem('gevStoriesPopSeen'), '1');
});

test('the Stories announcement can be dismissed by keyboard and returns focus', async (t) => {
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  useStoriesStore(pinia).connect({ open: async () => true });
  const app = createApp(StoriesView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    localStorage.removeItem('gevStoriesPopSeen');
  });

  await nextTick();
  const button = host.querySelector('#hPop .row button:last-child');
  button.focus();
  assert.equal(document.activeElement, button);
  button.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await nextTick();
  assert.equal(host.querySelector('#hPop'), null);
  assert.equal(document.activeElement, host.querySelector('#hStories'));
  assert.equal(localStorage.getItem('gevStoriesPopSeen'), '1');
});

/** A box for getBoundingClientRect stubs. */
const rect = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
  x: left,
  y: top,
});

for (const [name, box, closes] of [
  [
    'focus moving onto a control under the first-visit card closes it',
    rect(120, 20, 40, 30),
    true,
  ],
  [
    'focus on a control beside the first-visit card keeps it',
    rect(400, 20, 40, 30),
    false,
  ],
])
  test(name, async (t) => {
    const host = document.body.appendChild(document.createElement('div'));
    const outside = document.body.appendChild(document.createElement('button'));
    const pinia = createPinia();
    useStoriesStore(pinia).connect({ open: async () => true });
    const app = createApp(StoriesView).use(pinia);
    app.mount(host);
    t.after(() => {
      app.unmount();
      host.remove();
      outside.remove();
      localStorage.removeItem('gevStoriesPopSeen');
    });

    await nextTick();
    const pop = host.querySelector('#hPop');
    assert.ok(pop);
    pop.getBoundingClientRect = () => rect(100, 0, 260, 180);
    outside.getBoundingClientRect = () => box;
    outside.focus();
    await nextTick();
    assert.equal(host.querySelector('#hPop') === null, closes);
    assert.equal(
      localStorage.getItem('gevStoriesPopSeen'),
      closes ? '1' : null,
    );
  });

for (const [name, setup] of [
  [
    'a first-visit card hidden behind onboarding survives focus on a control under it',
    (pop) => {
      pop.style.visibility = 'hidden';
    },
  ],
  [
    'focus inside the first-run launcher keeps the first-visit card',
    (pop, control) => {
      const launcher = document.body.appendChild(document.createElement('div'));
      launcher.id = 'first-run-launcher';
      launcher.appendChild(control);
      return () => launcher.remove();
    },
  ],
])
  test(name, async (t) => {
    const host = document.body.appendChild(document.createElement('div'));
    const control = document.body.appendChild(document.createElement('button'));
    const pinia = createPinia();
    useStoriesStore(pinia).connect({ open: async () => true });
    const app = createApp(StoriesView).use(pinia);
    app.mount(host);
    let undo;
    t.after(() => {
      app.unmount();
      host.remove();
      control.remove();
      undo?.();
      localStorage.removeItem('gevStoriesPopSeen');
    });

    await nextTick();
    const pop = host.querySelector('#hPop');
    assert.ok(pop);
    pop.getBoundingClientRect = () => rect(100, 0, 260, 180);
    control.getBoundingClientRect = () => rect(120, 20, 40, 30);
    undo = setup(pop, control);
    control.focus();
    await nextTick();
    assert.ok(host.querySelector('#hPop'));
    assert.equal(localStorage.getItem('gevStoriesPopSeen'), null);
  });

test('the story screen previews a drag and seeks once on release', async (t) => {
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useStoriesStore(pinia);
  const builtIn = storyById('gev:flights-radar');
  const first = builtIn.chapters[0];
  const story = {
    ...builtIn,
    durationMs: 24000,
    chapters: [first, { ...first, id: 'second', wallMs: 12000 }],
  };
  const seeks = [];
  store.connect(
    {
      seek(ms) {
        seeks.push(ms);
        store.playback.wallMs = ms;
      },
    },
    [story],
  );
  const app = createApp(StoryScreen, { story }).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });

  const track = host.querySelector('#tlTrack');
  track.getBoundingClientRect = () => ({ left: 0, width: 400 });
  const pointer = (type, clientX) =>
    track.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX }));
  const progress = () => Number(track.getAttribute('aria-valuenow'));
  const before = progress();
  pointer('pointerdown', 45);
  pointer('pointermove', 60);
  pointer('pointermove', 80);
  await nextTick();
  const preview = progress();
  assert.ok(preview > before);
  assert.deepEqual(seeks, []);
  pointer('pointerup', 80);
  await nextTick();
  assert.equal(seeks.length, 1);
  assert.equal(progress(), preview);
  assert.equal(progress(), Math.round((seeks[0] / story.durationMs) * 100));

  pointer('pointerdown', 300);
  await nextTick();
  assert.notEqual(progress(), preview);
  pointer('pointercancel', 300);
  await nextTick();
  assert.equal(progress(), preview);
  assert.equal(seeks.length, 1);
  track.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
  await nextTick();
  assert.equal(track.querySelector('.tl-seg.now')?.dataset.k, '1');
  track.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }));
  await nextTick();
  assert.equal(track.querySelector('.tl-seg.now')?.dataset.k, '0');
  assert.deepEqual(seeks.slice(1), [23990, first.wallMs + 1]);
});

test('closing Stories hands the credit line back to GEV', async (t) => {
  const root = document.documentElement.style;
  root.setProperty('--gs-credit-bottom', '40px');
  root.setProperty('--gs-credit-left', '12px');
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useStoriesStore(pinia);
  store.connect({ open: async () => true });
  const app = createApp(StoriesView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  await nextTick();
  assert.equal(root.getPropertyValue('--gs-credit-bottom'), '');
  assert.equal(root.getPropertyValue('--gs-credit-left'), '');
  store.mode = 'explore';
  await nextTick();
  await nextTick();
  // No await between these and the close: a pending explore retry cannot
  // clear them first, so only the close can.
  root.setProperty('--gs-credit-bottom', '40px');
  root.setProperty('--gs-credit-left', '12px');
  assert.equal(root.getPropertyValue('--gs-credit-bottom'), '40px');
  assert.equal(root.getPropertyValue('--gs-credit-left'), '12px');
  store.mode = 'closed';
  await nextTick();
  await nextTick();
  assert.equal(root.getPropertyValue('--gs-credit-bottom'), '');
  assert.equal(root.getPropertyValue('--gs-credit-left'), '');
});

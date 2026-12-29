import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('the announcement waits behind a dialog, and once seen a dialog closes it for the visit', async (t) => {
  // A MutationObserver reports in a microtask.
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  const mount = () => {
    const host = document.body.appendChild(document.createElement('div'));
    const pinia = createPinia();
    useStoriesStore(pinia).connect({ open: async () => false });
    const app = createApp(StoriesView).use(pinia);
    app.mount(host);
    return { host, unmount: () => (app.unmount(), host.remove()) };
  };
  const unread = () => localStorage.getItem('gevStoriesPopSeen') === null;
  localStorage.removeItem('gevStoriesPopSeen');
  t.after(() => localStorage.removeItem('gevStoriesPopSeen'));
  // Any dialog: a kit dialog, or a sheet with the dialog role (the welcome,
  // the keys dialog).
  const dialogs = document.body.appendChild(document.createElement('div'));
  dialogs.innerHTML =
    '<dialog></dialog><aside id="first-run-launcher" role="dialog"></aside>';
  const [native, sheet] = dialogs.children;

  // Not seen yet: it waits while a dialog is open, then shows.
  const first = mount();
  const pop = () => first.host.querySelector('#hPop');
  await settle();
  assert.equal(pop(), null, 'it does not open over the welcome');
  // Another dialog opening and closing meanwhile changes nothing.
  native.setAttribute('open', '');
  await settle();
  native.removeAttribute('open');
  await settle();
  assert.equal(pop(), null, 'still waiting: the welcome is open');
  sheet.hidden = true;
  await settle();
  assert.ok(pop(), 'it shows once no dialog is open');
  assert.ok(unread());

  // Seen: a dialog that opens closes it, and it stays closed afterwards.
  native.setAttribute('open', '');
  await settle();
  assert.equal(pop(), null, 'a dialog closes it');
  assert.ok(first.host.querySelector('#hStories'), 'the Stories button stays');
  native.removeAttribute('open');
  await settle();
  assert.equal(pop(), null, 'it does not come back when the dialog closes');
  sheet.hidden = false;
  await settle();
  sheet.hidden = true;
  await settle();
  assert.equal(pop(), null, 'nor after another dialog');
  // It was never marked read: the next visit shows it again.
  assert.ok(unread());
  first.unmount();
  const next = mount();
  await settle();
  assert.ok(next.host.querySelector('#hPop'), 'the next visit shows it');
  next.unmount();
  dialogs.remove();
  // On a phone the Stories button gives way to a dialog by the same
  // signal's root class.
  assert.match(
    readFileSync(
      new URL('./styles/stories-entry.css', import.meta.url),
      'utf8',
    ),
    /html\.dialog-open body\.mobile-shell #gev-stories \.gs-entry,\s*html\.dialog-open #gev-stories \.gs-pop \{\s*display: none;/,
  );
});

test('right to left, the Stories button and its card count from the line’s end', async (t) => {
  localStorage.removeItem('gevStoriesPopSeen');
  const corner = document.body.appendChild(document.createElement('div'));
  corner.id = 'style-indicator';
  // The readout is at the top left there, 36px from the edge.
  corner.getBoundingClientRect = () => ({
    left: 36, right: 86, top: 32, bottom: 68, width: 50, height: 36,
  });
  document.documentElement.dir = 'rtl';
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  useStoriesStore(pinia).connect({ open: async () => false });
  const app = createApp(StoriesView).use(pinia);
  t.after(() => {
    app.unmount();
    host.remove();
    corner.remove();
    document.documentElement.dir = '';
    localStorage.removeItem('gevStoriesPopSeen');
  });
  app.mount(host);
  await nextTick();
  const style = (id) => host.querySelector(id).getAttribute('style');
  // The card is placed once it is drawn and measured.
  await nextTick();
  await nextTick();
  assert.match(style('#hStories'), /inset-inline-end: 96px/);
  // 96px, the button (110px when it cannot be measured) and a 12px gap.
  assert.match(style('#hPop'), /inset-inline-end: 218px/);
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

test('the first-visit card clears the inward edge of Context, and waits when no room is left', async () => {
  const { popPlacement } = await import('../stories/format.js');
  const entry = { top: 32, right: 154 };
  // Right to left the caller mirrors the boxes, so one direction is both.
  const context = rect(642, 137, 330, 420);
  const layout = { size: 300, height: 212, obstacles: [context] };
  assert.deepEqual(popPlacement(entry, 109, null, 1024, layout), {
    top: 32,
    right: 390,
  });
  layout.obstacles.push(rect(100, 191, 295, 349));
  assert.equal(popPlacement(entry, 109, null, 1024, layout).blocked, true);
});

test('the first-visit announcement stays still with reduced motion', () => {
  const css = readFileSync(
    new URL('./styles/stories-entry.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*#gev-stories \.h-pop[^{]*\{\s*animation: none;/,
  );
});

test('a first visit waits for a gap clear of rail controls and Share beside Context', async (t) => {
  const width = globalThis.innerWidth;
  globalThis.innerWidth = 721;
  const host = document.body.appendChild(document.createElement('div'));
  const chrome = document.body.appendChild(document.createElement('div'));
  chrome.innerHTML = `
    <div id="right-context-rail"><aside data-panel-id="context"></aside></div>
    <div class="gev-panel-rail"><button class="ui-rail__item"><span class="ui-rail__label"></span></button></div>
    <div id="top-center-actions"></div>`;
  chrome.querySelector('aside').getBoundingClientRect = () =>
    rect(339, 207, 330, 602);
  const pinia = createPinia();
  useStoriesStore(pinia).connect({ open: async () => false });
  const app = createApp(StoriesView).use(pinia);
  t.after(() => {
    app.unmount();
    host.remove();
    chrome.remove();
    globalThis.innerWidth = width;
    localStorage.removeItem('gevStoriesPopSeen');
  });
  app.mount(host);
  await nextTick();
  const pop = host.querySelector('#hPop');
  pop.getBoundingClientRect = () => rect(31, 32, 300, 212);
  for (const [selector, box] of [
    ['.ui-rail__item', rect(57, 212, 32, 32)],
    ['.ui-rail__label', rect(100, 212, 150, 32)],
    ['#top-center-actions', rect(255, 72, 212, 36)],
  ]) {
    const control = chrome.querySelector(selector);
    control.getBoundingClientRect = () => box;
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    assert.ok(pop.classList.contains('gs-pop-blocked'), selector);
    control.getBoundingClientRect = () => rect(0, 0, 0, 0);
  }
  assert.equal(localStorage.getItem('gevStoriesPopSeen'), null);
  window.dispatchEvent(new Event('resize'));
  await nextTick();
  assert.ok(!pop.classList.contains('gs-pop-blocked'));
});

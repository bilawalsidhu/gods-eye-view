import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import LiveTvView from './views/LiveTvView.vue';
import { useLiveTvStore } from './stores/liveTv.js';

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useLiveTvStore(pinia);
  const calls = [];
  store.connect(
    new Proxy(
      {},
      {
        get: (_, name) => (...args) => calls.push([name, ...args]),
      },
    ),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(LiveTvView) });
  app.use(pinia).mount(host);
  t.after(() => app.unmount());
  store.publish({
    open: true,
    collapsed: false,
    resizing: false,
    style: {},
    countries: [
      { code: 'FR', name: 'France', count: 1 },
      { code: 'US', name: 'United States', count: 1 },
    ],
    countryCode: 'FR',
    loading: false,
    playbackState: 'idle',
    playbackError: '',
    error: '',
    panelError: '',
    currentChannel: null,
    channels: [
      {
        id: 'fr24.fr',
        name: 'France 24',
        countryCode: 'FR',
        categories: ['news'],
        streams: [{ quality: '1080p', labels: [], geoBlocked: false }],
      },
    ],
    categories: ['news'],
    category: 'all',
    query: '',
    muted: false,
    volume: 0.5,
    totalChannels: 1,
  });
  return { calls, store };
}

test('Live TV browser and playback controls dispatch their selected actions', async (t) => {
  const { calls } = mount(t);
  await nextTick();

  const country = document.querySelector('.live-tv__filters select');
  country.value = 'US';
  country.dispatchEvent(new Event('change', { bubbles: true }));
  const search = document.querySelector('.live-tv__search input');
  search.value = 'France';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  [...document.querySelectorAll('.live-tv__categories button')]
    .find((button) => button.textContent.trim() === 'News')
    .click();
  document.querySelector('.live-tv__channel').click();
  document.querySelector('[aria-label="Next TV channel"]').click();
  document.querySelector('[aria-label="Mute Live TV"]').click();
  const volume = document.querySelector('.live-tv__volume input');
  volume.value = '0.25';
  volume.dispatchEvent(new Event('input', { bubbles: true }));

  assert.deepEqual(calls, [
    ['set-country', 'US'],
    ['search', 'France'],
    ['category', 'news'],
    ['play-channel', 'fr24.fr'],
    ['next'],
    ['mute'],
    ['volume', 0.25],
  ]);
});

test('Live TV floating window exposes minimize, dock, drag, resize and close controls', async (t) => {
  const { calls } = mount(t);
  await nextTick();

  document.querySelector('[aria-label="Minimize Live TV"]').click();
  document.querySelector('[aria-label="Dock or reset Live TV player"]').click();
  const header = document.querySelector('.live-tv__header');
  header.dispatchEvent(
    new MouseEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 20,
      clientY: 30,
    }),
  );
  header.dispatchEvent(
    new MouseEvent('pointermove', {
      bubbles: true,
      clientX: 40,
      clientY: 50,
    }),
  );
  header.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
  document
    .querySelector('.live-tv__resize-handle--se')
    .dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 100,
      }),
    );
  document.querySelector('[aria-label="Close Live TV"]').click();

  assert.deepEqual(calls, [
    ['minimize'],
    ['dock'],
    ['move-start', { x: 20, y: 30 }],
    ['pointermove', { x: 40, y: 50 }],
    ['pointerend'],
    ['resize-start', 'se', { x: 100, y: 100 }],
    ['close'],
  ]);
});

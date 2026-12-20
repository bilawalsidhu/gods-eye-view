import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTvLayer } from './index.js';

const catalog = {
  updatedAt: '2024-01-01T00:00:00.000Z',
  countries: [
    {
      code: 'FR',
      channels: [
        {
          id: 'fr24.fr',
          name: 'France 24',
          countryCode: 'FR',
          categories: ['news'],
          network: '',
          logo: '',
          streams: [
            {
              url: 'https://cdn.example.org/fr24.m3u8',
              quality: '1080p',
              labels: [],
              status: 'online',
              geoBlocked: false,
            },
          ],
        },
        {
          id: 'fr-doc.fr',
          name: 'France Documentary',
          countryCode: 'FR',
          categories: ['documentary'],
          network: '',
          logo: '',
          streams: [
            {
              url: 'https://cdn.example.org/documentary.m3u8',
              quality: '720p',
              labels: [],
              status: 'online',
              geoBlocked: false,
            },
          ],
        },
      ],
    },
    {
      code: 'JP',
      channels: [
        {
          id: 'japan-news.jp',
          name: 'Japan News',
          countryCode: 'JP',
          categories: ['news'],
          network: '',
          logo: '',
          streams: [
            {
              url: 'https://cdn.example.org/japan.m3u8',
              quality: '720p',
              labels: [],
              status: 'online',
              geoBlocked: false,
            },
          ],
        },
      ],
    },
  ],
};

test('country selection, category search and markers stay synchronized with layer state', async () => {
  const published = [];
  const visible = [];
  const source = { getCatalog: async () => catalog };
  const layer = createLiveTvLayer({
    source,
    services: {
      overlays: {
        setOverlayEntries: (_id, entries) => published.push(entries),
        setOverlaySourceVisible: (_id, on) => visible.push(on),
        clearOverlaySource() {},
      },
    },
  });
  await layer.enable();
  assert.equal(layer.getUIState().enabled, true);
  assert.equal(layer.getUIState().countryCode, 'FR');
  assert.equal(published.at(-1).length, 2);

  const franceMarker = published.at(-1).find((entry) => entry.id === 'FR');
  assert.equal(franceMarker.title, 'FR · 2');
  assert.equal(franceMarker.activate(), true);
  assert.equal(layer.getUIState().countryCode, 'FR');

  assert.equal(layer.selectCountry('Japan'), true);
  assert.equal(layer.getUIState().countryCode, 'JP');
  layer.setCategory('news');
  layer.setSearch('Japan');
  assert.deepEqual(
    layer.getUIState().channels.map((channel) => channel.id),
    ['japan-news.jp'],
  );
  assert.equal(layer.findChannel('Japan News')?.id, 'japan-news.jp');
  await layer.disable();
  assert.equal(layer.getUIState().enabled, false);
  assert.equal(visible.at(-1), false);
  await layer.destroy();
});

test('playback confirms only a successfully started channel and cycles by filter', async () => {
  const played = [];
  const layer = createLiveTvLayer({
    source: { getCatalog: async () => catalog },
  });
  layer.setPlayer({
    async play(channel, stream) {
      played.push([channel.id, stream.quality]);
      return channel.id !== 'japan-news.jp';
    },
    async stop() {},
    async pause() {},
    async resume() {},
    setMuted() {},
    setVolume() {},
    muted: false,
    volume: 0.8,
  });
  await layer.enable();
  assert.equal(await layer.playChannel('fr24.fr'), true);
  assert.equal(layer.getUIState().playbackState, 'playing');
  assert.equal(layer.getUIState().currentChannel.id, 'fr24.fr');
  layer.selectCountry('JP');
  await assert.rejects(layer.playChannel('japan-news.jp'), /did not start playing/);
  assert.equal(layer.getUIState().playbackState, 'error');
  assert.deepEqual(played, [
    ['fr24.fr', '1080p'],
    ['japan-news.jp', '720p'],
  ]);
  assert.equal(await layer.stopPlayback(), true);
  assert.equal(layer.getUIState().playbackState, 'idle');
  await layer.destroy();
});

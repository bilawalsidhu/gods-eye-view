import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTvLayer } from '../layers/liveTv/index.js';
import { controlLiveTv } from './liveTvActions.js';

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
          streams: [
            {
              url: 'https://cdn.example.org/fr24.m3u8',
              quality: '1080p',
              labels: [],
            },
          ],
        },
      ],
    },
  ],
};

function setup({ failPlayback = false } = {}) {
  const layer = createLiveTvLayer({
    source: { getCatalog: async () => catalog },
  });
  layer.setPlayer({
    async play() {
      if (failPlayback) throw new Error('stream is offline');
      return true;
    },
    async stop() {},
    async pause() {},
    async resume() {},
    setMuted(value) {
      this.muted = value;
    },
    setVolume(value) {
      this.volume = value;
    },
    muted: false,
    volume: 0.8,
  });
  let enabled = false;
  const manager = {
    layers: { get: (id) => (id === 'live-tv' ? { module: layer } : null) },
    isEnabled: () => enabled,
    async setEnabled(_id, next) {
      if (next) await layer.enable();
      else await layer.disable();
      enabled = next;
      layer.setLifecyclePresentation({ enabled });
      return true;
    },
  };
  return { layer, manager };
}

test('voice/chat Live TV actions enable, tune a country/channel and confirm actual playback', async () => {
  const { layer, manager } = setup();
  const result = await controlLiveTv(manager, {
    action: 'play',
    country: 'France',
    category: 'news',
  });
  assert.equal(result.ok, true);
  assert.equal(result.channel, 'France 24');
  assert.equal(result.countryCode, 'FR');
  assert.equal(result.playbackState, 'playing');

  assert.equal((await controlLiveTv(manager, { action: 'mute' })).muted, true);
  assert.equal((await controlLiveTv(manager, { action: 'pause' })).playbackState, 'paused');
  assert.equal((await controlLiveTv(manager, { action: 'resume' })).playbackState, 'playing');
  assert.equal((await controlLiveTv(manager, { action: 'stop' })).playbackState, 'idle');
  assert.equal((await controlLiveTv(manager, { action: 'disable' })).layerEnabled, false);
  await layer.destroy();
});

test('voice/chat tool never reports a channel as playing when its stream fails', async () => {
  const { layer, manager } = setup({ failPlayback: true });
  const result = await controlLiveTv(manager, {
    action: 'play',
    channelQuery: 'France 24',
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /stream is offline/);
  assert.notEqual(result.playbackState, 'playing');
  await layer.destroy();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTvVideoPlayer } from './liveTvPlayer.js';

class FakeVideo extends EventTarget {
  constructor() {
    super();
    this.attributes = new Map();
    this.volume = 1;
    this.muted = false;
    this.paused = true;
    this.loads = 0;
  }
  canPlayType() {
    return 'maybe';
  }
  set src(value) {
    this.attributes.set('src', value);
  }
  get src() {
    return this.attributes.get('src') || '';
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  load() {
    this.loads++;
  }
  pause() {
    this.paused = true;
  }
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event('playing'));
  }
}

test('lazy native HLS playback resolves only after playing and releases media on stop', async () => {
  const video = new FakeVideo();
  let hlsImports = 0;
  const player = createLiveTvVideoPlayer(video, {
    loadHls: async () => {
      hlsImports++;
      return { default: { isSupported: () => false } };
    },
    timeoutMs: 100,
  });
  assert.equal(hlsImports, 0);
  assert.equal(
    await player.play(
      { id: 'fr24', name: 'France 24' },
      { url: 'https://cdn.example.org/live.m3u8' },
    ),
    true,
  );
  assert.equal(hlsImports, 1);
  assert.equal(video.src, 'https://cdn.example.org/live.m3u8');
  assert.equal(video.crossOrigin, 'anonymous');
  await player.stop();
  assert.equal(video.src, '');
  assert.equal(video.paused, true);
  await player.destroy();
});

test('reports browser autoplay failure instead of claiming playback succeeded', async () => {
  const video = new FakeVideo();
  video.play = async () => {
    throw new Error('NotAllowedError');
  };
  const player = createLiveTvVideoPlayer(video, {
    loadHls: async () => ({ default: { isSupported: () => false } }),
    timeoutMs: 100,
  });
  await assert.rejects(
    player.play(
      { id: 'channel', name: 'Channel' },
      { url: 'https://cdn.example.org/live.m3u8' },
    ),
    /Playback was blocked by the browser/,
  );
  await player.destroy();
});

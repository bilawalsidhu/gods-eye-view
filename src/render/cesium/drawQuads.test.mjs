import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuadSets } from './drawQuads.js';

/** A playing video as far as the quad sets read it, with frame callbacks. */
function playingVideo({ frameCallbacks = true } = {}) {
  const video = new globalThis.HTMLVideoElement();
  Object.assign(video, {
    paused: false,
    ended: false,
    readyState: 4,
    pending: new Map(),
    next: 1,
  });
  if (frameCallbacks) {
    video.requestVideoFrameCallback = (callback) => {
      video.pending.set(video.next, callback);
      return video.next++;
    };
    video.cancelVideoFrameCallback = (id) => video.pending.delete(id);
  }
  // A new frame presented: its waiting callback runs once.
  video.present = () => {
    const [id, callback] = [...video.pending][0];
    video.pending.delete(id);
    callback(0, {});
  };
  return video;
}

function setup(t) {
  const original = globalThis.HTMLVideoElement;
  globalThis.HTMLVideoElement = class {};
  t.after(() => {
    if (original === undefined) delete globalThis.HTMLVideoElement;
    else globalThis.HTMLVideoElement = original;
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const asked = [];
  const sets = createQuadSets({ requestRender: () => asked.push(now) });
  const record = (video, show = true) => ({
    kind: 'quads',
    spec: { show },
    host: { show: true },
    quads: new Map([
      ['q', { fill: { show: true }, source: video, uploadFrames: 0 }],
    ]),
  });
  return { sets, asked, record, advance: (ms) => (now += ms) };
}

test('a playing video asks one redraw per frame it presents, not every frame', (t) => {
  const { sets, asked, record, advance } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  // Until its first frame is reported it redraws each frame, so it never waits.
  assert.equal(sets.afterRender([quads]), true);
  assert.equal(video.pending.size, 1);
  video.present();
  assert.equal(sets.afterRender([quads]), false, 'no redraw asked each frame');
  asked.length = 0;
  video.present();
  assert.equal(asked.length, 1, 'one redraw for the frame');
  assert.equal(video.pending.size, 1, 'one callback waits at a time');
  advance(5000);
  assert.equal(sets.afterRender([quads]), false, 'still following its frames');
  video.paused = true;
  sets.afterRender([quads]);
  assert.equal(video.pending.size, 0, 'a paused video asks for nothing');
});

test('a video that reports no frame, or cannot, redraws every frame, as before', (t) => {
  const { sets, record, advance } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  for (let i = 0; i < 3; i++) {
    assert.equal(sets.afterRender([quads]), true);
    advance(1000);
  }
  const without = playingVideo({ frameCallbacks: false });
  assert.equal(sets.afterRender([record(without)]), true);
});

test('a hidden set lets its video frames go', (t) => {
  const { sets, record } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  sets.afterRender([quads]);
  assert.equal(video.pending.size, 1);
  quads.spec.show = false;
  assert.equal(sets.afterRender([quads]), false);
  assert.equal(video.pending.size, 0);
});

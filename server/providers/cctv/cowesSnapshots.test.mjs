import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchCctvImageFromUpstream, fetchWithinHost } from './media.js';

const id = 'gMERp9';
const latest = `https://webcam.io/webcams/${id}/latest.jpg`;
const dated = (cameraId) =>
  `https://assets13.webcam.io/w13/${cameraId}/20270102/024127-41bfda.jpg`;
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function mockFrames(...locations) {
  const calls = [];
  return {
    calls,
    async fetchImpl(url, init) {
      calls.push(url);
      assert.equal(init.redirect, 'manual');
      const location = locations.shift();
      return location
        ? Response.redirect(location)
        : new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } });
    },
  };
}

test('each Cowes latest snapshot accepts one CDN redirect for the same camera', async () => {
  for (const cameraId of [id, 'bzNeYP']) {
    const entry = `https://webcam.io/webcams/${cameraId}/latest.jpg`;
    const frames = mockFrames(dated(cameraId));
    const image = await fetchCctvImageFromUpstream(entry, frames);
    assert.deepEqual(image?.body, jpeg);
    assert.deepEqual(frames.calls, [entry, dated(cameraId)]);
  }
});

test('Cowes snapshots refuse alternate redirect destinations and further hops', async () => {
  for (const location of [
    dated('bzNeYP'),
    dated(id).replace('assets13.', 'assets12.'),
    dated(id).replace('/w13/', '/other/'),
    dated(id).replace('https:', 'http:'),
    dated(id).replace('webcam.io/', 'webcam.io:8443/'),
    `${dated(id)}?alternate=1`,
  ]) {
    const frames = mockFrames(location);
    assert.equal(await fetchCctvImageFromUpstream(latest, frames), null);
    assert.deepEqual(frames.calls, [latest]);
  }
  const frames = mockFrames(dated(id), dated(id));
  assert.equal(await fetchCctvImageFromUpstream(latest, frames), null);
  assert.deepEqual(frames.calls, [latest, dated(id)]);
});

test('other snapshots and the normal media relay cannot use the Cowes hop', async () => {
  const unlisted = 'https://webcam.io/webcams/Other/latest.jpg';
  const frames = mockFrames(dated('Other'));
  assert.equal(await fetchCctvImageFromUpstream(unlisted, frames), null);
  assert.deepEqual(frames.calls, [unlisted]);
  const relay = mockFrames(dated(id));
  assert.equal(await fetchWithinHost(latest, {}, relay.fetchImpl), null);
  assert.deepEqual(relay.calls, [latest]);
});

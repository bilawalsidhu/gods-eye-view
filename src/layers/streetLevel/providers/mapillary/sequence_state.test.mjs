import '../../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createMapillaryViewer } from './viewer.js';

// MapillaryJS 4.1.2 PlayService.stop() runs on its own when the sequence has no
// next edge, and SequenceComponent fires 'playing' with { playing: false }.
const fakeLibrary = `
class Sequence {
  constructor() { this.playing = false; this.plays = 0; this.stops = 0; this.listeners = new Map(); }
  on(type, cb) { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)).push(cb); }
  off(type, cb) { const l = this.listeners.get(type) ?? []; const i = l.indexOf(cb); if (i >= 0) l.splice(i, 1); }
  fire(type, event) { for (const cb of this.listeners.get(type) ?? []) cb(event); }
  play() { this.plays++; this.playing = true; this.fire('playing', { type: 'playing', playing: true }); }
  stop() { this.stops++; if (!this.playing) return; this.playing = false; this.fire('playing', { type: 'playing', playing: false }); }
  endOfSequence() { this.playing = false; this.fire('playing', { type: 'playing', playing: false }); }
}
export class Viewer {
  constructor() { globalThis.__seqViewer = this; this.sequence = new Sequence(); }
  on(type, cb) { (this.handlers ??= new Map()).set(type, [...(this.handlers.get(type) ?? []), cb]); }
  fire(type, event) { for (const cb of this.handlers?.get(type) ?? []) cb(event); }
  off() {} remove() {} resize() {} setRenderMode() {}
  getComponent(name) { return name === 'sequence' ? this.sequence : null; }
  async moveTo(id) { this.image = { id, sequenceId: 's', cameraType: 'perspective', lngLat: { lng: 2, lat: 48 } }; return this.image; }
  async getImage() { return this.image; }
  async getPointOfView() { return { bearing: 0 }; }
}
export class GraphDataProvider {}
export const RenderMode = { Fill: 1, Letterbox: 0 };
export const NavigationDirection = { Next: 'next', Prev: 'prev' };`;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'mapillary-js')
      return {
        url: 'data:text/javascript,' + encodeURIComponent(fakeLibrary),
        shortCircuit: true,
      };
    if (specifier.endsWith('mapillary.css'))
      return {
        url: 'data:text/javascript,export default {}',
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});
globalThis.fetch = async () => {
  throw new Error('offline');
};
test.after(() => {
  hooks.deregister();
  delete globalThis.__seqViewer;
});

test('playback state follows the sequence component when it stops on its own', async (t) => {
  const adapter = createMapillaryViewer({ source: { token: '' } });
  const host = document.body.appendChild(document.createElement('div'));
  t.after(() => {
    adapter.unmount();
    host.remove();
  });
  await adapter.mount(host);
  const seq = globalThis.__seqViewer.sequence;
  assert.equal(adapter.togglePlayback(), true, 'first press plays');
  assert.equal(seq.plays, 1);
  seq.endOfSequence(); // MapillaryJS stops itself at the last image
  assert.equal(
    adapter.isPlaying(),
    false,
    'adapter must report stopped after the sequence stopped itself',
  );
  assert.equal(
    adapter.togglePlayback(),
    true,
    'one press after the end must play again',
  );
  assert.equal(seq.plays, 2, 'the press must issue play, not another stop');
});

test("Previous and Next stay off until the image's sequence links have loaded", async (t) => {
  const adapter = createMapillaryViewer({ source: { token: '' } });
  const host = document.body.appendChild(document.createElement('div'));
  t.after(() => {
    adapter.unmount();
    host.remove();
  });
  await adapter.mount(host);
  const viewer = globalThis.__seqViewer;
  assert.equal(adapter.canStep(1), false);
  viewer.fire('sequenceedges', { status: { cached: false, edges: [] } });
  assert.equal(adapter.canStep(1), false);
  let changes = 0;
  adapter.onSequenceChange(() => changes++);
  viewer.fire('sequenceedges', {
    status: { cached: true, edges: [{ data: { direction: 'next' } }] },
  });
  assert.equal(adapter.canStep(1), true);
  assert.equal(adapter.canStep(-1), false);
  assert.ok(changes > 0);
});

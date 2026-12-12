// After a pass's Image, Inspect shows over any open card, at Recent Imagery's
// days, once the layer's readout is there.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import { imageryInInspect, showImageryInInspect } from './contextLists.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';

function listener() {
  const target = new EventTarget();
  const seen = [];
  target.addEventListener(CONTEXT_SHOW_VIEW_EVENT, (event) =>
    seen.push(event.detail),
  );
  return { target, seen };
}

test('Inspect is asked for Recent Imagery’s section once the readout shows', async (t) => {
  t.after(() => {
    imageryInInspect.value = false;
  });
  imageryInInspect.value = false;
  const { target, seen } = listener();
  const shown = showImageryInInspect({ target });
  await nextTick();
  assert.deepEqual(seen, [], 'nothing while the readout is not there');
  imageryInInspect.value = true;
  assert.equal(await shown, true);
  assert.deepEqual(seen, [
    { inspect: true, overview: true, section: 'recent-imagery' },
  ]);
});

test('a readout that never shows asks for nothing', async () => {
  imageryInInspect.value = false;
  const { target, seen } = listener();
  assert.equal(await showImageryInInspect({ target, timeoutMs: 20 }), false);
  assert.deepEqual(seen, []);
});

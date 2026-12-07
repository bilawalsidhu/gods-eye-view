// The tracked box over the map (src/data/trackedReadout.js) is a click
// target once Context is installed: it opens its item's card, reveals it and
// cues the card's controls, and changes no follow, camera or selection.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { installEntityContext } from './entityContextBridge.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { useOmnibarStore } from './stores/omnibar.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { bindRenderer } from '../render/rendererOf.js';
import { withEntityRecord } from '../data/entityRecords.js';
import { entityFollowTarget } from '../data/followed.js';
import {
  _setTrackedOverlayHostForTest,
  destroyTrackedReadout,
  initTrackedReadout,
  setTrackedReadoutActivation,
} from '../data/trackedReadout.js';
import {
  _resetSelectionForTest,
  claimSelection,
  currentSelection,
} from '../data/clickSelect.js';
import { clickCard, setClickCardHitTest } from '../data/pickRegistry.js';

/**
 * Context over a flight the camera follows with no card open (as a spoken
 * "track" leaves it), and the tracked box drawn over it.
 */
function trackedBox(t) {
  _resetSelectionForTest();
  const viewer = { scene: { pick: () => null, drillPick: () => [] } };
  const input = fakeInput(viewer);
  let followed = null;
  const listeners = new Set();
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => ({ heading: 0 }),
      on: (name, cb) => {
        if (name !== 'followChanged') return () => {};
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      get followed() {
        return followed;
      },
      follow(target) {
        followed = target;
        for (const cb of [...listeners]) cb();
      },
      flyToBounds: () => {},
      cancelFlight: () => {},
    },
  });
  const layer = {
    id: 'flights',
    enabled: true,
    module: {
      getAnalystRecords: () => [
        { id: 'abc123', icao24: 'abc123', lat: 30, lon: -97 },
      ],
    },
  };
  const dm = {
    layers: new Map([[layer.id, layer]]),
    getAll: () => [layer],
    isEnabled: () => true,
  };
  const published = [];
  _setTrackedOverlayHostForTest({
    setEntries: (sourceId, entries) => published.push(entries[0]),
    setVisible() {},
    clearSource() {},
  });
  const pinia = createPinia();
  let reveals = 0;
  const shown = [];
  const onShow = () => shown.push(true);
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, onShow);
  const disconnect = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => dm,
    revealContext: () => reveals++,
    setTrackedReadoutActivation,
  });
  const store = useEntityCardStore(pinia);
  const runs = [];
  useOmnibarStore(pinia).connectRunner((name) => runs.push(name));
  const entity = withEntityRecord(
    { id: 'generated' },
    {
      trackedId: 'flights:abc123',
      displayPosition: () => ({ x: 1, y: 2, z: 3 }),
      labelModel: { title: 'ABC123', details: [] },
    },
  );
  const subject = entityFollowTarget(entity, {});
  claimSelection('flights', 'abc123', { subject });
  followed = subject;
  initTrackedReadout(viewer);
  // The box is the card painted on top of the click.
  // Only a click target is hit, as in the world overlay.
  setClickCardHitTest(() =>
    published.at(-1)?.interactive
      ? { sourceId: 'tracked', entryId: 'flights:abc123' }
      : null,
  );
  let disconnected = false;
  const stop = () => {
    if (disconnected) return;
    disconnected = true;
    store.clear();
    disconnect();
  };
  t.after(() => {
    stop();
    setClickCardHitTest(null);
    destroyTrackedReadout();
    _setTrackedOverlayHostForTest();
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, onShow);
    input.destroy();
    unbind();
    _resetSelectionForTest();
  });
  return {
    store,
    input,
    published,
    runs,
    subject,
    stop,
    get followed() {
      return followed;
    },
    get reveals() {
      return reveals;
    },
    shown,
  };
}

test("a click on the tracked box opens its item's card, reveals it and cues the controls, and changes nothing else", (t) => {
  const box = trackedBox(t);
  const { store } = box;
  assert.equal(store.card, null, 'no card yet');
  box.input.tap({ x: 10, y: 10 });
  assert.equal(store.card?.layerId, 'flights', "its item's card");
  assert.equal(String(store.card?.identity?.id), 'abc123');
  assert.equal(Boolean(store.isFollowing()), true, 'it says Following');
  assert.ok(box.reveals >= 1, 'Context is revealed');
  assert.ok(box.shown.length >= 1, 'on its card');
  assert.equal(store.controlsCue, 1, 'the controls are cued');
  // The follow, the camera and the selection stay as they were.
  assert.equal(box.followed, box.subject);
  assert.equal(currentSelection()?.id, 'abc123');
  assert.equal(currentSelection()?.subject, box.subject);
  assert.deepEqual(box.runs, []);
  // Its entry in the map's action list does the same.
  const entry = box.published.at(-1);
  assert.equal(entry.interactive, true);
  assert.equal(entry.accessibilityLabel, 'Open card for ABC123');
  assert.equal(entry.activate(), true);
  assert.equal(store.controlsCue, 2);
  assert.equal(box.followed, box.subject);
});

test('where Context cannot be shown, the tracked box is no click target and a click on it cues nothing', (t) => {
  // As in embed, recording, stories and scene playback.
  document.body.classList.add('ui-embed');
  t.after(() => document.body.classList.remove('ui-embed'));
  const box = trackedBox(t);
  assert.equal(box.published.at(-1).interactive, false, 'no click target');
  box.input.tap({ x: 10, y: 10 });
  assert.equal(box.store.controlsCue, 0, 'nothing cued');
  assert.equal(box.store.card, null, 'no card opened');
});

for (const mode of ['recording-mode', 'stories-mode', 'scene-playback-mode']) {
  test(`a ${mode} that starts after the box is shown leaves a click on the box to the map`, (t) => {
    const box = trackedBox(t);
    assert.equal(
      box.published.at(-1).interactive,
      true,
      'a click target before the mode',
    );
    document.body.classList.add(mode);
    t.after(() => document.body.classList.remove(mode));
    // At once, before the box is published again.
    box.input.tap({ x: 10, y: 10 });
    assert.equal(box.store.controlsCue, 0, 'nothing cued');
    assert.equal(box.store.card, null, 'no card opened');
    const click = {
      screenPosition: { x: 10, y: 10 },
      position: { x: 10, y: 10 },
    };
    assert.equal(clickCard(click), null, 'the click reaches the map');
  });

  test(`a ${mode} takes the tracked box out of the map's action list, and its end puts it back`, async (t) => {
    const box = trackedBox(t);
    document.body.classList.add(mode);
    t.after(() => document.body.classList.remove(mode));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const during = box.published.at(-1);
    assert.equal(during.interactive, false, 'no click target');
    assert.equal(
      during.accessibilityLabel,
      undefined,
      'not in the action list',
    );
    assert.equal(during.activate, undefined);
    document.body.classList.remove(mode);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const after = box.published.at(-1);
    assert.equal(after.interactive, true, 'a click target again');
    assert.equal(after.accessibilityLabel, 'Open card for ABC123');
    assert.equal(after.activate(), true);
    assert.equal(box.store.controlsCue, 1, 'its entry shows the controls');
  });
}

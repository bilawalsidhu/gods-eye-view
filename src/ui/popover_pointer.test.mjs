import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { StreetLevelControls } from './streetLevelControls.js';
import { useStreetLevelStore } from './stores/streetLevel.js';
import StreetLevelViewer from './views/panels/StreetLevelViewer.vue';

const settle = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function page() {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(StreetLevelViewer).use(pinia);
  app.mount(host);
  const store = useStreetLevelStore(pinia);
  const root = document.getElementById('sl-viewer-root');
  const wrap = document.getElementById('sl-viewer-wrap');
  wrap.requestFullscreen = null;
  Object.defineProperty(wrap, 'popover', {
    configurable: true,
    get: () => wrap.getAttribute('popover'),
    set: (v) => wrap.setAttribute('popover', v),
  });
  const toggleTo = (newState) =>
    setTimeout(() => {
      const e = new Event('toggle');
      e.newState = newState;
      wrap.dispatchEvent(e);
    }, 0);
  wrap.showPopover = () => toggleTo('open');
  wrap.hidePopover = () => toggleTo('closed');
  const layer = {
    presentRowControls() {},
    attachViewerHost() {},
    stopPlayback() {},
    subscribe: () => () => {},
  };
  const controls = new StreetLevelControls({
    root,
    layer,
    store,
    actions: {
      isEnabled: () => true,
      setEnabled() {},
      setParams() {},
      showToast() {},
    },
  });
  controls.connect();
  const button = document.body.appendChild(document.createElement('button'));
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  await controls._toggleExpanded();
  await settle();
  assert.equal(controls.isViewerExpanded(), true);
  return {
    controls,
    button,
    clicks: () => clicks,
    done: () => {
      controls.destroy?.();
      app.unmount();
    },
  };
}
const fire = (el, type) =>
  el.dispatchEvent(
    new (type.startsWith('pointer')
      ? (globalThis.PointerEvent ?? MouseEvent)
      : MouseEvent)(type, { bubbles: true, cancelable: true }),
  );

test('a cancelled dismissing gesture does not swallow the next independent tap', async () => {
  const p = await page();
  try {
    fire(p.button, 'pointerdown');
    await settle();
    assert.equal(
      p.controls.isViewerExpanded(),
      false,
      'outside press dismisses',
    );
    fire(p.button, 'pointercancel'); // the browser took the touch for a scroll: no click
    await wait(100);
    for (const type of [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
    ])
      fire(p.button, type);
    assert.equal(p.clicks(), 1, 'the new tap must activate the button once');
  } finally {
    p.done();
  }
});

test('a dismissing press held past 600 ms does not click what is under it', async () => {
  const p = await page();
  try {
    fire(p.button, 'pointerdown');
    await settle();
    await wait(700);
    for (const type of ['pointerup', 'mouseup', 'click']) fire(p.button, type);
    assert.equal(
      p.clicks(),
      0,
      'the dismissing press must not activate the button',
    );
  } finally {
    p.done();
  }
});

const fireId = (el, type, pointerId) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  if (pointerId != null)
    Object.defineProperty(e, 'pointerId', { value: pointerId });
  el.dispatchEvent(e);
};

test('a second pointer does not release the guard of the press that dismissed the photo', async () => {
  const p = await page();
  try {
    fireId(p.button, 'pointerdown', 1); // a mouse press dismisses
    await settle();
    assert.equal(p.controls.isViewerExpanded(), false, 'dismissed');
    fireId(p.button, 'pointerdown', 2); // a touch while the mouse is still down
    fireId(p.button, 'pointerup', 2);
    fireId(p.button, 'pointerup', 1);
    fireId(p.button, 'mousedown');
    fireId(p.button, 'mouseup');
    fireId(p.button, 'click');
    assert.equal(
      p.clicks(),
      0,
      'the dismissing press must not activate the button',
    );
  } finally {
    p.done();
  }
});

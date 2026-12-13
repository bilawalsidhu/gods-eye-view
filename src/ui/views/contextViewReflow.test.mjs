// src/ui/views/contextViewReflow.test.mjs — ContextView alignCorner batches
// DOM reads before DOM writes with zero post-write getBoundingClientRect()
// forced reflows (HAL-1941 P1-4).
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { usePanelChromeStore } from '../stores/panelChrome.js';
import { useDockedStore } from '../stores/docked.js';
import ContextView from './ContextView.vue';

const settle = async () => {
  await nextTick();
  await nextTick();
};

test('ContextView alignCorner batches reads before style writes without post-write corner measurement', async (t) => {
  document.body.replaceChildren();
  const stack = document.createElement('div');
  stack.id = 'right-context-rail';
  stack.dataset.columnBottom = '640';
  const host = document.createElement('div');
  stack.append(host);
  document.body.append(stack);

  const pinia = createPinia();
  const chrome = usePanelChromeStore(pinia);
  const chromeToken = chrome.connect({ toggle() {}, reveal() {} });
  chrome.publish(chromeToken, 'global-context-panel', { collapsed: false });
  const docked = useDockedStore(pinia);
  docked.dock({
    kind: 'camera',
    key: 'cctv:cam-1',
    title: 'Cam 1',
    identity: { layerId: 'cctv', id: 'cam-1' },
  });

  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    document.body.replaceChildren();
  });
  await settle();

  const panel = document.getElementById('global-context-panel');
  const corner = document.querySelector('.context-corner');
  assert.ok(panel && corner, 'panel and context-corner mounted');

  const ops = [];
  panel.getBoundingClientRect = () => {
    ops.push('read:panel');
    return {
      left: 900,
      right: 1260,
      top: 60,
      bottom: 520,
      width: 360,
      height: 460,
    };
  };
  stack.getBoundingClientRect = () => {
    ops.push('read:stack');
    return {
      left: 900,
      right: 1260,
      top: 60,
      bottom: 640,
      width: 360,
      height: 580,
    };
  };
  let cornerRectCalls = 0;
  corner.getBoundingClientRect = () => {
    cornerRectCalls += 1;
    ops.push('read:cornerRect');
    return {
      left: 900,
      right: 1260,
      top: 440,
      bottom: 640,
      width: 360,
      height: 200,
    };
  };
  Object.defineProperty(corner, 'offsetHeight', {
    configurable: true,
    get() {
      ops.push('read:offsetHeight');
      return 200;
    },
  });
  const origSetProperty = corner.style.setProperty.bind(corner.style);
  corner.style.setProperty = (prop, value) => {
    ops.push(`write:${prop}`);
    return origSetProperty(prop, value);
  };

  // Trigger alignCorner via resize event (queued via setTimeout(0)).
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await settle();

  const firstWrite = ops.findIndex((entry) => entry.startsWith('write:'));
  assert.ok(
    firstWrite > 0,
    `expected reads before writes, got ${JSON.stringify(ops)}`,
  );
  const readsAfterWrite = ops
    .slice(firstWrite + 1)
    .filter((entry) => entry.startsWith('read:'));
  assert.deepEqual(
    readsAfterWrite,
    [],
    `no layout reads after style writes (got ${JSON.stringify(ops)})`,
  );
  assert.equal(
    cornerRectCalls,
    0,
    'alignCorner must not force reflow with corner.getBoundingClientRect()',
  );
});

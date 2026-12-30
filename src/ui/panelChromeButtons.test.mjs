// src/ui/panelChromeButtons.test.mjs — panel collapse buttons render each
// panel's state from the panel chrome store, and their clicks reach
// PanelChrome only while it presents the panels.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick, withDirectives } from 'vue';
import { createPinia } from 'pinia';
import { settleSideAccordion } from './panelAccordion.js';
import { PanelChrome } from './panelChrome.js';
import {
  coverStartPanels,
  openStartCompanion,
  startColumn,
} from './coveredStartPanels.js';
import { followPanelState, vPanelState } from './rail/panelState.js';
import PanelCollapseButton from './rail/PanelCollapseButton.vue';
import RailPanel from './rail/RailPanel.vue';
import UiPanel from './kit/UiPanel.vue';
import { revealDataLayers, usePanelChromeStore } from './stores/panelChrome.js';
import { useDisplayStore } from './stores/display.js';
import { DisplayBindings } from './displayBindings.js';

function mount(t, component) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = usePanelChromeStore(pinia);
  const app = createApp(component).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return store;
}

test('the store republishes a panel only when its state changes', () => {
  const store = usePanelChromeStore(createPinia());
  const token = store.connect({});
  store.publish(token, 'data-panel', { collapsed: true });
  const first = store.panels;
  assert.deepEqual(store.panels['data-panel'], {
    collapsed: true,
    auto: null,
  });
  store.publish(token, 'data-panel', { collapsed: true });
  assert.ok(store.panels === first, 'an unchanged state is not republished');
  store.publish({}, 'data-panel', { collapsed: false });
  assert.equal(
    store.panels['data-panel'].collapsed,
    true,
    'a stranger is ignored',
  );
  store.connect({});
  assert.equal(
    store.panels['data-panel'],
    undefined,
    'a new owner starts empty',
  );
  store.publish(token, 'data-panel', { collapsed: false });
  assert.equal(
    store.panels['data-panel'],
    undefined,
    'a replaced owner is ignored',
  );
});

test('a collapse button follows its markup until presented, then the panel', async (t) => {
  const store = mount(t, {
    render: () => [
      h(PanelCollapseButton, {
        target: 'data-panel',
        name: 'DATA LAYERS',
        startCollapsed: true,
      }),
      h(PanelCollapseButton, {
        target: 'cctv-panel',
        name: 'CCTV',
        startCollapsed: true,
      }),
    ],
  });
  const [data, cctv] = document.querySelectorAll('.panel-collapse-btn');
  // One pair of glyphs on every panel: a minus while it shows, a plus where a
  // layout still shows it collapsed.
  assert.equal(data.textContent, 'add');
  assert.ok(data.classList.contains('ui-collapse-button'));
  assert.equal(data.getAttribute('aria-controls'), 'data-panel');
  assert.equal(data.getAttribute('aria-expanded'), 'false');
  assert.equal(data.getAttribute('aria-label'), 'Expand DATA LAYERS');
  assert.equal(data.dataset.collapseTarget, 'data-panel');
  assert.equal(cctv.textContent, 'add');

  const toggled = [];
  const token = store.connect({ toggle: (id) => toggled.push(id) });
  store.publish(token, 'cctv-panel', { collapsed: false });
  await nextTick();
  assert.equal(cctv.textContent, 'remove');
  assert.equal(cctv.getAttribute('aria-expanded'), 'true');
  assert.equal(cctv.title, 'Collapse CCTV');

  store.publish(token, 'data-panel', { collapsed: false });
  await nextTick();
  assert.equal(data.textContent, 'remove');
  assert.equal(data.getAttribute('aria-label'), 'Collapse DATA LAYERS');
  data.click();
  assert.deepEqual(toggled, ['data-panel']);
});

test("UiPanel draws Core's panel markup and asks for the other state", async (t) => {
  const asked = [];
  let collapsed = true;
  mount(t, {
    render: () =>
      h(
        UiPanel,
        {
          id: 'demo-panel',
          title: 'DEMO',
          hint: 'A demo',
          collapsible: true,
          collapsed,
          scroll: true,
          railScroller: true,
          'onUpdate:collapsed': (next) => asked.push(next),
        },
        {
          badge: () => h('span', { id: 'demo-badge' }),
          actions: () => h('button', { id: 'demo-action' }),
          default: () => h('div', { id: 'demo-body' }),
        },
      ),
  });
  const panel = document.getElementById('demo-panel');
  assert.equal(
    panel.className,
    'ui-panel panel-collapsible ui-panel--collapsed',
  );
  assert.equal(panel.children[0].className, 'panel-glow');
  const inner = panel.children[1];
  assert.equal(inner.className, 'demo-panel-inner ui-scroll');
  assert.equal(inner.hasAttribute('data-rail-scroller'), true);
  const [head, body] = inner.children;
  assert.deepEqual(
    [...head.children].map(
      (el) => el.id || el.classList[el.classList.length - 1],
    ),
    [
      'panel-title',
      'demo-badge',
      'panel-divider',
      'demo-action',
      'panel-edge-btn',
      'panel-collapse-btn',
    ],
  );
  assert.equal(head.querySelector('.panel-title').title, 'A demo');
  assert.equal(body.id, 'demo-body');
  const toggle = head.querySelector('.panel-collapse-btn');
  assert.equal(toggle.getAttribute('aria-label'), 'Expand DEMO');
  assert.equal(toggle.dataset.collapseTarget, 'demo-panel');
  toggle.click();
  assert.deepEqual(asked, [false]);
});

test('UiPanel without collapsible has no button, and glow is optional', (t) => {
  mount(t, {
    render: () =>
      h(UiPanel, {
        id: 'plain-panel',
        title: 'PLAIN',
        tag: 'section',
        glow: false,
      }),
  });
  const panel = document.getElementById('plain-panel');
  assert.equal(panel.tagName, 'SECTION');
  assert.equal(panel.querySelector('.panel-glow') === null, true);
  assert.equal(panel.querySelector('.panel-collapse-btn') === null, true);
});

test('RailPanel follows the store, forwards clicks, and never restores a class its owner removed', async (t) => {
  const store = mount(t, {
    render: () =>
      h(
        RailPanel,
        {
          id: 'radio-panel',
          startCollapsed: true,
          title: 'RADIO',
          class: 'extra',
          hidden: '',
        },
        { default: () => h('p', { id: 'radio-body' }) },
      ),
  });
  const panel = document.getElementById('radio-panel');
  assert.equal(
    panel.className,
    'ui-panel panel-collapsible extra collapsed ui-panel--collapsed',
  );
  assert.equal(panel.dataset.panelId, 'radio-panel');
  assert.equal(panel.hidden, true);
  assert.ok(document.getElementById('radio-body'));
  const toggle = panel.querySelector('.panel-collapse-btn');
  assert.equal(toggle.textContent, 'add');

  const toggled = [];
  const token = store.connect({ toggle: (id) => toggled.push(id) });
  store.publish(token, 'radio-panel', { collapsed: false });
  assert.equal(panel.classList.contains('collapsed'), false, 'written at once');
  await nextTick();
  assert.equal(toggle.textContent, 'remove');
  // The re-render above left the class as written.
  assert.equal(panel.classList.contains('collapsed'), false);
  toggle.click();
  assert.deepEqual(toggled, ['radio-panel']);
});

test('a panel whose class binding changes keeps the presented state', async (t) => {
  const { ref } = await import('vue');
  const extra = ref('one');
  const store = mount(t, {
    render: () =>
      h(RailPanel, {
        id: 'cctv-panel',
        startCollapsed: true,
        title: 'CCTV',
        class: extra.value,
      }),
  });
  const panel = document.getElementById('cctv-panel');
  store.publish(store.connect({}), 'cctv-panel', { collapsed: false });
  extra.value = 'two';
  await nextTick();
  assert.equal(panel.classList.contains('two'), true);
  assert.equal(panel.classList.contains('collapsed'), false);
});

test("Radio's collapse button keeps its own wording", async (t) => {
  const words = {
    expandLabel: 'Expand Radio section',
    collapseLabel: 'Collapse Radio section',
    expandTitle: 'Expand Radio',
    collapseTitle: 'Collapse Radio',
  };
  const store = mount(t, {
    render: () =>
      h(RailPanel, {
        id: 'radio-panel',
        startCollapsed: true,
        title: 'RADIO',
        toggleWords: words,
      }),
  });
  const button = document.querySelector('.panel-collapse-btn');
  assert.equal(button.title, 'Expand Radio');
  assert.equal(button.getAttribute('aria-label'), 'Expand Radio section');
  store.publish(store.connect({}), 'radio-panel', { collapsed: false });
  await nextTick();
  assert.equal(button.textContent, 'remove');
  assert.equal(button.title, 'Collapse Radio');
  assert.equal(button.getAttribute('aria-label'), 'Collapse Radio section');
});

function panelChrome(store) {
  return new PanelChrome({
    elements: {},
    operations: { _showToast() {} },
    readHud: () => ({ visible: false, getVariant: () => null }),
    readCockpit: () => null,
    readShareLinks: () => null,
    readInitialShare: () => null,
    readScrollRestoreOwner: () => null,
    readDisplayScrollTop: () => 0,
    store,
  });
}

test('toggling an open panel that chat covers uncovers it and leaves it open', (t) => {
  document.body.innerHTML = `
    <div id="left-panel-stack">
      <section id="data-panel" data-panel-id="data-panel"></section>
    </div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  t.after(() => chrome.destroy());
  chrome._disclosurePanelIds = new Set(['data-panel']);
  followPanelState(store, 'data-panel', document.getElementById('data-panel'));
  chrome._presentPanel('data-panel', { collapsed: false });
  let release;
  let steps = 0;
  release = coverStartPanels(() => {
    steps++;
    release();
  });
  chrome._togglePanel('data-panel');
  assert.equal(steps, 1);
  assert.equal(store.panels['data-panel'].collapsed, false);
  chrome._togglePanel('data-panel');
  assert.equal(store.panels['data-panel'].collapsed, true);
});

test('a panel opened while chat covers it uncovers it, also when open already', (t) => {
  document.body.innerHTML = `
    <div id="left-panel-stack">
      <section id="data-panel" data-panel-id="data-panel" class="collapsed"></section>
    </div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  let steps = 0;
  const release = coverStartPanels(() => steps++);
  t.after(() => {
    release();
    chrome.destroy();
  });
  followPanelState(store, 'data-panel', document.getElementById('data-panel'));
  chrome.setPanelCollapsed('data-panel', false, { restore: true });
  assert.equal(steps, 0, 'a saved layout stays under chat');
  chrome.setPanelCollapsed('data-panel', false, { explicit: true });
  chrome.setPanelCollapsed('data-panel', false, { explicit: true });
  assert.equal(steps, 2);
  chrome.setPanelCollapsed('data-panel', true, { explicit: true });
  assert.equal(steps, 2);
  // A style change opens its parameters without asking for the panel.
  chrome.setPanelCollapsed('data-panel', false, {
    explicit: true,
    uncover: false,
  });
  assert.equal(steps, 2);
  // Context's buttons for a layer, with Data Layers open under chat.
  revealDataLayers(store);
  assert.equal(steps, 3);
  assert.equal(store.panels['data-panel'].collapsed, false);
});

test('chat opens Data Layers above it, unless another panel is open or it was closed there', (t) => {
  localStorage.clear();
  document.body.innerHTML = `
    <div id="left-panel-stack">
      <section id="data-panel" data-panel-id="data-panel" class="collapsed"></section>
      <section id="utilities-panel" data-panel-id="utilities-panel" class="collapsed"></section>
    </div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  t.after(() => {
    startColumn.value = null;
    chrome.destroy();
    localStorage.clear();
  });
  chrome._leftPanelStack = document.getElementById('left-panel-stack');
  for (const id of ['data-panel', 'utilities-panel'])
    followPanelState(store, id, document.getElementById(id));
  chrome._initPanelChrome();
  const closed = (id) =>
    document.getElementById(id).classList.contains('collapsed');
  const set = (id, collapsed) =>
    chrome.setPanelCollapsed(id, collapsed, { explicit: true });
  const saved = () =>
    localStorage.getItem('godsEyeView.v6.panelCollapsed.data-panel');

  // Closed with no chat under it, it still opens with chat.
  set('data-panel', false);
  set('data-panel', true);
  localStorage.removeItem('godsEyeView.v6.panelCollapsed.data-panel');
  startColumn.value = { top: 97, bottom: 431, start: 36, width: 394 };
  openStartCompanion();
  assert.equal(closed('data-panel'), false);
  assert.equal(saved(), null, 'chat’s choice is not saved as the person’s');

  // Tools takes its place, and stays where it is.
  set('utilities-panel', false);
  openStartCompanion();
  assert.equal(closed('data-panel'), true);
  assert.equal(closed('utilities-panel'), false);
  set('utilities-panel', true);
  openStartCompanion();
  assert.equal(closed('data-panel'), false, 'making way is not closing it');

  set('data-panel', true);
  openStartCompanion();
  assert.equal(closed('data-panel'), true, 'the person closed it');
  set('data-panel', false);
  chrome.setPanelCollapsed('data-panel', true, { persist: false });
  openStartCompanion();
  assert.equal(closed('data-panel'), false, 'opened again, it comes back');

  // Closed under a chat that covers it, it was not closed above chat.
  const uncovered = coverStartPanels(() => {});
  set('data-panel', true);
  uncovered();
  openStartCompanion();
  assert.equal(closed('data-panel'), false, 'closed out of sight');

  // Tools folded for want of room beside Context is still the open panel.
  chrome.setPanelCollapsed('data-panel', true, { persist: false });
  const tools = document.getElementById('utilities-panel');
  chrome._panelLayout.foldedForRoom = (panel) => panel === tools;
  openStartCompanion();
  assert.equal(closed('data-panel'), true, 'Tools keeps its place');
});

test('opening a desktop right panel explicitly claims the rail while Context stays collapsed', (t) => {
  document.body.innerHTML = `
    <aside id="right-context-rail">
      <div id="global-context-panel" data-panel-id="global-context-panel" class="collapsed"></div>
      <div id="cctv-panel" data-panel-id="cctv-panel" class="collapsed"></div>
    </aside>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  t.after(() => chrome.destroy());
  chrome._rightPanelStack = document.getElementById('right-context-rail');
  for (const id of ['global-context-panel', 'cctv-panel'])
    followPanelState(store, id, document.getElementById(id));
  const revision = store.rightRailOpenRevision;
  chrome.setPanelCollapsed('cctv-panel', false, { restore: true });
  assert.equal(store.rightRailOpenRevision, revision);
  chrome.setPanelCollapsed('cctv-panel', false, { explicit: true });
  assert.equal(store.rightRailOpenRevision, revision + 1);
  assert.ok(
    document
      .getElementById('global-context-panel')
      .classList.contains('collapsed'),
  );
});

test('PanelChrome takes clicks only once initialized, and detaches on destroy', () => {
  document.body.innerHTML = `
    <div id="data-panel" class="collapsed"><button class="panel-collapse-btn" data-collapse-target="data-panel"></button></div>
    <div id="cctv-panel"></div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  for (const id of ['data-panel', 'cctv-panel'])
    followPanelState(store, id, document.getElementById(id));
  const calls = [];
  const setPanelCollapsed = chrome.setPanelCollapsed.bind(chrome);
  chrome.setPanelCollapsed = (id, collapsed, options) => {
    calls.push([id, collapsed, options]);
    setPanelCollapsed(id, collapsed, options);
  };

  store.act('toggle', 'data-panel');
  assert.deepEqual(calls, [], 'no clicks before the chrome is initialized');
  chrome._disclosurePanelIds = new Set(['data-panel']);
  store.act('toggle', 'data-panel');
  store.act('toggle', 'cctv-panel');
  assert.deepEqual(calls, [['data-panel', false, { explicit: true }]]);
  assert.equal(store.panels['data-panel'].collapsed, false);

  chrome.destroy();
  const before = calls.length;
  store.act('toggle', 'data-panel');
  assert.equal(calls.length, before, 'a destroyed owner gets no clicks');
  chrome._presentPanel('cctv-panel', { collapsed: true });
  assert.equal(store.panels['cctv-panel'], undefined, 'nor publishes');
  assert.equal(
    document.getElementById('cctv-panel').classList.contains('collapsed'),
    false,
  );
});

test('a remounted chrome starts from its own states, not one left behind', () => {
  document.body.innerHTML = '<div id="scene-panel"></div>';
  const store = usePanelChromeStore(createPinia());
  const first = panelChrome(store);
  first._disclosurePanelIds = new Set(['scene-panel']);
  first._presentPanel('scene-panel', { collapsed: false });
  assert.equal(store.panels['scene-panel'].collapsed, false);
  first.destroy();
  document.body.innerHTML = '<div id="scene-panel" class="collapsed"></div>';
  const second = panelChrome(store);
  assert.equal(store.panels['scene-panel'], undefined);
  second._presentPanel('scene-panel');
  assert.deepEqual(store.panels['scene-panel'], {
    collapsed: true,
    auto: null,
  });
  second.destroy();
});

test('a panel root draws its state at once, keeping classes others own', async (t) => {
  const store = mount(t, {
    render: () =>
      withDirectives(
        h('div', { id: 'scene-panel', class: 'panel-collapsible collapsed' }),
        [[vPanelState, 'scene-panel']],
      ),
  });
  const panel = document.getElementById('scene-panel');
  panel.classList.add('running');
  assert.equal(panel.classList.contains('collapsed'), true, 'markup stands');
  const token = store.connect({});
  store.publish(token, 'scene-panel', { collapsed: true, auto: 'accordion' });
  // No tick: a layout measures in the same task.
  assert.equal(panel.classList.contains('accordion-collapsed'), true);
  store.publish(token, 'scene-panel', { collapsed: false, auto: null });
  assert.equal(panel.classList.contains('collapsed'), false);
  assert.equal(panel.classList.contains('accordion-collapsed'), false);
  assert.equal(panel.classList.contains('running'), true);
  assert.equal(panel.classList.contains('panel-collapsible'), true);
});

test('destroying the chrome inside Cockpit puts back the panels its entry closed', () => {
  document.body.innerHTML = `
    <div id="data-panel"></div>
    <div id="cctv-panel" class="collapsed"></div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  const data = document.getElementById('data-panel');
  followPanelState(store, 'data-panel', data);
  chrome.enterCockpit();
  assert.equal(data.classList.contains('collapsed'), true);
  chrome.destroy();
  assert.equal(data.classList.contains('collapsed'), false);
  chrome.exitCockpit();
  assert.equal(data.classList.contains('collapsed'), false);
});

test('a panel folded for want of room is open again after Cockpit', () => {
  document.body.innerHTML = `<div id="data-panel"></div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  const data = document.getElementById('data-panel');
  followPanelState(store, 'data-panel', data);
  chrome._panelLayout._panelRoom.held = { panel: data, extent: 388 };
  chrome._presentPanel(data, { collapsed: true, auto: 'accordion' });
  chrome.enterCockpit();
  chrome.exitCockpit();
  assert.equal(data.classList.contains('collapsed'), false);
  chrome.destroy();
});

test('Cockpit entry folds Context, which holds the Space Missions list, away and exit brings it back', () => {
  document.body.innerHTML = `<div id="global-context-panel"></div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  const context = document.getElementById('global-context-panel');
  followPanelState(store, 'global-context-panel', context);
  chrome.enterCockpit();
  assert.equal(context.classList.contains('collapsed'), true);
  chrome.exitCockpit();
  assert.equal(context.classList.contains('collapsed'), false);
  chrome.destroy();
});

test('a share link records no state for the retired list panels', () => {
  // Space Missions, Weather, News and Recent Imagery are lists in Context:
  // their old panels' codes still decode (viewCodec), but none is written.
  document.body.innerHTML = [
    'space-missions-panel',
    'weather-panel',
    'news-panel',
    'recent-imagery-panel',
    'global-context-panel',
  ]
    .map((id) => `<div id="${id}"></div>`)
    .join('');
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  const state = chrome._buildSharePanelState();
  assert.deepEqual(
    state.specs
      .map((spec) => spec.id)
      .filter((id) => id !== 'global-context-panel'),
    [],
  );
  chrome.destroy();
});

test('the accordion closes peers through the real store, and opens them again', () => {
  document.body.innerHTML = `
    <div id="data-panel" data-panel-id="data-panel"></div>
    <div id="scene-panel" data-panel-id="scene-panel"></div>`;
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  const panels = ['data-panel', 'scene-panel'].map((id) => {
    const panel = document.getElementById(id);
    followPanelState(store, id, panel);
    return panel;
  });
  const onCollapse = (panel, patch) => chrome._presentPanel(panel, patch);
  settleSideAccordion({
    panels,
    enabled: true,
    preferredPanelId: 'scene-panel',
    documentRef: document,
    onCollapse,
  });
  assert.deepEqual(store.panels['data-panel'], {
    collapsed: true,
    auto: 'accordion',
  });
  assert.equal(panels[0].className, 'collapsed accordion-collapsed');
  assert.equal(
    store.panels['scene-panel'],
    undefined,
    'the owner is untouched',
  );
  settleSideAccordion({ panels, enabled: false, onCollapse });
  assert.equal(panels[0].className, '');
  chrome.destroy();
});

test('F collapses Data Layers like its button and keeps its rail entry', (t) => {
  document.body.innerHTML = `
    <nav class="ui-rail"><button data-rail-item="data-panel" style="visibility: visible"></button></nav>
    <div id="data-panel" class="active"><button class="panel-collapse-btn" data-collapse-target="data-panel"></button></div>`;
  const panel = document.getElementById('data-panel');
  const item = document.querySelector('[data-rail-item="data-panel"]');
  panel.getClientRects = () =>
    panel.classList.contains('collapsed') ? [] : [{}];
  item.getClientRects = () => [{}];
  const store = usePanelChromeStore(createPinia());
  const chrome = panelChrome(store);
  followPanelState(store, 'data-panel', panel);
  chrome._disclosurePanelIds = new Set(['data-panel']);
  const bindings = new DisplayBindings({
    viewer: null,
    services: { isScopeMaskEnabled: () => false, cycleDetectionMode() {} },
    operations: {
      _setScope() {},
      _togglePanel: (panelId) => chrome._togglePanel(panelId),
    },
    readState: () => ({}),
    claimDetection() {},
    displayStore: useDisplayStore(createPinia()),
  });
  bindings._initUI();
  t.after(() => {
    bindings.destroy();
    chrome.destroy();
  });
  const press = (init = {}) =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', bubbles: true, ...init }),
    );

  panel.querySelector('button').focus();
  press();
  assert.equal(store.panels['data-panel']?.collapsed, true);
  assert.ok(document.activeElement === item, 'focus moves to the rail');
  assert.ok(panel.classList.contains('collapsed'));
  // `active` is what shows Data Layers at all (layers.css).
  assert.ok(panel.classList.contains('active'));
  press({ metaKey: true });
  assert.equal(store.panels['data-panel'].collapsed, true, 'Cmd+F is not ours');
  press();
  assert.equal(store.panels['data-panel'].collapsed, false);
  assert.ok(!panel.classList.contains('collapsed'));
  assert.ok(panel.classList.contains('active'));
});

test('F that folds a focused peer hands the focus to a rail entry', (t) => {
  document.body.innerHTML = `
    <nav class="ui-rail">
      <button data-rail-item="data-panel" style="visibility: visible"></button>
      <button data-rail-item="pp-toggles" style="visibility: visible"></button>
    </nav>
    <div id="left-panel-stack">
      <div id="data-panel" data-panel-id="data-panel" class="active collapsed"><button class="panel-collapse-btn" data-collapse-target="data-panel"></button></div>
      <div id="pp-toggles" data-panel-id="pp-toggles"><button class="panel-collapse-btn" data-collapse-target="pp-toggles"></button><button id="crt2">CRT 2</button></div>
    </div>`;
  const stack = document.getElementById('left-panel-stack');
  const store = usePanelChromeStore(createPinia());
  const chrome = new PanelChrome({
    elements: { _leftPanelStack: stack },
    operations: { _showToast() {} },
    readHud: () => ({ visible: false, getVariant: () => null }),
    readCockpit: () => null,
    readShareLinks: () => null,
    readInitialShare: () => null,
    readScrollRestoreOwner: () => null,
    readDisplayScrollTop: () => 0,
    store,
  });
  for (const id of ['data-panel', 'pp-toggles']) {
    const panel = document.getElementById(id);
    panel.getClientRects = () =>
      panel.classList.contains('collapsed') ? [] : [{}];
    followPanelState(store, id, panel);
  }
  for (const item of document.querySelectorAll('[data-rail-item]'))
    item.getClientRects = () => [{}];
  chrome._disclosurePanelIds = new Set(['data-panel', 'pp-toggles']);
  const bindings = new DisplayBindings({
    viewer: null,
    services: { isScopeMaskEnabled: () => false, cycleDetectionMode() {} },
    operations: {
      _setScope() {},
      _togglePanel: (panelId) => chrome._togglePanel(panelId),
    },
    readState: () => ({}),
    claimDetection() {},
    displayStore: useDisplayStore(createPinia()),
  });
  bindings._initUI();
  t.after(() => {
    bindings.destroy();
    chrome.destroy();
  });

  const crt2 = document.getElementById('crt2');
  crt2.focus();
  assert.equal(document.activeElement, crt2);
  crt2.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
  assert.equal(
    store.panels['data-panel']?.collapsed,
    false,
    'Data Layers opens',
  );
  const visual = document.getElementById('pp-toggles');
  assert.ok(
    visual.classList.contains('collapsed'),
    'the accordion folds Visual',
  );
  assert.ok(
    document.activeElement?.matches?.('.ui-rail [data-rail-item]'),
    `focus lands on a rail entry, not inside the hidden peer (got ${document.activeElement?.id || document.activeElement?.tagName})`,
  );
});

test('opening Data Layers in Cockpit hands the focus from the folded Contact card to its toggle', (t) => {
  document.body.innerHTML = `
    <div id="left-panel-stack">
      <div id="data-panel" data-panel-id="data-panel" class="active collapsed"><button class="panel-collapse-btn" data-collapse-target="data-panel"></button></div>
    </div>
    <aside id="cockpit-context"><button id="cockpit-context-toggle"></button><button id="cockpit-weather-toggle"></button></aside>`;
  const store = usePanelChromeStore(createPinia());
  const cockpit = {
    active: true,
    contextCollapsed: false,
    setContextCollapsed(collapsed) {
      this.contextCollapsed = collapsed;
    },
    setSignalCollapsed() {},
    scheduleContextLayout() {},
  };
  const chrome = new PanelChrome({
    elements: { _leftPanelStack: document.getElementById('left-panel-stack') },
    operations: { _showToast() {} },
    readHud: () => ({ visible: false, getVariant: () => null }),
    readCockpit: () => cockpit,
    readShareLinks: () => null,
    readInitialShare: () => null,
    readScrollRestoreOwner: () => null,
    readDisplayScrollTop: () => 0,
    store,
  });
  t.after(() => chrome.destroy());
  followPanelState(store, 'data-panel', document.getElementById('data-panel'));
  chrome._disclosurePanelIds = new Set(['data-panel']);
  document.getElementById('cockpit-weather-toggle').focus();
  chrome._togglePanel('data-panel');
  assert.equal(
    store.panels['data-panel']?.collapsed,
    false,
    'Data Layers opens',
  );
  assert.equal(cockpit.contextCollapsed, true, 'Contact folds for it');
  assert.equal(document.activeElement?.id, 'cockpit-context-toggle');
});

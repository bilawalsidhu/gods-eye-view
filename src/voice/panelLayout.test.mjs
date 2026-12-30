// src/voice/panelLayout.test.mjs — voice and chat dock at the bottom-start
// corner, clear of the start-side drawers and the HUD readouts, and float
// where their header is dragged.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import {
  provideStartCompanion,
  startColumn,
  uncoverStartPanels,
} from '../ui/coveredStartPanels.js';
import { watch } from 'vue';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import WorldTimeline from '../ui/views/panels/WorldTimeline.vue';
import { placeContextDockTop } from '../ui/contextDockTop.js';
import { useWorldTimeStore } from '../ui/stores/worldTime.js';
import { readStylesheet } from '../testSupport/readStylesheet.mjs';
import { styleFixture } from '../testSupport/styleFixture.mjs';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { mountVoiceView } from '../testSupport/voiceView.mjs';
import {
  PANEL_OFFSET_KEY,
  bindAssistantPanelLayout,
  createAssistantPanelPlacement,
  PANEL_EXPANDED_KEY,
} from './panelLayout.js';

const W = 1400;
const H = 900;
const PANEL = { width: 400, height: 300 };
// The voice control's padding box, which panel offsets are measured from.
const ROOT = { left: 600, top: 800, width: 200, height: 60 };

const box = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
});

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    data,
  };
}

function fakeUi(elements) {
  const listeners = new Map();
  const state = { placement: {} };
  return {
    state,
    element: (name) => elements[name] ?? null,
    update(part, patch) {
      state[part] = { ...state[part], ...patch };
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => listeners.get(name)?.delete(listener);
    },
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])])
        listener(...args);
    },
  };
}

// A page with the dock, the left panel stack (rail and a drawer), the HUD's
// bottom-left readout and one assistant panel whose box follows the
// offsets the layout writes.
function page(
  t,
  { mobile = false, rtl = false, storage = memoryStorage() } = {},
) {
  const view = document.defaultView;
  const saved = {
    innerWidth: Object.getOwnPropertyDescriptor(view, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(view, 'innerHeight'),
    matchMedia: view.matchMedia,
    getComputedStyle: view.getComputedStyle,
  };
  const media = { mobile, reduced: false };
  Object.defineProperty(view, 'innerWidth', { value: W, configurable: true });
  Object.defineProperty(view, 'innerHeight', { value: H, configurable: true });
  view.matchMedia = (query) => {
    const m = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query);
    if (m) {
      return {
        matches:
          typeof media.width === 'number'
            ? media.width <= Number(m[1])
            : media.mobile,
      };
    }
    return {
      matches: query.includes('reduce') ? media.reduced : false,
    };
  };
  const computed = view.getComputedStyle.bind(view);
  view.getComputedStyle = (element) =>
    element?.id === 'gev-voice-control'
      ? { direction: rtl ? 'rtl' : 'ltr' }
      : computed(element);
  t.after(() => {
    for (const key of ['innerWidth', 'innerHeight'])
      if (saved[key]) Object.defineProperty(view, key, saved[key]);
      else delete view[key];
    view.matchMedia = saved.matchMedia;
    view.getComputedStyle = saved.getComputedStyle;
    document.body.replaceChildren();
  });
  document.body.innerHTML = `
    <div id="left-panel-stack">
      <nav class="gev-panel-rail gev-panel-rail--left"></nav>
      <section id="layers-panel" data-panel-id="layers" hidden></section>
    </div>
    <div id="intel-hud" class="active"><div class="hud-bottom-left"></div></div>
    <div id="command-dock">
      <div id="gev-voice-control">
        <section id="gev-chat-panel">
          <header class="gev-chat-header"><strong>GEV CHAT</strong><button id="close">×</button></header>
        </section>
      </div>
    </div>`;
  const $ = (selector) => document.querySelector(selector);
  const rects = new Map([
    [$('#left-panel-stack'), box(rtl ? W - 460 : 100, 120, 360, 700)],
    [$('.gev-panel-rail--left'), box(rtl ? W - 92 : 52, 120, 40, 300)],
    [$('#layers-panel'), box(rtl ? W - 460 : 100, 200, 360, 600)],
    [$('.hud-bottom-left'), box(rtl ? W - 296 : 36, 640, 260, 80)],
    [$('#command-dock'), box(300, 790, 800, 80)],
    [
      $('#gev-voice-control'),
      box(ROOT.left, ROOT.top, ROOT.width, ROOT.height),
    ],
  ]);
  for (const [element, rect] of rects) {
    element.getBoundingClientRect = () => rect;
    element.checkVisibility = () => !element.hidden;
  }
  const panel = $('#gev-chat-panel');
  const anchorBottom = ROOT.top + ROOT.height;
  panel.getBoundingClientRect = () => {
    const left = panel.style.left
      ? ROOT.left + parseFloat(panel.style.left)
      : 500;
    const bottom = panel.style.bottom
      ? anchorBottom - parseFloat(panel.style.bottom)
      : 500 + PANEL.height;
    const room = panel.style.getPropertyValue('--gev-assistant-room');
    const height =
      room && !panel.dataset.minimized
        ? Math.min(PANEL.height, parseFloat(room))
        : PANEL.height;
    return box(left, bottom - height, PANEL.width, height);
  };
  panel.checkVisibility = () => !panel.hidden;
  const animations = [];
  panel.animate = (keyframes, options) => {
    const animation = {
      keyframes,
      options,
      playState: 'running',
      cancel() {
        animation.playState = 'idle';
      },
    };
    animations.push(animation);
    return animation;
  };
  const ui = fakeUi({
    chatPanel: panel,
    root: $('#gev-voice-control'),
  });
  const placement = createAssistantPanelPlacement({ ui, storage });
  return { $, ui, panel, placement, storage, media, animations, rects };
}

async function bind(t, fixture, { handle = '.gev-chat-header' } = {}) {
  const off = bindAssistantPanelLayout({
    ui: fixture.ui,
    name: 'chatPanel',
    placement: fixture.placement,
    handle,
  });
  t.after(off);
  await nextTick();
  return off;
}

// The panel's box when its content is taller than any room it gets.
const tall = (panel) => {
  const measure = panel.getBoundingClientRect;
  return () => {
    const { left, bottom, width } = measure();
    const height = Math.min(
      544,
      parseFloat(panel.style.getPropertyValue('--gev-assistant-room')) || 544,
    );
    return box(left, bottom - height, width, height);
  };
};
const placed = (panel) => panel.getBoundingClientRect();
const pointer = (type, init) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 7,
    isPrimary: true,
    ...init,
  });

test('a docked voice card stays above the dock when too tall to fit below the globe actions', async (t) => {
  const { $, panel: card, rects } = page(t);
  Object.defineProperty(window, 'innerWidth', {
    value: 1000,
    configurable: true,
  });
  Object.defineProperty(window, 'innerHeight', {
    value: 700,
    configurable: true,
  });
  const root = $('#gev-voice-control');
  const dock = $('#command-dock');
  const dockRect = box(270, 500, 460, 56);
  Object.assign(rects.get(dock), dockRect);
  Object.assign(rects.get(root), dockRect);
  const drawer = $('#layers-panel');
  drawer.hidden = false;
  Object.assign(rects.get(drawer), box(100, 200, 288, 400));
  dock.insertAdjacentHTML('beforebegin', '<nav id="top-center-actions"></nav>');
  const actions = $('#top-center-actions');
  actions.getBoundingClientRect = () => box(394, 86, 212, 36);
  actions.checkVisibility = () => true;
  card.id = 'gev-voice-card';
  card.classList.add('gev-voice-card');
  let cardHeight = 384;
  // The standalone voice card keeps its own CSS height cap, independent of
  // --gev-assistant-room. Model its box using the layout's generated offsets.
  card.getBoundingClientRect = () => {
    const left = dockRect.left + (parseFloat(card.style.left) || 0);
    const bottom = dockRect.bottom - (parseFloat(card.style.bottom) || 0);
    return box(left, bottom - cardHeight, 288, cardHeight);
  };
  const ui = fakeUi({ card, root });
  t.after(bindAssistantPanelLayout({ ui, name: 'card' }));
  await nextTick();
  const tall = placed(card);
  assert.equal(tall.left, 400, 'the card clears the start-side drawer');
  assert.equal(tall.width, 288);
  assert.equal(tall.bottom, 484, 'the tall card clears the dock');

  cardHeight = 300;
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const short = placed(card);
  assert.ok(short.top >= 138, 'a card that fits stays below the globe actions');
  assert.equal(short.bottom, 484);
});

test('docked, a panel sits at the bottom-start corner above the HUD readout, clear of the rail', async (t) => {
  const fixture = page(t);
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  // Where the start-side drawers open, just clear of the rail.
  assert.equal(rect.left, 100);
  // Above the HUD's bottom-left readout (top 640) by the 16px gap.
  assert.equal(rect.bottom, 640 - 16);
  assert.equal(fixture.panel.style.top, 'auto');
  assert.equal(fixture.panel.style.transform, 'none');
  assert.equal(
    fixture.panel.style.getPropertyValue('--gev-assistant-room'),
    `${640 - 16 - 8}px`,
  );
  // Nothing of it reaches the right half's column.
  assert.ok(rect.right < W / 2);
  assert.equal(fixture.ui.state.placement.floating, false);
});

// The title and a dock with room beside it, as on a desktop window.
function besideDockPage(t, options) {
  const fixture = page(t, options);
  const { $, rects } = fixture;
  const rtl = Boolean(options?.rtl);
  document.body.insertAdjacentHTML(
    'afterbegin',
    '<div id="title-bar"><button class="title-logo"></button></div>',
  );
  $('#gev-voice-control').insertAdjacentHTML(
    'beforebegin',
    '<div id="gev-omnibar"></div>',
  );
  const place = (element, rect) => {
    element.getBoundingClientRect = () => rect;
    element.checkVisibility = () => !element.hidden;
  };
  place($('#title-bar'), box(rtl ? W - 360 : 36, 32, 324, 48));
  place($('.title-logo'), box(rtl ? W - 80 : 36, 32, 44, 30));
  Object.assign(rects.get($('#command-dock')), box(486, 790, 428, 80));
  return { ...fixture, place };
}

for (const rtl of [false, true])
  test(`chat docks beside the dock, from under the logo to the search bar's line (${rtl ? 'RTL' : 'LTR'})`, async (t) => {
    const fixture = besideDockPage(t, { rtl });
    await bind(t, fixture);
    const { panel } = fixture;
    const rect = placed(panel);
    // The side panels' icons keep their lane under the logo.
    if (rtl) assert.equal(rect.right, W - 36 - 48);
    else assert.equal(rect.left, 36 + 48);
    assert.equal(rect.bottom, 790 + 80 + 8, 'its composer level with the dock');
    assert.equal(
      panel.style.getPropertyValue('--gev-assistant-room'),
      `${(878 - (80 + 16) - 12) / 2}px`,
      'half the column',
    );
    assert.equal(panel.style.maxWidth, `${486 - 12 - 84}px`);
    assert.equal(document.body.dataset.chatBesideDock, 'split');
    assert.deepEqual(startColumn.value, {
      top: 96,
      bottom: 878 - 385 - 12,
      start: 36,
      width: PANEL.width,
    });

    fixture.ui.emit('panel-expand');
    assert.equal(document.body.dataset.chatBesideDock, 'panel');
    assert.equal(
      panel.style.getPropertyValue('--gev-assistant-room'),
      `${878 - 96}px`,
    );
    assert.equal(startColumn.value.start, 36, 'the icons stay');

    panel.dataset.minimized = 'true';
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.body.dataset.chatBesideDock, 'bar');
    assert.equal(placed(panel).bottom, 870);
    assert.equal(startColumn.value, null);

    panel.hidden = true;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.body.dataset.chatBesideDock, undefined);
  });

test('chat beside the dock clears a control hung off the search bar, or docks above without room', async (t) => {
  const fixture = besideDockPage(t);
  await bind(t, fixture);
  const addControl = async (left) => {
    const nav = document.createElement('div');
    fixture.place(nav, box(left, 808, 60, 44));
    fixture.$('#gev-omnibar').replaceChildren(nav);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  };
  await addControl(410);
  assert.equal(fixture.panel.style.maxWidth, `${410 - 12 - 84}px`);
  await addControl(300);
  assert.equal(document.body.dataset.chatBesideDock, undefined);
  assert.equal(placed(fixture.panel).left, 100, 'the corner above the dock');
});

test('undocking chat beside the dock gives the start side back', async (t) => {
  const fixture = besideDockPage(t);
  await bind(t, fixture);
  fixture.ui.emit('panel-dock');
  assert.equal(fixture.placement.floating, true);
  assert.equal(document.body.dataset.chatBesideDock, undefined);
  assert.equal(placed(fixture.panel).left, 84 + 24);
  assert.equal(
    placed(fixture.panel).bottom,
    790 - 16,
    'above the dock, which its floating width can reach',
  );
  fixture.placement.reset();
  assert.equal(document.body.dataset.chatBesideDock, 'split');
});

test('undocked chat lands beside a drawer it was covering', async (t) => {
  const fixture = besideDockPage(t);
  fixture.$('#layers-panel').hidden = false;
  await bind(t, fixture);
  fixture.ui.emit('panel-dock');
  assert.equal(placed(fixture.panel).left, 100 + 360 + 12);
  assert.equal(placed(fixture.panel).bottom, 790 - 16);
});

test('clean view and recording show what docked chat covered', () => {
  // Both hide chat but keep its place for when it returns.
  const css = readStylesheet(
    new URL('../ui/styles/ai-chat.css', import.meta.url),
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const covers = [
    ...css.matchAll(/([^{};]*\[data-chat-beside-dock[^{};]*)\{/g),
  ].map(([, selector]) =>
    selector
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\( | (?=\))/g, (gap) => gap.trim()),
  );
  assert.ok(covers.length >= 2);
  document.body.innerHTML =
    '<div id="left-panel-stack"><div data-panel-id="data-panel"></div></div><div id="intel-hud"><div class="hud-top-left"></div><div class="hud-bottom-left"></div></div>';
  document.body.dataset.chatBesideDock = 'split';
  const covered = () =>
    [
      ...document.body.querySelectorAll(
        'div:not(#intel-hud, #left-panel-stack)',
      ),
    ].filter((element) => covers.some((selector) => element.matches(selector)))
      .length;
  try {
    assert.equal(covered(), 2, 'only the readouts');
    document.body.dataset.chatBesideDock = 'panel';
    assert.equal(covered(), 3);
    for (const mode of ['ui-clean-view', 'recording-mode']) {
      document.body.classList.add(mode);
      assert.equal(covered(), 0, mode);
      document.body.classList.remove(mode);
    }
  } finally {
    delete document.body.dataset.chatBesideDock;
    document.body.replaceChildren();
  }
});

test('without a search bar chat docks above the dock and covers nothing', async (t) => {
  const fixture = besideDockPage(t);
  fixture.$('#gev-omnibar').remove();
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, undefined);
  assert.ok(placed(fixture.panel).bottom <= 790);
});

test('the open supplier list paints above docked chat', () => {
  const credits = readStylesheet(
    new URL('../ui/styles/foundation.css', import.meta.url),
  );
  const dock = readStylesheet(
    new URL('../ui/styles/omnibar-dock.css', import.meta.url),
  );
  const raised =
    /#gev-credits:has\(\.gev-credits-popover\)\s*\{\s*z-index:\s*(\d+)/.exec(
      credits,
    );
  const layer = /z-index:\s*(\d+)/.exec(dock);
  assert.ok(Number(raised?.[1]) > Number(layer[1]));
});

test('undocked chat stays above the search bar in a low window', async (t) => {
  const fixture = besideDockPage(t);
  Object.assign(fixture.rects.get(fixture.$('#command-dock')), {
    ...box(486, 300, 428, 56),
  });
  fixture.$('#layers-panel').hidden = false;
  await bind(t, fixture);
  fixture.panel.getBoundingClientRect = tall(fixture.panel);
  fixture.ui.emit('panel-dock');
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const { top, bottom } = placed(fixture.panel);
  assert.ok(top >= 8 && bottom <= 300 - 16, `${top}–${bottom}`);
});

test('undocked chat stays clear of expanded Context', async (t) => {
  const fixture = besideDockPage(t);
  fixture.$('#layers-panel').hidden = false;
  const rail = document.createElement('aside');
  rail.id = 'right-context-rail';
  document.body.append(rail);
  fixture.place(rail, box(700, 120, W - 700, 700));
  document.body.classList.add('context-docked');
  t.after(() => {
    rail.remove();
    document.body.classList.remove('context-docked');
  });
  await bind(t, fixture);
  fixture.ui.emit('panel-dock');
  const { left, right } = placed(fixture.panel);
  assert.ok(right <= 700 && left >= 8, `${left}–${right}`);
});

test('chat keeps its cover while Stories hides the page, so Authoring can uncover it', async (t) => {
  const fixture = lowPage(t);
  let steps = 0;
  fixture.ui.on('chat-step-aside', () => steps++);
  await bind(t, fixture);
  const title = fixture.$('#title-bar');
  title.checkVisibility = () => false;
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(document.body.dataset.chatBesideDock, 'panel');
  assert.equal(uncoverStartPanels(), true);
  assert.equal(steps, 1);
});

test('a bar beside a drawer writes no docking mark as it is placed again', async (t) => {
  const fixture = besideDockPage(t);
  fixture.$('#layers-panel').hidden = false;
  fixture.place(fixture.$('#layers-panel'), box(100, 200, 360, 660));
  fixture.panel.dataset.minimized = 'true';
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, undefined);
  let writes = 0;
  const marks = new MutationObserver((records) => {
    writes += records.length;
  });
  t.after(() => marks.disconnect());
  marks.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-chat-beside-dock'],
  });
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(writes, 0);
});

test('a bar that only its docked height brings to a drawer stays beside it', async (t) => {
  const fixture = besideDockPage(t);
  const { panel } = fixture;
  fixture.$('#layers-panel').hidden = false;
  // The drawer ends 54px above the dock's bottom edge (870).
  fixture.place(fixture.$('#layers-panel'), box(100, 200, 360, 616));
  const measure = panel.getBoundingClientRect;
  // Docked, the bar takes the search bar's height (ai-chat.css).
  panel.getBoundingClientRect = () => {
    const { left, bottom, width } = measure();
    const height = panel.dataset.besideDock ? 56 : 52;
    return box(left, bottom - height, width, height);
  };
  panel.dataset.minimized = 'true';
  await bind(t, fixture);
  for (let pass = 0; pass < 3; pass++) {
    assert.equal(document.body.dataset.chatBesideDock, undefined, `${pass}`);
    window.dispatchEvent(new Event('resize'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
});

test('Settings turning from chat’s to voice’s leaves the search bar’s line', async (t) => {
  const fixture = besideDockPage(t);
  const { panel } = fixture;
  panel.dataset.context = 'chat';
  const ui = fakeUi({
    voicePanel: panel,
    root: fixture.$('#gev-voice-control'),
  });
  const off = bindAssistantPanelLayout({
    ui,
    name: 'voicePanel',
    placement: createAssistantPanelPlacement({ ui, storage: fixture.storage }),
    handle: '.gev-chat-header',
  });
  t.after(off);
  await nextTick();
  assert.equal(document.body.dataset.chatBesideDock, 'split');
  delete panel.dataset.context;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(document.body.dataset.chatBesideDock, undefined);
});

test('chat dragged off beside the dock follows the pointer at its floating size', async (t) => {
  const fixture = besideDockPage(t);
  const { panel } = fixture;
  // Beside the dock the stylesheet gives chat all the room; floating, its own
  // height.
  const measure = panel.getBoundingClientRect;
  panel.getBoundingClientRect = () => {
    const rect = measure();
    if (!panel.dataset.besideDock) return rect;
    const room = parseFloat(
      panel.style.getPropertyValue('--gev-assistant-room'),
    );
    return box(rect.left, rect.bottom - room, rect.width, room);
  };
  await bind(t, fixture);
  const start = placed(panel);
  fixture
    .$('.gev-chat-header strong')
    .dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 110 }));
  window.dispatchEvent(pointer('pointermove', { clientX: 350, clientY: 160 }));
  assert.deepEqual(
    { left: placed(panel).left, top: placed(panel).top },
    { left: start.left + 200, top: start.top + 50 },
  );
  window.dispatchEvent(pointer('pointerup', { clientX: 350, clientY: 210 }));
});

// The elements whose size is watched, each with its observer's callback.
function watchSizes(t) {
  const watched = new Map();
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(element) {
      watched.set(element, this.callback);
    }
    unobserve(element) {
      watched.delete(element);
    }
    disconnect() {}
  };
  t.after(() => {
    globalThis.ResizeObserver = original;
  });
  return watched;
}

test('a control on the search bar row changing width narrows chat again', async (t) => {
  const watched = watchSizes(t);
  const fixture = besideDockPage(t);
  const nav = document.createElement('div');
  fixture.place(nav, box(460, 808, 10, 44));
  fixture.$('#gev-omnibar').append(nav);
  await bind(t, fixture);
  assert.equal(fixture.panel.style.maxWidth, `${460 - 12 - 84}px`);
  fixture.place(nav, box(400, 808, 70, 44));
  watched.get(nav)();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(fixture.panel.style.maxWidth, `${400 - 12 - 84}px`);
});

test('the title growing a line shortens chat under it', async (t) => {
  const watched = watchSizes(t);
  const fixture = besideDockPage(t);
  await bind(t, fixture);
  const title = fixture.$('#title-bar');
  const room = () =>
    parseFloat(fixture.panel.style.getPropertyValue('--gev-assistant-room'));
  const before = room();
  const { left, top, width, height } = title.getBoundingClientRect();
  fixture.place(title, box(left, top, width, height + 20));
  watched.get(title)();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(room(), before - 10, 'half of what the column lost');
});

test('chat beside the dock marks its watched root, so callouts are placed again', async (t) => {
  const fixture = besideDockPage(t);
  const root = fixture.$('#gev-voice-control');
  await bind(t, fixture);
  assert.equal(root.dataset.chatBesideDock, 'split');
  fixture.panel.hidden = true;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(root.dataset.chatBesideDock, undefined);
});

test('the readouts chat hides keep their place for the left panels', (t) => {
  const fixture = besideDockPage(t);
  styleFixture(t, ['ai-chat'], '');
  const readout = fixture.$('.hud-bottom-left');
  for (const mode of ['panel', 'bar']) {
    document.body.dataset.chatBesideDock = mode;
    assert.equal(getComputedStyle(readout).clipPath, 'inset(50%)', mode);
    // Hidden, the rail would no longer stop above it (panelRailGeometry.js).
    assert.notEqual(getComputedStyle(readout).visibility, 'hidden', mode);
  }
  delete document.body.dataset.chatBesideDock;
});

// A window too low for chat and a panel above it, where chat covers them.
function lowPage(t) {
  const fixture = besideDockPage(t);
  Object.assign(
    fixture.rects.get(fixture.$('#command-dock')),
    box(486, 440, 428, 80),
  );
  return fixture;
}

test('chat shares the column only where Data Layers can show search results', async (t) => {
  const fixture = besideDockPage(t);
  const dock = fixture.rects.get(fixture.$('#command-dock'));
  // The column runs from 96 to 8px under the dock.
  Object.assign(dock, box(486, 519, 428, 80));
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, 'panel', '511px');
  Object.assign(dock, box(486, 520, 428, 80));
  globalThis.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(document.body.dataset.chatBesideDock, 'split', '512px');
  assert.equal(startColumn.value.bottom - startColumn.value.top, 260);
});

test('Authoring keeps to the column it shares with chat', (t) => {
  const fixture = besideDockPage(t);
  styleFixture(t, ['scenes'], '');
  const stack = fixture.$('#left-panel-stack');
  const authoring = stack.appendChild(document.createElement('div'));
  authoring.id = 'scene-panel';
  assert.equal(getComputedStyle(authoring).width, '360px');
  stack.style.setProperty('--start-column-width', '304px');
  assert.equal(getComputedStyle(authoring).width, '304px');
});

test('asking for a panel in a low window steps chat down to its bar', async (t) => {
  const fixture = lowPage(t);
  let steps = 0;
  fixture.ui.on('chat-step-aside', () => steps++);
  const off = await bind(t, fixture);
  assert.equal(uncoverStartPanels(), true);
  assert.equal(steps, 1);
  assert.equal(fixture.ui.state.placement.expandable, false, 'no Expand');
  off();
  assert.equal(uncoverStartPanels(), false, 'nothing covers them any more');
  assert.equal(startColumn.value, null);
});

test('Expand is remembered; a panel asked for shrinks chat this once', async (t) => {
  const fixture = besideDockPage(t);
  let steps = 0;
  fixture.ui.on('chat-step-aside', () => steps++);
  await bind(t, fixture);
  const mode = () => document.body.dataset.chatBesideDock;
  assert.equal(fixture.ui.state.placement.expandable, true);
  assert.equal(uncoverStartPanels(), false, 'half height covers nothing');
  fixture.ui.emit('panel-expand');
  assert.equal(mode(), 'panel');
  assert.equal(fixture.storage.getItem(PANEL_EXPANDED_KEY), '1');

  assert.equal(uncoverStartPanels(), true);
  assert.equal(mode(), 'split');
  assert.equal(steps, 0, 'it shrinks rather than minimizing');
  fixture.placement.reset();
  assert.equal(fixture.placement.expanded, true, 'the next opening');

  fixture.ui.emit('panel-expand');
  fixture.placement.reset();
  assert.equal(fixture.placement.expanded, false);
});

test('each opening of chat asks once for the panel above it, where one fits', async (t) => {
  let asked = 0;
  t.after(provideStartCompanion(() => asked++));
  const fixture = besideDockPage(t);
  fixture.panel.hidden = true;
  await bind(t, fixture);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const show = async (hidden) => {
    fixture.panel.hidden = hidden;
    await settle();
  };
  fixture.placement.reset();
  await show(false);
  assert.equal(asked, 1);
  await show(true);
  await show(false);
  assert.equal(asked, 1, 'coming back from Settings is no opening');

  await show(true);
  fixture.placement.setExpanded(true);
  fixture.placement.reset();
  await show(false);
  assert.equal(asked, 1, 'expanded, chat covers it');
  fixture.ui.emit('panel-expand');
  assert.equal(asked, 2, 'shrunk, it shows');
});

test('a low window asks for no panel under chat', async (t) => {
  let asked = 0;
  t.after(provideStartCompanion(() => asked++));
  const fixture = lowPage(t);
  fixture.placement.reset();
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, 'panel');
  assert.equal(asked, 0);
  // A taller window later is no reason to open one under a chat in use.
  Object.assign(
    fixture.rects.get(fixture.$('#command-dock')),
    box(486, 790, 428, 56),
  );
  globalThis.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(document.body.dataset.chatBesideDock, 'split');
  assert.equal(asked, 0);
});

for (const [name, dock] of [
  ['narrow', box(360, 790, 428, 80)],
  ['very low', box(486, 240, 428, 80)],
])
  test(`chat opened in a ${name} window opens no panel once it grows`, async (t) => {
    let asked = 0;
    t.after(provideStartCompanion(() => asked++));
    const fixture = besideDockPage(t);
    const rect = fixture.rects.get(fixture.$('#command-dock'));
    Object.assign(rect, dock);
    fixture.placement.reset();
    await bind(t, fixture);
    assert.equal(document.body.dataset.chatBesideDock, undefined);
    Object.assign(rect, box(486, 790, 428, 80));
    globalThis.dispatchEvent(new Event('resize'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    assert.equal(document.body.dataset.chatBesideDock, 'split');
    assert.equal(asked, 0);
  });

test('what cannot tell whether a panel fits leaves the opening to chat', async (t) => {
  let asked = 0;
  t.after(provideStartCompanion(() => asked++));
  const fixture = besideDockPage(t);
  const omnibar = fixture.$('#gev-omnibar');
  omnibar.remove();
  fixture.placement.reset();
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, undefined);
  assert.equal(asked, 0);
  document.body.append(omnibar);
  globalThis.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(document.body.dataset.chatBesideDock, 'split');
  assert.equal(asked, 1, 'the page was not ready');
});

test('chat leaves the column with the panels already showing', async (t) => {
  const fixture = besideDockPage(t);
  await bind(t, fixture);
  fixture.ui.emit('panel-expand');
  let mode = 'not told';
  const stop = watch(
    startColumn,
    () => (mode = document.body.dataset.chatBesideDock),
    { flush: 'sync' },
  );
  t.after(stop);
  fixture.ui.emit('panel-dock');
  assert.equal(startColumn.value, null);
  assert.equal(mode, undefined, 'hidden, they would measure empty');
});

test('chat opened before the panels are ready still gets its panel', async (t) => {
  let asked = 0;
  const fixture = besideDockPage(t);
  fixture.placement.reset();
  await bind(t, fixture);
  t.after(provideStartCompanion(() => asked++));
  assert.equal(asked, 1);
});

test('the rail writing its classes every frame never holds up the bar', async (t) => {
  const fixture = besideDockPage(t);
  fixture.panel.dataset.minimized = 'true';
  await bind(t, fixture);
  const rail = fixture.$('.gev-panel-rail--left');
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const drawer = fixture.$('#layers-panel');
  fixture.place(drawer, box(100, 200, 360, 660));
  drawer.hidden = false;
  let writing = true;
  const write = () => {
    rail.className = rail.className;
    if (writing) requestAnimationFrame(write);
  };
  write();
  for (let i = 0; i < 6; i++) await frame();
  writing = false;
  assert.equal(document.body.dataset.chatBesideDock, undefined);
});

test('a drawer growing after it opens moves the bar beside it', async (t) => {
  const watched = watchSizes(t);
  const fixture = besideDockPage(t);
  fixture.panel.dataset.minimized = 'true';
  const drawer = fixture.$('#layers-panel');
  drawer.hidden = false;
  fixture.place(drawer, box(100, 200, 360, 100));
  await bind(t, fixture);
  assert.equal(document.body.dataset.chatBesideDock, 'bar');
  fixture.place(drawer, box(100, 200, 360, 660));
  watched.get(drawer)();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(document.body.dataset.chatBesideDock, undefined);
});

test('a drawer open on the start side puts the docked panel beside it', async (t) => {
  const fixture = page(t);
  fixture.$('#layers-panel').hidden = false;
  await bind(t, fixture);
  assert.equal(placed(fixture.panel).left, 100 + 360 + 12);
  // The HUD readout no longer lies under it, so it sits on the dock's line.
  assert.equal(placed(fixture.panel).bottom, 790 - 16);
});

test('a docked panel narrows to the room between the open side panels', async (t) => {
  const fixture = page(t);
  fixture.$('#layers-panel').hidden = false;
  const rail = document.createElement('aside');
  rail.id = 'right-context-rail';
  rail.innerHTML = '<section data-panel-id="context"></section>';
  document.body.append(rail);
  const context = rail.firstElementChild;
  context.checkVisibility = () => true;
  // The panel's box follows its max-width, as a browser's does.
  const wide = fixture.panel.getBoundingClientRect;
  fixture.panel.getBoundingClientRect = () => {
    const rect = wide();
    const width = Math.min(
      rect.width,
      parseFloat(fixture.panel.style.maxWidth) || Infinity,
    );
    return box(rect.left, rect.top, width, rect.height);
  };
  context.getBoundingClientRect = () => box(800, 120, 330, 700);
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  assert.equal(rect.left, 100 + 360 + 12);
  assert.equal(rect.right, 800 - 8);
});

test('a docked panel lies over Context, never the drawer, where it cannot fit between', async (t) => {
  const fixture = page(t);
  fixture.$('#layers-panel').hidden = false;
  const rail = document.createElement('aside');
  rail.id = 'right-context-rail';
  rail.innerHTML = '<section data-panel-id="context"></section>';
  document.body.append(rail);
  const context = rail.firstElementChild;
  context.checkVisibility = () => true;
  // The panel's box follows its max-width, as a browser's does.
  const wide = fixture.panel.getBoundingClientRect;
  fixture.panel.getBoundingClientRect = () => {
    const rect = wide();
    const width = Math.min(
      rect.width,
      parseFloat(fixture.panel.style.maxWidth) || Infinity,
    );
    return box(rect.left, rect.top, width, rect.height);
  };
  context.getBoundingClientRect = () => box(700, 120, 330, 700);
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  assert.equal(rect.left, 100 + 360 + 12);
  assert.equal(rect.width, PANEL.width);
});

test('right to left, the dock corner is bottom-right', async (t) => {
  const fixture = page(t, { rtl: true });
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  assert.equal(rect.right, W - 100);
  assert.equal(rect.bottom, 640 - 16);
});

test('a drag past 6px tears the panel off; it follows the pointer and the spot is kept', async (t) => {
  const fixture = page(t);
  await bind(t, fixture);
  const header = fixture.$('.gev-chat-header strong');
  header.dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 340 }));
  window.dispatchEvent(pointer('pointermove', { clientX: 154, clientY: 343 }));
  assert.equal(fixture.placement.floating, false, '5px is still a press');
  window.dispatchEvent(pointer('pointermove', { clientX: 350, clientY: 240 }));
  assert.equal(fixture.ui.state.placement.dragging, true);
  assert.equal(fixture.ui.state.placement.floating, true);
  assert.deepEqual(
    { left: placed(fixture.panel).left, top: placed(fixture.panel).top },
    { left: 300, top: 224 },
  );
  assert.equal(fixture.storage.getItem(PANEL_OFFSET_KEY), null);
  window.dispatchEvent(pointer('pointerup', { clientX: 350, clientY: 240 }));
  assert.equal(fixture.ui.state.placement.dragging, false);
  assert.deepEqual(JSON.parse(fixture.storage.getItem(PANEL_OFFSET_KEY)), {
    x: 300,
    y: H - (224 + PANEL.height),
  });
});

test('the panel stays 8px inside the viewport while dragged and after a resize', async (t) => {
  const fixture = page(t);
  await bind(t, fixture);
  const header = fixture.$('.gev-chat-header');
  header.dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 340 }));
  window.dispatchEvent(
    pointer('pointermove', { clientX: -900, clientY: -900 }),
  );
  assert.deepEqual(
    { left: placed(fixture.panel).left, top: placed(fixture.panel).top },
    { left: 8, top: 8 },
  );
  window.dispatchEvent(pointer('pointerup', { clientX: -900, clientY: -900 }));
  // Float near the end edge, then narrow the window: it is put back inside.
  fixture.placement.set({ x: W - PANEL.width - 8, y: 100 });
  Object.defineProperty(window, 'innerWidth', {
    value: 1000,
    configurable: true,
  });
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(placed(fixture.panel).right, 1000 - 8);
});

test('Escape during a drag puts the panel back where it started and leaves it open', async (t) => {
  const fixture = page(t);
  await bind(t, fixture);
  const start = placed(fixture.panel);
  let reachedPage = false;
  document.body.addEventListener('keydown', () => {
    reachedPage = true;
  });
  const header = fixture.$('.gev-chat-header');
  header.dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 340 }));
  window.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 200 }));
  assert.equal(fixture.placement.floating, true);
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(reachedPage, false, 'the panel does not also close');
  assert.equal(fixture.placement.floating, false);
  assert.equal(fixture.ui.state.placement.dragging, false);
  assert.deepEqual(placed(fixture.panel), start);
  assert.equal(fixture.storage.getItem(PANEL_OFFSET_KEY), null);
  // After the drag, Escape is the page's again.
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(reachedPage, true);
});

test('presses on header buttons never drag', async (t) => {
  const fixture = page(t);
  await bind(t, fixture);
  fixture
    .$('#close')
    .dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 340 }));
  window.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 200 }));
  assert.equal(fixture.placement.floating, false);
});

test('Dock eases a floating panel back to its corner; Undock tears it off', async (t) => {
  const storage = memoryStorage({
    [PANEL_OFFSET_KEY]: JSON.stringify({ x: 700, y: 300 }),
  });
  const fixture = page(t, { storage });
  await bind(t, fixture);
  assert.equal(fixture.ui.state.placement.floating, true);
  assert.equal(placed(fixture.panel).left, 700);
  assert.equal(placed(fixture.panel).bottom, H - 300);

  fixture.ui.emit('panel-dock');
  assert.equal(fixture.ui.state.placement.floating, false);
  assert.equal(storage.getItem(PANEL_OFFSET_KEY), null);
  assert.equal(placed(fixture.panel).left, 100);
  const snap = fixture.animations.at(-1);
  assert.equal(snap.options.duration, 240);
  assert.equal(snap.keyframes[0].transform, 'translate(600px, -24px)');

  fixture.ui.emit('panel-dock');
  assert.equal(fixture.ui.state.placement.floating, true);
  assert.equal(placed(fixture.panel).left, 124);
  assert.equal(placed(fixture.panel).bottom, 640 - 16 - 24);
  assert.ok(storage.getItem(PANEL_OFFSET_KEY));
});

test('with reduced motion the dock snaps without easing', async (t) => {
  const storage = memoryStorage({
    [PANEL_OFFSET_KEY]: JSON.stringify({ x: 700, y: 300 }),
  });
  const fixture = page(t, { storage });
  fixture.media.reduced = true;
  await bind(t, fixture);
  fixture.ui.emit('panel-dock');
  assert.equal(placed(fixture.panel).left, 100);
  assert.equal(fixture.animations.length, 0);
});

test('phones keep the sheet above the dock: no drag, no undock, a saved spot ignored', async (t) => {
  const storage = memoryStorage({
    [PANEL_OFFSET_KEY]: JSON.stringify({ x: 700, y: 300 }),
  });
  const fixture = page(t, { mobile: true, storage });
  await bind(t, fixture);
  assert.equal(fixture.panel.style.width, `${W - 16}px`);
  const before = placed(fixture.panel);
  // On the dock's centre line, above it.
  assert.equal(before.bottom, 790 - 16);
  fixture
    .$('.gev-chat-header')
    .dispatchEvent(pointer('pointerdown', { clientX: 150, clientY: 340 }));
  window.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 200 }));
  assert.equal(fixture.ui.state.placement.dragging, false);
  fixture.ui.emit('panel-dock');
  assert.equal(
    storage.getItem(PANEL_OFFSET_KEY),
    JSON.stringify({ x: 700, y: 300 }),
  );
  assert.deepEqual(placed(fixture.panel), before);
});

test('719px stays mobile sheet while 720px enables desktop bottom-start docking', async (t) => {
  const fixture = page(t);
  fixture.media.width = 719;
  await bind(t, fixture);
  assert.equal(fixture.panel.style.width, `${W - 16}px`);

  fixture.media.width = 720;
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(fixture.panel.style.width, '');
  assert.equal(placed(fixture.panel).left, 100);
});

test('a stored offset that is not two numbers reads as docked', () => {
  for (const stored of ['{"x":"a","y":2}', 'nope', '{"x":1}']) {
    const placement = createAssistantPanelPlacement({
      ui: null,
      storage: memoryStorage({ [PANEL_OFFSET_KEY]: stored }),
    });
    assert.equal(placement.floating, false, stored);
  }
});

test('a minimized chat panel drags from its mini-reply header and respects mini-reply height at top edge', async (t) => {
  const fixture = page(t);
  fixture.panel.dataset.minimized = 'true';
  fixture.panel.insertAdjacentHTML(
    'beforeend',
    '<aside id="gev-chat-mini-reply"><header><span class="gev-chat-mini-title">GEV</span><button id="expand">↗</button></header></aside>',
  );
  const reply = fixture.$('#gev-chat-mini-reply');
  const replyHeader = fixture.$('#gev-chat-mini-reply > header');
  // Mini reply sits 110px above the minimized bar.
  reply.getBoundingClientRect = () => {
    const p = fixture.panel.getBoundingClientRect();
    return box(p.left, p.top - 110, p.width, 100);
  };
  await bind(t, fixture, {
    handle:
      '.gev-chat-header, #gev-chat-mini-reply > header, #gev-chat-panel[data-minimized="true"] #gev-chat-form',
  });
  const start = placed(fixture.panel);
  replyHeader.dispatchEvent(
    pointer('pointerdown', {
      clientX: start.left + 20,
      clientY: start.top - 90,
    }),
  );
  // Dragging far up clamps so the mini-reply above the bar stays inside EDGE (8px).
  window.dispatchEvent(
    pointer('pointermove', { clientX: start.left + 220, clientY: -200 }),
  );
  window.dispatchEvent(
    pointer('pointerup', { clientX: start.left + 220, clientY: -200 }),
  );
  const moved = placed(fixture.panel);
  assert.equal(moved.left, start.left + 200);
  assert.equal(moved.top, 8 + 110);
});

test('docked, a tall panel stops below the top-center globe actions it would rise into', async (t) => {
  const fixture = page(t);
  // The globe actions dropped under the title row, across the panel's span.
  fixture
    .$('#intel-hud')
    .insertAdjacentHTML('beforebegin', '<nav id="top-center-actions"></nav>');
  const actions = fixture.$('#top-center-actions');
  actions.getBoundingClientRect = () => box(40, 90, 600, 36);
  actions.checkVisibility = () => true;
  // Taller than the room between the actions and the HUD readout.
  PANEL.height = 600;
  t.after(() => {
    PANEL.height = 300;
  });
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  assert.ok(rect.top >= 90 + 36 + 16, `top ${rect.top} under the actions`);
  // The room it may take ends one gap under the actions.
  assert.equal(
    fixture.panel.style.getPropertyValue('--gev-assistant-room'),
    `${640 - 16 - (90 + 36 + 16)}px`,
  );
});

test('docked chat follows the World Timeline and wrapping credits with a 120px minimum', async (t) => {
  const fixture = page(t);
  const { $, panel } = fixture;
  Object.defineProperty(window, 'innerWidth', {
    value: 900,
    configurable: true,
  });
  Object.defineProperty(window, 'innerHeight', {
    value: 600,
    configurable: true,
  });
  $('#intel-hud').insertAdjacentHTML(
    'beforebegin',
    '<nav id="top-center-actions"></nav><div id="gev-omnibar"></div>',
  );
  $('#top-center-actions').getBoundingClientRect = () => box(344, 86, 212, 36);
  const root = document.documentElement;
  const pinia = createPinia();
  const store = useWorldTimeStore(pinia);
  const app = createApp(WorldTimeline).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.$dispose();
    root.style.removeProperty('--credit-line-height');
  });
  // Happy DOM has no layout. Only the dock's position changes.
  $('#command-dock').getBoundingClientRect = () => {
    const lift = root.classList.contains('has-world-timeline') ? 66 : 0;
    const credits =
      parseFloat(root.style.getPropertyValue('--credit-line-height')) || 28;
    return box(250, window.innerHeight - 82 - credits - lift, 400, 56);
  };
  const omnibar = $('#gev-omnibar');
  const dock = $('#command-dock');
  let searchLeft = 310;
  omnibar.getBoundingClientRect = () =>
    box(searchLeft, dock.getBoundingClientRect().top + 8, 280, 34);
  await bind(t, fixture);
  const checkRoom = async (expected) => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    assert.equal(
      panel.style.getPropertyValue('--gev-assistant-room'),
      `${expected}px`,
    );
  };
  await checkRoom(336);
  const initial = store.time;
  const end = initial.timeMs;
  store.time = {
    ...initial,
    supported: true,
    span: { start: end - 3_600_000, end, marks: [] },
  };
  await checkRoom(270);
  root.style.setProperty('--credit-line-height', '44px');
  await checkRoom(254);
  Object.defineProperty(window, 'innerHeight', {
    value: 280,
    configurable: true,
  });
  root.style.setProperty('--credit-line-height', '15px');
  await checkRoom(120);
  assert.equal(placed(panel).top, 8);
  assert.equal(placed(panel).bottom, 128);
  const raised = (element) =>
    element.hasAttribute('data-assistant-overlaps-dock');
  assert.equal(raised(dock), true);
  assert.equal(raised(omnibar), true);

  // The panel still crosses the dock vertically, but only touches the
  // search field's left edge. That leaves the two surfaces disjoint.
  searchLeft = placed(panel).right;
  window.dispatchEvent(new Event('resize'));
  await checkRoom(120);
  assert.equal(raised(dock), false);
  assert.equal(raised(omnibar), false);

  searchLeft -= 1;
  window.dispatchEvent(new Event('resize'));
  await checkRoom(120);
  assert.equal(raised(dock), true);
  assert.equal(raised(omnibar), true);

  Object.defineProperty(window, 'innerHeight', {
    value: 600,
    configurable: true,
  });
  root.style.setProperty('--credit-line-height', '44px');
  store.time = initial;
  await checkRoom(320);
  assert.equal(raised(dock), false);
  assert.equal(raised(omnibar), false);
});

test('chat Settings fits its saved frame between the globe actions and dock after resize', async (t) => {
  const fixture = page(t);
  const { panel, $, rects } = fixture;
  const style = document.createElement('style');
  style.textContent = readStylesheet(
    new URL('../ui/styles/ai-chat.css', import.meta.url),
  );
  document.head.append(style);
  t.after(() => style.remove());
  panel.id = 'gev-voice-panel';
  panel.dataset.context = 'chat';
  $('.hud-bottom-left').hidden = true;
  panel.style.setProperty('--chat-frame-height', '544px');
  // Happy DOM resolves the CSS but doesn't size the box.
  const measure = panel.getBoundingClientRect;
  panel.getBoundingClientRect = () => {
    const { left, bottom, width } = measure();
    const css = getComputedStyle(panel);
    const height = Math.min(
      parseFloat(css.height),
      parseFloat(css.maxHeight) || Infinity,
    );
    return box(left, bottom - height, width, height);
  };
  $('#intel-hud').insertAdjacentHTML(
    'beforebegin',
    '<nav id="top-center-actions"></nav>',
  );
  $('#top-center-actions').getBoundingClientRect = () => box(394, 86, 212, 36);
  Object.defineProperty(window, 'innerWidth', {
    value: 1000,
    configurable: true,
  });
  await bind(t, fixture);
  assert.equal(placed(panel).height, 544);

  Object.defineProperty(window, 'innerHeight', {
    value: 575,
    configurable: true,
  });
  rects.get($('#command-dock')).top = 465;
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(panel.style.getPropertyValue('--gev-assistant-room'), '311px');
  assert.equal(placed(panel).bottom, 465 - 16, 'Settings ends above the dock');
  assert.equal(
    placed(panel).top,
    122 + 16,
    'Settings starts below the actions',
  );
});

test('docked, globe actions outside the panel’s span leave its height alone', async (t) => {
  const fixture = page(t);
  fixture
    .$('#intel-hud')
    .insertAdjacentHTML('beforebegin', '<nav id="top-center-actions"></nav>');
  const actions = fixture.$('#top-center-actions');
  actions.getBoundingClientRect = () => box(900, 90, 212, 36);
  actions.checkVisibility = () => true;
  await bind(t, fixture);
  assert.equal(
    fixture.panel.style.getPropertyValue('--gev-assistant-room'),
    `${640 - 16 - 8}px`,
  );
});

test('docked in a window too low to stay under the globe actions, it keeps the room to the edge', async (t) => {
  const fixture = page(t);
  fixture
    .$('#intel-hud')
    .insertAdjacentHTML('beforebegin', '<nav id="top-center-actions"></nav>');
  const actions = fixture.$('#top-center-actions');
  // Under these the room left (640 - 16 - 452 = 172px) is less than the
  // chat's header, status and composer with a few lines between.
  actions.getBoundingClientRect = () => box(40, 400, 600, 36);
  actions.checkVisibility = () => true;
  await bind(t, fixture);
  assert.equal(
    fixture.panel.style.getPropertyValue('--gev-assistant-room'),
    `${640 - 16 - 8}px`,
  );
});

for (const layers of [false, true]) {
  test(`768×1024 docked Chat clears expanded Context with Data Layers ${layers ? 'open' : 'closed'}`, async (t) => {
    const { innerWidth: width, innerHeight: height } = window;
    window.happyDOM.setViewport({ width: 768, height: 1024 });
    t.after(() => {
      window.happyDOM.setViewport({ width, height });
      document.body.classList.remove('context-docked');
    });
    const { pinia, settle } = mountVoiceView(t);
    const ui = createTestVoiceUi({ panel: true, pinia });
    ui.update('root', { assistantMode: 'chat', chatOpen: true });
    ui.update('chat', { open: true, draft: 'Map', sendDisabled: false });
    await settle();
    const root = ui.element('root');
    root.parentElement.id = 'command-dock';
    const panel = ui.element('chatPanel');
    styleFixture(
      t,
      ['ai-chat'],
      `
      <div id="left-panel-stack"><section id="data-panel" ${layers ? '' : 'hidden'}></section></div>
      <aside id="right-context-rail"></aside>`,
    );
    const column = box(408, 130, 360, 792);
    document.getElementById('right-context-rail').getBoundingClientRect = () =>
      column;
    document.getElementById('left-panel-stack').getBoundingClientRect = () =>
      box(100, 130, 360, 792);
    document.getElementById('data-panel').getBoundingClientRect = () =>
      box(52, 130, 264, 792);
    root.getBoundingClientRect = root.parentElement.getBoundingClientRect =
      () => box(184, 926, 400, 56);
    // Happy DOM has no layout. Apply the panel's offsets and width limit.
    panel.getBoundingClientRect = () =>
      box(
        184 + (parseFloat(panel.style.left) || 0),
        366,
        Math.min(400, parseFloat(panel.style.maxWidth) || 400),
        544,
      );
    document.body.classList.add('context-docked');
    await bind(t, { ui });
    const check = () => {
      const rect = placed(panel);
      assert.ok(
        rect.right <= column.left,
        `Chat ${rect.left}–${rect.right} crosses Context at ${column.left}`,
      );
      assert.ok(
        rect.left >= 0 && rect.width >= 280,
        'room for the header and composer',
      );
      for (const id of [
        'gev-chat-close',
        'gev-voice-settings-button',
        'gev-chat-send',
      ]) {
        const button = panel.querySelector('#' + id);
        assert.ok(button.checkVisibility() && !button.disabled, id);
      }
    };
    check();
    const toggle = async (expanded) => {
      document.body.classList.toggle('context-docked', expanded);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };
    await toggle(false);
    assert.equal(placed(panel).width, 400);
    assert.equal(placed(panel).left, layers ? 328 : 100);
    await toggle(true);
    check();
  });
}

test('short chat keeps the conversation and complete controls reachable through the panel', async (t) => {
  const { pinia, settle } = mountVoiceView(t);
  const ui = createTestVoiceUi({ panel: true, pinia });
  ui.setChatMessages([{ id: 1, role: 'assistant', text: 'Ready' }]);
  ui.update('chat', {
    open: true,
    empty: false,
    status: 'Ready',
    draft: 'one\ntwo\nthree',
    attachments: [{ key: 'a', name: 'notes.txt' }],
    attachMenuOpen: true,
    suggestions: [{ label: 'Map', items: ['Fly to Tokyo'] }],
  });
  await settle();
  ui.element('root').parentElement.id = 'command-dock';
  const panel = ui.element('chatPanel');
  styleFixture(t, ['ai-chat'], '');
  assert.ok(window.innerWidth >= 720);
  assert.equal(getComputedStyle(panel).overflowY, 'auto');
  for (const selector of [
    '.gev-chat-header',
    '#gev-chat-status',
    '#gev-chat-form',
    '#gev-chat-suggestions button',
    '#gev-chat-attachments button',
    '#gev-chat-layer',
    '#gev-chat-file-button',
  ]) {
    const row = panel.querySelector(selector).closest('#gev-chat-panel > *');
    assert.equal(row.hidden, false, selector);
    assert.equal(getComputedStyle(row).flexShrink, '0', selector);
  }
  const log = getComputedStyle(
    panel.querySelector('.gev-chat-message').parentElement,
  );
  assert.equal(log.overflow, 'auto');
  assert.equal(log.minHeight, '128px');
});

for (const [width, height, compact] of [
  [1440, 900, false],
  [390, 844, false],
  [844, 390, true],
]) {
  test(`${width}×${height} empty chat offers each shortcut once`, async (t) => {
    const { innerWidth, innerHeight } = window;
    window.happyDOM.setViewport({ width, height });
    t.after(() =>
      window.happyDOM.setViewport({ width: innerWidth, height: innerHeight }),
    );
    const { pinia, settle } = mountVoiceView(t);
    const ui = createTestVoiceUi({ panel: true, pinia });
    t.after(() => ui.remove());
    const shortcuts = ['Fly to Tokyo', 'Show live flights'];
    const items = [...shortcuts, 'Reset to globe view'];
    ui.update('chat', {
      open: true,
      empty: true,
      quickChecked: true,
      suggestions: [{ label: 'Quick commands', items }],
    });
    await settle();
    styleFixture(t, ['ai-chat'], '');
    const visible = () =>
      [
        ...document.querySelectorAll(
          '#gev-chat-empty button, #gev-chat-suggestions button',
        ),
      ]
        .filter((button) => button.checkVisibility())
        .map((button) => button.textContent);
    assert.deepEqual(visible(), compact ? shortcuts : items);
    ui.update('chat', { quickChecked: true, suggestions: [] });
    await settle();
    assert.deepEqual(visible(), compact ? shortcuts : []);
    ui.update('chat', { quickChecked: false, suggestions: [] });
    await settle();
    assert.deepEqual(visible(), []);
  });
}

for (const { width, height, short } of [
  { width: 688, height: 360, short: true },
  { width: 640, height: 360, short: true },
  { width: 360, height: 400, short: true },
  { width: 844, height: 390, short: true },
  { width: 360, height: 688, short: false },
]) {
  test(`${width}×${height} chat keeps its text box in the panel and gives the answers the height`, async (t) => {
    const { innerWidth, innerHeight } = window;
    window.happyDOM.setViewport({ width, height });
    t.after(() =>
      window.happyDOM.setViewport({ width: innerWidth, height: innerHeight }),
    );
    const { pinia, settle } = mountVoiceView(t);
    const ui = createTestVoiceUi({ panel: true, pinia });
    ui.setChatMessages([{ id: 1, role: 'assistant', text: 'Ready' }]);
    ui.update('chat', {
      open: true,
      empty: false,
      status: 'Ready',
      attachMenuOpen: true,
      suggestions: [
        { label: 'Recent', items: ['One', 'Two', 'Three'] },
        { label: 'Quick commands', items: ['Fly to Tokyo'] },
      ],
    });
    await settle();
    ui.element('root').parentElement.id = 'command-dock';
    styleFixture(t, ['ai-chat'], '');
    const css = (selector) =>
      getComputedStyle(document.querySelector(selector));
    // The conversation scrolls and gives way; the header and composer never do.
    assert.equal(css('#gev-chat-messages').overflow, 'auto');
    // Docked (720px and wider) it keeps a readable minimum and the panel scrolls.
    if (width < 720) {
      assert.equal(parseFloat(css('#gev-chat-messages').minHeight), 0);
      // An open attach menu gives up its height only after the conversation.
      assert.ok(Number(css('#gev-chat-messages').flexShrink) > 100);
    } else assert.equal(css('#gev-chat-messages').minHeight, '128px');
    for (const row of [
      '.gev-chat-header',
      '#gev-chat-status',
      '#gev-chat-form',
    ])
      assert.equal(css(row).flexShrink, '0', row);
    // An open attach menu scrolls too, rather than push the text box out.
    if (width < 720)
      assert.equal(css('#gev-chat-attach-menu').overflowY, 'auto');
    if (short) {
      assert.equal(css('#gev-chat-suggestions').display, 'none');
      return;
    }
    // Upright, suggestions and Quick commands take one row between them.
    const row = css('#gev-chat-suggestions');
    assert.equal(row.display, 'flex');
    assert.equal(row.overflowX, 'auto');
    assert.equal(css('#gev-chat-suggestions > div').flexWrap, 'nowrap');
  });
}

test('the corner buttons step aside for the open chat on a phone only', () => {
  // happy-dom cannot match a root class through `:is(.class *, ...)`; when the
  // class is on is tested in src/ui/pageRootClasses.test.mjs.
  assert.match(
    readStylesheet(
      new URL('../ui/styles/ai-chat.css', import.meta.url),
    ).replace(/\s+/g, ' '),
    /body\.mobile-shell:not\(\[data-mobile-sheet\]\):is\( ?\.chat-panel-open \*, #gev-chat-panel:not\(\[hidden\], \[data-minimized='true'\]\) ?\) :is\(#corner-actions, #gev-stories \.gs-entry\) \{ visibility: hidden; \}/,
  );
});

for (const { layers, rtl } of [
  { layers: false, rtl: false },
  { layers: true, rtl: false },
  { layers: false, rtl: true },
]) {
  test(`800×320 docked Chat clears shifted Reset beside expanded Context (${rtl ? 'RTL' : 'LTR'}, Data Layers ${layers ? 'open' : 'closed'})`, async (t) => {
    const { innerWidth: width, innerHeight: height } = window;
    const prevDir = document.documentElement.dir;
    window.happyDOM.setViewport({ width: 800, height: 320 });
    document.documentElement.dir = rtl ? 'rtl' : '';
    document.documentElement.style.setProperty('--context-dock-top', '84px');
    t.after(() => {
      window.happyDOM.setViewport({ width, height });
      document.documentElement.dir = prevDir;
      document.documentElement.style.removeProperty('--context-dock-top');
      document.body.classList.remove('context-docked');
      document.body.style.removeProperty('--context-dock-top');
      document.body.style.removeProperty('--context-dock-readout');
    });
    const { pinia, settle } = mountVoiceView(t);
    const ui = createTestVoiceUi({ panel: true, pinia });
    ui.update('root', { assistantMode: 'chat', chatOpen: true });
    ui.update('chat', { open: true, draft: 'Map', sendDisabled: false });
    await settle();
    const root = ui.element('root');
    root.parentElement.id = 'command-dock';
    const panel = ui.element('chatPanel');
    styleFixture(
      t,
      ['ai-chat'],
      `
      <nav id="top-center-actions"><button id="reset-globe-view" type="button"></button></nav>
      <div id="style-indicator"></div>
      <div id="left-panel-stack"><section id="data-panel" ${layers ? '' : 'hidden'}></section></div>
      <aside id="right-context-rail"></aside>`,
    );
    const actions = document.getElementById('top-center-actions');
    const resetBtn = document.getElementById('reset-globe-view');
    const rail = document.getElementById('right-context-rail');
    const shift = () =>
      parseFloat(actions.style.getPropertyValue('--top-actions-shift')) || 0;
    const column = rtl ? box(0, 84, 360, 69) : box(440, 84, 360, 69);
    rail.style.bottom = '167px';
    rail.getBoundingClientRect = () => column;
    actions.getBoundingClientRect = () => box(294 + shift(), 86, 212, 36);
    resetBtn.getBoundingClientRect = () =>
      rtl ? box(294 + shift(), 86, 36, 36) : box(470 + shift(), 86, 36, 36);
    document.getElementById('style-indicator').getBoundingClientRect = () =>
      rtl ? box(36, 32, 108, 34) : box(656, 32, 108, 34);
    document.getElementById('left-panel-stack').getBoundingClientRect = () =>
      rtl ? box(340, 82, 360, 70) : box(100, 82, 360, 70);
    document.getElementById('data-panel').getBoundingClientRect = () =>
      rtl ? box(484, 82, 264, 70) : box(52, 82, 264, 70);
    root.getBoundingClientRect = root.parentElement.getBoundingClientRect =
      () => box(200, 157, 400, 56);
    if (rtl) root.style.direction = 'rtl';
    panel.getBoundingClientRect = () =>
      box(
        200 + (parseFloat(panel.style.left) || 0),
        8,
        Math.min(400, parseFloat(panel.style.maxWidth) || 400),
        133,
      );
    document.body.classList.add('context-docked');
    placeContextDockTop(document);
    assert.notEqual(shift(), 0, 'short-window fallback shifts globe actions');
    await bind(t, { ui });

    const assertResetClear = () => {
      const chat = placed(panel);
      const reset = resetBtn.getBoundingClientRect();
      if (rtl) {
        assert.ok(
          chat.left >= reset.right + 8,
          `RTL Chat ${chat.left}–${chat.right} crosses Reset ${reset.left}–${reset.right}`,
        );
        assert.ok(
          reset.left >= column.right + 8,
          `RTL Reset ${reset.left}–${reset.right} crosses Context ${column.left}–${column.right}`,
        );
      } else {
        assert.ok(
          chat.right <= reset.left - 8,
          `Chat ${chat.left}–${chat.right} crosses Reset ${reset.left}–${reset.right}`,
        );
        assert.ok(
          reset.right <= column.left - 8,
          `Reset ${reset.left}–${reset.right} crosses Context ${column.left}–${column.right}`,
        );
      }
      assert.ok(chat.left >= 8 && chat.right <= 792 && chat.width >= 280);
      for (const id of [
        'gev-chat-close',
        'gev-voice-settings-button',
        'gev-chat-send',
      ]) {
        const button = panel.querySelector('#' + id);
        assert.ok(button.checkVisibility() && !button.disabled, id);
      }
    };
    assertResetClear();

    // Growing taller restores Context below Reset and returns Chat's full column room.
    window.happyDOM.setViewport({ width: 800, height: 420 });
    root.getBoundingClientRect = root.parentElement.getBoundingClientRect =
      () => box(200, 257, 400, 56);
    placeContextDockTop(document);
    assert.equal(shift(), 0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    assert.equal(placed(panel).width, 332);

    // Shrinking back to 800×320 shifts Reset beside Context again and Chat clears it.
    window.happyDOM.setViewport({ width: 800, height: 320 });
    root.getBoundingClientRect = root.parentElement.getBoundingClientRect =
      () => box(200, 157, 400, 56);
    placeContextDockTop(document);
    assert.notEqual(shift(), 0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    assertResetClear();
  });
}

test('a minimized chat moves beside a start-side drawer its latest reply would cover', async (t) => {
  const fixture = page(t);
  const bar = { width: 240, height: 50 };
  fixture.panel.dataset.minimized = 'true';
  fixture.panel.getBoundingClientRect = () => {
    const left = ROOT.left + parseFloat(fixture.panel.style.left || '0');
    const bottom =
      ROOT.top + ROOT.height - parseFloat(fixture.panel.style.bottom || '0');
    return box(left, bottom - bar.height, bar.width, bar.height);
  };
  fixture.panel.insertAdjacentHTML(
    'beforeend',
    '<aside id="gev-chat-mini-reply"><header>GEV</header></aside>',
  );
  // The latest reply floats 150px tall, 6px above the bar.
  fixture.$('#gev-chat-mini-reply').getBoundingClientRect = () => {
    const p = fixture.panel.getBoundingClientRect();
    return box(p.left, p.top - 156, p.width, 150);
  };
  const drawer = fixture.$('#layers-panel');
  drawer.hidden = false;
  // A short drawer that ends above the bar (top 640 - 16 - 50 = 574) but
  // below the reply's top (574 - 156 = 418).
  drawer.getBoundingClientRect = () => box(100, 200, 360, 300);
  await bind(t, fixture);
  const rect = placed(fixture.panel);
  assert.equal(rect.left, 100 + 360 + 12);
  // Clear of the HUD readout there, so it sits on the dock's line.
  assert.equal(rect.bottom, 790 - 16);

  // A drawer that ends above the reply leaves the chat in its corner.
  drawer.getBoundingClientRect = () => box(100, 200, 360, 200);
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert.equal(placed(fixture.panel).left, 100);
  assert.equal(placed(fixture.panel).bottom, 640 - 16);
});

test('a non-chat voice panel clamps its pre-layout height to room synchronously', async (t) => {
  const fixture = page(t);
  const { $, panel } = fixture;
  const view = document.defaultView;
  Object.defineProperty(view, 'innerWidth', {
    value: 800,
    configurable: true,
  });
  Object.defineProperty(view, 'innerHeight', {
    value: 320,
    configurable: true,
  });
  $('#intel-hud').classList.remove('active');
  $('.hud-bottom-left').getBoundingClientRect = () => box(0, 0, 0, 0);
  $('#command-dock').getBoundingClientRect = () => box(200, 120, 400, 56);
  // Pre-layout measurement stays at the prior 350px height until ResizeObserver fires.
  panel.id = 'gev-voice-panel';
  delete panel.dataset.context;
  const anchorBottom = ROOT.top + ROOT.height;
  panel.getBoundingClientRect = () => {
    const left = panel.style.left
      ? ROOT.left + parseFloat(panel.style.left)
      : 500;
    const bottom = panel.style.bottom
      ? anchorBottom - parseFloat(panel.style.bottom)
      : 500 + 350;
    return box(left, bottom - 350, PANEL.width, 350);
  };
  const voiceUi = fakeUi({
    voicePanel: panel,
    root: $('#gev-voice-control'),
  });
  const off = bindAssistantPanelLayout({
    ui: voiceUi,
    name: 'voicePanel',
    placement: createAssistantPanelPlacement({
      ui: voiceUi,
      storage: fixture.storage,
    }),
    handle: '.gev-chat-header',
  });
  t.after(off);
  await nextTick();
  assert.equal(panel.style.getPropertyValue('--gev-assistant-room'), '120px');
  // Bottom sits at top (8) + clamped height (120) = 128, not 8 + 350 = 358.
  assert.equal(anchorBottom - parseFloat(panel.style.bottom), 128);
});

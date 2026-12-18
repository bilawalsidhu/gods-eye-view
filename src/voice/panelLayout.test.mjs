// src/voice/panelLayout.test.mjs — voice and chat dock at the bottom-start
// corner, clear of the start-side drawers and the HUD readouts, and float
// where their header is dragged.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import {
  PANEL_OFFSET_KEY,
  bindAssistantPanelLayout,
  createAssistantPanelPlacement,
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
function page(t, { mobile = false, rtl = false, storage = memoryStorage() } = {}) {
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
    [$('#gev-voice-control'), box(ROOT.left, ROOT.top, ROOT.width, ROOT.height)],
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
    return box(left, bottom - PANEL.height, PANEL.width, PANEL.height);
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

test('a drawer open on the start side puts the docked panel beside it', async (t) => {
  const fixture = page(t);
  fixture.$('#layers-panel').hidden = false;
  await bind(t, fixture);
  assert.equal(placed(fixture.panel).left, 100 + 360 + 12);
  // The HUD readout no longer lies under it, so it sits on the dock's line.
  assert.equal(placed(fixture.panel).bottom, 790 - 16);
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
  window.dispatchEvent(pointer('pointermove', { clientX: -900, clientY: -900 }));
  assert.deepEqual(
    { left: placed(fixture.panel).left, top: placed(fixture.panel).top },
    { left: 8, top: 8 },
  );
  window.dispatchEvent(pointer('pointerup', { clientX: -900, clientY: -900 }));
  // Float near the end edge, then narrow the window: it is put back inside.
  fixture.placement.set({ x: W - PANEL.width - 8, y: 100 });
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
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
  assert.equal(storage.getItem(PANEL_OFFSET_KEY), JSON.stringify({ x: 700, y: 300 }));
  assert.deepEqual(placed(fixture.panel), before);
});

test('719px stays mobile sheet while 720px enables desktop bottom-start docking', async (t) => {
  const f719 = page(t);
  f719.media.width = 719;
  await bind(t, f719);
  assert.equal(f719.panel.style.width, `${W - 16}px`);

  const f720 = page(t);
  f720.media.width = 720;
  await bind(t, f720);
  assert.equal(f720.panel.style.width, '');
  assert.equal(placed(f720.panel).left, 100);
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
    pointer('pointerdown', { clientX: start.left + 20, clientY: start.top - 90 }),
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

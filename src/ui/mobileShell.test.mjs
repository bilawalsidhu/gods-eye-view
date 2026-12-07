import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import { StyleManager } from './applicationShell.js';
import {
  MOBILE_SHEET_PANELS,
  MOBILE_TABS,
  initMobileShell,
  nextSheet,
  sheetForPanelId,
} from './mobileShell.js';
import { onPanelOpening } from './rail/panelContent.js';

function element(tag, document) {
  const node = new EventTarget();
  const attributes = new Map();
  const classes = new Set();
  Object.assign(node, {
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    hidden: false,
    textContent: '',
    className: '',
    parent: null,
    scrollTop: 0,
    parentElement: null,
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    style: {
      values: new Map(),
      setProperty(name, value) {
        this.values.set(name, value);
      },
      removeProperty(name) {
        this.values.delete(name);
      },
    },
    setAttribute: (key, value) => attributes.set(key, String(value)),
    getAttribute: (key) => attributes.get(key) ?? null,
    removeAttribute: (key) => attributes.delete(key),
    append(...children) {
      for (const child of children) {
        child.parent = node;
        child.parentElement = node;
        node.children.push(child);
        if (child.id) document.ids.set(child.id, child);
      }
    },
    remove() {
      const siblings = node.parent?.children;
      siblings?.splice(siblings.indexOf(node), 1);
      document.ids.delete(node.id);
    },
    contains(other) {
      for (let current = other; current; current = current.parent)
        if (current === node) return true;
      return false;
    },
    closest(selector) {
      for (let current = node; current; current = current.parent) {
        if (
          selector.startsWith('button, a') &&
          (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL'].includes(
            current.tagName,
          ) ||
            ['slider', 'button'].includes(current.getAttribute('role')) ||
            (current.getAttribute('contenteditable') !== null &&
              current.getAttribute('contenteditable') !== 'false'))
        )
          return current;
        if (selector === '[data-mobile-sheet]' && current.dataset.mobileSheet)
          return current;
      }
      return null;
    },
    querySelectorAll(selector) {
      const found = [];
      const matches = (child) =>
        selector === '[data-mobile-sheet]'
          ? Boolean(child.dataset.mobileSheet)
          : child.tagName === 'BUTTON';
      const walk = (parent) => {
        for (const child of parent.children) {
          if (matches(child)) found.push(child);
          walk(child);
        }
      };
      walk(node);
      return found;
    },
    // Mutable so a test can change a rail or the view switcher between measures.
    bounds: { top: 0, height: 0 },
    getBoundingClientRect: () => ({
      top: node.bounds.top,
      height: node.bounds.height,
    }),
    getClientRects: () => (node.hidden ? [] : [{}]),
    matches: (selector) =>
      (selector === '.panel-collapse-btn' &&
        node.className.split(' ').includes('panel-collapse-btn')) ||
      (selector.startsWith('input, textarea') &&
        ['INPUT', 'TEXTAREA'].includes(node.tagName)),
    focus() {
      document.activeElement = node;
    },
    blur() {
      if (document.activeElement === node)
        document.activeElement = document.body;
    },
  });
  return node;
}

const PANEL_IDS = [...new Set(Object.values(MOBILE_SHEET_PANELS).flat())];

// shown() reads getComputedStyle; Node has none. display:none is hidden.
if (typeof globalThis.getComputedStyle !== 'function') {
  globalThis.getComputedStyle = (node) => ({
    display: node?.style?.values?.get('display') ?? '',
  });
}

function fixture({
  mobile = true,
  expanded = [],
  afterPublish,
  visualViewport = null,
  windowRef,
  canStepBack,
  stepBack,
  onSheetCover,
  ResizeObserverImpl = null,
  viewSwitcher = true,
  viewSwitcherHeight = 0,
  viewSwitcherDisplay = '',
} = {}) {
  const document = new EventTarget();
  document.ids = new Map();
  document.createElement = (tag) => element(tag, document);
  document.getElementById = (id) => document.ids.get(id) ?? null;
  const viewport = element('meta', document);
  viewport.setAttribute('content', 'width=device-width, initial-scale=1.0');
  document.querySelector = (selector) =>
    selector === 'meta[name="viewport"]'
      ? viewport
      : selector === 'dialog[open]' && document.openDialog
        ? {}
        : null;
  document.body = element('body', document);
  document.activeElement = document.body;
  // A field outside the sheets, such as the Omnibar's.
  const field = element('input', document);
  field.id = 'outside-field';
  document.body.append(field);
  const rails = {};
  for (const id of ['left-panel-stack', 'right-context-rail']) {
    rails[id] = element('div', document);
    rails[id].id = id;
    document.body.append(rails[id]);
  }
  for (const id of PANEL_IDS) {
    const panel = element('section', document);
    panel.id = id;
    if (!expanded.includes(id)) panel.classList.add('collapsed');
    // A hidden tray toggle and a collapse control first, like the panels'
    // own chrome in a sheet.
    const toggle = element('button', document);
    toggle.hidden = true;
    const collapse = element('button', document);
    collapse.className = 'panel-collapse-btn';
    panel.append(toggle, collapse, element('button', document));
    const root = ['data-panel', 'pp-toggles'].includes(id)
      ? 'left-panel-stack'
      : 'right-context-rail';
    rails[root].append(panel);
  }

  // Core's dock renders the tab bar and backdrop while the shell publishes;
  // this applies what it publishes the way that component does.
  const backdrop = element('div', document);
  backdrop.id = 'mobile-sheet-backdrop';
  backdrop.hidden = true;
  const tabBar = element('nav', document);
  tabBar.id = 'mobile-tab-bar';
  for (const { sheet } of MOBILE_TABS) {
    const button = element('button', document);
    button.dataset.mobileSheet = sheet;
    button.setAttribute('aria-expanded', 'false');
    tabBar.append(button);
  }
  document.body.append(backdrop, tabBar);
  let switcher = null;
  if (viewSwitcher) {
    switcher = element('nav', document);
    switcher.id = 'view-switcher';
    switcher.bounds.height = viewSwitcherHeight;
    if (viewSwitcherDisplay)
      switcher.style.setProperty('display', viewSwitcherDisplay);
    document.body.append(switcher);
  }
  const views = [];
  const publish = (view) => {
    views.push(view);
    if (!view) {
      backdrop.remove();
      tabBar.remove();
      return;
    }
    backdrop.hidden = !view.sheet;
    tabBar.setAttribute('aria-hidden', String(!view.enabled));
    for (const button of tabBar.children)
      button.setAttribute(
        'aria-expanded',
        String(button.dataset.mobileSheet === view.sheet),
      );
  };

  const media = new EventTarget();
  media.matches = mobile;
  const calls = [];
  const frames = [];
  const resizeObservers = [];
  let closedCount = 0;
  let observed = null;
  class FakeMutationObserver {
    constructor(callback) {
      observed = callback;
    }
    observe() {}
    disconnect() {
      observed = null;
    }
  }
  const shell = initMobileShell({
    documentRef: document,
    publish,
    afterPublish,
    visualViewport,
    windowRef,
    canStepBack,
    stepBack,
    onSheetCover,
    matchMedia: () => media,
    MutationObserverImpl: FakeMutationObserver,
    ResizeObserverImpl: ResizeObserverImpl
      ? function CapturedResizeObserver(callback) {
          const observer = new ResizeObserverImpl(callback);
          resizeObservers.push(observer);
          return observer;
        }
      : null,
    requestFrame: (callback) => frames.push(callback),
    onSheetsClosed: () => {
      closedCount += 1;
    },
    setPanelCollapsed: (panelId, collapsed, options) => {
      calls.push({ panelId, collapsed, ...options });
      const panel = document.getElementById(panelId);
      if (collapsed) panel.classList.add('collapsed');
      else panel.classList.remove('collapsed');
    },
  });
  const tab = (sheet) =>
    document
      .getElementById('mobile-tab-bar')
      .children.find((button) => button.dataset.mobileSheet === sheet);
  const press = (sheet) => {
    const event = new Event('click', { cancelable: true });
    Object.defineProperty(event, 'target', { value: tab(sheet) });
    document.dispatchEvent(event);
  };
  const resize = (matches) => {
    media.matches = matches;
    const event = new Event('change');
    event.matches = matches;
    media.dispatchEvent(event);
  };
  const setBodyClass = (name) => {
    document.body.classList.add(name);
    observed?.();
  };
  const collapsed = (id) =>
    document.getElementById(id).classList.contains('collapsed');
  const runFrames = () => frames.splice(0).forEach((callback) => callback());
  return {
    document,
    shell,
    views,
    calls,
    runFrames,
    closedCount: () => closedCount,
    press,
    tab,
    resize,
    viewport,
    field,
    setBodyClass,
    collapsed,
    switcher,
    resizeObservers,
  };
}

test('every tab names a sheet and every sheet panel maps back to its sheet', () => {
  assert.deepEqual(
    MOBILE_TABS.map(({ sheet }) => sheet),
    Object.keys(MOBILE_SHEET_PANELS),
  );
  for (const [sheet, panels] of Object.entries(MOBILE_SHEET_PANELS))
    for (const panelId of panels) assert.equal(sheetForPanelId(panelId), sheet);
  // Radio has no panel of its own: its stations show inside Context.
  assert.equal(sheetForPanelId('radio-panel'), null);
  assert.equal(sheetForPanelId('unknown-panel'), null);
});

test('pressing a tab opens its sheet, pressing it again closes it', () => {
  assert.equal(nextSheet(null, 'layers'), 'layers');
  assert.equal(nextSheet('layers', 'layers'), null);
  assert.equal(nextSheet('layers', 'more'), 'more');
  assert.equal(nextSheet('layers', 'nonsense'), null);
  assert.equal(nextSheet(null, 'constructor'), null);
});

test('one sheet at a time, presented with aria-expanded and a backdrop', () => {
  const { document, shell, press, tab } = fixture();
  assert.equal(document.body.classList.contains('mobile-shell'), true);
  press('layers');
  assert.equal(shell.getSheet(), 'layers');
  assert.equal(document.body.getAttribute('data-mobile-sheet'), 'layers');
  assert.equal(tab('layers').getAttribute('aria-expanded'), 'true');
  assert.equal(document.getElementById('mobile-sheet-backdrop').hidden, false);
  press('more');
  assert.equal(shell.getSheet(), 'more');
  assert.equal(tab('layers').getAttribute('aria-expanded'), 'false');
  assert.equal(tab('more').getAttribute('aria-expanded'), 'true');
  press('more');
  assert.equal(shell.getSheet(), null);
  assert.equal(document.body.getAttribute('data-mobile-sheet'), null);
  assert.equal(document.getElementById('mobile-sheet-backdrop').hidden, true);
});

// A tap on the map that opens a sheet (a camera picked on the globe) ends with
// the browser's click, which lands on the backdrop the sheet just put under
// the finger. That click closes nothing; the next tap on the backdrop does.
test('the click ending the tap that opened a sheet does not close it', () => {
  const { document, shell } = fixture();
  const backdrop = document.getElementById('mobile-sheet-backdrop');
  const canvas = element('canvas', document);
  document.body.append(canvas);
  const dispatch = (type, target) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  };
  // The press starts on the map; the pick it makes opens Context.
  dispatch('pointerdown', canvas);
  shell.setSheet('context');
  assert.equal(backdrop.hidden, false);
  dispatch('click', backdrop);
  assert.equal(shell.getSheet(), 'context');
  // A tap of its own on the backdrop still closes the sheet.
  dispatch('pointerdown', backdrop);
  dispatch('click', backdrop);
  assert.equal(shell.getSheet(), null);
  canvas.remove();
});

// A host's own tab (or a guide) closes the open sheet by clicking the backdrop
// itself, during a press that began on something else.
test("a script's click on the backdrop closes the sheet", () => {
  const { document, shell, press } = fixture();
  const backdrop = document.getElementById('mobile-sheet-backdrop');
  const hostTab = element('host-tab', document);
  document.body.append(hostTab);
  const dispatch = (type, target) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  };
  press('layers');
  assert.equal(shell.getSheet(), 'layers');
  dispatch('pointerdown', hostTab);
  dispatch('click', backdrop);
  assert.equal(shell.getSheet(), null);
  // With no press at all, as from the keyboard.
  press('layers');
  dispatch('click', backdrop);
  assert.equal(shell.getSheet(), null);
  hostTab.remove();
});

test('sheets borrow panels and put them back exactly as they were', () => {
  // The user left Data Layers and Visual open on desktop.
  const kept = ['data-panel', 'pp-toggles'];
  const { calls, press, collapsed } = fixture({ expanded: kept });
  press('context');
  assert.equal(collapsed('global-context-panel'), false);
  press('layers');
  assert.equal(collapsed('global-context-panel'), true);
  press('layers');
  for (const id of PANEL_IDS)
    assert.equal(collapsed(id), !kept.includes(id), `${id} is back as it was`);
  // Nothing a sheet does is the user's choice, persisted or shared.
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.equal(call.explicit, undefined, `${call.panelId} is not explicit`);
    assert.equal(call.persist, false);
    assert.equal(call.syncShare, false);
  }
  // Already-open panels are not touched.
  assert.ok(!calls.some(({ panelId }) => kept.includes(panelId)));
});

test('a sheet repaints owed content of an already expanded panel before it is measured or focused', () => {
  const { document, press, calls } = fixture({ expanded: ['data-panel'] });
  press('more');
  const dataPanel = document.getElementById('data-panel');
  const rail = document.getElementById('left-panel-stack');
  // Rows a refresh skipped while Data Layers sat behind the More sheet.
  let rows = 'old';
  const events = [];
  const off = onPanelOpening(dataPanel, () => {
    rows = 'current';
    events.push('flush');
  });
  rail.getBoundingClientRect = () => {
    events.push(`measure:${rows}`);
    return { top: 0, height: 0 };
  };
  const query = dataPanel.querySelectorAll;
  dataPanel.querySelectorAll = (selector) => {
    events.push(`focus:${rows}`);
    return query(selector);
  };
  try {
    calls.length = 0;
    press('layers');
    // Already expanded: the sheet presents nothing through the panel chrome.
    assert.deepEqual(
      calls.filter(({ panelId }) => panelId === 'data-panel'),
      [],
    );
    assert.equal(events[0], 'flush');
    assert.ok(events.includes('measure:current'));
    assert.ok(events.includes('focus:current'));
    assert.ok(!events.some((event) => event.endsWith(':old')));
  } finally {
    off();
  }
});

test('a panel the user changes inside a sheet stays as they left it', () => {
  const { press, collapsed, document } = fixture();
  press('layers');
  // The user collapses Data Layers inside the sheet (their own, persisted
  // choice).
  document.getElementById('data-panel').classList.add('collapsed');
  press('layers');
  assert.equal(collapsed('data-panel'), true, 'their collapse is kept');

  // Expanding one in a sheet is kept too, and later sheets respect it.
  press('context');
  press('context');
  press('layers');
  document.getElementById('global-context-panel').classList.remove('collapsed');
  press('more');
  press('more');
  assert.equal(collapsed('global-context-panel'), false);
});

test('focus moves into the sheet and returns to the tab on close', () => {
  const { document, press, tab } = fixture();
  press('more');
  const visual = document.getElementById('pp-toggles');
  assert.equal(document.activeElement, visual.children[2]);
  press('more');
  assert.equal(document.activeElement, tab('more'));

  press('layers');
  const dataPanel = document.getElementById('data-panel');
  // The first visible control that is not the panel's own collapse button.
  assert.equal(document.activeElement, dataPanel.children[2]);
  const escape = new Event('keydown', { cancelable: true });
  escape.key = 'Escape';
  document.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(document.activeElement, tab('layers'));
});

test('the share link keeps the state from before the sheets', () => {
  const { shell, press, document, closedCount } = fixture({
    expanded: ['global-context-panel'],
  });
  assert.equal(shell.sharedCollapsed('data-panel'), undefined);
  press('layers');
  // Data Layers is open only because the sheet borrowed it.
  assert.equal(shell.sharedCollapsed('data-panel'), true);
  assert.equal(shell.sharedCollapsed('global-context-panel'), false);
  assert.equal(shell.sharedCollapsed('unrelated-panel'), undefined);
  // A user change inside the sheet is theirs to share.
  document.getElementById('pp-toggles').classList.remove('collapsed');
  assert.equal(shell.sharedCollapsed('pp-toggles'), false);
  press('more');
  assert.equal(closedCount(), 0, 'switching sheets is not closing');
  press('more');
  assert.equal(closedCount(), 1, 'closing refreshes the share link once');
  assert.equal(shell.sharedCollapsed('data-panel'), undefined);
});

test('Escape closes the sheet only when nothing else took it', () => {
  const { document, shell, press } = fixture();
  const escape = () => {
    const event = new Event('keydown', { cancelable: true, bubbles: true });
    event.key = 'Escape';
    return event;
  };
  press('layers');
  // A field cancelling its edit (or a lightbox closing) handles it first.
  const handled = escape();
  handled.preventDefault();
  document.dispatchEvent(handled);
  assert.equal(shell.getSheet(), 'layers');
  // An open dialog keeps Escape for its native close.
  document.openDialog = true;
  document.dispatchEvent(escape());
  assert.equal(shell.getSheet(), 'layers');
  document.openDialog = false;
  const plain = escape();
  document.dispatchEvent(plain);
  assert.equal(shell.getSheet(), null);
  assert.equal(plain.defaultPrevented, true);
});

test('share state and restores follow the preference, not layout collapse', () => {
  const { shell, press, collapsed, document } = fixture();
  // Layout collapsed Context only for space; the user left it open.
  const context = document.getElementById('global-context-panel');
  context.classList.add('layout-auto-collapsed');
  press('context');
  assert.equal(shell.sharedCollapsed('global-context-panel'), false);
  press('context');
  assert.equal(
    collapsed('global-context-panel'),
    false,
    'not turned into a real collapse',
  );
});

test('layout settling after a sheet opens is part of opening', () => {
  const { press, runFrames, collapsed, document } = fixture({
    expanded: ['global-context-panel'],
  });
  press('context');
  // A rail layout pass on the next frame collapses Context.
  document.getElementById('global-context-panel').classList.add('collapsed');
  runFrames();
  press('context');
  assert.equal(collapsed('global-context-panel'), false, 'put back as it was');
});

test('only taps on a tab toggle sheets', () => {
  const { document, shell, press, tab } = fixture();
  const click = (target) => {
    const event = new Event('click', { cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  };
  press('layers');
  // While a sheet is open the body carries data-mobile-sheet too, which the
  // DOM mirrors in its dataset.
  document.body.dataset.mobileSheet = 'layers';
  click(document.getElementById('data-panel'));
  assert.equal(shell.getSheet(), 'layers');
  click(document.getElementById('mobile-tab-bar'));
  assert.equal(shell.getSheet(), 'layers');
  // A tap usually lands on the tab's icon or label.
  const label = document.createElement('span');
  tab('more').append(label);
  click(label);
  assert.equal(shell.getSheet(), 'more');
});

test('focus that moved before the tab bar renders stays where it went', () => {
  const pending = [];
  const { document, shell, press, tab } = fixture({
    afterPublish: (callback) => pending.push(callback),
  });
  tab('layers').focus();
  press('layers');
  const elsewhere = document.getElementById('outside-field');
  press('layers');
  elsewhere.focus();
  pending.splice(0).forEach((callback) => callback());
  assert.equal(document.activeElement === elsewhere, true);
  press('layers');
  press('layers');
  pending.splice(0).forEach((callback) => callback());
  assert.equal(document.activeElement === tab('layers'), true);
  assert.equal(shell.getSheet(), null);
});

test('the backdrop closes the open sheet', () => {
  const { document, shell, press } = fixture();
  press('context');
  const event = new Event('click');
  Object.defineProperty(event, 'target', {
    value: document.getElementById('mobile-sheet-backdrop'),
  });
  document.dispatchEvent(event);
  assert.equal(shell.getSheet(), null);
});

test('surfaces that own the screen close sheets; scene playback does not', () => {
  for (const mode of ['cockpit-mode', 'recording-mode', 'ui-clean-view']) {
    const { shell, press, setBodyClass, collapsed } = fixture();
    press('layers');
    setBodyClass(mode);
    assert.equal(shell.getSheet(), null, `${mode} closes the sheet`);
    assert.equal(collapsed('data-panel'), true, `${mode} puts panels back`);
    press('layers');
    assert.equal(shell.getSheet(), null, `${mode} keeps sheets closed`);
  }
  // Scene STOP lives in the Scenes panel of the Layers sheet.
  const playback = fixture();
  playback.setBodyClass('scene-playback-mode');
  playback.press('layers');
  assert.equal(playback.shell.getSheet(), 'layers');
});

test('desktop widths never see the shell; crossing to desktop restores it', () => {
  const desktop = fixture({ mobile: false });
  assert.equal(desktop.document.body.classList.contains('mobile-shell'), false);
  desktop.press('layers');
  assert.equal(desktop.shell.getSheet(), null);
  assert.equal(
    desktop.viewport.getAttribute('content'),
    'width=device-width, initial-scale=1.0',
  );

  const phone = fixture({ expanded: ['global-context-panel'] });
  assert.match(phone.viewport.getAttribute('content'), /viewport-fit=cover$/);
  phone.press('context');
  phone.resize(false);
  assert.equal(phone.shell.getSheet(), null);
  assert.equal(phone.document.body.classList.contains('mobile-shell'), false);
  assert.equal(phone.collapsed('global-context-panel'), false);
  assert.equal(
    phone.viewport.getAttribute('content'),
    'width=device-width, initial-scale=1.0',
  );
});

test('the shell publishes whether it is on and which sheet is open', () => {
  const phone = fixture();
  assert.deepEqual(phone.views.at(-1), {
    enabled: true,
    sheet: null,
    tabs: MOBILE_TABS,
  });
  phone.press('context');
  assert.deepEqual(phone.views.at(-1), {
    enabled: true,
    sheet: 'context',
    tabs: MOBILE_TABS,
  });
  phone.resize(false);
  assert.deepEqual(phone.views.at(-1), {
    enabled: false,
    sheet: null,
    tabs: MOBILE_TABS,
  });
  const desktop = fixture({ mobile: false });
  assert.deepEqual(desktop.views, [
    { enabled: false, sheet: null, tabs: MOBILE_TABS },
  ]);
});

test('destroy puts panels back and removes the shell', () => {
  const { document, shell, views, press, viewport, collapsed } = fixture();
  press('layers');
  shell.destroy();
  assert.equal(collapsed('data-panel'), true);
  assert.equal(views.at(-1), null);
  assert.equal(document.getElementById('mobile-tab-bar'), null);
  assert.equal(document.getElementById('mobile-sheet-backdrop'), null);
  assert.equal(document.body.classList.contains('mobile-shell'), false);
  assert.equal(document.body.getAttribute('data-mobile-sheet'), null);
  assert.equal(document.body.style.values.size, 0);
  assert.equal(
    viewport.getAttribute('content'),
    'width=device-width, initial-scale=1.0',
  );
});

test('the phone shell keeps the required attribution visible', () => {
  // Whitespace-normalised, so formatter line wrapping cannot hide a rule.
  const css = readFileSync(
    new URL('./styles/mobile-shell.css', import.meta.url),
    'utf8',
  )
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')');
  /** The declaration block of the rule whose selector list ends with `selector`. */
  const rule = (selector) => {
    const end = css.indexOf(`${selector} {`);
    assert.notEqual(end, -1, `missing rule ending in ${selector}`);
    const open = css.indexOf('{', end);
    return css.slice(open, css.indexOf('}', open));
  };
  const lift = (block) =>
    Number(
      /bottom: calc\(var\(--mobile-tab-space\) \+ (\d+)px \+ var\(--world-timeline-lift, 0px\)\)/.exec(
        block,
      )?.[1],
    );
  const z = (block) => Number(/z-index: (\d+);/.exec(block)?.[1]);
  const idleCredit = rule(
    'body.mobile-shell:not(.recording-mode):not(.cockpit-mode):not(.ui-clean-view) #cesium-credits',
  );
  const idleUnifiedCredit = rule(
    'body.mobile-shell:not(.recording-mode):not(.cockpit-mode):not(.ui-clean-view) #gev-credits',
  );
  // The dock (omnibar-dock.css, 56px tall) floats over the tab bar and the
  // unified attribution footer band, rising over the World Timeline together.
  const floor = Number(
    /--omnibar-dock-bottom: calc\(var\(--mobile-tab-space\) \+ (\d+)px\);/.exec(
      css,
    )?.[1],
  );
  assert.match(
    css,
    /--omnibar-dock-raised: max\(calc\(var\(--omnibar-dock-bottom\) \+ var\(--world-timeline-lift, 0px\)\),/,
  );
  // Idle: unified attribution (#gev-credits) sits cleanly inside the footer
  // band beneath the dock with Google's >=5dp bottom and >=10dp top clear
  // space; legacy #cesium-credits clears above the dock.
  assert.ok(floor > 0);
  assert.ok(lift(idleUnifiedCredit) >= 5);
  assert.ok(lift(idleUnifiedCredit) + 16 + 10 <= floor);
  assert.match(idleUnifiedCredit, /\) !important;/);
  assert.doesNotMatch(
    idleUnifiedCredit,
    /display:\s*none|visibility:\s*hidden|opacity:\s*0|scale:/,
  );
  const dock = rule('body.mobile-shell #command-dock');
  const voice = rule('body.mobile-shell #command-dock #gev-voice-control');
  assert.match(voice, /height: var\(--mobile-voice-height\);/);
  const voiceHeightRem = Number(
    /--mobile-voice-height: ([\d.]+)rem/.exec(css)[1],
  );
  // Share the rem-aware switcher offset, never a fixed lift.
  assert.match(
    idleCredit,
    /bottom: calc\(\s*var\(--mobile-view-switcher-bottom\) \+ var\(--world-timeline-lift, 0px\)\s*\) !important;/,
  );
  assert.doesNotMatch(idleCredit, /106px/);
  const offset =
    /--mobile-view-switcher-bottom: calc\(var\(--mobile-tab-space\) \+ var\(--mobile-voice-height\) \+ ([\d.]+)px\)/.exec(
      css,
    );
  assert.ok(offset, 'offset must track the rem-sized voice height');
  for (const rootPx of [16, 24]) {
    const voiceHeightPx = voiceHeightRem * rootPx;
    const creditLift = voiceHeightPx + Number(offset[1]);
    // The clearance the switcher and the credits had before this control
    // (tab bar + 96px at a 16px root), now read from the voice height.
    if (rootPx === 16) assert.equal(creditLift, 96);
    // The legacy credit clears the raised dock (32px above the tab bar, 56px
    // tall in omnibar-dock.css) at every root font size.
    assert.ok(creditLift >= lift(dock) + 56 + 6);
  }
  // It must beat the dock's :has() placements, so the offset is !important.
  assert.match(idleCredit, /\) !important;/);
  assert.doesNotMatch(
    idleCredit,
    /display:\s*none|visibility:\s*hidden|opacity:\s*0/,
  );
  // A long credit line (map plus outline credits) wraps inside the screen:
  // it wraps, and the box gets a real width, set before the 0.8 scale, so it
  // is divided by it.
  assert.match(idleCredit, /white-space: normal;/);
  assert.match(
    idleCredit,
    /[^-]width: calc\(\(100vw - 20px\) \/ 0\.8\) !important;/,
  );
  assert.match(idleCredit, /max-width: none !important;/);
  assert.match(idleCredit, /scale: 0\.8;/);
  // Keyboard open: unified attribution lifts above the raised Omnibar dock.
  const keyboardCredit = rule(
    'body.mobile-shell.mobile-keyboard-open:not(.recording-mode):not(.cockpit-mode):not(.ui-clean-view) #gev-credits',
  );
  assert.match(
    keyboardCredit,
    /bottom: calc\(var\(--omnibar-dock-raised,.+\) \+ 56px \+ 6px\) !important;/,
  );
  // Open sheet: above everything the sheet covers, drawn above the sheets.
  const sheetCredit = rule(
    'body.mobile-shell[data-mobile-sheet]:not(.recording-mode):not(.cockpit-mode):not(.ui-clean-view) #cesium-credits',
  );
  const sheetUnifiedCredit = rule(
    'body.mobile-shell[data-mobile-sheet]:not(.recording-mode):not(.cockpit-mode):not(.ui-clean-view) #gev-credits',
  );
  assert.match(
    sheetCredit,
    /bottom: calc\(var\(--mobile-sheet-cover, 0px\) \+ 6px\) !important;/,
  );
  assert.match(
    sheetUnifiedCredit,
    /bottom: calc\(var\(--mobile-sheet-cover, 0px\) \+ 6px\) !important;/,
  );
  // An open sheet puts the dock away rather than covering or crowding it.
  assert.match(
    css,
    /&\[data-mobile-sheet\] :is\(#command-dock, #gev-omnibar\) \{ display: none; \}/,
  );
  const railSheet = rule(
    "body.mobile-shell[data-mobile-sheet='more'] #left-panel-stack",
  );
  assert.ok(z(sheetCredit) > z(railSheet));
  assert.ok(z(sheetUnifiedCredit) > z(railSheet));
});

test("a place card's line, figures and lists take the full width of the phone card", () => {
  const css = readFileSync(
    new URL('./styles/mobile-shell.css', import.meta.url),
    'utf8',
  ).replace(/\s+/g, ' ');
  const selector =
    'body.mobile-shell #entity-card > .place-details--ordered > * {';
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, 'missing rule for the place card wrappers');
  const block = css.slice(start, css.indexOf('}', start));
  assert.ok(block.includes('grid-column: 1 / -1'), block);
});

function touchEvent(
  document,
  type,
  target,
  { x = 10, y = 10, count = 1, id = 1, cancelable = true } = {},
) {
  const event = new Event(type, { cancelable });
  const touch = { identifier: id, clientX: x, clientY: y };
  Object.defineProperty(event, 'target', { value: target });
  event.touches =
    type === 'touchend' || type === 'touchcancel'
      ? []
      : Array.from({ length: count }, (_, i) => ({
          ...touch,
          identifier: id + i,
        }));
  event.changedTouches = [touch];
  document.dispatchEvent(event);
  return event;
}

test('downward sheet pull closes through borrowed-panel lifecycle and returns tab focus', () => {
  for (const sheet of Object.keys(MOBILE_SHEET_PANELS)) {
    const phone = fixture();
    const { document, shell, press, tab } = phone;
    press(sheet);
    const target = document.getElementById(MOBILE_SHEET_PANELS[sheet][0]);
    touchEvent(document, 'touchstart', target);
    const move = touchEvent(document, 'touchmove', target, { y: 90 });
    assert.equal(move.defaultPrevented, true);
    assert.equal(shell.getSheet(), sheet, 'waits until finger lifts');
    touchEvent(document, 'touchend', target, { y: 90 });
    assert.equal(shell.getSheet(), null);
    assert.equal(phone.closedCount(), 1);
    assert.equal(document.activeElement, tab(sheet));
    for (const id of MOBILE_SHEET_PANELS[sheet])
      assert.equal(phone.collapsed(id), true);
    assert.ok(
      phone.calls.every(
        (call) => call.persist === false && call.syncShare === false,
      ),
    );
    shell.destroy();
  }
});

test('content scroll stays native, including a scroll that reaches the top mid-gesture', () => {
  for (const nested of [false, true]) {
    const { document, shell, press } = fixture();
    press('layers');
    const panel = document.getElementById('data-panel');
    const scroller = nested
      ? panel
      : document.getElementById('left-panel-stack');
    scroller.scrollTop = 40;
    touchEvent(document, 'touchstart', panel);
    scroller.scrollTop = 0;
    assert.equal(
      touchEvent(document, 'touchmove', panel, { y: 120 }).defaultPrevented,
      false,
    );
    touchEvent(document, 'touchend', panel, { y: 120 });
    assert.equal(shell.getSheet(), 'layers');
    shell.destroy();
  }
});

test('taps, short pulls, upward and horizontal gestures never dismiss', () => {
  for (const path of [
    [],
    [{ x: 12, y: 14 }],
    [{ y: 40 }],
    [{ y: -30 }, { y: 120 }],
    [{ x: 60, y: 12 }, { y: 120 }],
  ]) {
    const { document, shell, press } = fixture();
    press('layers');
    const panel = document.getElementById('data-panel');
    touchEvent(document, 'touchstart', panel);
    for (const point of path) touchEvent(document, 'touchmove', panel, point);
    touchEvent(document, 'touchend', panel, path.at(-1) ?? {});
    assert.equal(shell.getSheet(), 'layers');
    shell.destroy();
  }
});

test('native controls and custom sliders keep touch gestures', () => {
  for (const tag of [
    'button',
    'a',
    'input',
    'select',
    'textarea',
    'label',
    'slider',
    'editable',
  ]) {
    const { document, shell, press } = fixture();
    press('more');
    const control = document.createElement(
      ['slider', 'editable'].includes(tag) ? 'div' : tag,
    );
    if (tag === 'slider') control.setAttribute('role', 'slider');
    if (tag === 'editable') control.setAttribute('contenteditable', 'true');
    const child = document.createElement('span');
    control.append(child);
    document.getElementById('pp-toggles').append(control);
    touchEvent(document, 'touchstart', child);
    assert.equal(
      touchEvent(document, 'touchmove', child, { y: 120 }).defaultPrevented,
      false,
    );
    touchEvent(document, 'touchend', child, { y: 120 });
    assert.equal(shell.getSheet(), 'more');
    shell.destroy();
  }
});

test('multitouch, cancellation, sheet changes and desktop transitions abandon the gesture', () => {
  for (const cancel of [
    'multitouch',
    'cancel',
    'sheet',
    'desktop',
    'noncancelable',
  ]) {
    const { document, shell, press, resize } = fixture();
    press('layers');
    const panel = document.getElementById('data-panel');
    touchEvent(document, 'touchstart', panel);
    if (cancel === 'multitouch')
      touchEvent(document, 'touchstart', document.body, { count: 2 });
    if (cancel === 'cancel') touchEvent(document, 'touchcancel', panel);
    if (cancel === 'sheet') press('context');
    if (cancel === 'desktop') {
      resize(false);
      resize(true);
      press('layers');
    }
    if (cancel === 'noncancelable')
      touchEvent(document, 'touchmove', panel, { y: 30, cancelable: false });
    assert.equal(
      touchEvent(document, 'touchmove', panel, { y: 120 }).defaultPrevented,
      false,
    );
    touchEvent(document, 'touchend', panel, { y: 120 });
    assert.equal(shell.getSheet(), cancel === 'sheet' ? 'context' : 'layers');
    shell.destroy();
  }
});

test('touches outside the active sheet and destroyed listeners cannot dismiss or claim a gesture', () => {
  const { document, shell, press } = fixture();
  press('layers');
  const hiddenPanel = document.getElementById('global-context-panel');
  touchEvent(document, 'touchstart', hiddenPanel);
  assert.equal(
    touchEvent(document, 'touchmove', hiddenPanel, { y: 120 }).defaultPrevented,
    false,
  );
  touchEvent(document, 'touchend', hiddenPanel, { y: 120 });
  assert.equal(shell.getSheet(), 'layers');
  const panel = document.getElementById('data-panel');
  touchEvent(document, 'touchstart', panel);
  shell.destroy();
  assert.equal(
    touchEvent(document, 'touchmove', panel, { y: 120 }).defaultPrevented,
    false,
  );
  touchEvent(document, 'touchend', panel, { y: 120 });
  assert.equal(shell.getSheet(), null);
});

test('opening the Context tab only presents its panel and starts no Context mode', () => {
  const phone = fixture();
  phone.press('context');
  assert.equal(phone.shell.getSheet(), 'context');
  assert.deepEqual(
    phone.calls.map(({ panelId, collapsed }) => ({ panelId, collapsed })),
    [{ panelId: 'global-context-panel', collapsed: false }],
  );
  // The application shell no longer starts Contacts when the tab opens.
  assert.equal(StyleManager.prototype._onMobileTabOpened, undefined);
  phone.shell.destroy();
});

test('a slow downward pull is claimed before Android native scroll takes ownership', () => {
  const { document, shell, press } = fixture();
  press('layers');
  const panel = document.getElementById('data-panel');
  touchEvent(document, 'touchstart', panel, { y: 100 });
  assert.equal(
    touchEvent(document, 'touchmove', panel, { y: 102 }).defaultPrevented,
    false,
    'tap jitter is left native',
  );
  assert.equal(
    touchEvent(document, 'touchmove', panel, { y: 109.3 }).defaultPrevented,
    true,
    'cancel the first directional move while Android still allows it',
  );
  assert.equal(
    touchEvent(document, 'touchmove', panel, { y: 131 }).defaultPrevented,
    true,
  );
  touchEvent(document, 'touchend', panel, { y: 175 });
  assert.equal(shell.getSheet(), null);
  shell.destroy();
});

test('the phone tab bar routes Space Missions through Context', () => {
  assert.equal(sheetForPanelId('space-missions-panel'), null);
  assert.deepEqual(
    MOBILE_TABS.map((tab) => tab.sheet),
    ['layers', 'context', 'more'],
  );
});

test('a phone keyboard lifts the dock but pinch zoom with a focused field does not', () => {
  const viewport = new EventTarget();
  Object.assign(viewport, { height: 844, offsetTop: 0 });
  const innerHeight = globalThis.innerHeight;
  globalThis.innerHeight = 844;
  try {
    const { document, field, shell, resize, runFrames } = fixture({
      visualViewport: viewport,
    });
    const inset = () =>
      document.body.style.values.get('--mobile-keyboard-inset');
    assert.equal(inset(), '0px');
    field.focus();
    document.dispatchEvent(new Event('focusin'));
    Object.assign(viewport, { height: 422, scale: 2 });
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '0px');
    assert.equal(
      document.body.classList.contains('mobile-keyboard-open'),
      false,
    );
    // Non-integer pinch-zoom quantization and small chrome deltas stay closed.
    for (const sample of [
      { height: 337, scale: 2.5 },
      { height: 280.5, scale: 3 },
      { height: 820, scale: 1 },
    ]) {
      Object.assign(viewport, sample);
      viewport.dispatchEvent(new Event('resize'));
      assert.equal(inset(), '0px', JSON.stringify(sample));
      assert.equal(
        document.body.classList.contains('mobile-keyboard-open'),
        false,
        JSON.stringify(sample),
      );
    }
    // An accessory bar or keyboard above the threshold still lifts the dock.
    Object.assign(viewport, { height: 790, scale: 1 });
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '54px');
    assert.equal(
      document.body.classList.contains('mobile-keyboard-open'),
      true,
    );
    Object.assign(viewport, { height: 422, scale: 2 });
    viewport.dispatchEvent(new Event('resize'));
    // The keyboard opens at 2× zoom, then closes without zooming out.
    viewport.height = 250;
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '594px');
    assert.ok(document.body.classList.contains('mobile-keyboard-open'));
    viewport.height = 422;
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '0px');
    Object.assign(viewport, { height: 500, scale: 1 });
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '344px');
    assert.equal(
      document.body.classList.contains('mobile-keyboard-open'),
      true,
    );
    // The window kept its height: the keyboard covers the tab bar.
    assert.equal(
      document.body.classList.contains('mobile-keyboard-resized'),
      false,
    );
    // The page scrolled under the keyboard: the cover is what is below.
    viewport.offsetTop = 40;
    viewport.dispatchEvent(new Event('scroll'));
    assert.equal(inset(), '304px');
    // Pinching with the keyboard still open keeps the dock in view.
    Object.assign(viewport, { height: 250, scale: 2 });
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(inset(), '554px');
    // Without a field in focus (a pinch zoom), nothing is covered.
    field.blur();
    document.dispatchEvent(new Event('focusout'));
    runFrames();
    assert.equal(inset(), '0px');
    assert.equal(
      document.body.classList.contains('mobile-keyboard-open'),
      false,
    );
    resize(false);
    assert.equal(inset(), undefined);
    resize(true);
    shell.destroy();
    assert.equal(inset(), undefined);
  } finally {
    globalThis.innerHeight = innerHeight;
  }
});

test('the shell says how much of the screen the open sheet covers', () => {
  const { innerHeight, getComputedStyle } = globalThis;
  const windowRef = new EventTarget();
  const covers = [];
  let top = 380;
  try {
    globalThis.innerHeight = 800;
    // The stylesheet's part: a rail shows only while its sheet is open.
    let body = null;
    globalThis.getComputedStyle = (node) => ({
      display:
        (node.id === 'right-context-rail' &&
          body?.getAttribute('data-mobile-sheet') === 'context') ||
        (node.id === 'left-panel-stack' &&
          body?.getAttribute('data-mobile-sheet') === 'layers')
          ? 'flex'
          : 'none',
    });
    const { document, shell, resize } = fixture({
      windowRef,
      onSheetCover: (share) => covers.push(share),
    });
    body = document.body;
    document.getElementById('right-context-rail').getBoundingClientRect =
      () => ({ top, height: 742 - top });
    document.getElementById('left-panel-stack').getBoundingClientRect = () => ({
      top,
      height: 742 - top,
    });
    assert.deepEqual(covers, [], 'none open, nothing to say');
    shell.setSheet('context');
    assert.deepEqual(covers.splice(0), [0.525]);
    // Another sheet as tall is said again: a host may lay the map out for it.
    shell.setSheet('layers');
    assert.deepEqual(covers.splice(0), [0.525]);
    shell.setSheet('context');
    assert.deepEqual(covers.splice(0), [0.525]);
    // The window changed height under a sheet that kept its own.
    globalThis.innerHeight = 600;
    top = 180;
    windowRef.dispatchEvent(new Event('resize'));
    assert.deepEqual(covers.splice(0), [0.7]);
    shell.setSheet(null);
    assert.deepEqual(covers.splice(0), [0]);
    shell.setSheet('context');
    covers.length = 0;
    resize(false);
    assert.equal(covers.at(-1), 0, 'none on a desktop width');
    shell.destroy();
  } finally {
    globalThis.innerHeight = innerHeight;
    globalThis.getComputedStyle = getComputedStyle;
  }
});

// An app's WebView shrinks the window itself for the keyboard, and the visual
// viewport with it, so nothing is left out below the visual viewport.
test('a keyboard that shrinks the window puts the tab bar away', () => {
  for (const withViewport of [true, false]) {
    const windowRef = new EventTarget();
    Object.assign(windowRef, { innerWidth: 390, innerHeight: 844 });
    const viewport = withViewport ? new EventTarget() : null;
    const setWindow = (width, height) => {
      Object.assign(windowRef, { innerWidth: width, innerHeight: height });
      if (viewport) Object.assign(viewport, { height, offsetTop: 0 });
      windowRef.dispatchEvent(new Event('resize'));
      viewport?.dispatchEvent(new Event('resize'));
    };
    if (viewport) Object.assign(viewport, { height: 844, offsetTop: 0 });
    const { document, field, shell, runFrames } = fixture({
      visualViewport: viewport,
      windowRef,
    });
    const has = (name) => document.body.classList.contains(name);
    const state = () => [
      has('mobile-keyboard-open'),
      has('mobile-keyboard-resized'),
    ];
    const inset = () =>
      document.body.style.values.get('--mobile-keyboard-inset');
    field.focus();
    document.dispatchEvent(new Event('focusin'));
    assert.deepEqual(state(), [false, false]);
    setWindow(390, 500);
    assert.deepEqual(state(), [true, true]);
    // The window already ends at the keyboard: nothing to lift over.
    assert.equal(inset(), '0px');
    // The keyboard went away with the field still in focus.
    setWindow(390, 844);
    assert.deepEqual(state(), [false, false]);
    // A browser toolbar's change in height is not a keyboard.
    setWindow(390, 790);
    assert.deepEqual(state(), [false, false]);
    setWindow(390, 500);
    assert.deepEqual(state(), [true, true]);
    field.blur();
    document.dispatchEvent(new Event('focusout'));
    runFrames();
    assert.deepEqual(state(), [false, false]);
    // A rotation starts the tallest afresh at the new width.
    field.focus();
    document.dispatchEvent(new Event('focusin'));
    setWindow(844, 390);
    assert.deepEqual(state(), [false, false]);
    setWindow(844, 200);
    assert.deepEqual(state(), [true, true]);
    shell.destroy();
    assert.deepEqual(state(), [false, false]);
  }
});

test('the tab bar and its space step aside while the keyboard shrinks the window', () => {
  const css = readFileSync(
    new URL('./styles/mobile-shell.css', import.meta.url),
    'utf8',
  ).replace(/\s+/g, ' ');
  assert.match(
    css,
    /body\.mobile-shell\.mobile-keyboard-resized \{ --mobile-tab-space: 0px; \}/,
  );
  assert.match(
    css,
    /body\.mobile-shell\.mobile-keyboard-resized #mobile-tab-bar \{ display: none; \}/,
  );
});

// The phone's back gesture on the Context sheet: a swipe across it steps back
// through the cards opened from a card, even scrolled down; without a card
// to return to, the swipe stays the page's.
test('a rightward swipe on the Context sheet steps back to the previous card', () => {
  for (const [history, scrolledTop, expected] of [
    [true, 0, 1],
    [true, 60, 1],
    [false, 0, 0],
  ]) {
    let steps = 0;
    const { document, shell, press } = fixture({
      canStepBack: () => history,
      stepBack: () => {
        steps += 1;
      },
    });
    press('context');
    const panel = document.getElementById('global-context-panel');
    document.getElementById('right-context-rail').scrollTop = scrolledTop;
    touchEvent(document, 'touchstart', panel);
    const move = touchEvent(document, 'touchmove', panel, { x: 90, y: 14 });
    assert.equal(move.defaultPrevented, history);
    touchEvent(document, 'touchend', panel, { x: 90, y: 14 });
    assert.equal(steps, expected);
    assert.equal(shell.getSheet(), 'context', 'the sheet stays open');
    shell.destroy();
  }
});

test("the Layers sheet's open Tools and Authoring keep their height, so neither runs under the next", () => {
  const read = (name) =>
    readFileSync(new URL(`./styles/${name}`, import.meta.url), 'utf8');
  const page = new Window({ width: 360, height: 688 });
  const doc = page.document;
  const style = doc.createElement('style');
  style.textContent = `${read('panel-surfaces.css')}
${read('mobile-shell.css')}`;
  doc.head.append(style);
  doc.body.className = 'mobile-shell';
  doc.body.dataset.mobileSheet = 'layers';
  const stack = doc.createElement('div');
  stack.id = 'left-panel-stack';
  const panel = (id) => {
    const el = doc.createElement('section');
    el.id = id;
    el.dataset.panelId = id;
    const surface = doc.createElement('div');
    surface.dataset.panelSurface = '';
    el.append(surface);
    stack.append(el);
    return el;
  };
  const data = panel('data-panel');
  const tools = panel('utilities-panel');
  const authoring = panel('scene-panel');
  doc.body.append(stack);
  const shrink = (el) => page.getComputedStyle(el).flexShrink;
  // Shrunk to fit the sheet, an open Tools list ran on under Authoring's header.
  assert.equal(shrink(tools) === '0', true, `Tools shrinks: ${shrink(tools)}`);
  assert.equal(shrink(authoring) === '0', true);
  // Data Layers scrolls inside itself: it gives way, but keeps a few rows.
  assert.equal(shrink(data) === '0', false);
  assert.equal(page.getComputedStyle(data).minHeight === '240px', true);
  page.close();
});

test('a notice stands above an open sheet and its attribution line', () => {
  const css = readFileSync(
    new URL('./styles/status.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /body\.mobile-shell\[data-mobile-sheet\][^{}]*#toast \{\s*bottom: calc\(var\(--mobile-sheet-cover, 0px\) \+ 36px\);/,
  );
});

function publishedSwitcherHeight(document) {
  return document.body.style.values.get('--mobile-view-switcher-height');
}

function observedIds(observer) {
  return [...observer.active].map((node) => node.id).sort();
}

/** The sheet ResizeObserver, captured through the fixture's injection point. */
class RecordingResizeObserver {
  constructor(callback) {
    this.callback = callback;
    this.active = new Set();
    this.observations = [];
    this.disconnects = 0;
  }

  observe(node) {
    this.observations.push(node.id ?? null);
    this.active.add(node);
  }

  disconnect() {
    this.disconnects += 1;
    this.active.clear();
  }

  deliver() {
    this.callback();
  }
}

const SHEET_RESIZE_TARGETS = [
  'left-panel-stack',
  'right-context-rail',
  'view-switcher',
];

test('the mobile shell observer watches the view switcher with the rails', () => {
  const phone = fixture({ ResizeObserverImpl: RecordingResizeObserver });
  assert.equal(phone.resizeObservers.length, 1);
  assert.deepEqual(observedIds(phone.resizeObservers[0]), SHEET_RESIZE_TARGETS);
  phone.shell.destroy();
});

test('measureSheet publishes the ceiled height of the shown view switcher', () => {
  // 48.2 ceils to 49 and rounds to 48. An integer must not gain a pixel.
  for (const height of [0, 24, 48.2]) {
    const phone = fixture({ viewSwitcherHeight: height });
    assert.equal(
      publishedSwitcherHeight(phone.document),
      `${Math.ceil(height)}px`,
      `shown height ${height}`,
    );
    phone.shell.destroy();
  }
});

test('an absent view switcher publishes zero height', () => {
  const phone = fixture({ viewSwitcher: false });
  assert.equal(phone.switcher, null);
  assert.equal(publishedSwitcherHeight(phone.document), '0px');
  phone.shell.destroy();
});

test('a hidden view switcher publishes zero height', () => {
  const phone = fixture({
    ResizeObserverImpl: RecordingResizeObserver,
    viewSwitcherHeight: 80.7,
    viewSwitcherDisplay: 'none',
  });
  assert.equal(
    publishedSwitcherHeight(phone.document),
    '0px',
    'display:none is hidden even when the box has height',
  );
  assert.ok(
    observedIds(phone.resizeObservers[0]).includes('view-switcher'),
    'a hidden switcher stays observed so a later show is measured',
  );
  phone.shell.destroy();
});

test('observer delivery recalculates the view-switcher height when its size changes', () => {
  const phone = fixture({
    ResizeObserverImpl: RecordingResizeObserver,
    viewSwitcherHeight: 20,
  });
  const observer = phone.resizeObservers[0];
  assert.equal(publishedSwitcherHeight(phone.document), '20px');
  // 10.2 ceils to 11 and rounds to 10.
  phone.switcher.bounds.height = 10.2;
  observer.deliver();
  assert.equal(publishedSwitcherHeight(phone.document), `${Math.ceil(10.2)}px`);
  phone.switcher.bounds.height = 40;
  observer.deliver();
  assert.equal(publishedSwitcherHeight(phone.document), '40px');
  phone.switcher.style.setProperty('display', 'none');
  phone.switcher.bounds.height = 90.4;
  observer.deliver();
  assert.equal(
    publishedSwitcherHeight(phone.document),
    '0px',
    'hiding the switcher clears the published height',
  );
  phone.switcher.style.removeProperty('display');
  phone.switcher.bounds.height = 15.2;
  observer.deliver();
  assert.equal(publishedSwitcherHeight(phone.document), `${Math.ceil(15.2)}px`);
  phone.shell.destroy();
});

test('desktop disconnects the view-switcher observer and mobile reentry observes it again', () => {
  const phone = fixture({
    ResizeObserverImpl: RecordingResizeObserver,
    viewSwitcherHeight: 22.4,
  });
  const observer = phone.resizeObservers[0];
  const seen = () =>
    observer.observations.filter((id) => id === 'view-switcher').length;
  assert.equal(seen(), 1, 'mobile entry observes #view-switcher');
  assert.equal(phone.resizeObservers.length, 1);
  phone.resize(false);
  assert.ok(observer.disconnects >= 1, 'desktop disconnects the observer');
  assert.equal(observer.active.size, 0);
  phone.switcher.bounds.height = 15.2;
  phone.resize(true);
  assert.equal(
    phone.resizeObservers.length,
    1,
    'reentry reuses the existing observer',
  );
  assert.ok(seen() > 1, 'mobile reentry observes #view-switcher again');
  assert.deepEqual(observedIds(observer), SHEET_RESIZE_TARGETS);
  assert.equal(publishedSwitcherHeight(phone.document), `${Math.ceil(15.2)}px`);
  phone.shell.destroy();
});

test('destroy removes the view-switcher height variable', () => {
  const phone = fixture({ viewSwitcherHeight: 30.2 });
  assert.equal(publishedSwitcherHeight(phone.document), `${Math.ceil(30.2)}px`);
  phone.shell.destroy();
  assert.equal(
    phone.document.body.style.values.has('--mobile-view-switcher-height'),
    false,
  );
});

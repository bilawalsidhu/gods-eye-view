import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeOwningDialogOpen } from './contextEvents.js';
import { bindApplicationShortcuts } from './applicationShortcuts.js';
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { useStoriesStore } from './stores/stories.js';
import StoriesView from './views/StoriesView.vue';
import ExploreScreen from './views/stories/ExploreScreen.vue';
import { mountCreditsView } from './creditsView.js';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
import { setLocale } from '../i18n/index.js';
import { readStylesheet } from '../testSupport/readStylesheet.mjs';

function scene() {
  document.body.replaceChildren();
  const renderer = createStubRenderer();
  const viewer = {};
  bindRenderer(viewer, renderer);
  return { viewer, renderer };
}

test("the renderer's credits show on the line, and the rest in the list it opens", () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Google',
    href: 'https://maps.google.com',
    inline: true,
  });
  const off = mountCreditsView(viewer);
  const line = document.querySelector('#gev-credits .gev-credits-line');
  assert.equal(line.textContent, 'Google');
  assert.equal(line.querySelector('a').href, 'https://maps.google.com/');
  const expand = document.querySelector('.gev-credits-expand');
  assert.equal(expand.hidden, true, 'nothing to list yet');

  const remove = renderer.credits.addStatic({ text: 'Wildlife: iNaturalist' });
  renderer.credits.addStatic({ text: 'Wildlife: iNaturalist' });
  renderer.credits.addStatic({ text: 'OSM', href: 'javascript:alert(1)' });
  assert.equal(expand.hidden, false);
  assert.equal(expand.textContent, 'Data attribution');
  const panel = document.getElementById('gev-credits-panel');
  assert.equal(panel.hidden, true);
  expand.click();
  assert.equal(panel.hidden, false);
  assert.equal(expand.getAttribute('aria-expanded'), 'true');
  const items = [...panel.querySelectorAll('li')].map((li) => li.textContent);
  assert.deepEqual(items, ['Wildlife: iNaturalist', 'OSM'], 'once each');
  assert.equal(panel.querySelector('li:last-child a'), null, 'unsafe link');

  let escaped = false;
  const onEscape = () => {
    escaped = true;
  };
  document.addEventListener('keydown', onEscape);
  panel.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  document.removeEventListener('keydown', onEscape);
  assert.equal(escaped, false, 'Escape stays in attribution');
  assert.equal(panel.hidden, true);
  assert.equal(document.activeElement, expand, 'focus goes back');

  remove();
  assert.equal(
    [...panel.querySelectorAll('li')].length,
    2,
    'a duplicate still credits it',
  );
  off();
  assert.equal(document.getElementById('gev-credits'), null);
  assert.equal(document.getElementById('gev-credits-panel'), null);
});

test('a credit with a logo is drawn as the logo, named by its text', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Google',
    logoUrl: 'https://example.com/logo.png',
    inline: true,
  });
  const off = mountCreditsView(viewer);
  const credit = document.querySelector('#gev-credits .gev-credit');
  const logo = credit.querySelector('img');
  assert.equal(logo.src, 'https://example.com/logo.png');
  assert.equal(logo.alt, 'Google', 'screen readers and copies keep the name');
  assert.equal(credit.textContent, '', 'the logo stands in place of the text');
  off();
});

test('a viewer with no renderer shows no credits line', () => {
  document.body.replaceChildren();
  const off = mountCreditsView({});
  assert.equal(document.getElementById('gev-credits'), null);
  off();
});

test('the credits line is placed wherever the renderer’s own display is', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('./styles/', import.meta.url);
  const missing = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(name, dir), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const parts = [...css.matchAll(/([^{};]+)\{/g)]
      .map((match) => match[1].replace(/\s+/g, ' ').trim())
      .filter((selector) => !selector.startsWith('@'))
      .flatMap((selector) =>
        selector.split(/,(?![^(]*\))/).map((part) => part.trim()),
      );
    // The display's own selectors, without its inner parts, each with the
    // line's counterpart in the same stylesheet.
    for (const part of parts)
      if (
        /#cesium-credits$/.test(part) &&
        !parts.includes(part.replace('#cesium-credits', '#gev-credits'))
      )
        missing.push(`${name}: ${part}`);
  }
  assert.deepEqual(missing, []);
});

test('focus in the list stays in it as it redraws, and goes to the line as it empties', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({ text: 'Esri', inline: true });
  const remove = renderer.credits.addStatic({
    text: 'OSM',
    href: 'https://www.openstreetmap.org/copyright',
  });
  const off = mountCreditsView(viewer);
  const panel = document.getElementById('gev-credits-panel');
  document.querySelector('.gev-credits-expand').click();
  const link = panel.querySelector('li a');
  link.focus();
  const removeOther = renderer.credits.addStatic({ text: 'NOAA' });
  assert.equal(panel.hidden, false);
  assert.ok(panel.contains(document.activeElement), 'still in the list');
  assert.equal(document.activeElement, link, 'the focused link keeps it');
  remove();
  removeOther();
  assert.equal(panel.hidden, true);
  assert.equal(
    document.activeElement,
    document.getElementById('gev-credits'),
    'a line with no link takes it',
  );
  off();
});

test('a credit with linked words links only those words', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Street Level: imagery © Mapillary contributors, CC BY-SA 4.0',
    href: 'https://www.mapillary.com/',
    linkText: 'Mapillary',
    inline: true,
  });
  const off = mountCreditsView(viewer);
  const credit = document.querySelector('#gev-credits .gev-credit');
  const link = credit.querySelector('a');
  assert.equal(link.textContent, 'Mapillary');
  assert.equal(link.href, 'https://www.mapillary.com/');
  assert.equal(
    credit.textContent,
    'Street Level: imagery © Mapillary contributors, CC BY-SA 4.0',
  );
  off();
});

test('the line and its list follow the locale', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({ text: 'NOAA' });
  const off = mountCreditsView(viewer);
  const expand = document.querySelector('.gev-credits-expand');
  const close = document.querySelector('#gev-credits-panel .ui-dialog-close');
  try {
    setLocale('fr');
    assert.equal(expand.textContent, 'Attribution des données');
    assert.equal(
      document.getElementById('gev-credits-panel-title').textContent,
      'Sources des cartes et des données',
    );
    assert.equal(
      close.getAttribute('aria-label'),
      "Fermer l'attribution des données",
    );
    setLocale('de');
    assert.equal(expand.textContent, 'Datenquellen');
    assert.equal(
      document.getElementById('gev-credits-panel-title').textContent,
      'Karten- & Datenquellen',
    );
  } finally {
    setLocale('en');
  }
  assert.equal(expand.textContent, 'Data attribution');
  off();
});

test('the line and its list are the last of the body, and its header is the shared dialog header', () => {
  const { viewer, renderer } = scene();
  document.body.append(document.createElement('main'));
  renderer.credits.addStatic({ text: 'NOAA' });
  const off = mountCreditsView(viewer);
  const children = [...document.body.children];
  assert.deepEqual(
    children.slice(-2).map((element) => element.id),
    ['gev-credits', 'gev-credits-panel'],
    'the page’s rules select them as children of the body',
  );
  const panel = document.getElementById('gev-credits-panel');
  assert.ok(panel.classList.contains('ui-dialog-frame'), 'the shared border');
  const header = panel.querySelector('.ui-dialog-header');
  assert.equal(header.querySelector('h2').id, 'gev-credits-panel-title');
  const close = header.querySelector('.ui-dialog-close');
  assert.ok(close.classList.contains('ui-close-button'), 'a UiCloseButton');
  assert.equal(close.type, 'button');
  assert.equal(close.textContent, 'close');
  assert.equal(close.hasAttribute('title'), false, 'no tip');
  assert.ok(
    close.classList.contains('ui-button--icon'),
    'the kit’s one close: the small glyph button',
  );
  assert.equal(close.hasAttribute('bare'), false, 'no stray attribute');
  assert.equal(close.className.includes('gev-credits'), false, 'no own look');
  off();
  assert.deepEqual(
    [...document.body.children].map((element) => element.tagName),
    ['MAIN'],
  );
});

test('Google 3D logo stays pinned, duplicate Google text is deduped, and hover popover shows full suppliers', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Google Maps',
    logoUrl: 'https://assets.ion.cesium.com/google-credit.png',
    inline: true,
  });
  renderer.credits.addStatic({ text: 'Google', inline: true });
  renderer.credits.addStatic({ text: 'Vexcel Imaging US, Inc.', inline: true });
  renderer.credits.addStatic({ text: 'Landsat / Copernicus', inline: true });
  renderer.credits.addStatic({
    text: 'Data SIO, NOAA, U.S. Navy, NGA, GEBCO',
    inline: true,
  });
  renderer.credits.addStatic({ text: 'CesiumJS', catalog: true });

  const off = mountCreditsView(viewer);
  const logo = document.querySelector('#gev-credits .gev-credit-logo');
  assert.ok(logo);
  assert.equal(logo.alt, 'Google Maps');
  const suppliers = document.querySelector(
    '#gev-credits .gev-credits-suppliers',
  );
  assert.equal(
    suppliers.textContent,
    'Vexcel Imaging US, Inc., Landsat / Copernicus, Data SIO, NOAA, U.S. Navy, NGA, GEBCO',
  );
  assert.equal(document.querySelector('.gev-credits-popover'), null);

  suppliers.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  const popover = document.querySelector('.gev-credits-popover');
  assert.ok(popover, 'hover shows full supplier popover');
  assert.match(popover.textContent, /Vexcel Imaging US, Inc\..*GEBCO/);

  suppliers.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
  assert.equal(document.querySelector('.gev-credits-popover'), null);
  off();
});

test('Esri pins Powered by Esri inline and splits active view credits from catalog feeds in the drawer', () => {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Powered by Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    inline: true,
  });
  renderer.credits.addStatic({ text: 'Re:Earth Terrain / Mapterhorn' });
  renderer.credits.addStatic({
    text: 'CesiumJS',
    href: 'https://cesium.com/cesiumjs/',
    catalog: true,
  });
  renderer.credits.addStatic({
    text: 'Flights: OpenSky Network',
    catalog: true,
  });

  const off = mountCreditsView(viewer);
  const pinned = document.querySelector('#gev-credits .gev-credit--pinned');
  assert.equal(pinned.textContent, 'Powered by Esri');
  const suppliers = document.querySelector(
    '#gev-credits .gev-credits-suppliers',
  );
  assert.equal(
    suppliers.textContent,
    'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
  );

  const expand = document.querySelector('.gev-credits-expand');
  expand.click();
  const panel = document.getElementById('gev-credits-panel');
  assert.equal(panel.hidden, false);

  const activeSection = panel.querySelector('[data-section="active"]');
  const catalogSection = panel.querySelector('[data-section="catalog"]');
  assert.match(activeSection.textContent, /Powered by Esri/);
  assert.match(activeSection.textContent, /Maxar, Earthstar Geographics/);
  assert.match(activeSection.textContent, /Re:Earth Terrain/);
  assert.doesNotMatch(activeSection.textContent, /OpenSky/);
  assert.match(catalogSection.textContent, /CesiumJS/);
  assert.match(catalogSection.textContent, /OpenSky Network/);

  // Clicking outside the panel dismisses it.
  const outside = document.createElement('div');
  document.body.appendChild(outside);
  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(panel.hidden, true);
  off();
});

test('only a still intentional tap on Data attribution opens the dialog; supplier taps and drags are ignored', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(
    new URL('./styles/foundation.css', import.meta.url),
    'utf8',
  ).replace(/\s+/g, ' ');
  assert.match(css, /#gev-credits \{[^}]*pointer-events: none;/);
  assert.match(
    css,
    /@media \(hover: none\) \{ #gev-credits a, #gev-credits \.gev-credits-suppliers \{ pointer-events: none; \} \}/,
  );

  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Vexcel Imaging US, Inc.',
    inline: true,
  });
  renderer.credits.addStatic({ text: 'CesiumJS', catalog: true });
  const off = mountCreditsView(viewer);
  const panel = document.getElementById('gev-credits-panel');
  const suppliers = document.querySelector(
    '#gev-credits .gev-credits-suppliers',
  );
  const expand = document.querySelector('.gev-credits-expand');

  // Clicking supplier text never opens the dialog.
  suppliers.dispatchEvent(
    new MouseEvent('click', { bubbles: true, detail: 1 }),
  );
  assert.equal(panel.hidden, true);

  // A pointer click on Data attribution whose pointerdown began elsewhere (e.g. a globe
  // pan ending over the button) is ignored.
  expand.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      detail: 1,
      clientX: 200,
      clientY: 770,
    }),
  );
  assert.equal(panel.hidden, true);

  // A press that drags more than 10px before releasing is ignored.
  expand.dispatchEvent(
    new Event('pointerdown', { bubbles: true }) &&
      Object.assign(new Event('pointerdown', { bubbles: true }), {
        clientX: 200,
        clientY: 770,
      }),
  );
  expand.dispatchEvent(
    Object.assign(new Event('pointermove', { bubbles: true }), {
      clientX: 220,
      clientY: 770,
    }),
  );
  expand.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      detail: 1,
      clientX: 220,
      clientY: 770,
    }),
  );
  assert.equal(panel.hidden, true);

  // A still press + click on Data attribution opens the dialog.
  expand.dispatchEvent(
    Object.assign(new Event('pointerdown', { bubbles: true }), {
      clientX: 200,
      clientY: 770,
    }),
  );
  expand.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      detail: 1,
      clientX: 202,
      clientY: 771,
    }),
  );
  assert.equal(panel.hidden, false);
  off();
});

function openCredits() {
  const { viewer, renderer } = scene();
  renderer.credits.addStatic({
    text: 'Esri',
    href: 'https://www.esri.com/',
    inline: true,
  });
  renderer.credits.addStatic({
    text: 'OSM',
    href: 'https://www.openstreetmap.org/copyright',
  });
  renderer.credits.addStatic({
    text: 'NOAA',
    href: 'https://www.noaa.gov/',
  });
  const elsewhere = document.createElement('button');
  elsewhere.id = 'elsewhere';
  document.body.prepend(elsewhere);
  const off = mountCreditsView(viewer);
  const panel = document.getElementById('gev-credits-panel');
  const expand = document.querySelector('.gev-credits-expand');
  return { off, panel, expand, elsewhere };
}

const key = (target, init) => {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
};

const dispatch = (target, type) =>
  target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

test('Data attribution blocks background gestures while the list is open', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  expand.click();
  for (const type of ['wheel', 'pointermove', 'touchstart', 'touchmove']) {
    const received = t.mock.fn();
    elsewhere.addEventListener(type, received);
    assert.equal(dispatch(elsewhere, type), false, type);
    assert.equal(received.mock.callCount(), 0, type);
    assert.equal(dispatch(panel, type), true, type);
  }
  const backgroundWheel = t.mock.fn();
  elsewhere.addEventListener('wheel', backgroundWheel);
  assert.equal(
    elsewhere.dispatchEvent(
      new MouseEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
      }),
    ),
    true,
  );
  assert.equal(backgroundWheel.mock.callCount(), 0);
  assert.equal(panel.hidden, false);
  expand.click();
  assert.equal(dispatch(elsewhere, 'wheel'), true);
});

test('Data attribution blocks presses on inline provider links', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  const provider = document.querySelector('#gev-credits a');
  const clicked = t.mock.fn((event) => event.preventDefault());
  for (const activation of ['click', 'auxclick']) {
    expand.click();
    assert.equal(panel.hidden, false);
    provider.addEventListener(activation, clicked);
    assert.equal(dispatch(provider, activation), false, activation);
    for (const type of ['pointerdown', 'pointerup', activation])
      assert.equal(dispatch(provider, type), false, type);
    assert.equal(panel.hidden, true);
  }
  assert.equal(clicked.mock.callCount(), 0);
});

test('the press that dismisses Data attribution does not click the button underneath', (t) => {
  // Older engines accept listener options but ignore the AbortSignal.
  const addListener = window.addEventListener;
  t.mock.method(window, 'addEventListener', function (type, listener, options) {
    if (options && typeof options === 'object') {
      const { capture, passive, once } = options;
      options = { capture, passive, once };
    }
    return addListener.call(this, type, listener, options);
  });
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  const clicked = t.mock.fn();
  elsewhere.addEventListener('click', clicked);
  expand.focus();
  expand.click();
  assert.equal(panel.hidden, false);
  for (const type of ['pointerdown', 'pointerup', 'click'])
    elsewhere.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1 }),
    );
  assert.equal(panel.hidden, true);
  assert.equal(clicked.mock.callCount(), 0);
  assert.ok(
    document.activeElement === expand,
    'outside dismissal restores focus',
  );
  elsewhere.click();
  assert.equal(clicked.mock.callCount(), 1);
});

test('attribution hands hover back to the page when another frame received the release', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  const press = (type, buttons) =>
    elsewhere.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        buttons,
      }),
    );

  expand.click();
  assert.equal(press('pointerdown', 1), false);
  assert.equal(panel.hidden, true);
  assert.equal(
    press('pointermove', 1),
    false,
    'the dismissing drag is swallowed',
  );
  assert.equal(
    press('pointermove', 0),
    true,
    'hover resumes without pointerup',
  );
  assert.equal(press('click', 0), true, 'dismissal listeners were removed');
});

test('the Data attribution list owns Escape only while open', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.hasAttribute('aria-modal'), false);
  assert.equal(escapeOwningDialogOpen(document), false);
  expand.click();
  assert.equal(panel.getAttribute('aria-modal'), 'true');
  assert.equal(escapeOwningDialogOpen(document), true);
});

test('Data attribution Close has a 44px tall touch target', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  expand.click();
  const close = panel.querySelector('.ui-dialog-close');
  assert.ok(
    close.matches('.ui-close-button.ui-button--icon'),
    'the kit’s 24px',
  );
  // The kit's area around it on every touch screen (tap-area.css).
  const css = readStylesheet(new URL('./styles/tap-area.css', import.meta.url));
  assert.match(css, /--tap-area-roomy: 44px;/);
  assert.match(
    css,
    /:where\(\s*\.ui-close-button,[^{}]*\{\s*--tap-area-tall: var\(--tap-area-roomy\);/,
  );
  close.click();
  assert.equal(panel.open, false);
});

test('Data attribution opens a native modal and dismisses on its backdrop', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  const show = t.mock.method(HTMLDialogElement.prototype, 'showModal');
  expand.click();
  assert.equal(show.mock.callCount(), 1);
  assert.ok(show.mock.calls[0].this === panel);
  assert.ok(panel.open);
  panel.getBoundingClientRect = () => ({
    left: 24,
    top: 400,
    right: 464,
    bottom: 756,
  });
  // The browser targets the dialog itself for presses on its backdrop.
  panel.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      clientX: 900,
      clientY: 50,
    }),
  );
  assert.equal(panel.open, false);
  assert.ok(document.activeElement === expand);
});

test('the open Data attribution list holds focus and suppresses page shortcuts', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  const toggleOrbit = t.mock.fn();
  const shortcuts = bindApplicationShortcuts({
    documentRef: document,
    actions: { toggleOrbit },
  });
  t.after(() => shortcuts.destroy());
  expand.click();
  const close = panel.querySelector('.ui-dialog-close');
  assert.equal(key(close, { key: 'o' }).defaultPrevented, false);
  elsewhere.focus();
  assert.ok(document.activeElement === close);
  assert.equal(key(elsewhere, { key: 'o' }).defaultPrevented, true);
  assert.equal(toggleOrbit.mock.callCount(), 0);
  const behindDialog = t.mock.fn();
  document.addEventListener('keydown', behindDialog, true);
  t.after(() => document.removeEventListener('keydown', behindDialog, true));
  // An underlying focus trap must leave Tab's default focus movement alone.
  assert.equal(key(close, { key: 'Tab' }).defaultPrevented, false);
  assert.equal(behindDialog.mock.callCount(), 0);
  close.click();
  key(expand, { key: 'o' });
  assert.equal(toggleOrbit.mock.callCount(), 1);
});

test('Tab and Shift+Tab cycle inside the open Data attribution list', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  expand.focus();
  expand.click();
  const close = panel.querySelector('.ui-dialog-close');
  const links = [...panel.querySelectorAll('a[href]')];
  const last = links.at(-1);
  assert.ok(document.activeElement === close, 'it opens on its close button');
  last.focus();
  const forward = key(last, { key: 'Tab' });
  assert.equal(forward.defaultPrevented, true);
  assert.ok(document.activeElement === close, 'Tab from the last wraps');
  const back = key(close, { key: 'Tab', shiftKey: true });
  assert.equal(back.defaultPrevented, true);
  assert.ok(document.activeElement === last, 'Shift+Tab from the first wraps');
  // Between the ends Tab is the browser's own.
  links[0].focus();
  assert.equal(key(links[0], { key: 'Tab' }).defaultPrevented, false);
});

test('Escape anywhere on the page closes the open Data attribution list', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  expand.focus();
  expand.click();
  // Focus left the list without a press outside it (a script moved it).
  elsewhere.focus();
  const escape = key(document.body, { key: 'Escape' });
  assert.equal(panel.hidden, true);
  assert.equal(escape.defaultPrevented, true);
  assert.ok(
    document.activeElement === expand,
    'focus goes to the Data attribution button',
  );
  // Closed, Escape is the page's again.
  assert.equal(key(document.body, { key: 'Escape' }).defaultPrevented, false);
});

test('closing the Data attribution list returns focus to where it was before it opened', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  // A click that does not focus the button (Safari's), from a focused control.
  elsewhere.focus();
  expand.click();
  assert.ok(panel.contains(document.activeElement));
  panel.querySelector('.ui-dialog-close').click();
  assert.equal(panel.hidden, true);
  assert.ok(
    document.activeElement === elsewhere,
    'focus goes back where it was',
  );
});

test('slash leaves focus in the open Data attribution list above Stories', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  const stories = document.body.appendChild(document.createElement('div'));
  stories.id = 'gev-stories';
  const app = createApp(ExploreScreen).use(createPinia());
  app.mount(stories);
  t.after(() => {
    app.unmount();
    stories.remove();
  });

  expand.click();
  const close = panel.querySelector('.ui-dialog-close');
  const search = stories.querySelector('#exQm');
  const onSearchFocus = t.mock.fn();
  search.addEventListener('focus', onSearchFocus);
  assert.equal(key(close, { key: '/' }).defaultPrevented, false);
  assert.equal(onSearchFocus.mock.callCount(), 0);
  assert.ok(document.activeElement === close, 'focus stays on Close');
  close.click();
  key(expand, { key: '/' });
  assert.ok(document.activeElement === search);
});

test('with Stories open underneath, the open Data attribution list keeps Tab and Escape', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useStoriesStore(pinia);
  const closeStories = t.mock.fn();
  store.connect({ close: closeStories });
  store.mode = 'explore';
  const app = createApp(StoriesView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });

  expand.focus();
  expand.click();
  const close = panel.querySelector('.ui-dialog-close');
  const last = [...panel.querySelectorAll('a[href]')].at(-1);
  assert.ok(document.activeElement === close);
  last.focus();
  assert.equal(key(last, { key: 'Tab' }).defaultPrevented, true);
  assert.ok(document.activeElement === close, 'Tab stays in the list');
  assert.equal(
    key(close, { key: 'Tab', shiftKey: true }).defaultPrevented,
    true,
  );
  assert.ok(document.activeElement === last, 'so does Shift+Tab');
  key(last, { key: 'Escape' });
  assert.equal(panel.hidden, true, 'Escape closes the list');
  assert.equal(closeStories.mock.callCount(), 0);
  assert.ok(document.activeElement === expand);
  key(expand, { key: 'Escape' });
  assert.equal(closeStories.mock.callCount(), 1);
});

test('with no control to go to, Tab keeps focus on the open list', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  expand.click();
  for (const control of panel.querySelectorAll('a[href], button'))
    control.remove();
  assert.equal(panel.getAttribute('tabindex'), '-1');
  const tab = key(document.body, { key: 'Tab' });
  assert.equal(tab.defaultPrevented, true);
  assert.ok(document.activeElement === panel);
});

test('closing the list skips unavailable openers and falls back to the credits line', (t) => {
  const { off, panel, expand, elsewhere } = openCredits();
  t.after(off);
  elsewhere.focus();
  expand.click();
  elsewhere.disabled = true;
  key(document.body, { key: 'Escape' });
  assert.ok(document.activeElement === expand, 'skip a disabled control');

  elsewhere.disabled = false;
  elsewhere.focus();
  expand.click();
  t.mock.method(elsewhere, 'focus', () => {});
  key(document.body, { key: 'Escape' });
  assert.ok(
    document.activeElement === expand,
    'retry when focus does not move',
  );

  elsewhere.focus.mock.restore();
  elsewhere.focus();
  expand.click();
  elsewhere.remove();
  expand.hidden = true;
  key(document.body, { key: 'Escape' });
  assert.equal(panel.hidden, true);
  assert.ok(document.activeElement === document.getElementById('gev-credits'));
});

test('keyboard input after an outside press without pointerup is not swallowed', (t) => {
  const { off, panel, expand } = openCredits();
  t.after(off);
  const pointerDownOutside = () => {
    expand.click();
    window.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 1,
        clientX: 900,
        clientY: 50,
      }),
    );
    assert.equal(panel.hidden, true);
  };
  pointerDownOutside();
  const kbdClick = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    detail: 0,
  });
  expand.dispatchEvent(kbdClick);
  assert.equal(kbdClick.defaultPrevented, false);

  pointerDownOutside();
  key(expand, { key: 'Enter' });
  const followClick = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    detail: 1,
  });
  expand.dispatchEvent(followClick);
  assert.equal(followClick.defaultPrevented, false);
});

test('Data attribution keeps z-index 9000 for engines without showModal top layer', (t) => {
  const style = document.createElement('style');
  style.textContent = readStylesheet(
    new URL('./styles/foundation.css', import.meta.url),
  );
  document.head.append(style);
  t.after(() => style.remove());
  const { off, panel, expand } = openCredits();
  t.after(off);
  expand.click();
  assert.equal(getComputedStyle(panel).zIndex, '9000');
});

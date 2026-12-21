import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import { createPinia } from 'pinia';
import { fromDegrees } from '../geo/ellipsoid.js';
import { bindRenderer } from '../render/rendererOf.js';
import { useSolunarStore } from '../ui/stores/solunar.js';
import { formatLatLon } from './format.js';
import {
  SOLUNAR_ID,
  SPOT_MARKER_ID,
  mapCenterSpot,
  mountSolunarForShell,
  pickSpot,
} from './solunarShell.js';

const onGlobe = (x, y) => fromDegrees(-100 + x / 100, 30 + y / 100);

/** Give `viewer` the renderer the card draws and flies through. */
function bindFakeRenderer(viewer, hit = onGlobe) {
  let current = null;
  bindRenderer(viewer, {
    canvas: viewer.scene.canvas,
    camera: { pose: () => ({ lat: 10, lon: 20 }) },
    query: { pickPosition: () => null, pickEllipsoid: (x, y) => hit(x, y) },
    draw: {
      points: () => ({
        clear() {
          if (current) viewer.removed.push(current);
          current = null;
          viewer.renders.n++;
        },
        upsert(items) {
          current = items[0];
          viewer.added.push(current);
          viewer.renders.n++;
        },
        size() {
          return current ? 1 : 0;
        },
        dispose() {},
      }),
    },
  });
}

function fakeViewer({ hit = onGlobe, bound = true } = {}) {
  const added = [];
  const removed = [];
  const canvas = new Window().document.createElement('canvas');
  Object.defineProperty(canvas, 'clientWidth', { value: 800 });
  Object.defineProperty(canvas, 'clientHeight', { value: 600 });
  canvas.getBoundingClientRect = () => ({ left: 10, top: 20 });
  const viewer = {
    added,
    removed,
    renders: { n: 0 },
    scene: {
      canvas,
      requestRender() {
        this.owner.renders.n++;
      },
    },
    camera: {
      pickEllipsoid: (px) => hit(px.x, px.y),
    },
    entities: {
      add: (e) => {
        added.push(e);
        return e;
      },
      remove: (e) => removed.push(e),
    },
  };
  viewer.scene.owner = viewer;
  if (bound) bindFakeRenderer(viewer, hit);
  return viewer;
}

// The card owner publishes what the view renders; the test reads the
// presentation from the store instead of a rendered body.
function setup({ open = false, viewer = fakeViewer() } = {}) {
  const window = new Window();
  const doc = window.document;
  const root = doc.createElement('div');
  root.id = SOLUNAR_ID;
  root.className = open ? '' : 'collapsed';
  doc.body.append(root);
  const store = useSolunarStore(createPinia());
  const mount = mountSolunarForShell(
    { viewer },
    { document: doc, store, now: () => Date.UTC(2026, 10, 3, 18) },
  );
  const fire = (type, { timeStamp, ...init } = {}) => {
    const event = new window.MouseEvent(type, { button: 0, ...init });
    if (timeStamp != null)
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    return viewer.scene.canvas.dispatchEvent(event);
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  return { window, doc, root, store, viewer, mount, fire, tick };
}

// The spot as the card shows it: the same text the view renders.
const spotText = (store) => {
  const spot = store.panel?.spot;
  return spot ? formatLatLon(spot.latDeg, spot.lonDeg) : '';
};
// The days as the card shows them: one row per local day.
const dayDates = (store) => (store.panel?.days ?? []).map((day) => day.date);

test('pickSpot converts a pixel pick to degrees, and says null for the sky', () => {
  const v = fakeViewer();
  const s = pickSpot(v, 100, 200);
  assert.ok(Math.abs(s.latDeg - 32) < 1e-9 && Math.abs(s.lonDeg - -99) < 1e-9);
  assert.equal(pickSpot(fakeViewer({ hit: () => undefined }), 1, 1), null);
  assert.equal(pickSpot(null, 1, 1), null);
});

test('mapCenterSpot picks the middle pixel, else the camera position', () => {
  const picks = [];
  const v = fakeViewer({
    hit: (x, y) => {
      picks.push([x, y]);
      return onGlobe(x, y);
    },
  });
  mapCenterSpot(v);
  assert.deepEqual(picks, [[400, 300]]);
  const sky = mapCenterSpot(fakeViewer({ hit: () => undefined }));
  assert.ok(
    Math.abs(sky.latDeg - 10) < 1e-9 && Math.abs(sky.lonDeg - 20) < 1e-9,
  );
});

test('a closed card shows nothing until it opens; opening picks the map centre and marks it', async () => {
  const { root, store, viewer, tick } = setup();
  assert.equal(store.panel?.spot, null);
  assert.equal(dayDates(store).length, 0);
  assert.equal(viewer.added.length, 0);
  root.classList.remove('collapsed');
  await tick();
  assert.equal(dayDates(store).length, 7);
  assert.match(spotText(store), /^33\.000°N 96\.000°W/);
  assert.equal(viewer.added.length, 1);
  assert.equal(viewer.added[0].id, SPOT_MARKER_ID);
  assert.equal(root.dataset.solunarMarker, '1');
  root.classList.add('collapsed');
  await tick();
  assert.equal(viewer.removed.length, 1, 'marker leaves with the card');
  assert.equal(root.dataset.solunarMarker, '0');
});

test('a click on the map picks the spot only while the card is open', async () => {
  const { root, store, fire, tick, viewer } = setup();
  fire('pointerdown', { clientX: 110, clientY: 220 });
  fire('pointerup', { clientX: 110, clientY: 220 });
  assert.equal(store.panel?.spot, null, 'closed card ignores the map');
  root.classList.remove('collapsed');
  await tick();
  fire('pointerdown', { clientX: 110, clientY: 220 });
  fire('pointerup', { clientX: 110, clientY: 220 });
  // client (110, 220) -> canvas (100, 200)
  assert.match(spotText(store), /^32\.000°N 99\.000°W/);
  assert.equal(viewer.added.length, 2);
  assert.equal(viewer.removed.length, 1, 'the old dot is replaced');
});

test('a drag or a long press is not a click', async () => {
  const { root, store, fire, tick } = setup({ open: true });
  await tick();
  const before = spotText(store);
  fire('pointerdown', { clientX: 110, clientY: 220 });
  fire('pointerup', { clientX: 150, clientY: 260 });
  assert.equal(spotText(store), before);
  // held for 2 s by the event clock (a busy page can delay the handlers, not the stamps)
  fire('pointerdown', { clientX: 110, clientY: 220, timeStamp: 1000 });
  fire('pointerup', { clientX: 110, clientY: 220, timeStamp: 3000 });
  assert.equal(spotText(store), before);
  // a slow page between the two handlers is still a click
  fire('pointerdown', { clientX: 110, clientY: 220, timeStamp: 5000 });
  await new Promise((r) => setTimeout(r, 700));
  fire('pointerup', { clientX: 110, clientY: 220, timeStamp: 5080 });
  assert.match(spotText(store), /^32\.000°N 99\.000°W/);
  store.controls.useCenter(); // the view's "Use map centre" button
  assert.equal(spotText(store), before);
  fire('pointerup', { clientX: 110, clientY: 220, button: 2 });
  assert.equal(spotText(store), before, 'a right button never picks');
  assert.ok(root);
});

test('a click on the sky keeps the old spot', async () => {
  let sky = false;
  const viewer = fakeViewer({
    hit: (x, y) => (sky ? undefined : onGlobe(x, y)),
  });
  const { store, fire, tick } = setup({ open: true, viewer });
  await tick();
  const before = spotText(store);
  sky = true;
  fire('pointerdown', { clientX: 110, clientY: 220 });
  fire('pointerup', { clientX: 110, clientY: 220 });
  assert.equal(spotText(store), before);
});

test('a chosen spot survives closing and reopening; "Use map centre" goes back', async () => {
  const { root, store, fire, tick } = setup({ open: true });
  await tick();
  fire('pointerdown', { clientX: 110, clientY: 220 });
  fire('pointerup', { clientX: 110, clientY: 220 });
  root.classList.add('collapsed');
  await tick();
  root.classList.remove('collapsed');
  await tick();
  assert.match(spotText(store), /^32\.000°N 99\.000°W/);
  store.controls.useCenter(); // the view's "Use map centre" button
  assert.match(spotText(store), /^33\.000°N 96\.000°W/);
});

test('mounting twice does nothing; destroy removes listeners and the dot', async () => {
  const { doc, store, mount, root, viewer, fire, tick } = setup({ open: true });
  await tick();
  assert.equal(
    mountSolunarForShell({ viewer }, { document: doc, store }),
    null,
  );
  mount.destroy();
  assert.equal(viewer.removed.length, 1);
  assert.equal(store.panel, null, 'the card publishes nothing any more');
  assert.equal(store.controls, null, 'the controls are disconnected');
  fire('pointerdown', { clientX: 1, clientY: 1 });
  fire('pointerup', { clientX: 1, clientY: 1 });
  assert.equal(store.panel, null);
  assert.equal(viewer.added.length, 1, 'no dot comes back');
  assert.equal(root.dataset.solunarMounted, undefined);
});

test('an unbound viewer fails clearly, then mounts and marks once a renderer is bound', async () => {
  const window = new Window();
  const doc = window.document;
  const root = doc.createElement('div');
  root.id = SOLUNAR_ID;
  root.className = 'collapsed';
  doc.body.append(root);
  const store = useSolunarStore(createPinia());
  const viewer = fakeViewer({ bound: false });

  assert.throws(
    () => mountSolunarForShell({ viewer }, { document: doc, store }),
    /no renderer to draw with[\s\S]*render\/cesium\/unbound/,
    'the card says why it cannot mark the spot',
  );
  assert.equal(
    root.dataset.solunarMounted,
    undefined,
    'a failed mount leaves the card free to mount again',
  );
  assert.equal(
    store.panel,
    null,
    'nothing published for a card that did not mount',
  );
  assert.equal(viewer.added.length, 0, 'nothing drew without a renderer');

  bindFakeRenderer(viewer);
  const mount = mountSolunarForShell(
    { viewer },
    { document: doc, store, now: () => Date.UTC(2026, 10, 3, 18) },
  );
  assert.ok(mount, 'the retry mounts once a renderer is bound');
  assert.equal(root.dataset.solunarMounted, '1');
  root.classList.remove('collapsed');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(viewer.added.length, 1, 'opening marks the spot');
  assert.equal(viewer.added[0].id, SPOT_MARKER_ID);
  assert.equal(root.dataset.solunarMarker, '1');

  mount.destroy();
  assert.equal(root.dataset.solunarMounted, undefined);
  assert.equal(root.dataset.solunarMarker, undefined);
  assert.equal(viewer.removed.length, 1, 'destroy lets the marker set go');
  assert.equal(store.panel, null);
});

test('no card, no viewer or no store: nothing mounts', () => {
  const doc = new Window().document;
  const store = useSolunarStore(createPinia());
  assert.equal(
    mountSolunarForShell({ viewer: fakeViewer() }, { document: doc, store }),
    null,
  );
  assert.equal(mountSolunarForShell({}, { document: doc, store }), null);
  assert.equal(
    mountSolunarForShell({ viewer: fakeViewer() }, { document: doc }),
    null,
  );
});

// ── rail wiring  ──
const read = (file) =>
  readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

test('the SOLUNAR card is a collapsed rail launcher before CONTEXT', () => {
  const context = read('src/ui/views/ContextView.vue');
  const tag = context.match(/<RailPanel\s+id="solunar-panel"[^>]*>/)?.[0] ?? '';
  assert.match(tag, /start-collapsed/);
  assert.doesNotMatch(tag, /\bhidden\b/, 'the menu item is always on offer');
  assert.match(tag, /sideways/);
  assert.match(tag, /:title="t\('SOLUNAR'\)"/);
  // the card's body is the view's, mounted inside the rail panel
  assert.match(context, /<SolunarPanel\s*\/>/);
  assert.match(
    read('src/ui/views/panels/SolunarPanel.vue'),
    /id="gev-solunar-body"/,
  );
  // No RECENT IMAGERY panel sits in the rail any more (its days are tabs of
  // Context), so the card follows the rail's other panels and leads CONTEXT.
  const at = (id) => context.indexOf(`id="${id}"`);
  assert.ok(at('solunar-panel') < at('global-context-panel'));
});

test('the shell stacks the rail SOLUNAR above CONTEXT, matching the catalog', async () => {
  // The catalog, the Context view and the markup all put SOLUNAR directly
  // above CONTEXT; the controller's own placement has to agree, so measure the
  // order it leaves in the DOM rather than a selector in the source.
  const window = new Window({ width: 1600, height: 900 });
  const { document } = window;
  document.body.innerHTML = `
    <div id="left-panel-stack"></div>
    <aside id="right-context-rail">
      <section data-panel-id id="solunar-panel"></section>
      <section data-panel-id id="global-context-panel"></section>
      <section data-panel-id id="pp-toggles"></section>
    </aside>`;
  const previous = {};
  for (const key of [
    'document',
    'window',
    'MutationObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ])
    previous[key] = globalThis[key];
  globalThis.document = document;
  globalThis.window = window;
  globalThis.MutationObserver = window.MutationObserver;
  // This test reads the placement only; the measuring pass it schedules is
  // covered by the rail layout tests.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const { PanelLayoutController } =
    await import('../ui/panelLayoutController.js');
  const controller = new PanelLayoutController({
    readHud: () => null,
    scheduleCockpitLayout: () => {},
    presentPanel: () => {},
    readDisplayScrollTop: () => 0,
  });
  try {
    controller._initRightPanelAdaptiveLayout();
    const order = (id) =>
      [...document.getElementById(id).children].map((el) => el.id);
    assert.deepEqual(order('right-context-rail'), [
      'solunar-panel',
      'global-context-panel',
    ]);
    // VISUAL opens from the left rail in this shell, as it does on main.
    assert.deepEqual(order('left-panel-stack'), ['pp-toggles']);
  } finally {
    controller.destroy();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test('panel chrome, rail layout, dock catalog and the shell know the card', () => {
  assert.equal(count(read('src/ui/panelChrome.js'), "'solunar-panel'"), 1);
  // constructor field, the insertBefore guard and its argument, and the
  // measured-panel list the rail observes.
  assert.equal(
    count(read('src/ui/panelLayoutController.js'), '_solunarPanel'),
    4,
  );
  assert.match(
    read('src/ui/panelRailCatalog.js'),
    /'solunar-panel': \{ icon: 'dark_mode', label: msg\('SOLUNAR'\) \}/,
  );
  const shell = read('src/ui/applicationShell.js');
  assert.match(shell, /import\('\.\.\/solunar\/solunarShell\.js'\)/);
  assert.match(
    shell,
    /\.catch\(\(\) => console\.warn\('\[Solunar\] card unavailable'\)\)/,
  );
  assert.equal(count(shell, 'this._solunar?.destroy()'), 2);
  assert.match(read('style.css'), /styles\/solunar\.css/);
  assert.match(read('index.html'), /icon_names=[^"&]*\bdark_mode\b/);
});

test('the rail rules size, hide and scroll the Solunar card', () => {
  // The card is the rail's own panel, so it repeats the sizing, collapsed
  // readout and measuring rules the rail gives its other panels.
  const layers = read('src/ui/styles/layers.css');
  for (const selector of [
    '#right-context-rail > #solunar-panel,',
    '#right-context-rail #solunar-panel {',
    '#right-context-rail > #solunar-panel:not(.collapsed) {',
    '#right-context-rail #solunar-panel.collapsed {',
    '#right-context-rail #solunar-panel.collapsed .solunar-panel-inner,',
    '#right-context-rail #solunar-panel:not(.collapsed) .solunar-panel-inner {',
    '#right-context-rail.layout-focus > #solunar-panel:not(.collapsed),',
  ]) {
    assert.ok(layers.includes(selector), `layers.css draws ${selector}`);
  }
  // Each item of those selector lists repeats the full prefix: a bare `>` after
  // the comma is not valid at the top level, and the browser drops the rule.
  const flat = layers.replace(/\s+/g, ' ');
  for (const selector of [
    '#right-context-rail.layout-focus > #solunar-panel:not(.collapsed) .solunar-panel-inner, ' +
      '#right-context-rail.layout-focus > #global-context-panel:not(.collapsed) .global-context-panel-inner {',
    '#right-context-rail[data-rail-measuring] > [data-panel-id]:not(.collapsed) > .solunar-panel-inner, ' +
      '#right-context-rail[data-rail-measuring] > [data-panel-id]:not(.collapsed) > .global-context-panel-inner {',
  ]) {
    assert.ok(flat.includes(selector), `layers.css draws ${selector}`);
  }
  const responsive = read('src/ui/styles/responsive.css');
  assert.ok(
    responsive.includes('#right-context-rail #solunar-panel.collapsed,'),
  );
  // On a phone the rail keeps it out of the way until the Context sheet asks
  // for it, and the sheet's expanded card keeps a bounded height.
  const mobile = read('src/ui/styles/mobile-shell.css');
  assert.ok(mobile.includes('> #solunar-panel:not([hidden]),'));
  assert.ok(
    mobile.includes('> #solunar-panel:not([hidden]):not(.collapsed) {'),
  );
});

test('the SOLUNAR launcher wraps its title, hides its body while collapsed, and has 44px phone targets', () => {
  const css = read('src/ui/styles/solunar.css');
  const title = css.match(
    /#right-context-rail #solunar-panel \.panel-title \{([^}]*)\}/,
  )?.[1];
  assert.ok(title);
  assert.match(title, /white-space: normal/);
  assert.match(title, /min-width: 0/);
  assert.match(
    css,
    /#solunar-panel\.collapsed \.gev-sl-body \{\s*display: none !important;/,
  );
  const media = css.slice(
    css.indexOf('@media (max-width: 720px), (pointer: coarse)'),
  );
  assert.ok(media.includes('.gev-sl-controls .data-toggle-chip'));
  assert.ok(media.includes('min-height: 44px'));
  const mobile = read('src/ui/styles/mobile-shell.css');
  assert.match(
    mobile,
    /> #solunar-panel:not\(\[hidden\]\):not\(\.collapsed\)\s*\{[^}]*height: min\(65vh, 600px\)/,
  );
  assert.match(
    mobile,
    /> #solunar-panel:not\(\[hidden\]\):not\(\.collapsed\)\s*\{[^}]*flex: 0 0 auto/,
  );
});

test('reopening the card redraws it, so a card left closed overnight shows the new week', async () => {
  let nowMs = Date.UTC(2026, 10, 3, 18);
  const viewer = fakeViewer();
  const window = new Window();
  const doc = window.document;
  const root = doc.createElement('div');
  root.id = SOLUNAR_ID;
  doc.body.append(root);
  const store = useSolunarStore(createPinia());
  mountSolunarForShell({ viewer }, { document: doc, store, now: () => nowMs });
  const first = () => dayDates(store)[0];
  assert.equal(first(), '2026-11-03');
  // the spot came from the centre
  assert.match(spotText(store), /^33\.000°N 96\.000°W/);
  // the user picks a spot, closes the card, a day passes, it is reopened
  const canvas = viewer.scene.canvas;
  canvas.dispatchEvent(
    new window.MouseEvent('pointerdown', {
      button: 0,
      clientX: 110,
      clientY: 220,
    }),
  );
  canvas.dispatchEvent(
    new window.MouseEvent('pointerup', {
      button: 0,
      clientX: 110,
      clientY: 220,
    }),
  );
  root.classList.add('collapsed');
  await new Promise((r) => setTimeout(r, 5));
  nowMs += 86_400_000;
  root.classList.remove('collapsed');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(first(), '2026-11-04');
  assert.match(spotText(store), /^32\.000°N 99\.000°W/);
});

test('showing and clearing the spot marker asks for a frame (the app idles between frames)', () => {
  const viewer = fakeViewer();
  const { root } = setup({ viewer });
  const before = viewer.renders.n;
  root.classList.remove('collapsed'); // opens: centre spot + marker
  return new Promise((r) => setTimeout(r, 5)).then(() => {
    assert.ok(viewer.renders.n > before, 'marker added -> frame requested');
    const afterAdd = viewer.renders.n;
    root.classList.add('collapsed'); // closes: marker removed
    return new Promise((r) => setTimeout(r, 5)).then(() => {
      assert.ok(
        viewer.renders.n > afterAdd,
        'marker removed -> frame requested',
      );
    });
  });
});

test("a card left open past the spot's local midnight redraws itself then, and stops when closed", () => {
  let nowMs = Date.UTC(2026, 10, 3, 18); // 12:00 CST
  const timers = [];
  const cleared = [];
  const window = new Window();
  const doc = window.document;
  const root = doc.createElement('div');
  root.id = SOLUNAR_ID;
  root.className = 'collapsed';
  doc.body.append(root);
  const store = useSolunarStore(createPinia());
  const viewer = fakeViewer();
  mountSolunarForShell(
    { viewer },
    {
      document: doc,
      store,
      now: () => nowMs,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: (id) => cleared.push(id),
    },
  );
  const first = () => dayDates(store)[0];
  root.classList.remove('collapsed');
  return new Promise((r) => setTimeout(r, 5)).then(() => {
    // pixel (400,300) of the fake globe is 33.0N 96.0W: America/Chicago
    assert.equal(first(), '2026-11-03');
    const armed = timers.at(-1);
    assert.equal(armed.ms, 12 * 3_600_000 + 1000); // 12:00 -> next local midnight, +1 s
    nowMs = Date.UTC(2026, 10, 4, 6, 0, 1); // just after midnight
    armed.fn();
    assert.equal(first(), '2026-11-04');
    const rearmed = timers.at(-1);
    assert.notEqual(rearmed, armed);
    assert.ok(rearmed.ms > 23 * 3_600_000, 'next midnight is about a day away');
    root.classList.add('collapsed');
    return new Promise((r) => setTimeout(r, 5)).then(() => {
      assert.ok(cleared.length >= 1, 'closing clears the pending timer');
    });
  });
});

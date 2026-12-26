// src/ui/contextDockTop.test.mjs — expanded Context starts below the globe
// actions and the ACTIVE STYLE readout wherever they sit over its column.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearContextDockTop, placeContextDockTop } from './contextDockTop.js';

const box = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

function page(t, { actions, style, column = box(600, 84, 400, 800) }) {
  document.documentElement.style.setProperty('--context-dock-top', '84px');
  document.body.innerHTML = `
    <nav id="top-center-actions"></nav>
    <div id="style-indicator"></div>
    <div id="right-context-rail"></div>`;
  const rects = {
    'top-center-actions': actions,
    'style-indicator': style,
    'right-context-rail': column,
  };
  for (const [id, rect] of Object.entries(rects)) {
    const element = document.getElementById(id);
    element.getBoundingClientRect = () => rect;
  }
  t.after(() => {
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    document.body.className = '';
    document.body.replaceChildren();
  });
}

const top = () => document.body.style.getPropertyValue('--context-dock-top');

test('expanded Context drops below globe actions that reach over its column', (t) => {
  // Narrow windows drop the actions to the HUD's top row, under the column.
  page(t, { actions: box(394, 96, 212, 36), style: box(856, 32, 108, 38) });
  document.body.classList.add('context-docked');
  placeContextDockTop(document);
  assert.equal(top(), `${96 + 36 + 8}px`);
});

test('expanded Context keeps its usual top when the top row clears its column', (t) => {
  page(t, { actions: box(394, 32, 150, 36), style: box(856, 32, 108, 38) });
  document.body.classList.add('context-docked');
  placeContextDockTop(document);
  assert.equal(top(), '', 'the stylesheet’s 84px stands');
});

test('at 800×420 Context clears Reset as the World Timeline appears and disappears', (t) => {
  const { innerWidth: width, innerHeight: height } = window;
  window.happyDOM.setViewport({ width: 800, height: 420 });
  t.after(() => window.happyDOM.setViewport({ width, height }));
  const actions = box(294, 86, 212, 36);
  const column = box(440, 84, 360, 234);
  page(t, { actions, style: box(656, 32, 108, 38), column });
  document.body.classList.add('context-docked');

  // A 16px credit line leaves 102px for the dock, plus 66px with the timeline.
  for (const lift of [0, 66, 0]) {
    const bottom = window.innerHeight - 102 - lift;
    document.getElementById('right-context-rail').style.bottom =
      `${102 + lift}px`;
    Object.assign(column, box(440, column.top, 360, bottom - column.top));
    placeContextDockTop(document);
    column.top = parseFloat(top() || '84px');
    assert.ok(
      column.top >= actions.bottom + 8,
      `Reset clearance at lift ${lift}`,
    );
    assert.equal(bottom - column.top, 188 - lift);
  }
});

test('Context accepts exactly 38px above the dock but not a forced 38px rail', (t) => {
  const column = box(440, 84, 360, 84);
  page(t, {
    actions: box(294, 86, 212, 36),
    style: box(656, 32, 108, 38),
    column,
  });
  document.body.classList.add('context-docked');
  const rail = document.getElementById('right-context-rail');
  rail.style.bottom = `${window.innerHeight - 168}px`;
  placeContextDockTop(document);
  assert.equal(top(), '130px');
  Object.assign(column, box(440, 130, 360, 38));
  placeContextDockTop(document);
  assert.equal(top(), '130px', 'stable after layout');
  rail.style.bottom = `${window.innerHeight - 167}px`;
  placeContextDockTop(document);
  assert.equal(top(), '', 'one pixel short despite the minimum height');
});

test('at 800×320 Reset moves beside Context above the Omnibar and World Timeline', (t) => {
  const { innerWidth: width, innerHeight: height } = window;
  window.happyDOM.setViewport({ width: 800, height: 420 });
  t.after(() => window.happyDOM.setViewport({ width, height }));
  const column = box(440, 84, 360, 168);
  page(t, {
    actions: box(294, 86, 212, 36),
    style: box(656, 32, 108, 38),
    column,
  });
  document.body.classList.add('context-docked');
  const actions = document.getElementById('top-center-actions');
  const shift = () =>
    parseFloat(actions.style.getPropertyValue('--top-actions-shift')) || 0;
  actions.getBoundingClientRect = () => box(294 + shift(), 86, 212, 36);
  const rail = document.getElementById('right-context-rail');
  for (const [height, inset] of [
    [420, 168],
    [320, 168],
    [320, 180],
    [420, 168],
  ]) {
    window.happyDOM.setViewport({ width: 800, height });
    rail.style.bottom = `${inset}px`;
    placeContextDockTop(document);
    const y = parseFloat(top() || '84px');
    Object.assign(column, box(440, y, 360, height - inset - y));
    const row = actions.getBoundingClientRect();
    assert.ok(
      row.bottom <= column.top || row.right <= column.left,
      `Reset ends at ${row.right},${row.bottom} and Context starts at 440,${y}`,
    );
    assert.ok(row.left >= 0 && column.height >= 38);
    assert.equal(y, height === 420 ? 130 : 84);
    if (height === 420) assert.equal(shift(), 0);
  }

  // Below the dock's clearance the column is held at its minimum height.
  window.happyDOM.setViewport({ width: 800, height: 240 });
  rail.style.bottom = '180px';
  document.body.style.setProperty('--context-dock-top', '130px');
  Object.assign(column, box(440, 130, 360, 38));
  placeContextDockTop(document);
  assert.equal(top(), '', 'clear the old top at the minimum height');
  document.body.classList.remove('context-docked');
  placeContextDockTop(document);
  assert.equal(shift(), 0, 'restore the centered row when Context shrinks');
});

test('the ACTIVE STYLE readout counts too, and the top resets as Context shrinks', (t) => {
  page(t, { actions: box(100, 32, 150, 36), style: box(856, 40, 108, 60) });
  document.body.classList.add('context-docked');
  placeContextDockTop(document);
  assert.equal(top(), `${40 + 60 + 8}px`);
  document.body.classList.remove('context-docked');
  placeContextDockTop(document);
  assert.equal(top(), '');
});

test('a cramped Context rail scrolls its controls with the cards until it has room', (t) => {
  const column = box(600, 84, 400, 160);
  page(t, {
    actions: box(394, 32, 212, 36),
    style: box(856, 32, 108, 38),
    column,
  });
  document.body.classList.add('context-docked');
  const rail = document.getElementById('right-context-rail');
  placeContextDockTop(document);
  assert.equal(rail.classList.contains('context-dock-compact'), true);
  column.height = 161;
  placeContextDockTop(document);
  assert.equal(rail.classList.contains('context-dock-compact'), false);
});

test('hidden top-row chrome is not measured', (t) => {
  page(t, { actions: box(394, 96, 212, 36), style: box(856, 32, 108, 38) });
  document.getElementById('top-center-actions').hidden = true;
  document.body.classList.add('context-docked');
  placeContextDockTop(document);
  assert.equal(top(), '');
});

test('clearContextDockTop removes measured insets and shift even while docked', (t) => {
  page(t, { actions: box(394, 96, 212, 36), style: box(856, 32, 108, 38) });
  document.body.classList.add('context-docked');
  document.body.style.setProperty('--context-dock-top', '140px');
  document.body.style.setProperty('--context-dock-readout', '96px');
  const actions = document.getElementById('top-center-actions');
  actions.style.setProperty('--top-actions-shift', '-120px');
  const rail = document.getElementById('right-context-rail');
  rail.classList.add('context-dock-compact');
  clearContextDockTop(document);
  assert.equal(rail.classList.contains('context-dock-compact'), false);
  assert.equal(top(), '');
  assert.equal(
    document.body.style.getPropertyValue('--context-dock-readout'),
    '',
  );
  assert.equal(actions.style.getPropertyValue('--top-actions-shift'), '');
});

test('repeated Context measurements leave observed attributes alone in every layout', (t) => {
  const column = box(440, 84, 360, 240);
  page(t, {
    actions: box(294, 86, 212, 36),
    style: box(656, 32, 108, 38),
    column,
  });
  const rail = document.getElementById('right-context-rail');
  rail.className = 'ui-scroll';
  const actions = document.getElementById('top-center-actions');
  actions.getBoundingClientRect = () =>
    box(
      294 +
        (parseFloat(actions.style.getPropertyValue('--top-actions-shift')) ||
          0),
      86,
      212,
      36,
    );
  const observer = new MutationObserver(() => {});
  t.after(() => observer.disconnect());
  for (const element of [rail, actions, document.body]) {
    observer.observe(element, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
  }
  const settle = (state) => {
    placeContextDockTop(document);
    observer.takeRecords();
    placeContextDockTop(document);
    assert.deepEqual(
      observer.takeRecords().map((r) => r.attributeName),
      [],
      state,
    );
  };

  settle('undocked');
  document.body.classList.add('context-docked');
  settle('docked');
  assert.equal(top(), '130px');
  column.height = 100;
  rail.style.bottom = `${window.innerHeight - 160}px`;
  settle('compact');
  assert.ok(rail.classList.contains('context-dock-compact'));
  assert.equal(actions.style.getPropertyValue('--top-actions-shift'), '-74px');
  const originalDir = document.documentElement.dir;
  t.after(() => {
    document.documentElement.dir = originalDir;
  });
  document.documentElement.dir = 'rtl';
  Object.assign(column, box(0, 84, 360, 100));
  settle('compact after a direction change');
  assert.equal(actions.style.getPropertyValue('--top-actions-shift'), '74px');
  document.body.classList.remove('context-docked');
  settle('undocked again');
  assert.equal(actions.style.getPropertyValue('--top-actions-shift'), '');
  assert.ok(!rail.classList.contains('context-dock-compact'));
});

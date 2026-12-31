// Behavioural tests for the draw tool: the module is driven against fake DOM
// and viewer doubles and its OBSERVABLE effects are asserted — which lease it
// holds, which viewer input actions it borrowed and gave back, what it leaves
// behind when destroyed. Nothing here reads the module's source text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { initDrawTool } from './drawTool.js';
import {
  isPointerFree,
  pointerOwner,
  claimPointer,
  releasePointer,
  resetPointerOwnership,
} from '../data/inputOwnership.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';

/* ── DOM doubles ───────────────────────────────────────────────────────── */

class FakeClassList {
  constructor() {
    this.names = new Set();
  }
  add(...names) {
    for (const n of names) this.names.add(n);
  }
  remove(...names) {
    for (const n of names) this.names.delete(n);
  }
  contains(name) {
    return this.names.has(name);
  }
  toggle(name, force) {
    const on = force === undefined ? !this.names.has(name) : Boolean(force);
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
}

class FakeElement {
  constructor(tagName = 'DIV', id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.classList = new FakeClassList();
    this.dataset = {};
    this.attributes = new Map();
    this.textContent = '';
    this.value = '';
    this.listeners = [];
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  addEventListener(type, listener, options) {
    this.listeners.push({ type, listener, options });
  }
  removeEventListener(type, listener) {
    const at = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener,
    );
    if (at >= 0) this.listeners.splice(at, 1);
  }
  click() {
    return this.emit('click');
  }
  closest(selector) {
    // Only what the tool asks: "am I inside an activatable control?"
    const activatable = [
      'button',
      'a',
      'select',
      '[role="button"]',
      '[role="radio"]',
    ];
    if (!activatable.some((part) => selector.includes(part))) return null;
    return this.tagName === 'BUTTON' ||
      this.tagName === 'A' ||
      this.tagName === 'SELECT'
      ? this
      : null;
  }
  /** Deliver an event to this element's own listeners. */
  emit(type, event = {}) {
    const payload = {
      type,
      target: this,
      preventDefault() {},
      stopImmediatePropagation() {},
      ...event,
    };
    for (const entry of [...this.listeners])
      if (entry.type === type) entry.listener(payload);
    return payload;
  }
}

function fakeDom() {
  const byId = new Map();
  const make = (id, tagName = 'DIV') => {
    const element = new FakeElement(tagName, id);
    byId.set(id, element);
    return element;
  };
  // The control whose presence means the page has Draw, and a focused button
  // whose Enter is its own.
  make('draw-toggle', 'BUTTON');
  make('draw-shape-button', 'BUTTON');

  const body = new FakeElement('BODY');
  const documentDouble = {
    body,
    getElementById: (id) => byId.get(id) ?? null,
    listeners: [],
    addEventListener(type, listener, options) {
      this.listeners.push({ type, listener, options });
    },
    removeEventListener(type, listener) {
      const at = this.listeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener,
      );
      if (at >= 0) this.listeners.splice(at, 1);
    },
    emit(type, event = {}) {
      const payload = {
        type,
        target: body,
        preventDefault() {},
        stopImmediatePropagation() {},
        ...event,
      };
      for (const entry of [...this.listeners])
        if (entry.type === type) entry.listener(payload);
      return payload;
    },
  };
  return { byId, documentDouble };
}

/* ── viewer double ─────────────────────────────────────────────────────── */

function fakeViewer() {
  const canvas = new FakeElement('CANVAS');
  canvas.clientWidth = 800;
  canvas.clientHeight = 600;
  const actions = new Map();
  const stockHandler = {
    getInputAction: (type) => actions.get(type),
    setInputAction: (action, type) => actions.set(type, action),
    removeInputAction: (type) => actions.delete(type),
  };
  return {
    scene: { canvas, requestRender() {} },
    screenSpaceEventHandler: stockHandler,
    _actions: actions,
  };
}

function fakeAnnotations() {
  const calls = {
    annotate: [],
    clear: 0,
    restyle: [],
    setHidden: [],
    frame: [],
    remove: [],
  };
  const marks = [];
  const listeners = new Set();
  const changed = () => listeners.forEach((listener) => listener());
  const find = (id) => marks.find((mark) => mark.id === id);
  return {
    calls,
    marks,
    listeners,
    changed,
    async annotate(specs, options) {
      calls.annotate.push({ specs, options });
      // Ids as the engine gives them; a test adds the marks it lists.
      const ids = specs.map(() => `drawn-${calls.annotate.length}`);
      return {
        drawn: specs.length,
        ids,
        results: ids.map((id) => ({ ok: true, id })),
      };
    },
    clear() {
      calls.clear += 1;
    },
    list: () => marks,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    restyle(id, change) {
      calls.restyle.push([id, change]);
      Object.assign(find(id), change);
      changed();
      return true;
    },
    setHidden(id, hidden) {
      calls.setHidden.push([id, hidden]);
      find(id).hidden = hidden;
      changed();
      return true;
    },
    frame(id) {
      calls.frame.push(id);
      return true;
    },
    remove(id) {
      calls.remove.push(id);
      marks.splice(marks.indexOf(find(id)), 1);
      changed();
      return true;
    },
  };
}

/** Stand up a tool against fresh doubles, with globals restored afterwards. */
function harness({
  navigation = null,
  beforeInput = () => {},
  markActions = [],
  query = null,
} = {}) {
  resetPointerOwnership();
  const { byId, documentDouble } = fakeDom();
  const viewer = fakeViewer();
  // The viewer's own actions are bound before its input port takes them.
  beforeInput(viewer);
  const input = fakeInput(viewer);
  // The renderer the tool draws its preview with, drawing in the viewer's canvas.
  const { draw, unbind: unbindDraw } = bindFakeDraw(viewer, {
    canvas: viewer.scene.canvas,
    ...(query && { query }),
  });
  const annotations = fakeAnnotations();
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.document = documentDouble;
  globalThis.window = globalThis.window || {};
  const shown = { view: null };
  // The controls' actions, as the display store holds them.
  const controls = { actions: null };
  const tool = initDrawTool({
    viewer,
    annotations,
    navigation,
    markActions,
    publish: (view) => (shown.view = view),
    connect: (actions) => {
      controls.actions = actions;
      return () => (controls.actions = null);
    },
  });
  return {
    tool,
    shown,
    viewer,
    draw,
    annotations,
    byId,
    documentDouble,
    element: (id) => byId.get(id),
    controls,
    /** A control's change, as the view sends it. */
    act: (name, ...args) => controls.actions?.[name]?.(...args),
    input,
    restore() {
      input.destroy();
      unbindDraw();
      resetPointerOwnership();
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
    },
  };
}

const LEFT_CLICK = Cesium.ScreenSpaceEventType.LEFT_CLICK;
const LEFT_DOUBLE_CLICK = Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK;

/* ── the tests ─────────────────────────────────────────────────────────── */

test('turning Draw on takes a lease and turning it off gives it back', async () => {
  const h = harness();
  try {
    assert.equal(isPointerFree(), true);
    h.act('toggleDraw');
    assert.equal(pointerOwner(), 'draw', 'the session owns the pointer');
    assert.equal(h.tool.active, true);

    h.act('toggleDraw');
    assert.equal(isPointerFree(), true, 'leaving draw mode frees the pointer');
    assert.equal(h.tool.active, false);
  } finally {
    h.restore();
  }
});

test('Draw takes the pointer from another tool, which is told', async () => {
  const h = harness();
  try {
    let lost = 0;
    claimPointer('directions', { onLost: () => (lost += 1) });
    h.act('toggleDraw');
    assert.equal(h.tool.active, true, 'the newest claim takes over');
    assert.equal(pointerOwner(), 'draw');
    assert.equal(lost, 1, 'the other tool is told once');
  } finally {
    h.restore();
  }
});

test('Draw turns off, as if toggled off, when a newer tool takes the pointer', async () => {
  const h = harness({
    beforeInput(viewer) {
      viewer.screenSpaceEventHandler.setInputAction(() => {}, LEFT_CLICK);
    },
  });
  try {
    h.act('toggleDraw');
    assert.equal(h.tool.diagnostics().stockSingleClick, false);
    assert.ok(h.tool.addVertex(10, 20), 'a shape is under way');
    const other = claimPointer('directions');
    assert.equal(h.tool.active, false);
    assert.equal(h.tool.session, null, 'the half-drawn shape is dropped');
    assert.equal(h.shown.view.active, false, 'the Draw control reads off');
    const after = h.tool.diagnostics();
    assert.equal(after.sceneHandler, false, 'its subscriptions are gone');
    assert.equal(after.stockSingleClick, true, 'the stock clicks are back');
    assert.equal(after.previewItems, 0, 'the preview is cleared');
    assert.equal(pointerOwner(), 'directions', 'the newer tool keeps it');
    releasePointer(other);
    h.act('toggleDraw');
    assert.equal(h.tool.active, true, 'and it turns on again when asked');
  } finally {
    h.restore();
  }
});

test('a destroyed instance cannot free the pointer its replacement holds', async () => {
  const first = harness();
  try {
    first.act('toggleDraw');
    assert.equal(pointerOwner(), 'draw');
    // The replacement takes over before the old one finishes tearing down.
    first.tool.setActive(false);
    const second = harness();
    try {
      second.act('toggleDraw');
      assert.equal(pointerOwner(), 'draw');
      await first.tool.destroy();
      assert.equal(
        pointerOwner(),
        'draw',
        'the live session still owns the pointer after the old one is destroyed',
      );
      assert.equal(second.tool.active, true);
    } finally {
      second.restore();
    }
  } finally {
    first.restore();
  }
});

test('both stock viewer click actions are held off for the session and given back', async () => {
  const stockClick = () => 'viewer picks and selects';
  const stockDouble = () => 'viewer tracks';
  const h = harness({
    beforeInput(viewer) {
      viewer.screenSpaceEventHandler.setInputAction(stockClick, LEFT_CLICK);
      viewer.screenSpaceEventHandler.setInputAction(
        stockDouble,
        LEFT_DOUBLE_CLICK,
      );
    },
  });
  try {
    assert.equal(h.input.stockEnabled('select'), true);
    h.act('toggleDraw');
    assert.equal(
      h.input.stockEnabled('select'),
      false,
      "the viewer's own selecting click must not run while drawing",
    );
    assert.equal(h.input.stockEnabled('dblclickFollow'), false);

    h.act('toggleDraw');
    assert.equal(h.input.stockEnabled('select'), true);
    assert.equal(h.input.stockEnabled('dblclickFollow'), true);
    h.input.destroy();
    assert.equal(
      h.viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK),
      stockClick,
      'the exact function goes back to the viewer, not a replacement',
    );
    assert.equal(
      h.viewer.screenSpaceEventHandler.getInputAction(LEFT_DOUBLE_CLICK),
      stockDouble,
    );
  } finally {
    h.restore();
  }
});

test('Enter finishes from the canvas and the label field, never from a focused button', async () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.tool.setShape('area');
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    h.tool.addVertex(-97.74, 30.27);

    // Enter while a Draw button has keyboard focus means "press it".
    h.documentDouble.emit('keydown', {
      key: 'Enter',
      target: h.element('draw-shape-button'),
    });
    await Promise.resolve();
    assert.equal(
      h.annotations.calls.annotate.length,
      0,
      'a focused button keeps its own Enter',
    );
    assert.equal(
      h.tool.session.vertices.length,
      3,
      'and the shape is untouched',
    );

    // Enter from the page body (the canvas has focus in practice) finishes it.
    h.documentDouble.emit('keydown', {
      key: 'Enter',
      target: h.documentDouble.body,
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(
      h.annotations.calls.annotate.length,
      1,
      'Enter on the map finishes',
    );
    assert.equal(h.annotations.calls.annotate[0].specs[0].type, 'area');
  } finally {
    h.restore();
  }
});

test('Enter on the globe canvas finishes, as after the render failure notice hands focus back', async () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.tool.setShape('area');
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    h.tool.addVertex(-97.74, 30.27);

    // src/ui/views/panels/RenderFailure.vue focuses the canvas when the globe
    // draws again and the control that had focus is gone.
    h.documentDouble.emit('keydown', {
      key: 'Enter',
      target: h.viewer.scene.canvas,
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(
      h.annotations.calls.annotate.length,
      1,
      'Enter on the canvas finishes',
    );
    assert.equal(h.annotations.calls.annotate[0].specs[0].type, 'area');
  } finally {
    h.restore();
  }
});

test('the live preview hangs at the height the click landed on', async () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.tool.setShape('line');
    h.tool.addVertex(-97.75, 30.26, 187.5);
    h.tool.addVertex(-97.74, 30.26, 212.25);

    const dots = [...h.draw.sets.values()].find(
      (set) => !set.disposed && set.kind === 'points',
    );
    assert.equal(dots.items.size, 2, 'one preview dot per vertex');
    const heights = [...dots.items.values()].map((item) => item.pos.height);
    const band = [...h.draw.sets.values()]
      .find((set) => !set.disposed && set.kind === 'lines')
      .items.get('band');
    assert.equal(
      band.positions.length,
      2,
      'the rubber band joins the vertices',
    );
    assert.equal(band.mode, 'geodesic', 'it follows the globe, not draped');
    assert.ok(Math.abs(heights[0] - 187.5) < 0.5, `got ${heights[0]}`);
    assert.ok(Math.abs(heights[1] - 212.25) < 0.5, `got ${heights[1]}`);

    // …and the finished shape is still flattened, deliberately: the renderer
    // drapes, so a height carried further would be discarded out of sight.
    h.documentDouble.emit('keydown', {
      key: 'Enter',
      target: h.documentDouble.body,
    });
    await Promise.resolve();
    await Promise.resolve();
    const spec = h.annotations.calls.annotate[0].specs[0];
    assert.deepEqual(spec.path, [
      [-97.75, 30.26],
      [-97.74, 30.26],
    ]);
  } finally {
    h.restore();
  }
});

test('the rubber band follows the pointer, closes an area and takes the chosen colour', async () => {
  const h = harness();
  try {
    const sets = () => [...h.draw.sets.values()].filter((set) => !set.disposed);
    const band = () =>
      sets()
        .find((set) => set.kind === 'lines')
        .items.get('band');
    h.act('toggleDraw');
    h.tool.setShape('area');
    h.tool.addVertex(-97.75, 30.26);
    assert.equal(band(), undefined, 'one vertex and no pointer draw no band');
    h.tool.addVertex(-97.74, 30.26);
    h.tool.addVertex(-97.74, 30.27);
    assert.equal(
      band().positions.length,
      4,
      'an area of three closes back to its first vertex',
    );
    assert.deepEqual(band().positions[3], band().positions[0]);

    h.tool.setColor('red');
    assert.deepEqual(
      band().style.color,
      [239 / 255, 68 / 255, 68 / 255, 0.9],
      'the band takes the colour',
    );
    assert.deepEqual(
      band().depthFail,
      {
        kind: 'dash',
        color: [230 / 255, 241 / 255, 250 / 255, 0.35],
        length: 16,
      },
      'behind the surface it stays the primary colour, dashed, as before',
    );
    assert.equal(band().style.kind, 'dash');
    assert.equal(band().style.length, 16);
    assert.equal(band().widthPx, 3);

    h.tool.setShape('pin');
    assert.equal(band(), undefined, 'a pin has no rubber band');
  } finally {
    h.restore();
  }
});

test('destroy in the same tick as init disposes the preview sets', async () => {
  const h = harness();
  try {
    const live = () => [...h.draw.sets.values()].filter((set) => !set.disposed);
    assert.equal(live().length, 2, 'the rubber band and the vertex dots');
    await h.tool.destroy();
    assert.equal(live().length, 0, 'nothing is left drawn behind the teardown');
    assert.equal(
      h.tool.diagnostics().previewSets,
      0,
      'no live tool draws a preview',
    );
  } finally {
    h.restore();
  }
});

test('destroy releases the pointer, the handler, the listeners and the stock actions', async () => {
  const h = harness();
  try {
    const stockClick = () => 'viewer picks and selects';
    h.viewer.screenSpaceEventHandler.setInputAction(stockClick, LEFT_CLICK);
    h.act('toggleDraw');
    h.tool.addVertex(-97.75, 30.26);
    assert.equal(pointerOwner(), 'draw');
    assert.ok(h.tool.diagnostics().domListeners > 0);
    assert.equal(h.annotations.listeners.size, 1, 'the rows follow the board');

    await h.tool.destroy();
    await Promise.resolve();

    assert.equal(isPointerFree(), true, 'the pointer is free');
    const after = h.tool.diagnostics();
    assert.equal(after.destroyed, true);
    assert.equal(
      after.sceneHandler,
      false,
      'the pointer subscriptions are gone',
    );
    assert.equal(after.domListeners, 0, 'every DOM listener came off');
    assert.equal(h.documentDouble.listeners.length, 0, 'including the keydown');
    assert.equal(h.controls.actions, null, 'and the controls are disconnected');
    assert.equal(
      h.viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK),
      stockClick,
      'the viewer got its selecting click back',
    );
    assert.equal(after.previewSets, 0, 'the preview sets are disposed');
    assert.equal(
      h.annotations.listeners.size,
      0,
      'and it no longer follows the board',
    );

    // Idempotent: a second destroy is harmless.
    await h.tool.destroy();
  } finally {
    h.restore();
  }
});

test('Clear wipes the board and the shape in progress', async () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    assert.equal(h.tool.session.vertices.length, 2);

    h.tool.clearAll();
    assert.equal(h.annotations.calls.clear, 1, 'placed marks are removed');
    assert.equal(
      h.tool.session.vertices.length,
      0,
      'and so is the shape in progress',
    );
  } finally {
    h.restore();
  }
});

test('the controls choose the shape and colour the next shape is drawn with; it is named in its row', async () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'line');
    h.act('setDrawColor', 'amber');
    assert.deepEqual(
      { ...h.shown.view, hint: undefined },
      {
        active: true,
        shape: 'line',
        color: 'amber',
        hint: undefined,
        totalCount: 0,
        marks: [],
        finished: null,
      },
      'the view shows what the controls chose',
    );
    h.act('setDrawColor', 'purple');
    assert.equal(h.shown.view.color, 'primary', 'an unknown colour falls back');
    h.act('setDrawColor', 'cyan');
    h.tool.addVertex(-97.75, 30.26);
    // Choosing a shape again starts the open one over.
    h.act('setDrawShape', 'line');
    assert.equal(h.tool.session.vertices.length, 0);
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    h.documentDouble.emit('keydown', {
      key: 'Enter',
      target: h.documentDouble.body,
    });
    await Promise.resolve();
    await Promise.resolve();
    const spec = h.annotations.calls.annotate[0].specs[0];
    assert.equal(spec.type, 'route', 'a drawn line is a manual route');
    assert.equal(spec.color, 'cyan');
    assert.equal(spec.label, 'Line 1', 'a new shape is named by its kind');
    assert.equal(h.shown.view.active, false, 'Draw goes off after one shape');
    assert.deepEqual(h.shown.view.finished, {
      id: 'drawn-1',
      seq: 1,
      openCard: true,
    });
  } finally {
    h.restore();
  }
});

test('each drawn shape is a row whose actions reach the board, and fly-to is a navigation', async () => {
  const navigations = [];
  const h = harness({
    navigation: {
      runImmediateNavigation: (noun, navigate) => {
        navigations.push(noun);
        return navigate();
      },
    },
  });
  try {
    const board = h.annotations;
    board.marks.push(
      {
        id: 'a1',
        type: 'route',
        manual: true,
        name: null,
        label: '950 m',
        color: 'amber',
        hidden: false,
      },
      {
        id: 'a2',
        type: 'pin',
        manual: false,
        label: 'Voice pin',
        color: 'primary',
        hidden: false,
      },
    );
    board.changed();
    assert.deepEqual(
      h.shown.view.marks.map(({ id, placeholder, hidden }) => ({
        id,
        placeholder,
        hidden,
      })),
      [{ id: 'a1', placeholder: 'Line', hidden: false }],
      'only hand-drawn marks are listed, an unnamed one by its kind',
    );
    h.act('renameDrawMark', 'a1', 'Ridge walk');
    // A cleared name is a numbered one again, never a bare kind.
    h.act('renameDrawMark', 'a1', '  ');
    h.act('recolorDrawMark', 'a1', 'green');
    h.act('toggleDrawMark', 'a1');
    h.act('flyToDrawMark', 'a1');
    h.act('removeDrawMark', 'a1');
    assert.deepEqual(board.calls.restyle, [
      ['a1', { name: 'Ridge walk' }],
      ['a1', { name: 'Line 1' }],
      ['a1', { color: 'green' }],
    ]);
    assert.deepEqual(board.calls.setHidden, [['a1', true]]);
    assert.deepEqual(board.calls.frame, ['a1']);
    assert.deepEqual(
      navigations,
      ['drawing'],
      'fly-to goes through the navigation policy',
    );
    assert.deepEqual(board.calls.remove, ['a1']);
    assert.deepEqual(h.shown.view.marks, [], 'the row goes with its mark');
  } finally {
    h.restore();
  }
});

test('row actions given to the tool show on the shapes they are for and run with the shape', async () => {
  const ran = [];
  const h = harness({
    markActions: [
      {
        id: 'tag',
        icon: 'sell',
        label: (name) => `Tag ${name}`,
        shapes: ['area', 'line'],
        run: (shape) => ran.push(['tag', shape]),
      },
      {
        id: 'measure',
        icon: 'straighten',
        label: (name) => `Measure ${name}`,
        shapes: ['area'],
        accepts: (geometry) => geometry.type === 'Polygon',
        run: (shape) => ran.push(['measure', shape]),
      },
    ],
  });
  try {
    const board = h.annotations;
    board.marks.push(
      {
        id: 'r1',
        type: 'area',
        manual: true,
        name: 'Strait',
        color: 'primary',
        hidden: false,
        ring: [
          [29, 41],
          [29.1, 41],
          [29.1, 41.1],
        ],
      },
      {
        id: 'l1',
        type: 'route',
        manual: true,
        name: null,
        label: '9 km',
        color: 'amber',
        hidden: false,
        path: [
          { lon: 29, lat: 41.05, height: 0 },
          { lon: 29.1, lat: 41.05, height: 0 },
        ],
      },
      {
        id: 'p1',
        type: 'pin',
        manual: true,
        name: 'Camp',
        color: 'red',
        hidden: false,
      },
    );
    board.changed();
    assert.deepEqual(
      h.shown.view.marks.map(({ id, actions }) => [id, actions]),
      [
        [
          'r1',
          [
            { id: 'tag', icon: 'sell', label: 'Tag Strait' },
            { id: 'measure', icon: 'straighten', label: 'Measure Strait' },
          ],
        ],
        ['l1', [{ id: 'tag', icon: 'sell', label: 'Tag Line' }]],
        ['p1', []],
      ],
    );
    assert.equal(h.act('runDrawMarkAction', 'l1', 'tag'), true);
    assert.equal(
      h.act('runDrawMarkAction', 'l1', 'measure'),
      false,
      'a line is not offered an area action',
    );
    assert.equal(h.act('runDrawMarkAction', 'p1', 'tag'), false);
    assert.equal(h.act('runDrawMarkAction', 'gone', 'tag'), false);
    assert.equal(h.act('runDrawMarkAction', 'r1', 'measure'), true);
    assert.deepEqual(ran, [
      [
        'tag',
        {
          id: 'l1',
          shape: 'line',
          name: '',
          title: 'Line',
          geometry: {
            type: 'LineString',
            coordinates: [
              [29, 41.05],
              [29.1, 41.05],
            ],
          },
        },
      ],
      [
        'measure',
        {
          id: 'r1',
          shape: 'area',
          name: 'Strait',
          title: 'Strait',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [29, 41],
                [29.1, 41],
                [29.1, 41.1],
                [29, 41],
              ],
            ],
          },
        },
      ],
    ]);
  } finally {
    h.restore();
  }
});

test('an action that throws is reported and leaves the row alone', async () => {
  const h = harness({
    markActions: [
      {
        id: 'boom',
        icon: 'bolt',
        label: () => {
          throw new Error('label');
        },
        shapes: ['area'],
        run: () => {
          throw new Error('run');
        },
      },
    ],
  });
  const warn = console.warn;
  const warned = [];
  console.warn = (...args) => warned.push(args[0]);
  try {
    h.annotations.marks.push({
      id: 'r1',
      type: 'area',
      manual: true,
      name: null,
      color: 'primary',
      hidden: false,
      ring: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    });
    h.annotations.changed();
    assert.deepEqual(h.shown.view.marks[0].actions, [
      { id: 'boom', icon: 'bolt', label: 'boom' },
    ]);
    assert.equal(h.act('runDrawMarkAction', 'r1', 'boom'), false);
    assert.deepEqual(warned, ['[draw] boom failed']);
  } finally {
    console.warn = warn;
    h.restore();
  }
});

test("what a row action answers is its row's note; the row is busy until then, and a removed shape drops it", async () => {
  const pending = [];
  const h = harness({
    markActions: [
      {
        id: 'measure',
        icon: 'straighten',
        label: (name) => `Measure ${name}`,
        shapes: ['area'],
        run: () =>
          new Promise((resolve, reject) => pending.push({ resolve, reject })),
      },
      {
        id: 'now',
        icon: 'bolt',
        label: () => 'Now',
        shapes: ['area'],
        run: () => '  12 km²  ',
      },
      {
        id: 'long',
        icon: 'notes',
        label: () => 'Long',
        shapes: ['area'],
        run: () => `${'word '.repeat(60)}end`,
      },
    ],
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const board = h.annotations;
    const area = (id) => ({
      id,
      type: 'area',
      manual: true,
      name: null,
      color: 'primary',
      hidden: false,
      ring: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    });
    board.marks.push(area('r1'), area('r2'));
    board.changed();
    const row = (id) => h.shown.view.marks.find((entry) => entry.id === id);
    assert.equal(h.act('runDrawMarkAction', 'r1', 'now'), true);
    assert.deepEqual([row('r1').busy, row('r1').note], [false, '12 km²']);
    h.act('runDrawMarkAction', 'r1', 'long');
    assert.ok(
      row('r1').note.length <= 200 && row('r1').note.endsWith('word…'),
      'a long note is cut at a word',
    );
    assert.equal(h.act('runDrawMarkAction', 'r1', 'measure'), true);
    assert.deepEqual([row('r1').busy, row('r1').note], [true, '']);
    assert.equal(
      h.act('runDrawMarkAction', 'r1', 'now'),
      false,
      'a busy row takes no second press',
    );
    pending[0].resolve('412 km², 38 km of edge');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      [row('r1').busy, row('r1').note],
      [false, '412 km², 38 km of edge'],
    );
    h.act('runDrawMarkAction', 'r1', 'measure');
    pending[1].reject(new Error('refused'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      [row('r1').busy, row('r1').note],
      [false, ''],
      'a failure clears the note',
    );
    h.act('runDrawMarkAction', 'r2', 'measure');
    board.marks.splice(1, 1);
    board.changed();
    pending[2].resolve('late');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(row('r2'), undefined);
    board.marks.push(area('r2'));
    board.changed();
    assert.deepEqual(
      [row('r2').busy, row('r2').note],
      [false, ''],
      'a late answer never reaches a shape that went',
    );
  } finally {
    console.warn = warn;
    h.restore();
  }
});

test('Backspace on the page removes the last vertex', () => {
  const h = harness();
  try {
    h.act('toggleDraw');
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    h.documentDouble.emit('keydown', {
      key: 'Backspace',
      target: h.documentDouble.body,
    });
    assert.equal(h.tool.session.vertices.length, 1);
  } finally {
    h.restore();
  }
});

test("keys on a shape's controls in Context are theirs, not the drawing's", async () => {
  const h = harness();
  try {
    const listButton = new FakeElement('BUTTON');
    listButton.closest = (selector) =>
      selector === '.drawn-shape-controls' ? {} : null;
    const elsewhere = new FakeElement('INPUT', 'gev-omnibar-input');
    h.act('toggleDraw');
    h.tool.addVertex(-97.75, 30.26);
    h.tool.addVertex(-97.74, 30.26);
    h.documentDouble.emit('keydown', { key: 'Escape', target: listButton });
    assert.equal(
      h.tool.session.vertices.length,
      2,
      'Escape in the list keeps the shape',
    );
    assert.equal(h.tool.active, true, 'and keeps Draw on');
    h.documentDouble.emit('keydown', { key: 'Enter', target: elsewhere });
    await Promise.resolve();
    assert.equal(
      h.annotations.calls.annotate.length,
      0,
      'another field keeps its Enter',
    );
    h.documentDouble.emit('keydown', {
      key: 'Escape',
      target: h.documentDouble.body,
    });
    assert.equal(
      h.tool.session.vertices.length,
      0,
      'Escape on the page drops the open shape',
    );
  } finally {
    h.restore();
  }
});

test("Escape on a control that owns it (Setup's colour picker) is that control's, not the drawing's", () => {
  const h = harness();
  try {
    const swatch = new FakeElement('BUTTON');
    swatch.closest = (selector) =>
      selector === '[data-owns-escape]' ? {} : null;
    h.act('toggleDraw');
    h.tool.addVertex(-97.75, 30.26);
    h.documentDouble.emit('keydown', { key: 'Escape', target: swatch });
    assert.equal(h.tool.session.vertices.length, 1, 'the corner stays');
    assert.equal(h.tool.active, true, 'and Draw stays on');
  } finally {
    h.restore();
  }
});

test('a page without the Draw controls gets no draw tool', () => {
  resetPointerOwnership();
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  try {
    let connected = false;
    const tool = initDrawTool({
      viewer: fakeViewer(),
      annotations: fakeAnnotations(),
      connect: () => {
        connected = true;
        return () => {};
      },
    });
    assert.equal(tool, null);
    assert.equal(connected, false);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

/**
 * A query port over a flat patch of ground: the 800 × 600 canvas spans
 * 0.1° of longitude east from -98° and 0.1° of latitude north from 30°.
 */
const groundQuery = () => {
  const at = (px, py) =>
    Cesium.Cartesian3.fromDegrees(
      -98 + (px / 800) * 0.1,
      30 + ((600 - py) / 600) * 0.1,
      0,
    );
  return {
    pickPosition: at,
    pickEllipsoid: at,
    pickRay: () => null,
    pickGlobe: () => null,
    project: (position) => {
      const { longitude, latitude } =
        Cesium.Cartographic.fromCartesian(position);
      return {
        x: ((Cesium.Math.toDegrees(longitude) + 98) / 0.1) * 800,
        y: 600 - ((Cesium.Math.toDegrees(latitude) - 30) / 0.1) * 600,
      };
    },
  };
};
const settleFinish = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

test("a click on an area's first point closes it, adding no point, and its double-click picks nothing below", async () => {
  const h = harness({ query: groundQuery() });
  try {
    const band = () =>
      [...h.draw.sets.values()]
        .find((set) => set.kind === 'lines' && !set.disposed)
        .items.get('band');
    h.act('toggleDraw');
    h.tool.setShape('area');
    h.input.click({ x: 200, y: 200 });
    h.input.click({ x: 400, y: 200 });
    // With two points there is nothing to close: a click there is a point.
    h.input.click({ x: 203, y: 197 });
    assert.equal(h.tool.session.vertices.length, 3);
    h.tool.session.vertices.pop();
    h.input.click({ x: 400, y: 400 });
    h.input.move({ x: 300, y: 300 });
    assert.equal(band().positions.length, 5, 'the band follows the pointer');
    h.input.move({ x: 203, y: 197 });
    assert.equal(band().positions.length, 4, 'closed over the first point');
    h.input.click({ x: 203, y: 197 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 1);
    assert.equal(
      h.annotations.calls.annotate[0].specs[0].ring.length,
      4,
      'three points and the first again',
    );
    // The rest of a double-click.
    assert.equal(h.tool.active, true);
    h.input.click({ x: 203, y: 197 });
    assert.equal(h.tool.session.vertices.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 560));
    assert.equal(h.tool.active, false, 'Draw goes off after one shape');
    assert.equal(h.annotations.calls.annotate.length, 1);
    // Another shape chosen right after takes its clicks.
    h.act('toggleDraw');
    h.tool.setShape('area');
    for (const [x, y] of [
      [200, 200],
      [400, 200],
      [400, 400],
      [200, 200],
    ])
      h.input.click({ x, y });
    h.tool.setShape('line');
    h.input.click({ x: 500, y: 300 });
    assert.equal(h.tool.session.vertices.length, 1);
    await new Promise((resolve) => setTimeout(resolve, 560));
    // A line is not closed: a click on its first point is a point.
    if (!h.tool.active) h.act('toggleDraw');
    h.tool.setShape('line');
    for (const x of [200, 300, 400]) h.input.click({ x, y: 200 + x / 4 });
    h.input.click({ x: 203, y: 250 });
    assert.equal(h.tool.session.vertices.length, 4);
  } finally {
    h.restore();
  }
});

test('a rectangle is dragged corner to corner, with the camera held only while the drag lasts', async () => {
  const h = harness({ query: groundQuery() });
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'rect');
    assert.match(h.shown.view.hint, /Drag a box/);
    h.input.down({ x: 100, y: 100 });
    assert.equal(h.tool.diagnostics().cameraHeld, true);
    h.input.move({ x: 300, y: 250 });
    const band = [...h.draw.sets.values()]
      .find((set) => !set.disposed && set.kind === 'lines')
      .items.get('band');
    assert.equal(band.positions.length, 5, 'four corners, closed');
    h.input.up({ x: 300, y: 250 });
    h.input.click({ x: 300, y: 250 });
    await settleFinish();
    assert.equal(h.tool.diagnostics().cameraHeld, false);
    assert.equal(h.annotations.calls.annotate.length, 1);
    const [spec] = h.annotations.calls.annotate[0].specs;
    assert.equal(spec.type, 'area');
    assert.equal(spec.ring.length, 5);
    const lons = spec.ring.map(([lon]) => lon);
    const lats = spec.ring.map(([, lat]) => lat);
    assert.ok(Math.abs(Math.min(...lons) - -97.9875) < 1e-6);
    assert.ok(Math.abs(Math.max(...lons) - -97.9625) < 1e-6);
    assert.ok(Math.abs(Math.max(...lats) - (30 + 500 / 6000)) < 1e-6);
    assert.ok(Math.abs(Math.min(...lats) - (30 + 350 / 6000)) < 1e-6);
  } finally {
    h.restore();
  }
});

test('a rectangle can also be two clicks, one on each corner', async () => {
  const h = harness({ query: groundQuery() });
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'rect');
    h.input.tap({ x: 100, y: 100 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 0);
    assert.match(h.shown.view.hint, /opposite corner/);
    assert.equal(h.tool.diagnostics().cameraHeld, false, 'free between clicks');
    h.input.tap({ x: 400, y: 400 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 1);
    assert.equal(h.annotations.calls.annotate[0].specs[0].ring.length, 5);
  } finally {
    h.restore();
  }
});

test('a freehand outline follows the pressed pointer and finishes as a smooth area when let go', async () => {
  const h = harness({ query: groundQuery() });
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'free');
    assert.match(h.shown.view.hint, /Press and drag/);
    h.input.down({ x: 500, y: 300 });
    assert.equal(h.tool.diagnostics().cameraHeld, true);
    for (let i = 1; i <= 90; i += 1) {
      const angle = (i / 90) * 2 * Math.PI;
      h.input.move({
        x: 400 + 100 * Math.cos(angle),
        y: 300 + 100 * Math.sin(angle),
      });
    }
    assert.ok(h.tool.session.vertices.length > 60, 'a sample every few pixels');
    assert.match(h.shown.view.hint, /let go to finish/);
    assert.doesNotMatch(h.shown.view.hint, /Press and drag/);
    h.input.up({ x: 500, y: 300 });
    await settleFinish();
    assert.equal(h.tool.diagnostics().cameraHeld, false);
    assert.equal(h.annotations.calls.annotate.length, 1);
    const [spec] = h.annotations.calls.annotate[0].specs;
    assert.equal(spec.type, 'area');
    assert.ok(spec.ring.length >= 12, `${spec.ring.length} points`);
    assert.deepEqual(spec.ring[0], spec.ring[spec.ring.length - 1]);
    assert.equal(h.tool.active, false, 'Draw goes off after one shape');
    // A drag shape again: a click is no vertex in it.
    h.act('toggleDraw');
    h.input.click({ x: 10, y: 10 });
    assert.equal(h.tool.session.vertices.length, 0);
  } finally {
    h.restore();
  }
});

test('a press after a release the map never reported (a modifier held) closes the open drag', async () => {
  const h = harness({ query: groundQuery() });
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'free');
    h.input.down({ x: 500, y: 300 });
    for (let i = 1; i <= 60; i += 1) {
      const angle = (i / 60) * 2 * Math.PI;
      h.input.move({
        x: 400 + 100 * Math.cos(angle),
        y: 300 + 100 * Math.sin(angle),
      });
    }
    // Shift-release: no 'up' arrives. The next press finishes the stroke as
    // drawn, and Draw goes off with it, the camera let go.
    h.input.down({ x: 200, y: 200 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 1, 'the first stroke');
    assert.equal(h.tool.active, false);
    assert.equal(h.tool.diagnostics().cameraHeld, false);
    h.input.up({ x: 200, y: 200 });

    // A rectangle keeps its first corner; the new press is the opposite one.
    h.act('toggleDraw');
    h.act('setDrawShape', 'rect');
    h.input.down({ x: 100, y: 100 });
    h.input.move({ x: 300, y: 250 });
    h.input.down({ x: 300, y: 250 });
    h.input.up({ x: 300, y: 250 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 2);
    assert.equal(h.annotations.calls.annotate[1].specs[0].ring.length, 5);
    assert.equal(h.tool.diagnostics().cameraHeld, false);
  } finally {
    h.restore();
  }
});

test('Esc mid-drag drops the shape and lets the camera go', async () => {
  const h = harness({ query: groundQuery() });
  try {
    h.act('toggleDraw');
    h.act('setDrawShape', 'free');
    h.input.down({ x: 500, y: 300 });
    h.input.move({ x: 520, y: 320 });
    h.documentDouble.emit('keydown', {
      key: 'Escape',
      target: h.documentDouble.body,
    });
    assert.equal(h.tool.diagnostics().cameraHeld, false);
    assert.equal(h.tool.session.vertices.length, 0);
    h.input.up({ x: 520, y: 320 });
    await settleFinish();
    assert.equal(h.annotations.calls.annotate.length, 0);
  } finally {
    h.restore();
  }
});

/** Finish a two-point line from the page, as Enter does. */
async function drawLine(h) {
  h.tool.addVertex(-97.75, 30.26);
  h.tool.addVertex(-97.74, 30.26);
  h.documentDouble.emit('keydown', {
    key: 'Enter',
    target: h.documentDouble.body,
  });
  await settleFinish();
}

test('drawOnce draws one shape for another feature: its id, no card, and the shape and colour chosen before come back', async () => {
  const h = harness();
  try {
    h.act('setDrawShape', 'pin');
    h.act('setDrawColor', 'green');
    const once = h.tool.drawOnce({ shape: 'line', color: 'amber' });
    assert.equal(h.tool.active, true);
    assert.equal(h.shown.view.shape, 'line');
    await drawLine(h);
    assert.equal(await once, 'drawn-1');
    const [spec] = h.annotations.calls.annotate[0].specs;
    assert.deepEqual([spec.type, spec.color], ['route', 'amber']);
    assert.equal(h.tool.active, false);
    assert.equal(h.shown.view.finished.openCard, false, 'no card unless asked');
    assert.deepEqual(
      [h.shown.view.shape, h.shown.view.color],
      ['pin', 'green'],
    );
    // Asked with a card, it opens one.
    const carded = h.tool.drawOnce({ shape: 'line', openCard: true });
    await drawLine(h);
    assert.equal(await carded, 'drawn-2');
    assert.equal(h.shown.view.finished.openCard, true);
  } finally {
    h.restore();
  }
});

test('drawOnce keeps waiting while the board refuses the shape, then takes the next one', async () => {
  const h = harness();
  try {
    const annotate = h.annotations.annotate;
    h.annotations.annotate = async () => ({ drawn: 0, ids: [], results: [] });
    const once = h.tool.drawOnce({ shape: 'line' });
    let settled = false;
    void once.then(() => (settled = true));
    await drawLine(h);
    assert.equal(settled, false);
    assert.equal(h.tool.active, true, 'Draw stays on to try again');
    assert.match(h.shown.view.hint, /could not be placed/);
    h.annotations.annotate = annotate;
    await drawLine(h);
    assert.equal(await once, 'drawn-1');
  } finally {
    h.restore();
  }
});

test('drawOnce ends with no shape when Draw goes off first: Esc, its toggle, another tool, Clear, teardown', async () => {
  const h = harness();
  try {
    const escaped = h.tool.drawOnce({ shape: 'area' });
    h.documentDouble.emit('keydown', {
      key: 'Escape',
      target: h.documentDouble.body,
      preventDefault() {},
      stopImmediatePropagation() {},
    });
    assert.equal(await escaped, null);
    const toggled = h.tool.drawOnce();
    h.act('toggleDraw');
    assert.equal(await toggled, null);
    const taken = h.tool.drawOnce();
    const other = claimPointer('directions');
    assert.equal(await taken, null);
    releasePointer(other);
    const cleared = h.tool.drawOnce();
    h.tool.clearAll();
    assert.equal(await cleared, null);
    assert.equal(h.tool.active, false);
    const replaced = h.tool.drawOnce();
    const newer = h.tool.drawOnce({ shape: 'line' });
    assert.equal(await replaced, null, 'a newer call ends an older one');
    h.tool.destroy();
    assert.equal(await newer, null);
    assert.equal(
      await h.tool.drawOnce(),
      null,
      'a torn-down tool draws nothing',
    );
  } finally {
    h.restore();
  }
});

// The run's SHOW row and its "What am I seeing" notes.
import '../../testSupport/registerDom.mjs';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryPanel } from '../recentImagery.js';
import { resetListCardMemory } from '../kit/ContextListCard.vue';
import { createRecentImageryLayer } from '../../layers/recentImagery/index.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../../layers/recentImagery/extensions.js';
import {
  BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from '../../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { setLocale, setMessageOverrides } from '../../i18n/index.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const RAMP = [
  [-1, '#2b6cb0'],
  [0, '#f7f7f7'],
  [1, '#1a9641'],
];

function register() {
  registerRecentImageryExtensions({
    products: {
      X1: {
        label: 'X1 TEST',
        name: 'Test one',
        source: 'xone',
        sensor: 'Test sensor',
        resolutionM: 30,
        gibsLayer: 'TEST_LAYER',
        maxLevel: 12,
        format: 'png',
        cmrCollection: 'C1-TEST',
        kind: 'test',
        cloud: false,
        linkLetter: 'X',
        credit: 'Test credit',
      },
    },
    kindLabels: { test: 'Test kind' },
    displays: [
      {
        id: 'true',
        label: 'True colour',
        kinds: ['optical'],
        products: ['S2', 'S30', 'L30'],
        notes: 'True colour notes.',
        hint: 'natural',
        group: 'Colour views',
        swatch: '#8a7a5c',
        default: true,
        recipe: { type: 'tile' },
      },
      {
        id: 'ndvi',
        label: 'NDVI',
        kinds: ['optical'],
        products: ['S2'],
        notes: 'NDVI notes.',
        hint: 'plants',
        group: 'Indices',
        swatch: '#3f8f2f',
        unavailable: 'NDVI needs a Sentinel-2 10 m day.',
        unavailableHint: 'needs Sentinel-2',
        recipe: { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp: RAMP },
      },
      {
        id: 'vv',
        label: 'VV',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VV notes.',
        default: true,
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
      {
        id: 'vh',
        label: 'VH',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VH notes.',
        recipe: { type: 'channels', expr: { grey: 'g' } },
      },
    ],
  });
}

async function mount(t, days = [candidate('S30', '2026-09-18')]) {
  document.body.textContent = '';
  const list = document.createElement('div');
  list.id = 'context-list-recent-imagery';
  const body = document.createElement('div');
  list.append(body);
  document.body.append(list);
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, {});
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(fakeController());
  readout = createRecentImageryPanel({
    container: body,
    layer,
    viewer,
    placeControls: false,
    onPresence: () => {},
  });
  t.after(() => {
    readout.destroy();
    layer.destroy();
    list.remove();
    resetListCardMemory();
  });
  layer.enable();
  layer.setBox(BOX);
  catalog.resolveLast(days);
  await settle();
  const answer = async (next) => {
    catalog.resolveLast(next);
    await settle();
  };
  const $ = (selector) => body.querySelector(selector);
  const field = () => $('#ri-show-field');
  const openList = async () => {
    if (field().getAttribute('aria-expanded') !== 'true') field().click();
    await settle();
    return $('#ri-show-list');
  };
  // The list's rows, opened first; it is left open.
  const chips = async () =>
    [...(await openList()).querySelectorAll('[role="option"]')].map((row) => ({
      text: row.querySelector('.ri-show-name').textContent.trim(),
      disabled: row.getAttribute('aria-disabled') === 'true',
      checked: row.getAttribute('aria-selected') === 'true',
      title: row.title,
    }));
  const pick = async (name) => {
    [...(await openList()).querySelectorAll('[role="option"]')]
      .find(
        (row) => row.querySelector('.ri-show-name').textContent.trim() === name,
      )
      .click();
    await settle();
  };
  const notes = () => $('#ri-seeing');
  const openNotes = async () => {
    $('#ri-seeing-fold').click();
    await settle();
  };
  return {
    layer,
    catalog,
    $,
    field,
    openList,
    chips,
    pick,
    notes,
    openNotes,
    answer,
  };
}

test('no displays registered: no SHOW row and no notes card', async (t) => {
  const { $, notes, layer } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  assert.equal($('#ri-show'), null);
  assert.equal($('#ri-seeing-fold'), null);
  assert.equal(notes(), null);
});

test('SHOW is one field: the chosen preset, its hint and swatch, and a list behind it', async (t) => {
  register();
  const { $, field, layer } = await mount(t, [candidate('S2', '2026-09-18')]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  assert.equal(field().getAttribute('aria-haspopup'), 'listbox');
  assert.equal(field().getAttribute('aria-expanded'), 'false');
  assert.equal($('#ri-show-list'), null, 'the list starts closed');
  assert.equal(
    field().querySelector('.ri-show-name').textContent,
    'True colour',
  );
  assert.equal(field().querySelector('.ri-show-hint').textContent, 'natural');
  const swatch = field().querySelector('.ri-show-swatch');
  assert.equal(swatch.style.getPropertyValue('--ri-swatch'), '#8a7a5c');
  assert.match($('#ri-show .ri-show-day').textContent, /day/);
  // SHOW sits above Compare.
  const blocks = [...document.querySelectorAll('#ri-show, #ri-selection')];
  assert.deepEqual(
    blocks.map((el) => el.id),
    ['ri-show', 'ri-selection'],
  );
});

test('the list groups the presets under their headings', async (t) => {
  register();
  const { $, field, layer } = await mount(t, [candidate('S2', '2026-09-18')]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  field().click();
  await settle();
  const list = $('#ri-show-list');
  assert.equal(list.getAttribute('role'), 'listbox');
  assert.equal(field().getAttribute('aria-expanded'), 'true');
  const groups = [...list.querySelectorAll('[role="group"]')].map((group) => [
    group.querySelector('.ri-show-group').textContent,
    [...group.querySelectorAll('[role="option"] .ri-show-name')].map(
      (n) => n.textContent,
    ),
    [...group.querySelectorAll('[role="option"] .ri-show-hint')].map(
      (n) => n.textContent,
    ),
  ]);
  assert.deepEqual(groups, [
    ['Colour views', ['True colour'], ['natural']],
    ['Indices', ['NDVI'], ['plants']],
  ]);
});

test('a preset the picked day cannot make is disabled with its reason', async (t) => {
  register();
  const { chips, layer } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  assert.deepEqual(await chips(), [
    { text: 'True colour', disabled: false, checked: true, title: '' },
    {
      text: 'NDVI',
      disabled: true,
      checked: false,
      title: 'NDVI needs a Sentinel-2 10 m day.',
    },
  ]);
});

test('a disabled preset shows its short reason in the row, the full one tied to the option', async (t) => {
  register();
  const { $, layer, openList } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  const list = await openList();
  const row = list.querySelector('[data-show="ndvi"]');
  assert.equal(
    row.querySelector('.ri-show-hint').textContent.trim(),
    'needs Sentinel-2',
  );
  const described = row.getAttribute('aria-describedby');
  assert.ok(described, 'the option is described by its reason');
  assert.equal(
    $(`#${described}`).textContent.trim(),
    'NDVI needs a Sentinel-2 10 m day.',
  );
  // An enabled row keeps its hint and needs no description.
  const enabled = list.querySelector('[aria-disabled="false"]');
  assert.equal(enabled.getAttribute('aria-describedby'), null);
});

test('a click on a disabled preset changes nothing and keeps the list open', async (t) => {
  register();
  const { $, pick, layer } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  await pick('NDVI');
  assert.equal(layer.getParams().show, '');
  assert.ok($('#ri-show-list'), 'still open');
});

test('picking a preset sets it, closes the list and shows it in the field', async (t) => {
  register();
  const { $, field, pick, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
  ]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  await pick('NDVI');
  assert.equal(layer.getParams().show, 'ndvi');
  assert.equal($('#ri-show-list'), null);
  assert.equal(field().querySelector('.ri-show-name').textContent, 'NDVI');
  assert.equal(field().querySelector('.ri-show-hint').textContent, 'plants');
  // Back to the default stores no preset, so links stay short.
  await pick('True colour');
  assert.equal(layer.getParams().show, '');
});

test('keys: arrows open and move, Enter picks, Escape closes back to the field', async (t) => {
  register();
  const { $, field, layer } = await mount(t, [candidate('S2', '2026-09-18')]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  const key = async (target, k) => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
    );
    await settle();
  };
  field().focus();
  await key(field(), 'ArrowDown');
  const list = $('#ri-show-list');
  assert.ok(list, 'ArrowDown opens the list');
  const active = () =>
    list.querySelector(`#${list.getAttribute('aria-activedescendant')}`);
  assert.equal(
    active().querySelector('.ri-show-name').textContent,
    'True colour',
  );
  await key(list, 'ArrowDown');
  assert.equal(active().querySelector('.ri-show-name').textContent, 'NDVI');
  await key(list, 'Enter');
  assert.equal(layer.getParams().show, 'ndvi');
  assert.equal($('#ri-show-list'), null);
  await key(field(), 'Enter');
  assert.ok($('#ri-show-list'));
  await key($('#ri-show-list'), 'Escape');
  assert.equal($('#ri-show-list'), null);
  assert.equal(document.activeElement, field());
});

test('a press outside the list closes it', async (t) => {
  register();
  const { $, field, layer } = await mount(t, [candidate('S2', '2026-09-18')]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  field().click();
  await settle();
  assert.ok($('#ri-show-list'));
  document.body.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true }),
  );
  await settle();
  assert.equal($('#ri-show-list'), null);
});

test('What am I seeing: a closed fold under SHOW with the chosen preset notes', async (t) => {
  register();
  const { $, notes, openNotes, pick, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
  ]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  const fold = $('#ri-seeing-fold');
  assert.match(fold.textContent, /What am I seeing/);
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(
    notes().hidden || notes().style.display === 'none',
    true,
    'closed at first',
  );
  assert.equal(
    $('#ri-details [data-card-id="seeing"]'),
    null,
    'no longer in Details',
  );
  // The fold follows SHOW, before Compare.
  assert.equal(fold.closest('#ri-show')?.id, 'ri-show');
  await openNotes();
  assert.equal($('#ri-seeing-fold').getAttribute('aria-expanded'), 'true');
  assert.match(notes().textContent, /True colour notes\./);
  assert.equal(notes().querySelector('.ri-seeing-ramp'), null);
  await pick('NDVI');
  assert.match(notes().textContent, /NDVI notes\./);
  const ramp = notes().querySelector('.ri-seeing-ramp');
  assert.ok(ramp, 'the colour key shows');
  assert.equal(ramp.querySelectorAll('.ri-seeing-stop').length, 3);
});

const RADAR_KEY = {
  rows: [
    { swatch: '#e6e6e6', sees: 'Bright', means: 'Rough: ships, buildings' },
    { swatch: '#1c1c1c', sees: 'Dark', means: 'Smooth: calm water' },
  ],
  caveat: 'Sees through cloud and at night.',
};

/** Two optical presets of a Sentinel-2 day: a plain one and an index. */
function registerWithKeys({ plain = {}, index = {} } = {}) {
  const optical = { kinds: ['optical'], products: ['S2'] };
  registerRecentImageryExtensions({
    displays: [
      {
        ...optical,
        id: 'plain',
        label: 'Plain',
        default: true,
        recipe: { type: 'tile' },
        ...plain,
      },
      {
        ...optical,
        id: 'index',
        label: 'Index',
        recipe: { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp: RAMP },
        ...index,
      },
    ],
  });
}

/** The key's rows as drawn: [swatch colour or null, sees, means]. */
const keyRows = (notes) => {
  const means = [...notes.querySelectorAll('dl.ri-key > dd')];
  return [...notes.querySelectorAll('dl.ri-key > dt')].map((term, index) => [
    term
      .querySelector('.ri-key-swatch')
      ?.style.getPropertyValue('--ri-swatch') ?? null,
    term.textContent.trim(),
    means[index].textContent.trim(),
  ]);
};

test('What am I seeing: a preset with a colour key shows its rows and caveat, not its notes', async (t) => {
  registerWithKeys({
    plain: { key: RADAR_KEY, notes: 'The long text.' },
    index: { notes: 'Index notes.' },
  });
  const { $, notes, openNotes, pick, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
  ]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  assert.equal($('#ri-seeing-fold').getAttribute('aria-expanded'), 'false');
  assert.equal(notes().style.display, 'none', 'closed at first');
  await openNotes();
  assert.deepEqual(keyRows(notes()), [
    ['#e6e6e6', 'Bright', 'Rough: ships, buildings'],
    ['#1c1c1c', 'Dark', 'Smooth: calm water'],
  ]);
  for (const swatch of notes().querySelectorAll('.ri-key-swatch'))
    assert.equal(swatch.getAttribute('aria-hidden'), 'true');
  const lines = [...notes().querySelectorAll('.ri-seeing-text')];
  assert.deepEqual(
    lines.map((line) => [
      line.textContent.trim(),
      line.classList.contains('is-muted'),
    ]),
    [['Sees through cloud and at night.', true]],
  );
  assert.doesNotMatch(notes().textContent, /The long text/);
  // A preset that has only notes still shows them.
  await pick('Index');
  assert.equal(notes().querySelector('.ri-key'), null);
  assert.match(notes().textContent, /Index notes\./);
});

test('What am I seeing: an index key has its colour bar once, then its words', async (t) => {
  registerWithKeys({
    plain: { notes: 'Plain notes.' },
    index: {
      key: {
        rows: [
          { sees: 'Green', means: 'Plants' },
          { sees: 'Blue', means: 'Water' },
        ],
      },
    },
  });
  const { notes, openNotes, pick, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
  ]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  await openNotes();
  await pick('Index');
  assert.deepEqual(keyRows(notes()), [
    [null, 'Green', 'Plants'],
    [null, 'Blue', 'Water'],
  ]);
  assert.deepEqual(
    [...notes().children].map((el) => el.className),
    ['ri-seeing-ramp', 'ri-key'],
    'the bar, then the rows; no empty caveat line',
  );
});

test('What am I seeing: the colour key follows the language', async (t) => {
  setMessageOverrides({
    de: {
      Bright: 'Hell',
      'Rough: ships, buildings': 'Rau: Schiffe, Gebäude',
      'Sees through cloud and at night.': 'Sieht durch Wolken und nachts.',
    },
  });
  t.after(async () => {
    setMessageOverrides({});
    await setLocale('en');
  });
  registerWithKeys({
    plain: { key: RADAR_KEY },
    index: { notes: 'Index notes.' },
  });
  const { notes, openNotes, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
  ]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  await openNotes();
  await setLocale('de');
  await settle();
  assert.deepEqual(keyRows(notes())[0], [
    '#e6e6e6',
    'Hell',
    'Rau: Schiffe, Gebäude',
  ]);
  assert.match(notes().textContent, /Sieht durch Wolken und nachts\./);
});

test('choosing a preset is kept per kind', async (t) => {
  register();
  const { chips, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([{ ...candidate('X1', '2026-09-20'), cloud: null }]);
  layer.setShow('vh');
  assert.equal(layer.getParams().show, 'vh');
  assert.deepEqual(
    (await chips()).map((chip) => [chip.text, chip.checked]),
    [
      ['VV', false],
      ['VH', true],
    ],
  );
  layer.setKind('optical');
  await answer([candidate('S30', '2026-09-18')]);
  assert.equal(layer.getParams().show, '');
  layer.setKind('test');
  assert.equal(layer.getParams().show, 'vh');
});

test('before/after: the side that cannot make the preset names the preset it shows', async (t) => {
  register();
  const { $, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
    candidate('S30', '2026-09-16'),
  ]);
  layer.setParams({
    mode: 2,
    a: 'S2:2026-09-18',
    b: 'S30:2026-09-16',
    show: 'ndvi',
  });
  await settle();
  const text = (slot) => $(`#ri-slot-${slot} .ri-slot-value`).textContent;
  assert.doesNotMatch(text('a'), /true colour/);
  assert.match(text('b'), / · True colour$/);
});

// A second product of the test kind whose days make none of X1's presets,
// as a NISAR day makes none of Sentinel-1's.
function registerWithSecondProduct() {
  const product = (letter, name, source) => ({
    label: `${letter}1 TEST`,
    name,
    source,
    sensor: 'Test sensor',
    resolutionM: 30,
    gibsLayer: 'TEST_LAYER',
    maxLevel: 12,
    format: 'png',
    cmrCollection: 'C1-TEST',
    kind: 'test',
    cloud: false,
    linkLetter: letter,
    credit: 'Test credit',
  });
  const only = { unavailable: 'Needs an X1 day.', unavailableHint: 'X1 only' };
  registerRecentImageryExtensions({
    products: {
      X1: product('X', 'Test one', 'xone'),
      Y1: product('Y', 'Test two', 'ytwo'),
    },
    kindLabels: { test: 'Test kind' },
    displays: [
      {
        id: 'vv',
        label: 'VV',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VV notes.',
        default: true,
        ...only,
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
      {
        id: 'vh',
        label: 'VH',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VH notes.',
        ...only,
        recipe: { type: 'channels', expr: { grey: 'g' } },
      },
      {
        id: 'ycol',
        label: 'Y colour',
        kinds: ['test'],
        products: ['Y1'],
        notes: 'Y colour notes.',
        unavailable: 'Needs a Y1 day.',
        recipe: { type: 'tile' },
      },
    ],
  });
}

test('SHOW follows the day: a day that cannot make the pick shows what it can, and the pick comes back', async (t) => {
  registerWithSecondProduct();
  const { field, chips, notes, openNotes, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([
    { ...candidate('X1', '2026-09-20'), cloud: null },
    { ...candidate('Y1', '2026-09-19'), cloud: null },
  ]);
  layer.setShow('vh');
  layer.setParams({ a: 'X1:2026-09-20' });
  await settle();
  const name = () => field().querySelector('.ri-show-name').textContent;
  assert.equal(name(), 'VH');

  layer.setParams({ a: 'Y1:2026-09-19' });
  await settle();
  assert.equal(name(), 'Y colour', 'SHOW names what the map shows');
  assert.deepEqual(
    (await chips()).map((chip) => [chip.text, chip.disabled, chip.checked]),
    [
      ['VV', true, false],
      ['VH', true, false],
      ['Y colour', false, true],
    ],
  );
  field().click();
  await settle();
  await openNotes();
  assert.match(notes().textContent, /Y colour notes\./);
  assert.doesNotMatch(notes().textContent, /Needs an X1 day/);
  assert.equal(layer.getParams().show, 'vh', 'the pick is kept');

  layer.setParams({ a: 'X1:2026-09-20' });
  await settle();
  assert.equal(name(), 'VH', 'back on a day that can make it');
});

test('SHOW follows the day: each before/after side names the preset it draws with', async (t) => {
  registerWithSecondProduct();
  const { $, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([
    { ...candidate('X1', '2026-09-20'), cloud: null },
    { ...candidate('Y1', '2026-09-19'), cloud: null },
  ]);
  layer.setShow('vh');
  layer.setParams({ mode: 2, a: 'X1:2026-09-20', b: 'Y1:2026-09-19' });
  await settle();
  const text = (slot) => $(`#ri-slot-${slot} .ri-slot-value`).textContent;
  assert.doesNotMatch(text('a'), /colour/);
  assert.match(text('b'), / · Y colour/);
});

test('SHOW follows the day: confirming the shown stand-in keeps the pick', async (t) => {
  registerWithSecondProduct();
  const { $, field, pick, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([
    { ...candidate('X1', '2026-09-20'), cloud: null },
    { ...candidate('Y1', '2026-09-19'), cloud: null },
  ]);
  layer.setShow('vh');
  layer.setParams({ a: 'Y1:2026-09-19' });
  await settle();
  // A click on the checked row.
  await pick('Y colour');
  assert.equal(layer.getParams().show, 'vh');
  assert.equal($('#ri-show-list'), null, 'the list closes');
  // Enter to open, Enter on the active (checked) row.
  const key = (el, k) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  key(field(), 'Enter');
  await settle();
  key($('#ri-show-list'), 'Enter');
  await settle();
  assert.equal(layer.getParams().show, 'vh');
  layer.setParams({ a: 'X1:2026-09-20' });
  await settle();
  assert.equal(field().querySelector('.ri-show-name').textContent, 'VH');
});

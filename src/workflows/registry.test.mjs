import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_WORKFLOWS } from './coreWorkflows.js';
import {
  cleanControlValue,
  controlProblem,
  createWorkflowRegistry,
  defaultParams,
  defineWorkflow,
  placeIsSet,
  scopeFits,
  workflowApplies,
} from './registry.js';

const cctv = (extra = {}) => ({
  workflowId: 'traffic_cctv',
  tool: 'verify_traffic_with_cctv',
  title: 'Traffic → live cameras',
  group: 'verify',
  appliesTo: { layers: ['traffic'], geometry: [], scopes: ['entity', 'aoi'] },
  ...extra,
});

test('a definition is validated and frozen, with its lists copied', () => {
  const layers = ['traffic'];
  const def = defineWorkflow(
    cctv({
      appliesTo: { layers, scopes: ['entity'] },
      controls: [{ param: 'radiusM', kind: 'number', min: 100, max: 5000 }],
    }),
  );
  layers.push('cctv');
  assert.equal(Object.isFrozen(def), true);
  assert.equal(Object.isFrozen(def.appliesTo.layers), true);
  assert.equal(Object.isFrozen(def.controls[0]), true);
  assert.deepEqual(def.appliesTo, {
    layers: ['traffic'],
    geometry: [],
    scopes: ['entity'],
    moving: true,
  });
});

test('a workflow may add its own panel to Setup, with the params it sets', () => {
  const panel = { name: 'PassPicker' };
  const def = defineWorkflow(
    cctv({ setupPanel: { component: panel, params: ['pass_id'] } }),
  );
  assert.equal(def.setupPanel.component, panel);
  assert.deepEqual(def.setupPanel.params, ['pass_id']);
  assert.ok(
    Object.isFrozen(def.setupPanel) && Object.isFrozen(def.setupPanel.params),
  );
  assert.equal(defineWorkflow(cctv()).setupPanel, undefined);
  assert.throws(
    () => defineWorkflow(cctv({ setupPanel: { params: ['pass_id'] } })),
    /setupPanel needs a component/,
  );
  assert.throws(
    () =>
      defineWorkflow(cctv({ setupPanel: { component: panel, params: [] } })),
    /setupPanel must name its params/,
  );
  assert.throws(
    () =>
      defineWorkflow(
        cctv({
          controls: [{ param: 'pass_id', kind: 'text' }],
          setupPanel: { component: panel, params: ['pass_id'] },
        }),
      ),
    /pass_id is both a control and a setupPanel param/,
  );
  // Setup's own Buffer sends buffer_km; a panel never sets it.
  assert.throws(
    () =>
      defineWorkflow(
        cctv({ setupPanel: { component: panel, params: ['buffer_km'] } }),
      ),
    /buffer_km is Setup's own/,
  );
});

test('a number default must be one the browser submits: in range and on the step grid from min', () => {
  const number = (control) =>
    defineWorkflow(
      cctv({ controls: [{ param: 'x', kind: 'number', ...control }] }),
    );
  // 2 is not 0.1 + n × 0.5: the browser refuses the form (stepMismatch).
  assert.throws(
    () => number({ min: 0.1, max: 50, step: 0.5, default: 2 }),
    /step grid/,
  );
  assert.throws(() => number({ min: 1, max: 9, default: 10 }), /range/);
  assert.throws(() => number({ default: 'ten' }), /default must be a number/);
  assert.doesNotThrow(() =>
    number({ min: 0.1, max: 50, step: 0.1, default: 2 }),
  );
  assert.doesNotThrow(() => number({ step: 0.5, default: 2.2 }));
  for (const def of CORE_WORKFLOWS)
    assert.doesNotThrow(() => defineWorkflow({ ...def }), def.workflowId);
});

test('a control may show only while another control holds a value, and must name one that exists', () => {
  const show = {
    param: 'show',
    kind: 'select',
    options: [{ value: 'some' }, { value: 'all' }],
  };
  const withWhen = (when, controls = [show]) =>
    defineWorkflow(
      cctv({
        controls: [...controls, { param: 'floor', kind: 'number', when }],
      }),
    );
  assert.deepEqual(withWhen({ param: 'show', value: 'all' }).controls[1].when, {
    param: 'show',
    value: 'all',
  });
  assert.throws(
    () => withWhen({ param: 'show', value: 'all' }, []),
    /names no control show/,
  );
  assert.throws(
    () => withWhen({ param: 'floor', value: 'all' }),
    /when needs another control/,
  );
  assert.throws(
    () => withWhen({ param: 'show' }),
    /when needs another control/,
  );
  assert.throws(() => withWhen('show'), /when needs another control/);
});

test('a control’s heading is text', () => {
  const withHeading = (heading) =>
    defineWorkflow(
      cctv({ controls: [{ param: 'tolls', kind: 'toggle', heading }] }),
    );
  assert.equal(
    withHeading('Avoid (Drive)').controls[0].heading,
    'Avoid (Drive)',
  );
  for (const bad of ['', 7, {}])
    assert.throws(() => withHeading(bad), /heading must be text/);
});

test('a scope fits a workflow by kind, drawn geometry, and whether a moving item will do', () => {
  const still = defineWorkflow(
    cctv({
      appliesTo: {
        scopes: ['entity', 'aoi'],
        geometry: ['polygon'],
        moving: false,
      },
    }),
  );
  const ship = {
    kind: 'entity',
    layer: 'ais-live-vessels',
    id: '1',
    moving: true,
  };
  assert.equal(scopeFits(still, ship), false);
  assert.equal(scopeFits(still, { ...ship, moving: undefined }), true);
  assert.equal(scopeFits(still, { kind: 'aoi', geometry: 'line' }), false);
  assert.equal(scopeFits(still, { kind: 'aoi', geometry: 'polygon' }), true);
  assert.equal(scopeFits(still, { kind: 'scene' }), false);
  assert.equal(scopeFits(still, null), false);
  const anyLayer = cctv({ appliesTo: { scopes: ['entity', 'aoi'] } });
  assert.equal(scopeFits(defineWorkflow(anyLayer), ship), true);
  const traffic = defineWorkflow(cctv());
  assert.equal(scopeFits(traffic, ship), false, 'its layer is not named');
  assert.equal(scopeFits(traffic, { ...ship, layer: 'traffic' }), true);
  assert.equal(scopeFits(traffic, { kind: 'aoi', geometry: 'polygon' }), true);
});

test('a time limit is a time in milliseconds a timer can hold', () => {
  assert.equal(defineWorkflow(cctv({ timeLimitMs: 5 })).timeLimitMs, 5);
  assert.equal('timeLimitMs' in defineWorkflow(cctv()), false);
  for (const bad of [0, -1, NaN, Infinity, '60000', 2 ** 31])
    assert.throws(
      () => defineWorkflow(cctv({ timeLimitMs: bad })),
      /timeLimitMs/,
    );
});

test('a summary and an icon are kept when given as text, and left out otherwise', () => {
  const def = defineWorkflow(
    cctv({ summary: 'Cameras along a jam.', icon: 'videocam' }),
  );
  assert.equal(def.summary, 'Cameras along a jam.');
  assert.equal(def.icon, 'videocam');
  const bare = defineWorkflow(cctv());
  assert.equal('summary' in bare, false);
  assert.equal('icon' in bare, false);
  assert.throws(() => defineWorkflow(cctv({ summary: 7 })), /summary/);
  assert.throws(() => defineWorkflow(cctv({ icon: {} })), /icon/);
  for (const core of CORE_WORKFLOWS) {
    assert.equal(
      typeof core.summary,
      'string',
      `${core.workflowId} says what it does`,
    );
    assert.equal(
      typeof core.icon,
      'string',
      `${core.workflowId} has its row icon`,
    );
  }
});

test('a bad definition is refused, naming what is wrong', () => {
  assert.throws(
    () => defineWorkflow(cctv({ workflowId: 'Bad Id' })),
    /workflowId/,
  );
  assert.throws(() => defineWorkflow(cctv({ tool: '' })), /tool/);
  assert.throws(() => defineWorkflow(cctv({ title: '' })), /title/);
  assert.throws(() => defineWorkflow(cctv({ group: 'other' })), /group/);
  assert.throws(
    () => defineWorkflow(cctv({ appliesTo: { scopes: [] } })),
    /scopes/,
  );
  assert.throws(
    () => defineWorkflow(cctv({ appliesTo: { scopes: ['planet'] } })),
    /scopes/,
  );
  assert.throws(
    () =>
      defineWorkflow(
        cctv({ appliesTo: { scopes: ['aoi'], geometry: ['circle'] } }),
      ),
    /geometry/,
  );
  assert.throws(
    () => defineWorkflow(cctv({ controls: [{ param: 'x', kind: 'dial' }] })),
    /kind/,
  );
  assert.throws(
    () => defineWorkflow(cctv({ controls: [{ param: 'x', kind: 'select' }] })),
    /options/,
  );
  assert.throws(
    () =>
      defineWorkflow(
        cctv({ controls: [{ param: 'x', kind: 'number', min: 5, max: 1 }] }),
      ),
    /min/,
  );
  assert.throws(
    () =>
      defineWorkflow(
        cctv({
          controls: [
            { param: 'x', kind: 'number' },
            { param: 'x', kind: 'toggle' },
          ],
        }),
      ),
    /twice/,
  );
  assert.throws(() => defineWorkflow(cctv({ toArgs: 'no' })), /toArgs/);
});

test('the registry refuses a second workflow with the same id until the first is removed', () => {
  const registry = createWorkflowRegistry();
  const off = registry.register(cctv());
  assert.throws(() => registry.register(cctv()), /already registered/);
  assert.equal(registry.get('traffic_cctv').tool, 'verify_traffic_with_cctv');
  off();
  assert.equal(registry.get('traffic_cctv'), undefined);
  registry.register(cctv({ title: 'Again' }));
  assert.equal(registry.get('traffic_cctv').title, 'Again');
});

test('a host can replace a registered workflow in place; its removal brings the first back', () => {
  const registry = createWorkflowRegistry();
  registry.register(cctv());
  registry.register(cctv({ workflowId: 'later', tool: 'later' }));
  const seen = [];
  registry.subscribe((list) => seen.push(list.map((def) => def.title)));
  const restore = registry.replace(cctv({ title: 'Host cameras' }));
  assert.equal(registry.get('traffic_cctv').title, 'Host cameras');
  assert.deepEqual(
    registry.list().map((def) => def.workflowId),
    ['traffic_cctv', 'later'],
    'it keeps its place in the list',
  );
  restore();
  assert.equal(registry.get('traffic_cctv').title, 'Traffic → live cameras');
  assert.deepEqual(seen, [
    ['Host cameras', 'Traffic → live cameras'],
    ['Traffic → live cameras', 'Traffic → live cameras'],
  ]);
  assert.throws(
    () => registry.replace(cctv({ workflowId: 'missing', tool: 'x' })),
    /not registered/,
  );
});

test('a workflow may pick its tool per run; it must be a function', () => {
  const pick = (params) => (params.satellite ? 'named' : 'every');
  assert.equal(defineWorkflow(cctv({ toolFor: pick })).toolFor, pick);
  assert.equal('toolFor' in defineWorkflow(cctv()), false);
  assert.throws(
    () => defineWorkflow(cctv({ toolFor: 'named' })),
    /toolFor must be a function/,
  );
});

test('the list keeps registration order and tells listeners of each change', () => {
  const registry = createWorkflowRegistry();
  const seen = [];
  const stop = registry.subscribe((list) =>
    seen.push(list.map((def) => def.workflowId)),
  );
  registry.register(cctv());
  const off = registry.register(
    cctv({ workflowId: 'site_check', tool: 'site_check', group: 'detect' }),
  );
  off();
  stop();
  registry.register(cctv({ workflowId: 'later', tool: 'later' }));
  assert.deepEqual(seen, [
    ['traffic_cctv'],
    ['traffic_cctv', 'site_check'],
    ['traffic_cctv'],
  ]);
  assert.deepEqual(
    registry.list().map((def) => def.workflowId),
    ['traffic_cctv', 'later'],
  );
});

test('a workflow applies by scope, then by geometry and layers when it names them', () => {
  const def = defineWorkflow(
    cctv({
      appliesTo: {
        layers: ['traffic', 'cctv'],
        geometry: ['polygon'],
        scopes: ['entity', 'aoi'],
      },
    }),
  );
  assert.equal(workflowApplies(def, { scope: 'global' }), false);
  assert.equal(
    workflowApplies(def, { scope: 'entity', layer: 'traffic' }),
    true,
    'an entity of a named layer',
  );
  assert.equal(
    workflowApplies(def, { scope: 'entity', layer: 'vessels' }),
    false,
  );
  assert.equal(
    workflowApplies(def, {
      scope: 'aoi',
      geometry: 'polygon',
      layers: new Set(['cctv']),
    }),
    true,
    'a drawn polygon with one of its layers on',
  );
  assert.equal(
    workflowApplies(def, { scope: 'aoi', geometry: 'line', layers: ['cctv'] }),
    false,
  );
  assert.equal(
    workflowApplies(def, { scope: 'aoi', geometry: 'polygon', layers: [] }),
    false,
    'none of its layers on',
  );
  const anywhere = defineWorkflow(
    cctv({ appliesTo: { scopes: ['aoi', 'scene'] } }),
  );
  assert.equal(
    workflowApplies(anywhere, { scope: 'aoi', geometry: 'line', layers: [] }),
    true,
    'no geometry or layers named: any',
  );
});

test('chips, segmented and slider controls pick among their options; a chips default is a list, copied', () => {
  const options = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  const control = (extra) =>
    defineWorkflow(cctv({ controls: [{ param: 'x', options, ...extra }] }))
      .controls[0];
  const initial = ['a', 'c'];
  const chips = control({ kind: 'chips', default: initial });
  initial.push('b');
  assert.deepEqual(chips.default, ['a', 'c']);
  assert.equal(Object.isFrozen(chips.default), true);
  const def = defineWorkflow(
    cctv({
      controls: [{ param: 'x', kind: 'chips', options, default: ['a'] }],
    }),
  );
  const params = defaultParams(def);
  params.x.push('b');
  assert.deepEqual(defaultParams(def).x, ['a'], 'each Setup gets its own list');

  assert.throws(() => control({ kind: 'chips', default: 'a' }), /list/);
  assert.throws(() => control({ kind: 'chips', default: ['z'] }), /list/);
  assert.throws(
    () => control({ kind: 'segmented', default: 'z' }),
    /one of its options/,
  );
  assert.throws(
    () => control({ kind: 'slider', default: 'z' }),
    /one of its options/,
  );
  assert.throws(() => control({ kind: 'segmented', options: [] }), /options/);
  assert.throws(
    () => control({ kind: 'slider', options: [{ value: 'a' }] }),
    /two or more/,
  );
  assert.doesNotThrow(() => control({ kind: 'slider', default: 'b' }));
  // A switch or a slider shows an option, so it runs with that one.
  assert.equal(control({ kind: 'slider' }).default, 'a');
  assert.equal(control({ kind: 'segmented' }).default, 'a');
  assert.equal(control({ kind: 'chips' }).default, undefined);
  assert.deepEqual(
    defaultParams(
      defineWorkflow(
        cctv({ controls: [{ param: 'x', kind: 'slider', options }] }),
      ),
    ),
    { x: 'a' },
  );
});

test('a picks control is a dropdown of ticks: a list like chips, cleaned to its options; one saved as a word is that one', () => {
  const options = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  const control = (extra) =>
    defineWorkflow(cctv({ controls: [{ param: 'x', options, ...extra }] }))
      .controls[0];
  assert.deepEqual(control({ kind: 'picks', default: ['b'] }).default, ['b']);
  assert.throws(() => control({ kind: 'picks', default: 'b' }), /list/);
  assert.throws(() => control({ kind: 'picks', default: ['z'] }), /list/);
  const picks = control({ kind: 'picks', default: ['a'] });
  assert.deepEqual(cleanControlValue(picks, ['c', 'z', 'a']), ['a', 'c']);
  assert.deepEqual(cleanControlValue(picks, 'b'), ['b']);
  assert.deepEqual(cleanControlValue(picks, 'any'), []);
  assert.deepEqual(cleanControlValue(picks, null), []);
});

test('a run takes each control’s value cleaned: numbers in range, choices among the options', () => {
  const options = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  const number = { kind: 'number', min: 1, max: 9, default: 5 };
  assert.equal(cleanControlValue(number, 50), 9);
  assert.equal(cleanControlValue(number, ''), 5);
  assert.equal(cleanControlValue(number, 'x'), 5);
  const chips = { kind: 'chips', options, default: ['a'] };
  assert.deepEqual(cleanControlValue(chips, ['c', 'z', 'a']), ['a', 'c']);
  assert.deepEqual(cleanControlValue(chips, 'a'), [], 'a list or nothing');
  const slider = { kind: 'slider', options, default: 'b' };
  assert.equal(cleanControlValue(slider, 'c'), 'c');
  assert.equal(cleanControlValue(slider, 'z'), 'b');
  const select = { kind: 'select', options, default: 'b' };
  assert.equal(
    cleanControlValue(select, 'z'),
    'z',
    'a select keeps what it holds',
  );
  assert.equal(cleanControlValue({ kind: 'text' }, ' x '), ' x ');
});

const liveHooks = (extra = {}) => ({
  start: async () => ({}),
  stop: () => {},
  panel: { name: 'Panel' },
  ...extra,
});
const imagery = (extra = {}) => {
  const fields = cctv({ workflowId: 'recent_imagery', ...extra });
  if (!('tool' in extra)) delete fields.tool;
  if (!('live' in extra)) fields.live = liveHooks();
  return fields;
};

test('a live definition needs start, stop and panel', () => {
  assert.throws(
    () => defineWorkflow(imagery({ live: { start() {}, stop() {} } })),
    /live needs start, stop and panel/,
  );
  assert.throws(
    () => defineWorkflow(imagery({ live: liveHooks({ start: 'go' }) })),
    /live needs start, stop and panel/,
  );
  const def = defineWorkflow(imagery());
  assert.equal(def.tool, undefined);
  assert.equal(typeof def.live.start, 'function');
  assert.equal(Object.isFrozen(def.live), true);
});

test('live.mapToggle must be a boolean when given', () => {
  assert.equal(defineWorkflow(imagery()).live.mapToggle, true, 'default');
  assert.equal(
    defineWorkflow(imagery({ live: liveHooks({ mapToggle: false }) })).live
      .mapToggle,
    false,
  );
  assert.throws(
    () => defineWorkflow(imagery({ live: liveHooks({ mapToggle: 'no' }) })),
    /mapToggle must be true or false/,
  );
});

test('live.badge must be a boolean when given', () => {
  assert.equal(defineWorkflow(imagery()).live.badge, true, 'default');
  assert.equal(
    defineWorkflow(imagery({ live: liveHooks({ badge: false }) })).live.badge,
    false,
  );
  assert.throws(
    () => defineWorkflow(imagery({ live: liveHooks({ badge: 'no' }) })),
    /badge must be true or false/,
  );
});

test('a workflow has a tool or live, not both', () => {
  assert.throws(
    () => defineWorkflow(imagery({ tool: 'find_imagery' })),
    /either a tool or live/,
  );
  const neither = cctv();
  delete neither.tool;
  assert.throws(() => defineWorkflow(neither), /needs a tool name or live/);
});

test('live refuses toArgs and collect', () => {
  assert.throws(
    () => defineWorkflow(imagery({ toArgs: () => ({}) })),
    /live workflows take no toArgs or collect/,
  );
  assert.throws(
    () => defineWorkflow(imagery({ collect: () => ({}) })),
    /live workflows take no toArgs or collect/,
  );
});

test('frame and section are checked', () => {
  assert.throws(() => defineWorkflow(imagery({ frame: 'map' })), /frame/);
  assert.throws(
    () => defineWorkflow(imagery({ section: 'vectors' })),
    /section/,
  );
  const def = defineWorkflow(imagery({ frame: 'place', section: 'imagery' }));
  assert.equal(def.frame, 'place');
  assert.equal(def.section, 'imagery');
  const plain = defineWorkflow(cctv());
  assert.equal('frame' in plain, false);
  assert.equal('section' in plain, false);
});

test('a workflow is in TOOLS unless its definition says it is not', () => {
  assert.throws(() => defineWorkflow(cctv({ inTools: 'no' })), /inTools/);
  assert.equal('inTools' in defineWorkflow(cctv()), false);
  assert.equal(defineWorkflow(cctv({ inTools: false })).inTools, false);
});

test('each of the app\u2019s own workflows names a TOOLS section', () => {
  assert.deepEqual(
    CORE_WORKFLOWS.map((def) => [def.workflowId, def.section]),
    [
      ['live_cameras', 'cameras'],
      ['satellite_passes', 'imagery'],
      ['satellite_pass', 'imagery'],
    ],
  );
});

test('buffers is on for area workflows and off when a definition says buffer: false', () => {
  assert.equal(defineWorkflow(cctv()).buffers, true);
  assert.equal(
    defineWorkflow(cctv({ appliesTo: { scopes: ['entity'] } })).buffers,
    false,
    'no area, no buffer',
  );
  assert.equal(defineWorkflow(cctv({ buffer: false })).buffers, false);
  assert.throws(() => defineWorkflow(cctv({ buffer: 'yes' })), TypeError);
  const pass = CORE_WORKFLOWS.find((d) => d.workflowId === 'satellite_pass');
  assert.equal(pass.buffers, false, 'it uses only the centre');
  const imaging = CORE_WORKFLOWS.find(
    (d) => d.workflowId === 'satellite_passes',
  );
  assert.equal(imaging.buffers, true);
});

test('a workflow may warn before a slow run; the warning is a function of the params', () => {
  const warning = (params) =>
    params.big ? { title: 'Big', detail: 'Slow' } : null;
  const def = defineWorkflow(cctv({ warning }));
  assert.equal(def.warning, warning);
  assert.equal(defineWorkflow(cctv()).warning, undefined);
  assert.throws(
    () => defineWorkflow(cctv({ warning: 'soon' })),
    /warning must be a function/,
  );
});

const route = (extra = {}) => ({
  workflowId: 'route_here',
  live: { start() {}, stop() {}, panel: {} },
  title: 'Route',
  group: 'monitor',
  appliesTo: { scopes: ['global'] },
  controls: [
    { param: 'from', kind: 'place', label: 'From', pickOnOpen: true },
    { param: 'to', kind: 'place', label: 'To' },
  ],
  ...extra,
});

test('a place field starts empty and its Setup is placed by its fields', () => {
  const def = defineWorkflow(route({ runWhenSet: true }));
  assert.deepEqual(defaultParams(def), { from: null, to: null });
  assert.equal(def.placedByFields, true);
  assert.equal(def.runWhenSet, true);
  assert.equal(def.controls[0].pickOnOpen, true);
  assert.equal(defineWorkflow(cctv()).placedByFields, false);
  assert.equal(defineWorkflow(cctv()).runWhenSet, false);
});

test('only a place field picks on open, and only fields place a run that runs when set', () => {
  assert.throws(
    () =>
      defineWorkflow(
        cctv({ controls: [{ param: 'n', kind: 'number', pickOnOpen: true }] }),
      ),
    /pickOnOpen/,
  );
  assert.throws(() => defineWorkflow(cctv({ runWhenSet: true })), /runWhenSet/);
  assert.throws(
    () => defineWorkflow(route({ runWhenSet: 'yes' })),
    /runWhenSet/,
  );
});

test('a place value keeps its name and a point on the globe, or is nothing', () => {
  const control = defineWorkflow(route()).controls[0];
  assert.deepEqual(
    cleanControlValue(control, {
      label: '  Reno, NV ',
      lat: 39.5,
      lon: -119.8,
      extra: 1,
    }),
    { label: 'Reno, NV', lat: 39.5, lon: -119.8 },
  );
  assert.deepEqual(cleanControlValue(control, { label: 'Reno' }), {
    label: 'Reno',
  });
  assert.deepEqual(
    cleanControlValue(control, { label: 'x', lat: 91, lon: 0 }),
    { label: 'x' },
  );
  assert.equal(cleanControlValue(control, { label: '  ' }), null);
  assert.equal(cleanControlValue(control, 'Reno'), null);
  assert.equal(cleanControlValue(control, null), null);
  assert.equal(
    cleanControlValue(control, { label: 'y'.repeat(300) }).label.length,
    200,
  );
  assert.deepEqual(cleanControlValue(control, { label: '', lat: 1, lon: 2 }), {
    label: '1.0000° N, 2.0000° E',
    lat: 1,
    lon: 2,
  });
});

test('placeIsSet says whether a place has its point', () => {
  assert.equal(placeIsSet({ label: 'a', lat: 1, lon: 2 }), true);
  assert.equal(placeIsSet({ label: 'a' }), false);
  assert.equal(placeIsSet(null), false);
});

test('a control label may name the context it is translated in', () => {
  const def = defineWorkflow(
    route({
      controls: [
        { param: 'from', kind: 'place', label: 'From', labelContext: 'route' },
      ],
    }),
  );
  assert.equal(def.controls[0].labelContext, 'route');
  assert.throws(
    () =>
      defineWorkflow(
        route({
          controls: [{ param: 'from', kind: 'place', labelContext: '' }],
        }),
      ),
    /labelContext/,
  );
});

test('a live workflow may name `artifacts`, the overlays Show draws for a kept run', () => {
  const live = { start() {}, stop() {}, panel: { name: 'P' } };
  const artifacts = () => [];
  const def = defineWorkflow({
    workflowId: 'live_one',
    title: 'Live one',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: { ...live, artifacts },
  });
  assert.equal(def.live.artifacts, artifacts);
  assert.throws(
    () =>
      defineWorkflow({
        workflowId: 'live_two',
        title: 'Live two',
        group: 'monitor',
        appliesTo: { scopes: ['aoi'] },
        live: { ...live, artifacts: 'no' },
      }),
    /live\.artifacts must be a function/,
  );
});

test('a replacement spread from the registered workflow keeps its buffer off', () => {
  const registry = createWorkflowRegistry();
  const passes = CORE_WORKFLOWS.find(
    (def) => def.workflowId === 'satellite_pass',
  );
  assert.equal(passes.buffers, false);
  registry.register(passes);
  registry.replace({
    ...registry.get('satellite_pass'),
    toolFor: () => undefined,
  });
  assert.equal(registry.get('satellite_pass').buffers, false);
});

test('controlProblem takes what a control takes and says why it refuses the rest', () => {
  const options = [{ value: 'a' }, { value: 'b' }];
  const cases = [
    [{ kind: 'number', min: 1, max: 9 }, [1, 9, 2.5], [0.99, 9.01, '5', NaN]],
    [{ kind: 'number', min: 1 }, [1, 1e9], [0, Infinity]],
    [{ kind: 'number', max: 9 }, [-1e9, 9], [10, null]],
    [{ kind: 'number' }, [0, -3], [undefined, true]],
    [{ kind: 'toggle' }, [true, false], ['true', 1, null]],
    [{ kind: 'select', options }, ['a', 'b'], ['c', '', ['a'], null]],
    [{ kind: 'segmented', options }, ['a'], ['A', 1]],
    [{ kind: 'slider', options }, ['b'], ['c', 0]],
    [{ kind: 'chips', options }, [['b', 'a'], []], ['a', ['a', 'c'], null]],
    [{ kind: 'picks', options }, [['a']], ['a', ['c'], { 0: 'a' }]],
    [{ kind: 'text' }, ['', 'x'.repeat(500)], [5, null, ['x']]],
    [{ kind: 'text', maxLength: 3 }, ['abc'], ['abcd']],
    [
      { kind: 'date' },
      ['2026-02-28', '2028-02-29'],
      ['2026-02-29', '2026-13-01', '1', 'tomorrow', '', 20260228],
    ],
    [
      { kind: 'place' },
      ['Reno', { lat: 90, lon: -180 }, { label: 'Reno', lat: 39.5, lon: -120 }],
      [
        '  ',
        'x'.repeat(201),
        null,
        { label: 'Reno' },
        { label: 'x', lat: 90.1, lon: 0 },
        { label: 'x', lat: '39', lon: '-120' },
        { label: 7, lat: 1, lon: 1 },
        [39.5, -120],
      ],
    ],
  ];
  for (const [control, taken, refused] of cases) {
    for (const value of taken)
      assert.equal(
        controlProblem(control, value),
        null,
        `${control.kind} takes ${JSON.stringify(value)}`,
      );
    for (const value of refused)
      assert.match(
        controlProblem(control, value) ?? 'taken',
        /^must /,
        `${control.kind} refuses ${JSON.stringify(value)}`,
      );
  }
  assert.equal(
    controlProblem({ kind: 'number', min: 1, max: 50 }, 51),
    'must be from 1 to 50',
  );
  assert.equal(
    controlProblem({ kind: 'select', options }, 'c'),
    'must be one of a, b',
  );
});

test('a Setup panel describes the params that may also be set by name, and a spread definition keeps them', () => {
  const inputs = [{ param: 'day', kind: 'number', min: 1, whole: true }];
  const def = defineWorkflow(
    cctv({ setupPanel: { component: {}, params: ['day', 'pick'], inputs } }),
  );
  assert.deepEqual(def.setupPanel.params, ['day', 'pick']);
  assert.deepEqual(def.setupPanel.inputs, inputs);
  assert.deepEqual(defineWorkflow({ ...def }).setupPanel.inputs, inputs);
  assert.throws(
    () =>
      defineWorkflow(
        cctv({ setupPanel: { component: {}, params: ['pick'], inputs } }),
      ),
    /setupPanel.inputs must describe its params/,
  );
  assert.equal(controlProblem(inputs[0], 2), null);
  assert.equal(controlProblem(inputs[0], 2.5), 'must be a whole number');
  assert.equal(controlProblem(inputs[0], 0), 'must be 1 or more');
});

test('fromWords is a function, kept on the definition', () => {
  const fromWords = async () => null;
  assert.equal(defineWorkflow(cctv({ fromWords })).fromWords, fromWords);
  assert.equal('fromWords' in defineWorkflow(cctv()), false);
  assert.throws(
    () => defineWorkflow(cctv({ fromWords: 'cables' })),
    /fromWords must be a function/,
  );
});

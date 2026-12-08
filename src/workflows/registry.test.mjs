import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_WORKFLOWS } from './coreWorkflows.js';
import {
  createWorkflowRegistry,
  defineWorkflow,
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
  assert.equal(scopeFits(defineWorkflow(cctv()), ship), true);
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

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createWorkflowRegistry,
  defineWorkflow,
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
  });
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

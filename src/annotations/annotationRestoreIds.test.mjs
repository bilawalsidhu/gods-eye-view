import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnnotationEngine } from './annotationEngine.js';
import { _resetRenderGovernorForTest } from '../renderGovernor.js';

// A saved board is put back with its own ids, so a drawn mark keeps the id
// anything else (a note, a run) saved against it, and a mark drawn later never
// takes an id that is already spoken for.

function makeEngine(t) {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  _resetRenderGovernorForTest();
  t.after(() => {
    _resetRenderGovernorForTest();
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
    if (originalCancel === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancel;
  });
  const renderer = {
    add() {},
    update() {},
    remove() {},
    sync() {},
  };
  return createAnnotationEngine({ viewer: {}, renderer });
}

const ring = (lon) => [
  [lon, 30.26],
  [lon + 0.02, 30.26],
  [lon + 0.02, 30.27],
  [lon, 30.26],
];
const area = (lon, id) => ({
  type: 'area',
  manual: true,
  ring: ring(lon),
  label: 'A',
  ...(id ? { id } : {}),
});
const pin = (lon) => ({
  type: 'pin',
  manual: true,
  latitude: 10,
  longitude: lon,
});
const num = (id) => Number(String(id).replace('anno-', ''));

test("restore keeps a manual mark's saved id", async (t) => {
  const engine = makeEngine(t);
  await engine.annotate([area(-97.75, 'anno-7')], {
    restore: true,
    persist: true,
  });
  const marks = engine.list();
  assert.equal(marks.length, 1);
  assert.equal(marks[0].id, 'anno-7');
});

test('a mark drawn after a restore never takes a restored id', async (t) => {
  const engine = makeEngine(t);
  await engine.annotate([area(-97.75, 'anno-7')], {
    restore: true,
    persist: true,
  });
  await engine.annotate([pin(5)], { persist: true });
  const fresh = engine.list().find((mark) => mark.type === 'pin');
  assert.notEqual(fresh.id, 'anno-7');
  assert.ok(num(fresh.id) > 7, `got ${fresh.id}`);
});

test('reserveIds moves past ids kept elsewhere', async (t) => {
  const engine = makeEngine(t);
  engine.reserveIds(['anno-12', 'not-an-id', 'anno-3']);
  await engine.annotate([pin(5)], { persist: true });
  assert.ok(num(engine.list()[0].id) > 12);
});

test('an id already in use is not reused on restore', async (t) => {
  const engine = makeEngine(t);
  await engine.annotate([area(-97.75, 'anno-3')], {
    restore: true,
    persist: true,
  });
  await engine.annotate([area(-90.5, 'anno-3')], {
    restore: true,
    persist: true,
  });
  const ids = engine.list().map((mark) => mark.id);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2);
});

test('id is ignored without restore', async (t) => {
  const engine = makeEngine(t);
  await engine.annotate([area(-97.75, 'anno-900')], { persist: true });
  assert.notEqual(engine.list()[0].id, 'anno-900');
});

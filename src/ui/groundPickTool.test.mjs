import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimPointer,
  isPointerFree,
  pointerOwner,
  resetPointerOwnership,
} from '../data/inputOwnership.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { GROUND_PICK_OWNER, initGroundPickTool } from './groundPickTool.js';

function fixture() {
  resetPointerOwnership();
  const handlers = new Set();
  const keys = new Set();
  const input = {
    onPointer(type, handler, { lease }) {
      const entry = { type, handler, lease };
      handlers.add(entry);
      return () => handlers.delete(entry);
    },
    suppressStockClicks: () => () => {},
  };
  const documentRef = {
    addEventListener: (type, fn) => type === 'keydown' && keys.add(fn),
    removeEventListener: (type, fn) => type === 'keydown' && keys.delete(fn),
  };
  const tool = initGroundPickTool({
    viewer: {},
    inputFor: () => input,
    documentRef,
  });
  // A click as the dispatcher hands it on: only to the lease holding it.
  const click = (lat, lon) => {
    const ground = lat == null ? null : fromDegrees(lon, lat, 0);
    for (const entry of [...handlers])
      if (entry.type === 'click' && entry.lease())
        entry.handler({ ground: () => ground });
  };
  const key = (name) => {
    const event = {
      key: name,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    for (const fn of [...keys]) fn(event);
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { tool, click, key, tick, handlers };
}

test('a pick takes the pointer and resolves the clicked ground point', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  assert.equal(pointerOwner(), GROUND_PICK_OWNER);
  assert.equal(f.tool.picking(), true);
  f.click(39.53, -119.81);
  const point = await picked;
  assert.ok(Math.abs(point.lat - 39.53) < 1e-6);
  assert.ok(Math.abs(point.lon + 119.81) < 1e-6);
  assert.equal(f.tool.picking(), false);
});

test('the pointer is let go only after the click has finished dispatching', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  f.click(10, 20);
  // Other DOM click listeners of this same click still see it taken.
  assert.equal(isPointerFree(), false);
  await picked;
  await f.tick();
  assert.equal(isPointerFree(), true);
  assert.equal(f.handlers.size, 0);
});

test('a click over the sky keeps the pick waiting', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  f.click(null);
  assert.equal(f.tool.picking(), true);
  f.click(1, 2);
  assert.ok(Math.abs((await picked).lat - 1) < 1e-6);
});

test('Escape ends the pick with nothing and frees the pointer', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  f.key('Enter');
  assert.equal(f.tool.picking(), true);
  f.key('Escape');
  assert.equal(await picked, null);
  assert.equal(isPointerFree(), true);
});

test('cancel ends the pick with nothing', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  f.tool.cancel();
  assert.equal(await picked, null);
  assert.equal(isPointerFree(), true);
  assert.equal(f.tool.picking(), false);
});

test('a newer tool taking the pointer ends the pick with nothing', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  claimPointer('draw');
  assert.equal(await picked, null);
  assert.equal(pointerOwner(), 'draw');
  assert.equal(f.tool.picking(), false);
});

test('a second pick ends the first with nothing and keeps the pointer', async () => {
  const f = fixture();
  const first = f.tool.pick();
  const second = f.tool.pick();
  assert.equal(await first, null);
  assert.equal(pointerOwner(), GROUND_PICK_OWNER);
  f.click(5, 6);
  assert.ok(Math.abs((await second).lon - 6) < 1e-6);
});

test('destroy ends a pick with nothing and refuses new ones', async () => {
  const f = fixture();
  const picked = f.tool.pick();
  f.tool.destroy();
  assert.equal(await picked, null);
  assert.equal(isPointerFree(), true);
  assert.equal(await f.tool.pick(), null);
});

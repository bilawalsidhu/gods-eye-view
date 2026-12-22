import test from 'node:test';
import assert from 'node:assert/strict';
import { noteGrounded } from './policy.js';

function contact() {
  const retired = [];
  const state = { _grounded: new Set(), _floorPinned: new Set() };
  const motion = {
    _retireDisplayFloorState: (id, ms) => retired.push([id, ms]),
  };
  return { state, motion, retired };
}

test('a contact that leaves the ground retires its display floor as of the time given', () => {
  const { state, motion, retired } = contact();
  noteGrounded(state, motion, 'abc123', true);
  state._floorPinned.add('abc123');
  noteGrounded(state, motion, 'abc123', false, 1_700_000_000_000);
  assert.deepEqual(retired, [['abc123', 1_700_000_000_000]]);
  assert.equal(state._grounded.has('abc123'), false);
  assert.equal(state._floorPinned.has('abc123'), false);
});

test('with no time given it is retired as of now, and only once', () => {
  const { state, motion, retired } = contact();
  noteGrounded(state, motion, 'abc123', true);
  const realNow = Date.now;
  Date.now = () => 1_700_000_000_500;
  try {
    noteGrounded(state, motion, 'abc123', false);
    noteGrounded(state, motion, 'abc123', false);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(retired, [['abc123', 1_700_000_000_500]]);
});

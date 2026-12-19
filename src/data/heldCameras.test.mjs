import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addHeldCameraSource, heldCameraIds } from './heldCameras.js';

test('cameras in use are named by every source until it is removed; a failing source holds nothing', () => {
  let docked = 'a';
  const removeDock = addHeldCameraSource(() => (docked ? [docked] : []));
  const removePins = addHeldCameraSource(() => ['b', 'a']);
  const removeBroken = addHeldCameraSource(() => {
    throw new Error('gone');
  });
  assert.deepEqual([...heldCameraIds()].sort(), ['a', 'b']);
  docked = '';
  removePins();
  assert.deepEqual([...heldCameraIds()], []);
  docked = 'c';
  assert.deepEqual([...heldCameraIds()], ['c']);
  removeDock();
  removeBroken();
  assert.deepEqual([...heldCameraIds()], []);
});

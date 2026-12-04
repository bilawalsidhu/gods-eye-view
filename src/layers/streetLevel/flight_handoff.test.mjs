import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCameraFraming } from './cameraFraming.js';
import {
  beginDeferredNavigation,
  reassertNavigationHandoff,
} from '../../navigationPolicy.js';

test('a Street Level city flight releases the current camera owner before flying', () => {
  const calls = [];
  let generation = 0;
  let following = 'satellite 25544';
  const navigation = {
    // The shell's deferred begin: stamp only (navigationController._beginDeferredNavigation).
    begin: (noun) =>
      beginDeferredNavigation({
        noun,
        stamp: () => (calls.push('stamp'), ++generation),
      }),
    // The shell's reassert: releases the follow owner when granted.
    reassert: (g) =>
      reassertNavigationHandoff({
        generation: g,
        currentGeneration: generation,
        release: () => {
          calls.push('release');
          following = null;
        },
      }),
  };
  const framing = createCameraFraming({ state: {} });
  framing.attachNavigation(navigation);
  framing.runFlight(() => calls.push(`fly (following: ${following})`));
  assert.deepEqual(calls, ['stamp', 'release', 'fly (following: null)']);
});

test('a refused handoff produces no city flight', () => {
  const framing = createCameraFraming({ state: {} });
  framing.attachNavigation({ begin: () => false, reassert: () => false });
  let flown = false;
  framing.runFlight(() => (flown = true));
  assert.equal(flown, false);
});
